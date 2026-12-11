import { addDays, civilFromDays, parseDateDays, type LocalDate } from "@/lib/habit/dates";
import { DEFAULT_HABIT_RULES, rulesOfRun, type HabitRules, type RunRules } from "@/lib/habit/rules-date";
import type { DayMap } from "@/lib/habit/streak";
import { RECITED_STATUSES, type DayStatus } from "@/lib/habit/types";

const GRACE_FIRST_AWARD_AFTER = 3;
const GRACE_AWARD_EVERY = 7;
const GRACE_MAX_HELD = 2;

/** D-05: a new-rule run holds at most 2 grace days, or 3 once it reaches this many wird days. */
const RUN_LONG_HOLD_FROM = 100;
const RUN_LONG_MAX_HELD = 3;

const EARNS_GRACE: ReadonlySet<DayStatus> = new Set<DayStatus>(["done", "made_up", "earned_back"]);

/**
 * STR-14, the deployed rule that 1.0.21 and older clients replay: grace days are earned free, one
 * after the 3rd wird day and then one every 7 wird days, holding at most 2, over the whole history
 * whatever the runs. Feed day statuses in date order; a grace day spends one.
 */
export class GraceCounter {
  private earnedRun = 0;
  private firstAwarded = false;
  balance = 0;

  add(status: DayStatus): void {
    if (status === "grace") {
      this.balance = Math.max(0, this.balance - 1);
      return;
    }
    if (!EARNS_GRACE.has(status)) return;
    this.earnedRun += 1;
    const threshold = this.firstAwarded ? GRACE_AWARD_EVERY : GRACE_FIRST_AWARD_AFTER;
    if (this.earnedRun >= threshold) {
      this.balance = Math.min(GRACE_MAX_HELD, this.balance + 1);
      this.firstAwarded = true;
      this.earnedRun = 0;
    }
  }

  /** Days that earn grace until the next award. */
  get nextAwardIn(): number {
    return (this.firstAwarded ? GRACE_AWARD_EVERY : GRACE_FIRST_AWARD_AFTER) - this.earnedRun;
  }

  clone(): GraceCounter {
    const copy = new GraceCounter();
    copy.earnedRun = this.earnedRun;
    copy.firstAwarded = this.firstAwarded;
    copy.balance = this.balance;
    return copy;
  }
}

/**
 * The one grace replay that lib/habit/grace.ts, settle.ts and the notification projection share
 * (D-05). It walks every date in order, so a missed day that nothing covers ends the run.
 *
 * - A new-rule run gets one grace day on its first wird day, then one per 7 wird days, holding at
 *   most 2, or 3 from its 100th wird day. That balance starts at 0 with each run.
 * - An old-rule run (started before the rules date, or marked) holds the deployed balance.
 * - Compatibility: a new-rule run holds the larger of its own balance and the deployed one, so this
 *   client never says "no grace" where a 1.0.21 or older client on the account may still spend one.
 *   Those clients write no heartbeat, so every new-rule run is treated this way. A run only ends
 *   when both balances are 0, so the larger one rarely differs from the run's own.
 * Any grace row spends one from both balances, whoever wrote it; neither goes below 0.
 * - An earned-back day joins the broken run to the comeback days, which until then were a run of their
 *   own and had its first-day grant. The grant cadence restarts after it, so the first wird day after
 *   an earn-back still grants one: a later earn-back row, including one a 1.0.21 client writes from its
 *   own length rule, never takes back grace this client already said covers a day.
 *
 * Feed covered days with `covered` and days nothing covers with `uncovered`. A run of uncovered days
 * at the end may still be made up or settled, so it ends the run only once a covered day follows it.
 */
export class GraceWalk {
  private readonly deployed: GraceCounter;
  private start: LocalDate | null = null;
  private runRules: RunRules = "new";
  private wirdDays = 0;
  /** Wird days since the run's start or its latest earned-back day, for the grant cadence. */
  private sinceGrant = 0;
  private perRun = 0;
  private gap = false;
  private lastDate: LocalDate | null = null;

  constructor(
    private readonly rules: HabitRules = DEFAULT_HABIT_RULES,
    deployed?: GraceCounter,
  ) {
    this.deployed = deployed?.clone() ?? new GraceCounter();
  }

