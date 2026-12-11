/**
 * Engagement spec v4, 6.6, 6.8 and 6.9: Home's long-term moments, as pure functions over the habit
 * days and what this device remembers.
 *
 * - Weekly note (home.weekly): on the week-start day, last week's wird days, whether it was a full
 *   week and what was reviewed and learned, with the roadmap row; dismissible, no push, never in a
 *   lapse state. Shown in LS-3 and LS-4 (2.6 lists it for LS-4; LS-3 shares "regular" Home).
 * - Reason echo (home.reason): the user's own reason, at most every 30 days, inside the weekly note or
 *   on a DAY-DONE Home; never in a lapse, the first 14 days of a return, or for a child; "Don't show
 *   this again" hides it for good.
 * - Yearly recap (recap.*): on each setup anniversary, the 12 months before it, five private cards.
 * - Seasons (6.8): the Ramadan plan offer from 1 Ramadan, its daily line, the last ten nights' line on
 *   the evening of the 20th, the Eid line on Eid days and the Shawwal step-down from 2 Shawwal.
 * - Share card (6.9): text from the user's tap only, never offered by Hafiz.
 */
import { renderCopy, type CopyValues } from "@/lib/engagement/copy";
import { isFullWeek, isWirdDay, latestReturn } from "@/lib/engagement/facts";
import type { LifecycleState } from "@/lib/engagement/lifecycle";
import { addDays, diffDays, startOfWeek, weekdayOf, type LocalDate } from "@/lib/habit/dates";
import type { HabitRules } from "@/lib/habit/rules-date";
import { longestStreak } from "@/lib/habit/streak";
import type { HabitDay } from "@/lib/habit/types";
import {
  adjustedHijriDateOf,
  DHUL_HIJJAH_MONTH,
  MUHARRAM_MONTH,
  RAMADAN_MONTH,
  SHAWWAL_MONTH,
  type HijriDate,
} from "@/lib/notifications/ramadan";
import type { Season as NotificationSeason } from "@/lib/notifications/planner";

/** 6.6: the reason echo comes back at most every 30 days. */
const REASON_ECHO_EVERY_DAYS = 30;
/** 6.6: no echo in the first 14 days after a return. */
const REASON_AFTER_RETURN_DAYS = 14;
/** The recap card stays on Home for two weeks from the anniversary, unless closed. */
const RECAP_SHOWN_DAYS = 14;
/** 6.8: the Ramadan plan is offered on 1 Ramadan; a first open on the 2nd or 3rd still gets it. */
const RAMADAN_OFFER_LAST_DAY = 3;
/** 6.8: the step-down asks from 2 Shawwal, for a week. */
export const SHAWWAL_ASK_FIRST_DAY = 2;
const SHAWWAL_ASK_LAST_DAY = 8;
/** 8.3 home.season.shawwalKeep: the Ramadan pace for 30 days. */
const SHAWWAL_KEEP_DAYS = 30;
/** Pages-a-day choices for the Ramadan plan; 20 a day is a khatm in a month. */
export const RAMADAN_PAGE_CHOICES = [1, 2, 5, 10, 20] as const;

const LAPSE_STATES: ReadonlySet<LifecycleState> = new Set(["LS-5", "LS-6", "LS-7", "LS-8", "LS-10"]);
const WEEKLY_STATES: ReadonlySet<LifecycleState> = new Set(["LS-3", "LS-4"]);

/** A lapse, a return week or the time before the first wird day: no long-term note. */
function isLapseState(state: LifecycleState): boolean {
  return LAPSE_STATES.has(state);
}

export type WeekRow = readonly boolean[];

/** The 7 days of the week starting `first`, each a wird day or not. */
export function weekRowOf(days: readonly HabitDay[], first: LocalDate): WeekRow {
  const wird = new Set(days.filter(isWirdDay).map((day) => day.localDate));
  return Array.from({ length: 7 }, (_, index) => wird.has(addDays(first, index)));
}