  clone(): GraceWalk {
    const copy = new GraceWalk(this.rules, this.deployed);
    copy.start = this.start;
    copy.runRules = this.runRules;
    copy.wirdDays = this.wirdDays;
    copy.sinceGrant = this.sinceGrant;
    copy.perRun = this.perRun;
    copy.gap = this.gap;
    copy.lastDate = this.lastDate;
    return copy;
  }

  /** The latest date fed, or null before the first. */
  get last(): LocalDate | null {
    return this.lastDate;
  }

  covered(date: LocalDate, status: DayStatus): void {
    if (this.start === null || this.gap) this.startRun(date);
    this.gap = false;
    this.lastDate = date;
    this.deployed.add(status);
    if (status === "grace") {
      this.perRun = Math.max(0, this.perRun - 1);
      return;
    }
    if (status === "earned_back") this.sinceGrant = 0;
    if (!RECITED_STATUSES.has(status)) return;
    this.wirdDays += 1;
    this.sinceGrant += 1;
    if ((this.sinceGrant - 1) % GRACE_AWARD_EVERY === 0) {
      const cap = this.wirdDays >= RUN_LONG_HOLD_FROM ? RUN_LONG_MAX_HELD : GRACE_MAX_HELD;
      this.perRun = Math.min(cap, this.perRun + 1);
    }
  }

  uncovered(date: LocalDate): void {
    this.lastDate = date;
    if (this.start !== null) this.gap = true;
  }

  /** A run is in progress and the latest date fed was covered, so the next day can keep it going. */
  get alive(): boolean {
    return this.start !== null && !this.gap;
  }

  /** The day just after the latest one fed can take a grace day: it follows a covered day and grace is held. */
  get canCoverNext(): boolean {
    return this.start !== null && !this.gap && this.held > 0;
  }

  /** Grace held for the next missed day of the run in progress (2.4 graceHeld). */
  get held(): number {
    if (this.start === null) return 0;
    if (this.runRules === "old") return this.deployed.balance;
    return Math.max(this.perRun, this.deployed.balance);
  }

  /** Wird days until the run's next grace grant by its own rule (2.4 nextGraceIn). */
  get nextGraceIn(): number {
    if (this.start !== null && this.runRules === "old") return this.deployed.nextAwardIn;
    if (this.start === null || this.sinceGrant === 0) return 1;
    return GRACE_AWARD_EVERY - ((this.sinceGrant - 1) % GRACE_AWARD_EVERY);
  }

  private startRun(date: LocalDate): void {
    this.start = date;
    this.runRules = rulesOfRun(date, this.rules);
    this.wirdDays = 0;
    this.sinceGrant = 0;
    this.perRun = 0;
  }
}

export type GraceDayOverride = Readonly<{ date: LocalDate; status: DayStatus }>;

/** Feeds every date from the first covered day, or from the walk's last date, up to `before`. */
export function walkGrace(
  days: DayMap,
  before: LocalDate,
  walk: GraceWalk,
  override?: GraceDayOverride,
): GraceWalk {
  let first: LocalDate | null = walk.last === null ? null : addDays(walk.last, 1);
  if (first === null) {
    for (const date of days.keys()) if (date < before && (first === null || date < first)) first = date;
    if (override && override.date < before && (first === null || override.date < first)) first = override.date;
  }
  if (first === null) return walk;
  const overrideDate = override?.date;
  for (let z = parseDateDays(first), end = parseDateDays(before); z < end; z += 1) {
    const date = civilFromDays(z);
    if (overrideDate !== undefined && date === overrideDate) {
      walk.covered(date, override!.status);
      continue;
    }
    const day = days.get(date);
    if (day) walk.covered(date, day.status);
    else walk.uncovered(date);
  }
  return walk;
}

/** The grace balance held before `before`, derived from history and never stored (DB-06). */
export function graceBalance(days: DayMap, before: LocalDate, rules: HabitRules = DEFAULT_HABIT_RULES): number {
  return graceState(days, before, rules).held;
}

/** The replay's state before `before`: grace held and wird days to the next grant. */
export function graceState(
  days: DayMap,
  before: LocalDate,
  rules: HabitRules = DEFAULT_HABIT_RULES,
  override?: GraceDayOverride,
): GraceWalk {
  return walkGrace(days, before, new GraceWalk(rules), override);
}