export type WeeklyNote = Readonly<{
  /** The first day of last week, which also names the dismissal. */
  week: LocalDate;
  wirdDays: number;
  full: boolean;
  row: WeekRow;
  /** Whether the weekly lines show (LS-3 and LS-4); the roadmap row can show without them. */
  lines: boolean;
}>;

/**
 * The weekly note for today, or null when today is not the week-start day, the state is a lapse or
 * return, or this week's note was closed.
 */
export function weeklyNoteOf(
  input: Readonly<{
    days: readonly HabitDay[];
    today: LocalDate;
    weekStart: number;
    lifecycle: LifecycleState;
    /** The `week` of the last note closed on this device. */
    dismissedWeek: LocalDate | null;
  }>,
): WeeklyNote | null {
  if (weekdayOf(input.today) !== input.weekStart) return null;
  if (isLapseState(input.lifecycle) || input.lifecycle === "LS-9") return null;
  const week = addDays(input.today, -7);
  if (input.dismissedWeek === week) return null;
  const map = new Map(input.days.map((day) => [day.localDate, day]));
  const row = weekRowOf(input.days, week);
  return {
    week,
    wirdDays: row.filter(Boolean).length,
    full: isFullWeek(map, week),
    row,
    lines: WEEKLY_STATES.has(input.lifecycle),
  };
}

export type ReasonEchoState = Readonly<{
  hidden: boolean;
  shownOn: LocalDate | null;
  /** The day the echo was closed with X; it stays closed for the rest of that day. */
  closedOn?: LocalDate | null;
}>;

/** 6.6: whether the user's reason may show today. */
export function reasonEchoDue(
  input: Readonly<{
    reason: string | null;
    state: ReasonEchoState;
    today: LocalDate;
    lifecycle: LifecycleState;
    days: readonly HabitDay[];
    child: boolean;
  }>,
): boolean {
  if (input.child || !input.reason?.trim() || input.state.hidden) return false;
  if (isLapseState(input.lifecycle) || input.lifecycle === "LS-0" || input.lifecycle === "LS-1") return false;
  if (input.state.closedOn === input.today) return false;
  // Shown today already counts as due, so the echo stays for the rest of the day unless closed.
  if (input.state.shownOn === input.today) return true;
  if (input.state.shownOn !== null && diffDays(input.state.shownOn, input.today) < REASON_ECHO_EVERY_DAYS) return false;
  const back = latestReturn(new Map(input.days.map((day) => [day.localDate, day])), input.today);
  return back === null || diffDays(back, input.today) >= REASON_AFTER_RETURN_DAYS;
}

/** The nth setup anniversary on or before `date` within the last `within` days, or null. */
export function recentAnniversary(
  date: LocalDate,
  setupDate: LocalDate | null,
  within: number = RECAP_SHOWN_DAYS,
): Readonly<{ n: number; on: LocalDate }> | null {
  if (!setupDate || setupDate >= date) return null;
  const [setupYear, month, day] = setupDate.split("-").map(Number);
  for (let year = Number(date.slice(0, 4)); year > setupYear; year -= 1) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    // 29 February falls on 28 February in a year without it.
    const dayOf = month === 2 && day === 29 && !leap ? 28 : day;
    const on = `${year}-${String(month).padStart(2, "0")}-${String(dayOf).padStart(2, "0")}`;
    if (on > date) continue;
    return diffDays(on, date) < within ? { n: year - setupYear, on } : null;
  }
  return null;
}

export type RecapFigures = Readonly<{
  /** The anniversary and the 12 months before it: [from, through]. */
  from: LocalDate;
  through: LocalDate;
  wirdDays: number;
  longest: number;
  /** GR2-01: with the calendar it counts in, which the recap names. */
  bestMonth: Readonly<{ month: number | string; count: number; calendar: "hijri" | "gregorian" }> | null;
  pagesReviewed: number;
  juzCompleted: number;
}>;

/**
 * 6.6 yearly recap: the 12 months before the anniversary. The best month is the month (in the user's
 * month calendar, through `monthOf`) with the most wird days; a tie goes to the later one.
 */
export function recapFiguresOf(
  input: Readonly<{
    days: readonly HabitDay[];
    anniversary: LocalDate;
    rules: HabitRules;
    /**
     * The month a date belongs to: an id to group by, the {{month}} value and its calendar
     * (Gregorian when left out).
     */
    monthOf: (date: LocalDate) => Readonly<{ id: string; value: number | string; calendar?: "hijri" | "gregorian" }>;
    pagesReviewed: number;
    juzCompleted: number;
  }>,
): RecapFigures {
  const through = addDays(input.anniversary, -1);
  const [year, month, day] = input.anniversary.split("-").map(Number);
  const from = `${year - 1}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const inYear = input.days.filter((entry) => entry.localDate >= from && entry.localDate <= through);
  const wird = inYear.filter(isWirdDay);
  type MonthCount = { value: number | string; calendar: "hijri" | "gregorian"; count: number; last: LocalDate };
  const byMonth = new Map<string, MonthCount>();
  for (const entry of wird) {
    const { id, value, calendar = "gregorian" } = input.monthOf(entry.localDate);
    const current = byMonth.get(id) ?? { value, calendar, count: 0, last: entry.localDate };
    byMonth.set(id, { value, calendar, count: current.count + 1, last: entry.localDate });
  }
  let best: MonthCount | null = null;
  for (const candidate of byMonth.values()) {
    if (!best || candidate.count > best.count || (candidate.count === best.count && candidate.last > best.last)) {
      best = candidate;
    }
  }
  return {
    from,
    through,
    wirdDays: wird.length,
    longest: longestStreak(new Map(inYear.map((entry) => [entry.localDate, entry])), through, input.rules),
    bestMonth: best ? { month: best.value, count: best.count, calendar: best.calendar } : null,
    pagesReviewed: input.pagesReviewed,
    juzCompleted: input.juzCompleted,
  };
}

/** One recap card: its line and, for the longest streak, the rule that sets it beside the wird days. */
export type RecapLine = Readonly<{ key: string; text: string; note: string | null }>;

/**
 * The recap's cards, or none for a zero count or a hidden streak. Every figure counts the same year
 * (from, through), and the longest streak says so; its note says streak days include grace and rest
 * days, which is why it can be larger than the wird days.
 */
export function recapLines(
  figures: RecapFigures,
  options: Readonly<{ showStreak: boolean; language: "en" | "ar" }>,
): RecapLine[] {
  const render = (key: string, values: CopyValues = {}) => renderCopy(key, values, { language: options.language });
  const line = (key: string, values: CopyValues, note: string | null = null): RecapLine[] => {
    const text = render(key, values);
    return text ? [{ key, text, note }] : [];
  };
  return [
    ...line("recap.days", { lifetimeN: figures.wirdDays }),
    ...(options.showStreak && figures.longest > 0
      ? line("recap.longest", { longestDays: figures.longest }, render("recap.streakNote"))
      : []),
    ...(figures.bestMonth
      ? line(figures.bestMonth.calendar === "hijri" ? "recap.bestMonth.hijri" : "recap.bestMonth", {
          month: figures.bestMonth.month,
          count: figures.bestMonth.count,
        })
      : []),
    ...(figures.pagesReviewed > 0 ? line("recap.pages", { n: figures.pagesReviewed }) : []),
    ...(figures.juzCompleted > 0 ? line("recap.juz", { n: figures.juzCompleted }) : []),
  ];
}

/**
 * The headline and streak a recap card shares. The streak is the recap's own longest-streak line, the
 * same year and label as the recap, not today's streak, so the card never shows a second number
 * for one run; sharing the longest-streak card itself shows it once.
 */
export function recapShareParts(
  lines: readonly RecapLine[],
  shared: RecapLine,
): Readonly<{ headline: string; streak: string | null }> {
  const longest = lines.find((item) => item.key === "recap.longest") ?? null;
  return { headline: shared.text, streak: longest && longest.key !== shared.key ? longest.text : null };
}

/** A private Ramadan plan (6.8), synced as habit_ramadan_plan. */
export type RamadanPlan = Readonly<{
  /** The Hijri year of the Ramadan it is for. */
  year: number;
  /** Pages a day, or 0 when the offer was declined for that year. */
  pages: number;
  /** The Shawwal answer: keep the Ramadan pace through `until`, or back to the usual wird. */
  after?: Readonly<{ choice: "keep"; until: LocalDate }> | Readonly<{ choice: "usual" }>;
}>;

export type Season =
  | Readonly<{ kind: "ramadanOffer"; year: number }>
  | Readonly<{ kind: "shawwalAsk"; plan: RamadanPlan }>;

/**
 * The season card due on Home today, by the adjusted Hijri date (D-32). The Ramadan plan offer is for
 * active users (6.8): in a lapse or the return week the welcome back owns Home, so no pages-a-day ask.
 */
/**
 * 1 to 3 Ramadan with no plan answer for this year yet: the plan offer is still open. The reminder
 * time question waits until it is answered, so Home shows one Ramadan card at a time (GR1-01).
 */
export function ramadanPlanOfferOpen(hijri: HijriDate | null, plan: RamadanPlan | null): boolean {
  return (
    hijri !== null &&
    hijri.month === RAMADAN_MONTH &&
    hijri.day <= RAMADAN_OFFER_LAST_DAY &&
    (!plan || plan.year !== hijri.year)
  );
}

export function seasonCardOf(
  hijri: HijriDate | null,
  plan: RamadanPlan | null,
  lifecycle: LifecycleState,
): Season | null {
  if (!hijri) return null;
  if (
    ramadanPlanOfferOpen(hijri, plan) &&
    !isLapseState(lifecycle) &&
    lifecycle !== "LS-9"
  ) {
    return { kind: "ramadanOffer", year: hijri.year };
  }
  if (
    hijri.month === SHAWWAL_MONTH &&
    hijri.day >= SHAWWAL_ASK_FIRST_DAY &&
    hijri.day <= SHAWWAL_ASK_LAST_DAY &&
    plan &&
    plan.year === hijri.year &&
    plan.pages > 0 &&
    !plan.after
  ) {
    return { kind: "shawwalAsk", plan };
  }
  return null;
}

export type SeasonLine =
  | Readonly<{ key: "home.season.ramadan"; dayN: number; pages: number }>
  | Readonly<{ key: "home.season.keep"; pages: number; until: LocalDate }>
  | Readonly<{ key: "home.season.lastTen" }>
  | Readonly<{ key: "home.season.dhulHijjah" }>
  | Readonly<{ key: "home.season.eidDay" }>;

/** 6.8 (GR1-06): the evenings that begin the last ten nights, 21 to 30: the 20th to the 29th from V. */
const LAST_TEN_FIRST_EVENING = 20;
const LAST_TEN_LAST_EVENING = 29;
/** GR1-06: the first ten days of Dhul-Hijjah before Eid, 1 to 9; the 10th is Eid's own line. */
const DHUL_HIJJAH_LAST_DAY = 9;

/** Eid days (2.4 season): 1 to 3 Shawwal and 10 to 13 Dhul-Hijjah. */
export function isEidDay(hijri: HijriDate | null): boolean {
  if (!hijri) return false;
  return (
    (hijri.month === SHAWWAL_MONTH && hijri.day <= 3) ||
    (hijri.month === DHUL_HIJJAH_MONTH && hijri.day >= 10 && hijri.day <= 13)
  );
}

/**
 * The season lines for the Home streak card today. `evening` is true from V: the last-ten line shows
 * on each evening that begins one of the last ten nights (GR1-06, the 20th to the 29th), a Home note
 * that adds no notification, so the daily caps are untouched. The first ten days of Dhul-Hijjah get
 * one plain line all day, with no streak.
 */
export function seasonLinesOf(
  input: Readonly<{ hijri: HijriDate | null; plan: RamadanPlan | null; today: LocalDate; evening: boolean }>,
): SeasonLine[] {
  const { hijri, plan } = input;
  const lines: SeasonLine[] = [];
  if (!hijri) return lines;
  if (hijri.month === RAMADAN_MONTH && plan && plan.year === hijri.year && plan.pages > 0) {
    lines.push({ key: "home.season.ramadan", dayN: hijri.day, pages: plan.pages });
  }
  if (
    plan?.after?.choice === "keep" &&
    plan.pages > 0 &&
    input.today <= plan.after.until &&
    hijri.month !== RAMADAN_MONTH
  ) {
    lines.push({ key: "home.season.keep", pages: plan.pages, until: plan.after.until });
  }
  if (
    hijri.month === RAMADAN_MONTH &&
    hijri.day >= LAST_TEN_FIRST_EVENING &&
    hijri.day <= LAST_TEN_LAST_EVENING &&
    input.evening
  ) {
    lines.push({ key: "home.season.lastTen" });
  }
  if (hijri.month === DHUL_HIJJAH_MONTH && hijri.day <= DHUL_HIJJAH_LAST_DAY) lines.push({ key: "home.season.dhulHijjah" });
  if (isEidDay(hijri)) lines.push({ key: "home.season.eidDay" });
  return lines;
}

/** The Shawwal answer: keep the Ramadan pace for 30 days from today, or back to the usual wird. */
export function answerShawwal(plan: RamadanPlan, choice: "keep" | "usual", today: LocalDate): RamadanPlan {
  return choice === "keep"
    ? { ...plan, after: { choice: "keep", until: addDays(today, SHAWWAL_KEEP_DAYS - 1) } }
    : { ...plan, after: { choice: "usual" } };
}

/** The share card's parts, which the user can trim before sharing (6.9). */
export type ShareCard = Readonly<{
  /** The line of the card the share started from (the weekly note or a recap card). */
  headline: string;
  /** share.card.streak, or null when the streak is hidden in Settings. */
  streak: string | null;
  /** GR2-01: the sheet opens with the streak hidden (the weekly note's share); the user can add it. */
  streakHiddenAtStart?: boolean;
  weekLabel: string;
  row: WeekRow;
}>;

/** The week row as text: a filled dot per wird day, an open one otherwise, in reading order. */
function weekRowText(row: WeekRow): string {
  return row.map((kept) => (kept ? "●" : "○")).join("");
}

/** The text a share sends: headline, the streak unless removed, the week row and the optional line. */
export function shareText(
  card: ShareCard,
  options: Readonly<{ showStreak: boolean; line: string; link: string }>,
): string {
  const parts = [card.headline];
  if (options.showStreak && card.streak) parts.push(card.streak);
  parts.push(`${card.weekLabel}: ${weekRowText(card.row)}`);
  const line = options.line.trim();
  if (line) parts.push(line);
  parts.push(options.link);
  return parts.join("\n");
}

/** The week the share card's row shows: the last 7 days through today, from the week start. */
export function shareWeekStart(today: LocalDate, weekStart: number): LocalDate {
  return startOfWeek(today, weekStart);
}

/**
 * 3.11, 8.2.15: the season invitation a date carries, on the adjusted Hijri date (D-32): 1 Ramadan,
 * 1 Dhul-Hijjah, 1 Muharram, or 2 Shawwal with an active Ramadan plan. Null without a Hijri calendar.
 */
export function seasonOnDate(
  date: LocalDate,
  hijriOffset: number,
  ramadanPlan: RamadanPlan | null = null,
): NotificationSeason | null {
  const hijri = adjustedHijriDateOf(date, hijriOffset);
  if (hijri === null) return null;
  if (
    hijri.month === SHAWWAL_MONTH &&
    hijri.day === SHAWWAL_ASK_FIRST_DAY &&
    ramadanPlan !== null &&
    ramadanPlan.year === hijri.year &&
    ramadanPlan.pages > 0 &&
    !ramadanPlan.after
  ) {
    return "shawwal";
  }
  if (hijri.day !== 1) return null;
  if (hijri.month === RAMADAN_MONTH) return "ramadan";
  if (hijri.month === DHUL_HIJJAH_MONTH) return "dhulHijjah";
  return hijri.month === MUHARRAM_MONTH ? "muharram" : null;
}
