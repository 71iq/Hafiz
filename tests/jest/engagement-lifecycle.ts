/**
 * WP-00 harness for the engagement lifecycle suite (engagement spec v4, 10.1).
 *
 * It loads the fixtures in tests/fixtures/engagement/*.json, expands their matrices, and renders
 * every surface the deployed code has for each one: the notification plan, the widget timeline in
 * both locales, the Home streak card's model and the session-end model. Its oracle reads the
 * spec's facts (2.3 times, 2.4 facts, 2.5 stake and phase, 2.5.1 evening kind) from lib/engagement,
 * the code every surface will render from (WP-02).
 *
 * Everything here is pure and offline: no database, no network, no native module.
 */
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { buildHomeCard, type HomeCard, type HomeCardContext } from "@/lib/engagement/home-load";
import {
  emptySessionContext,
  NO_OFFERS,
  sessionEndModel,
  showsCommitment,
  type SessionEndModel,
  type SessionResult as SessionHabitInput,
} from "@/lib/engagement/session-end";
import { DEFAULT_ANCHOR } from "@/lib/notifications/types";
import { addDays, diffDays, type LocalDate } from "@/lib/habit/dates";
import { DEFAULT_WIRD_MINIMUM } from "@/lib/habit/minimum";
import type { HabitOverview } from "@/lib/habit/queries";
import { DEFAULT_HABIT_RULES, type HabitRules } from "@/lib/habit/rules-date";
import type { HabitSnapshot } from "@/lib/habit/snapshot";
import type { DayStatus, HabitDay, HabitPause } from "@/lib/habit/types";
import type { DayClock } from "@/lib/notifications/clock";
import { buildDayTimes, makeUpCutoff, type DayTimesInput, type ReminderDayTimes } from "@/lib/notifications/day-times";
import { createHabitProjector, replayHabit, type HabitProjection } from "@/lib/notifications/habit-projection";
import { engagementTimes, type EngagementClockInput, type EngagementTimes } from "@/lib/engagement/clock";
import { eagerStartOf, realDeadline, type RealDeadline } from "@/lib/engagement/deadline";
import {
  eveningKind as chooseEveningKind,
  EVENING_KINDS,
  type EveningHistory,
  type EveningKind,
} from "@/lib/engagement/evening";
import { deriveFacts, type EngagementFacts } from "@/lib/engagement/facts";
import {
  engagementClockOf,
  planNotifications,
  type BackoffLevel,
  type PlannerInput,
  type PlanResult,
} from "@/lib/notifications/planner";
import { renderNotification } from "@/lib/notifications/templates";
import { DEFAULT_REMINDER_PREFS, type PlannedSlot, type ReminderPrefs } from "@/lib/notifications/types";
import { createPrayerTimesLookup, type PrayerLocation } from "@/lib/prayer/times";
import { WIDGET_PALETTES } from "@/lib/widget/palette";
import { buildWidgetTimeline, selectWidgetEntry, type WidgetBuildInput } from "@/lib/widget/timeline";
import type { WidgetEntry, WidgetPose, WidgetTimeline } from "@/lib/widget/types";
import { zonedClock } from "@/tests/jest/zoned-clock";
import { DEFAULT_MONTH_GOAL, parseHabitSettings, type HabitSettings } from "@/lib/habit/settings";
import { monthGoalForSettings, type MonthGoalLookup } from "@/lib/engagement/month";
import { DAILY_SESSION_HREF, type StudyStep } from "@/lib/study/resolve";
import { describeStep, type ForecastPlan } from "@/lib/engagement/step";
import { restWeekdaysSchema, type RestWeekdays } from "@/lib/habit/rest-days";

/**
 * GR2-01: what the resolver and today's wird say, for a case that checks the one-step rule. The
 * planner gets describeStep's answer from these, as loadReminderContext reads it (readTodayStep),
 * and Home's card gets the same inputs, as app/(tabs)/home.tsx passes them.
 */
export type CaseStudy = Readonly<{
  step: StudyStep;
  newLinesLeft: number;
  plan: ForecastPlan;
  hasMemorized: boolean;
}>;

export const LANGUAGES = ["en", "ar"] as const;
export type Language = (typeof LANGUAGES)[number];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const FIXTURE_DIR = path.join(__dirname, "..", "fixtures", "engagement");
export const KNOWN_DEFECTS_FILE = path.join(FIXTURE_DIR, "known-defects.json");

/** The 10.1 work packages, so a pending entry or a known defect always names a real owner. */
export const WORK_PACKAGES: readonly string[] = Array.from(
  { length: 31 },
  (_, index) => `WP-${String(index).padStart(2, "0")}`,
);

/** The 2.3 places. "none" has no prayer times, so C is 12:30 and V falls back to 21:00. */
export const PLACES = {
  none: { zone: "Asia/Riyadh", location: null },
  riyadh: { zone: "Asia/Riyadh", location: { latitude: 24.71, longitude: 46.68, method: "UmmAlQura" } },
  jakarta: { zone: "Asia/Jakarta", location: { latitude: -6.21, longitude: 106.85, method: "Singapore" } },
  london: { zone: "Europe/London", location: { latitude: 51.51, longitude: -0.13, method: "MuslimWorldLeague" } },
  oslo: { zone: "Europe/Oslo", location: { latitude: 59.91, longitude: 10.75, method: "MuslimWorldLeague" } },
} as const;
type PlaceKey = keyof typeof PLACES;

/**
 * Inputs the deployed code cannot read yet, with the package that first reads them. A fixture
 * records them now so the package that adds the input has its fixture waiting.
 */
export const FUTURE_INPUTS: Readonly<Record<string, string>> = {
  portionPages: "WP-02",
  planMethod: "WP-25",
  memorizedJuz: "WP-25",
  eveningHistory: "WP-02",
  monthGoal: "WP-19",
  monthCalendar: "WP-19",
  buddy: "WP-21",
  link: "WP-21",
  offApp: "WP-07",
  ninetyDayAnswer: "WP-18",
  copyPack: "WP-28",
  dueSurahs: "WP-02",
  graceRowFrom: "WP-01",
  restWeekdays: "WP-03",
  multiDevice: "WP-09",
  fullDay: "WP-08",
  studyArm: "WP-23",
  nightSitter: "WP-11",
  elsewhere: "WP-09",
  hijriOffset: "WP-12",
  tzChange: "WP-04",
  upgradeFrom: "WP-01",
  earnbackDeclined: "WP-03",
};

/**
 * Future inputs that 2.5.1 reads when it picks the evening kind or graceStakeReal and that no client
 * has yet: the buddy kind, the month kind, an off-app wird day and the v4 grace row. Only a fixture
 * carrying one of them may state a kind the oracle does not derive. The evening history (the caps
 * and the three-in-a-row skip) is read by lib/engagement/evening.ts, so the oracle derives it.
 */
const KIND_INPUTS: readonly string[] = ["buddy", "link", "monthGoal", "monthCalendar", "offApp", "graceRowFrom"];

/** The fixture carries an input the oracle cannot read that can change the evening kind. */
export function hasKindInput(fixture: Pick<Fixture, "future">): boolean {
  return Object.keys(fixture.future).some((key) => KIND_INPUTS.includes(key));
}

const STATUSES = ["done", "made_up", "earned_back", "excused", "paused", "grace"] as const;
const HEADLINES = [
  "empty",
  "done_today",
  "excused_today",
  "paused",
  "kept_today",
  "at_risk",
  "make_up_open",
  "earn_back",
  "fresh_start",
] as const;

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const localDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const offset = z.number().int();

/** Later entries override earlier ones on the same date; "none" removes a date. */
/** `offApp`: the day was entered as done away from Hafiz (D-16, WP-07). */
const historyEntry = z.union([
  z
    .object({
      from: offset,
      to: offset,
      status: z.enum([...STATUSES, "none"]),
      fullMet: z.boolean().optional(),
      offApp: z.boolean().optional(),
    })
    .strict(),
  z
    .object({ on: offset, status: z.enum([...STATUSES, "none"]), fullMet: z.boolean().optional(), offApp: z.boolean().optional() })
    .strict(),
]);

const pendingEntry = z
  .object({
    wp: z.string().regex(/^WP-\d\d$/),
    rule: z.string().min(1),
    /** The value the package must produce for this fixture, where the spec gives one. */
    expect: z.unknown().optional(),
  })
  .strict();

const fixtureBody = {
  title: z.string().min(1),
  /** Spec items this fixture stands for, checked against REQUIRED_COVERAGE. */
  covers: z.array(z.string()).default([]),
  place: z.enum(Object.keys(PLACES) as [PlaceKey, ...PlaceKey[]]).default("none"),
  today: localDate.default("2026-11-12"),
  now: hhmm,
  history: z.array(historyEntry).default([]),
  pause: z.object({ start: offset, end: offset }).strict().nullable().default(null),
  minimum: z
    .object({ pages: z.number().positive(), minutes: z.number().positive() })
    .strict()
    .default(DEFAULT_WIRD_MINIMUM),
  plan: z
    .object({
      kind: z.enum(["pages", "ayah", "none"]),
      pagesLeft: z.number().nonnegative().default(0),
      minutesLeft: z.number().nonnegative().default(0),
      reviewLeft: z.boolean().default(false),
    })
    .strict()
    .default({ kind: "none", pagesLeft: 0, minutesLeft: 0, reviewLeft: false }),
  prefs: z
    .object({
      late_reminder: z.boolean().optional(),
      friday_kahf: z.boolean().optional(),
      /** A clock anchor the user chose. A slot at it may fire in the quiet night (3.6). */
      anchorAt: hhmm.optional(),
      reviewAt: hhmm.optional(),
    })
    .strict()
    .default({}),
  backoff: z
    .object({ level: z.union([z.literal(0), z.literal(1), z.literal(2)]), ignored: z.number().int().nonnegative() })
    .strict()
    .optional(),
  profile: z.enum(["self", "child"]).default("self"),
  showStreak: z.boolean().default(true),
  /** R (2.3). Default 23:00, or 20:30 for a child. */
  sleepTime: hhmm.optional(),
  /** Days since the plan was saved. Default: days since the first history entry, 0 without history. */
  setupDaysAgo: z.number().int().nonnegative().optional(),
  session: z
    .object({
      at: hhmm,
      againCount: z.number().int().nonnegative().default(0),
      total: z.number().int().nonnegative().default(10),
      minutes: z.number().nonnegative().default(10),
      reminderOffer: z.boolean().default(false),
      widgetOffer: z.boolean().default(false),
    })
    .strict()
    .optional(),
  homeOpens: z.array(hhmm).optional(),
  /** When today's wird was finished, as the widget reads it (lib/widget/load.ts todayFinishedAt). */
  finishedAt: hhmm.optional(),
  /** Run the day for `days` days from `today`: plan at 03:00, deliver what fires before `doneAt`, then record the wird. */
  simulate: z.object({ days: z.number().int().positive(), doneAt: hhmm }).strict().optional(),
  /**
   * What the fixture means, checked against the deployed snapshot at `now`. eveningKind and
   * graceStakeReal are checked against the oracle's derivation; they steer the oracle only when the
   * fixture carries a KIND_INPUTS future input the oracle cannot read.
   */
  expect: z
    .object({
      headline: z.enum(HEADLINES),
      streak: z.number().int().nonnegative().optional(),
      graceHeld: z.number().int().nonnegative().optional(),
      todayStatus: z.enum(STATUSES).nullable().optional(),
      eveningKind: z.enum(EVENING_KINDS).nullable().optional(),
      graceStakeReal: z.boolean().optional(),
    })
    .strict(),
  future: z.record(z.string(), z.unknown()).default({}),
  pending: z.array(pendingEntry).default([]),
};

const matrix = z
  .object({
    place: z.array(z.enum(Object.keys(PLACES) as [PlaceKey, ...PlaceKey[]])).optional(),
    today: z.array(localDate).optional(),
    sleepTime: z.array(hhmm).optional(),
    profile: z.array(z.enum(["self", "child"])).optional(),
  })
  .strict();

const fixtureSchema = z
  .object({ id: z.string().regex(/^[a-z0-9-]+$/), ...fixtureBody, matrix: matrix.optional() })
  .strict();
const fileSchema = z.object({ description: z.string(), fixtures: z.array(fixtureSchema) }).strict();

export type Fixture = Omit<z.infer<typeof fixtureSchema>, "matrix"> & { file: string };

function suffix(key: string, value: string): string {
  if (key === "today") return value.slice(5).replace("-", "");
  if (key === "sleepTime") return `r${value.replace(":", "")}`;
  return value;
}

/** Every fixture, matrices expanded, in file order. */
export function loadFixtures(): Fixture[] {
  const files = fs
    .readdirSync(FIXTURE_DIR)
    .filter((name) => name.endsWith(".json") && name !== path.basename(KNOWN_DEFECTS_FILE))
    .sort();
  const fixtures: Fixture[] = [];
  for (const file of files) {
    const result = fileSchema.safeParse(JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, file), "utf8")));
    if (!result.success) throw new Error(`${file}: ${result.error.message}`);
    const parsed = result.data;
    for (const { matrix: grid, ...base } of parsed.fixtures) {
      let variants: Fixture[] = [{ ...base, file }];
      for (const [key, values] of Object.entries(grid ?? {}) as [keyof z.infer<typeof matrix>, string[]][]) {
        variants = variants.flatMap((variant) =>
          values.map((value) => ({ ...variant, id: `${variant.id}-${suffix(key, value)}`, [key]: value }) as Fixture),
        );
      }
      fixtures.push(...variants);
    }
  }
  return fixtures;
}

export function minutesOf(text: string): number {
  const [hours, minutes] = text.split(":").map(Number);
  return hours * 60 + minutes;
}

function buildDays(fixture: Fixture): HabitDay[] {
  const byDate = new Map<LocalDate, HabitDay>();
  for (const entry of fixture.history) {
    const [from, to] = "on" in entry ? [entry.on, entry.on] : [entry.from, entry.to];
    for (let day = from; day <= to; day += 1) {
      const date = addDays(fixture.today, day);
      if (entry.status === "none") byDate.delete(date);
      else {
        const day = { localDate: date, status: entry.status as DayStatus, fullMet: entry.fullMet ?? false };
        byDate.set(date, entry.offApp ? { ...day, offApp: true } : day);
      }
    }
  }
  return [...byDate.values()].sort((a, b) => (a.localDate < b.localDate ? -1 : 1));
}

type RenderedSlot = Readonly<{ slot: PlannedSlot; text: Readonly<Record<Language, string>> }>;

type HomeModel = Readonly<{
  at: Date;
  snapshot: HabitSnapshot;
  message: Readonly<Record<Language, string>>;
  /** The card the app renders at `at` (lib/engagement/home-load.ts buildHomeCard), per locale. */
  card: Readonly<Record<Language, HomeCard>>;
}>;

type SessionModel = Readonly<{
  input: SessionHabitInput;
  /** The session end the app builds (lib/engagement/session-end.ts), per locale. */
  model: Readonly<Record<Language, SessionEndModel>>;
  zayt: string | null;
  /** D-55: the one offer, or null. */
  prompt: string | null;
  commitment: boolean;
  /** Today still has no wird after the session, as after a morning make-up. */
  todayOpenAfter: boolean;
}>;

type Stake = "streak" | "grace" | "none";
type StakeView = Readonly<{ target: "today" | "yesterday" | null; stake: Stake }>;

/**
 * The 2.4 and 2.5 stake, afterDeadline and loss window, restated from the spec without
 * lib/engagement, so a wrong derivation there cannot pass by being its own oracle.
 */
type SpecStake = Readonly<{
  target: "today" | "yesterday" | null;
  stake: Stake;
  afterDeadline: "grace" | "hold" | "restart" | "none" | null;
  lossWords: boolean;
}>;

/** The spec's facts for today (2.3 to 2.5.1), read from lib/engagement. */
type Oracle = Readonly<{
  /** Wird days before today. */
  lifetime: number;
  firstWeek: boolean;
  child: boolean;
  R: Date;
  Rday: Date;
  E: Date;
  /** The next morning's W, which ends the quiet night that starts at R. */
  W: Date;
  /** The evening slot, or null when 2.3 drops it within 3 hours after the morning cue. */
  V: Date | null;
  times: EngagementTimes;
  /** lib/engagement's facts and real deadline at an instant today, with the evening kind below. */
  factsAt: (at: Date) => EngagementFacts;
  deadlineAt: (at: Date) => RealDeadline;
  /** Yesterday's make-up cutoff (today's Dhuhr or 12:30) and today's (tomorrow's). */
  cutoffToday: Date;
  cutoffTomorrow: Date;
  eveningKind: EveningKind | null;
  /** The kind and graceStakeReal from the deployed inputs alone, before any fixture override. */
  derivedKind: EveningKind | null;
  graceStakeReal: boolean;
  derivedGraceStakeReal: boolean;
  eagerStart: Date;
  stakeAt: (at: Date) => StakeView;
  /** Eager urgency or face may show (2.5 consequences, 5.3). */
  escalationAllowed: (at: Date) => boolean;
  /** A line may name the streak ending or being lost (P-04). */
  lossAllowed: (at: Date) => boolean;
  /** The bedtime reminder may fire at this instant (2.5: streakStake, or stake streak on any kind). */
  bedtimeAllowed: (at: Date) => boolean;
  /** The independent restatement of the stake at an instant today (SpecStake). */
  specStakeAt: (at: Date) => SpecStake;
}>;

export type Case = Readonly<{
  fixture: Fixture;
  clock: DayClock;
  today: LocalDate;
  now: Date;
  endOfToday: Date;
  days: readonly HabitDay[];
  pause: HabitPause | null;
  prefs: ReminderPrefs;
  planner: PlannerInput;
  project: (date: LocalDate, at: Date) => HabitProjection;
  /** The deployed reminder times for a date (lib/notifications/day-times.ts). */
  times: (date: LocalDate) => ReminderDayTimes;
  plan: PlanResult;
  slots: readonly RenderedSlot[];
  /** Slots dated today. */
  todaySlots: readonly RenderedSlot[];
  widget: Readonly<Record<Language, WidgetTimeline>>;
  /** Entries active at some instant of [now, E). */
  widgetToday: Readonly<Record<Language, readonly WidgetEntry[]>>;
  widgetAt: (language: Language, at: Date) => WidgetEntry | null;
  home: (at: Date) => HomeModel;
  /** The Home card at `at` with the Zayt lines stored for today's slots (D-10). */
  homeCard: (at: Date, language: Language, todaySpeech?: Readonly<Record<string, string>>) => HomeCard;
  /** Now, every planned instant today, every widget change today and every Home open. */
  homeInstants: readonly Date[];
  session: SessionModel | null;
  oracle: Oracle;
}>;

/** R for a fixture: its sleep time, or the profile default. Fixtures state R directly, unclamped. */
export function fixtureSleepMinutes(fixture: Pick<Fixture, "sleepTime" | "profile">): number {
  return minutesOf(fixture.sleepTime ?? (fixture.profile === "child" ? "20:30" : "23:00"));
}

const surahNames = (surah: number, language: Language) => (language === "en" ? `Surah ${surah}` : `سورة ${surah}`);

export function renderSlot(slot: Pick<PlannedSlot, "type" | "templateId" | "vars">): Record<Language, string> {
  const text = {} as Record<Language, string>;
  for (const language of LANGUAGES) {
    const { title, body } = renderNotification(slot, language, surahNames);
    text[language] = `${title}: ${body}`;
  }
  return text;
}

function overviewOf(
  snapshot: HabitSnapshot,
  days: readonly HabitDay[],
  minimum: Fixture["minimum"],
  rules: HabitRules,
): HabitOverview {
  return {
    ...snapshot,
    settings: { ...parseHabitSettings(new Map()), minimum, rules },
    days,
    minimumProgressToday: 0,
  };
}

/**
 * The WP-03 habit inputs a fixture's future inputs describe: its rest weekdays and the earn-back
 * window it declined (the window open at `now`). Every fixture stands for someone who saved a plan
 * (LS-1 onward), so `hasPlan` is on. A case built with them shows what the snapshot, settle pass and
 * projection do with them.
 */
export type CaseHabitInputs = Readonly<{
  rest?: RestWeekdays | null;
  earnBackDeclined?: LocalDate | null;
  hasPlan?: boolean;
}>;

export function wp03HabitInputs(fixture: Fixture): CaseHabitInputs {
  const rest = fixture.future.restWeekdays === undefined ? null : restWeekdaysSchema.parse(fixture.future.restWeekdays);
  let earnBackDeclined: LocalDate | null = null;
  if (fixture.future.earnbackDeclined === true) {
    const plain = buildCase(fixture);
    const open = plain.project(fixture.today, plain.now).snapshot.headline;
    if (open.kind === "earn_back") earnBackDeclined = open.earnBack.windowStart;
  }
  return { rest, earnBackDeclined, hasPlan: true };
}

/**
 * `rules` is the D-02 rules date and run markers the case counts with. Without it the source rules
 * apply, so a fixture dated before HABIT_RULES_FROM characterizes the deployed counting. `habit`
 * adds the WP-03 inputs (wp03HabitInputs) to the planner, the projection and the widget.
 */
const prayerLookups = new Map<PlaceKey, ReturnType<typeof createPrayerTimesLookup>>();
function prayerLookupFor(placeKey: PlaceKey): ReturnType<typeof createPrayerTimesLookup> {
  let lookup = prayerLookups.get(placeKey);
  if (!lookup) {
    const location: PrayerLocation | null = PLACES[placeKey].location
      ? { ...PLACES[placeKey].location!, madhab: "shafi", source: "manual" }
      : null;
    lookup = createPrayerTimesLookup(location);
    prayerLookups.set(placeKey, lookup);
  }
  return lookup;
}

export function buildCaseOracle(
  fixture: Fixture,
  options: Readonly<{ rules?: HabitRules }> = {},
): Readonly<{ clock: DayClock; oracle: Oracle }> {
  const rules = options.rules ?? DEFAULT_HABIT_RULES;
  const place = PLACES[fixture.place];
  const clock = zonedClock(place.zone);
  const today = fixture.today;
  const prayers = prayerLookupFor(fixture.place);
  const days = buildDays(fixture);
  const pause = fixture.pause
    ? { start: addDays(today, fixture.pause.start), end: addDays(today, fixture.pause.end) }
    : null;
  const prefs: ReminderPrefs = {
    ...DEFAULT_REMINDER_PREFS,
    types: {
      ...DEFAULT_REMINDER_PREFS.types,
      ...(fixture.prefs.late_reminder !== undefined ? { late_reminder: fixture.prefs.late_reminder } : {}),
      ...(fixture.prefs.friday_kahf !== undefined ? { friday_kahf: fixture.prefs.friday_kahf } : {}),
    },
    anchor: fixture.prefs.anchorAt
      ? { kind: "clock", minutes: minutesOf(fixture.prefs.anchorAt) }
      : DEFAULT_REMINDER_PREFS.anchor,
    reviewAnchor: fixture.prefs.reviewAt ? { kind: "clock", minutes: minutesOf(fixture.prefs.reviewAt) } : null,
  };
  return { clock, oracle: buildOracle({ fixture, clock, today, days, pause, prayers, rules, prefs }) };
}

export function buildCase(
  fixture: Fixture,
  options: Readonly<{ rules?: HabitRules; habit?: CaseHabitInputs; study?: CaseStudy; welcomeBack?: boolean }> = {},
): Case {
  const rules = options.rules ?? DEFAULT_HABIT_RULES;
  const habitInputs = options.habit ?? {};
  const place = PLACES[fixture.place];
  const clock = zonedClock(place.zone);
  const today = fixture.today;
  const now = clock.at(today, minutesOf(fixture.now));
  const endOfToday = clock.at(addDays(today, 1), 0);
  const prayers = prayerLookupFor(fixture.place);
  const days = buildDays(fixture);
  const pause = fixture.pause
    ? { start: addDays(today, fixture.pause.start), end: addDays(today, fixture.pause.end) }
    : null;

  const prefs: ReminderPrefs = {
    ...DEFAULT_REMINDER_PREFS,
    types: {
      ...DEFAULT_REMINDER_PREFS.types,
      ...(fixture.prefs.late_reminder !== undefined ? { late_reminder: fixture.prefs.late_reminder } : {}),
      ...(fixture.prefs.friday_kahf !== undefined ? { friday_kahf: fixture.prefs.friday_kahf } : {}),
    },
    anchor: fixture.prefs.anchorAt
      ? { kind: "clock", minutes: minutesOf(fixture.prefs.anchorAt) }
      : DEFAULT_REMINDER_PREFS.anchor,
    reviewAnchor: fixture.prefs.reviewAt ? { kind: "clock", minutes: minutesOf(fixture.prefs.reviewAt) } : null,
  };

  // 2.5.1 month evening: a fixture that sets a month goal gives the planner and the widget the ring
  // Home reads, Gregorian unless it asks otherwise, so the three word the same evening.
  const fixtureSetup = fixture.setupDaysAgo !== undefined ? addDays(today, -fixture.setupDaysAgo) : null;
  const monthLookup: MonthGoalLookup | undefined =
    typeof fixture.future.monthGoal === "number"
      ? (settled, date, makeUpDate) =>
          monthGoalForSettings({
            days: settled,
            date,
            settings: {
              monthGoal: fixture.future.monthGoal as number,
              monthCalendar: fixture.future.monthCalendar === "hijri" ? "hijri" : "gregorian",
              hijriOffset: 0,
              restWeekdays: habitInputs.rest ?? null,
              pause,
              setupDate: fixtureSetup,
            },
            language: "en",
            hijri: () => null,
            makeUpDate,
          })
      : undefined;

  const caseUnit = fixture.plan.kind === "ayah" ? "ayah" : fixture.plan.kind === "pages" ? "page" : null;
  const study = options.study;
  const planner: PlannerInput = {
    now,
    ...(study
      ? {
          planUnit: caseUnit,
          todayStep: describeStep({
            study: { step: study.step },
            minimum: fixture.minimum,
            tally: { pageUnits: 0, countedMs: 0, memorizeStep: false },
            planUnit: caseUnit,
            newLines: study.newLinesLeft,
          }),
          forecastPlan: study.plan,
          hasMemorized: study.hasMemorized,
        }
      : {}),
    monthGoal: monthLookup,
    clock,
    prefs,
    prayers,
    isRamadan: () => false,
    isRamadanStart: () => false,
    habit: { days, pause, rules, ...habitInputs },
    minimum: fixture.minimum,
    sleepMinutes: fixtureSleepMinutes(fixture),
    // 2.9.3: another device active this week, so the stake families use only `cond` lines.
    multiDevice: fixture.future.multiDevice === true,
    // WP-09: the planner reads the profile, Show streak, the setup date and LS-E.
    profile: fixture.profile,
    showStreak: fixture.showStreak,
    setupDate: fixture.setupDaysAgo !== undefined ? addDays(today, -fixture.setupDaysAgo) : null,
    elsewhere: fixture.future.elsewhere ? today : null,
    // 2.5.1: the kinds of the evenings before today, oldest first, for the caps and the repeat rule.
    pastEvenings: new Map(
      ((fixture.future.eveningHistory ?? []) as (EveningKind | null)[]).flatMap((kind, index, list) =>
        kind ? [[addDays(today, index - list.length), kind] as const] : [],
      ),
    ),
    weekStart: 6,
    backoff: (fixture.backoff?.level ?? 0) as BackoffLevel,
    ignoredCount: fixture.backoff?.ignored,
    delivered: [],
    remindLater: null,
    facts: (date) =>
      date === today && fixture.plan.kind === "pages" && fixture.plan.pagesLeft > 0
        ? { pages: fixture.plan.pagesLeft, minutes: fixture.plan.minutesLeft }
        : {},
    reviewLeft: fixture.prefs.reviewAt ? () => fixture.plan.reviewLeft : undefined,
    random: () => 0,
  };

  const projector = createHabitProjector({ habit: { days, pause, rules, ...habitInputs }, clock, prayers }, today);
  const memo = new Map<string, HabitProjection>();
  const project = (date: LocalDate, at: Date) => {
    const key = `${date}|${at.getTime()}`;
    let projection = memo.get(key);
    if (!projection) {
      projection = projector(date, at);
      memo.set(key, projection);
    }
    return projection;
  };

  const plan = planNotifications(planner);
  const slots = plan.slots.map((slot) => ({ slot, text: renderSlot(slot) }));
  const todaySlots = slots.filter(({ slot }) => slot.localDate === today);

  const dayTimesInput: DayTimesInput = {
    clock,
    prayers,
    anchor: prefs.anchor,
    reviewAnchor: prefs.reviewAnchor,
    ramadanAnchor: null,
    isRamadan: () => false,
  };
  const widgetInput = (language: Language): WidgetBuildInput => ({
    now,
    // The planner's 2.3 clock, so the widget and the reminders read the same times.
    clockInput: engagementClockOf(planner),
    timeZone: place.zone,
    habit: { days, pause, rules, ...habitInputs },
    plan: {
      date: today,
      plan: fixture.plan.kind,
      reviewLeft: fixture.plan.kind === "none" ? false : fixture.plan.reviewLeft,
      pagesLeft: fixture.plan.kind === "pages" ? fixture.plan.pagesLeft : 0,
      minutesLeft: fixture.plan.kind === "pages" ? fixture.plan.minutesLeft : 0,
      moreDueAt: null,
    },
    language,
    appearance: { colorMode: "fixed", colors: WIDGET_PALETTES.beige },
    showZayt: true,
    showNumbers: true,
    minimum: fixture.minimum,
    showStreak: fixture.showStreak,
    profile: fixture.profile,
    setupDate: planner.setupDate,
    // The kind today's plan chose, as engagement_log stores it for the widget (2.5.1, P-17).
    storedEvening: plan.evenings.find((evening) => evening.localDate === today)?.kind ?? null,
    pastEvenings: planner.pastEvenings,
    kahf: prefs.types.friday_kahf,
    notificationTimes: plan.slots.map((slot) => slot.at.getTime()),
    monthGoal: monthLookup,
  });
  const widget = { en: buildWidgetTimeline(widgetInput("en")), ar: buildWidgetTimeline(widgetInput("ar")) };
  const widgetToday = {} as Record<Language, WidgetEntry[]>;
  for (const language of LANGUAGES) {
    const entries = widget[language].entries;
    widgetToday[language] = entries.filter((entry, index) => {
      const next = entries[index + 1]?.startsAt ?? widget[language].expiresAt;
      return entry.startsAt < endOfToday.getTime() && next > now.getTime();
    });
  }
  const widgetAt = (language: Language, at: Date) => {
    const selection = selectWidgetEntry(widget[language], at.getTime(), true);
    return selection.kind === "entry" ? selection.entry : null;
  };

  // The Home card as the app builds it: the same 2.3 clock, stored evening kind and settings.
  const homeSettings: HabitSettings = {
    ...parseHabitSettings(new Map()),
    hafiz: fixture.future.planMethod === "review_only" && fixture.future.memorizedJuz === 30,
    minimum: fixture.minimum,
    rules,
    pause,
    showStreak: fixture.showStreak,
    profile: fixture.profile,
    restWeekdays: habitInputs.rest ?? null,
    earnBackDeclined: habitInputs.earnBackDeclined ?? null,
    hasPlan: habitInputs.hasPlan ?? true,
    monthGoal: typeof fixture.future.monthGoal === "number" ? fixture.future.monthGoal : DEFAULT_MONTH_GOAL,
    monthCalendar: fixture.future.monthCalendar === "hijri" ? "hijri" : "gregorian",
  };
  const homeStep: StudyStep =
    study?.step ??
    (fixture.plan.kind === "none" ? { kind: "home", reason: "no_plan" } : { kind: "review", href: DAILY_SESSION_HREF });
  const homeClockInput = engagementClockOf(planner);
  const storedEveningByDate = new Map(plan.evenings.map((evening) => [evening.localDate, evening.kind]));
  const pastEveningsCache = new Map<LocalDate, (EveningKind | null)[]>();
  const pastEveningsFor = (date: LocalDate) => {
    let list = pastEveningsCache.get(date);
    if (!list) {
      list = Array.from({ length: 7 }, (_, index) => planner.pastEvenings?.get(addDays(date, index - 7)) ?? null);
      pastEveningsCache.set(date, list);
    }
    return list;
  };
  const homeCard = (at: Date, language: Language, todaySpeech: Readonly<Record<string, string>> = {}): HomeCard => {
    const date = clock.dateOf(at);
    const snapshot = project(date, at).snapshot;
    const settled = projector.settledDays(date, at);
    const context: HomeCardContext = {
      clockInput: homeClockInput,
      prefs,
      storedEvening: storedEveningByDate.get(date) ?? null,
      pastEvenings: pastEveningsFor(date),
      recentSpeech: [],
      todaySpeech,
      notesSeen: {},
      finishChoice: null,
      tally:
        snapshot.streak.doneToday && !snapshot.streak.makeUpPending
          ? null
          : { pageUnits: 0, countedMs: 0, memorizeStep: false },
      laterUsed: true,
      address: "m",
      listener: null,
    };
    return buildHomeCard({
      snapshot,
      days: settled,
      settings: homeSettings,
      context,
      now: at,
      language,
      step: homeStep,
      planUnit: caseUnit,
      wirdLeft: false,
      planLeft: typeof fixture.future.portionPages === "number" ? {unit:"pages",pages:fixture.future.portionPages} : null,
      newLinesLeft: study?.newLinesLeft ?? 0,
      hasMemorized: study?.hasMemorized ?? true,
      showZayt: true,
      welcomeBack: options.welcomeBack,
      laterAvailable: false,
      // Gregorian unless a fixture asks otherwise, so the ring does not follow the machine's Intl.
      hijri: () => null,
      setupDate: planner.setupDate ?? null,
    });
  };
  const homeMemo = new Map<number, HomeModel>();
  const home = (at: Date): HomeModel => {
    let model = homeMemo.get(at.getTime());
    if (!model) {
      const snapshot = project(clock.dateOf(at), at).snapshot;
      const card = { en: homeCard(at, "en"), ar: homeCard(at, "ar") };
      model = { at, snapshot, message: { en: card.en.model.message.text, ar: card.ar.model.message.text }, card };
      homeMemo.set(at.getTime(), model);
    }
    return model;
  };
  const homeInstants = [
    ...new Set([
      now.getTime(),
      ...todaySlots.map(({ slot }) => slot.at.getTime()),
      ...widgetToday.en.map((entry) => Math.max(entry.startsAt, now.getTime())),
      ...(fixture.homeOpens ?? []).map((open) => clock.at(today, minutesOf(open)).getTime()),
    ]),
  ]
    .filter((at) => at >= now.getTime() && at < endOfToday.getTime())
    .sort((a, b) => a - b)
    .map((at) => new Date(at));

  const oracle = buildOracle({ fixture, clock, today, days, pause, prayers, rules, prefs });
  const session = fixture.session
    ? buildSession(fixture, clock, today, days, pause, prayers, rules, fixture.setupDaysAgo !== undefined ? addDays(today, -fixture.setupDaysAgo) : null)
    : null;

  return {
    fixture,
    clock,
    today,
    now,
    endOfToday,
    days,
    pause,
    prefs,
    planner,
    project,
    times: (date) => buildDayTimes(dayTimesInput, date),
    plan,
    slots,
    todaySlots,
    widget,
    widgetToday,
    widgetAt,
    home,
    homeCard,
    homeInstants,
    session,
    oracle,
  };
}

function buildOracle(input: {
  fixture: Fixture;
  clock: DayClock;
  today: LocalDate;
  days: readonly HabitDay[];
  pause: HabitPause | null;
  prayers: ReturnType<typeof createPrayerTimesLookup>;
  rules: HabitRules;
  prefs: ReminderPrefs;
}): Oracle {
  const { fixture, clock, today, days, pause, prayers, rules, prefs } = input;
  const clockInput: EngagementClockInput = {
    clock,
    prayers,
    anchor: prefs.anchor,
    reviewAnchor: prefs.reviewAnchor,
    ramadanAnchor: null,
    isRamadan: () => false,
    sleepMinutes: fixtureSleepMinutes(fixture),
  };
  const times = engagementTimes(clockInput, today);
  const yesterdayTimes = engagementTimes(clockInput, addDays(today, -1));
  const setupDate = fixture.setupDaysAgo !== undefined ? addDays(today, -fixture.setupDaysAgo) : null;

  // Facts read every settled day, so they come from the full replay, not the summarized projector.
  // On `today`, replayHabit depends only on whether yesterday's make-up window is still open (`at < cutoffToday`).
  const cutoffTodayMs = times.cutoffToday.getTime();
  const memo = new Map<number, EngagementFacts>();
  const factsAt = (at: Date): EngagementFacts => {
    const key = at.getTime() < cutoffTodayMs ? 0 : 1;
    let facts = memo.get(key);
    if (!facts) {
      const replay = replayHabit({ habit: { days, pause, rules }, clock, prayers }, today, at);
      facts = deriveFacts({
        days: replay.days,
        snapshot: replay.snapshot,
        rules,
        setupDate,
        profile: fixture.profile,
        showStreak: fixture.showStreak,
        minimum: fixture.minimum,
        restDay: false,
      });
      memo.set(key, facts);
    }
    return facts;
  };

  // 2.5.1 at V, or at R_day − 2 h when V is dropped. The evening history feeds the caps and the skip.
  const V = times.eveningAt;
  const atV = factsAt(V ?? new Date(times.sleepDayAt.getTime() - 2 * HOUR));
  const history = (fixture.future.eveningHistory ?? []) as EveningHistory;
  for (const entry of history) {
    if (entry !== null && !EVENING_KINDS.includes(entry))
      throw new Error(`${fixture.id}: unknown evening kind ${entry}`);
  }
  const derivedGraceStakeReal = atV.graceStakeReal;
  const derivedKind = chooseEveningKind(atV, history);
  const override = hasKindInput(fixture);
  const graceStakeReal = (override ? fixture.expect.graceStakeReal : undefined) ?? derivedGraceStakeReal;
  const eveningKind =
    override && fixture.expect.eveningKind !== undefined
      ? fixture.expect.eveningKind
      : chooseEveningKind({ ...atV, graceStakeReal }, history);

  const deadlineAt = (at: Date): RealDeadline =>
    realDeadline({ facts: factsAt(at), times, yesterday: yesterdayTimes, evening: eveningKind, now: at });
  const stakeAt = (at: Date): StakeView => {
    const facts = factsAt(at);
    return { target: facts.target, stake: facts.stake };
  };

  const specStakeAt = specStakeOf({ fixture, clock, today, days, pause, prayers, rules, setupDate });

  return {
    lifetime: atV.wirdDayNumber - 1,
    firstWeek: atV.firstWeekEvening,
    child: fixture.profile === "child",
    R: times.sleepAt,
    Rday: times.sleepDayAt,
    E: times.endsAt,
    W: times.wakeAt,
    V,
    times,
    factsAt,
    deadlineAt,
    cutoffToday: times.cutoffToday,
    cutoffTomorrow: times.cutoffTomorrow,
    eveningKind,
    derivedKind,
    graceStakeReal,
    derivedGraceStakeReal,
    eagerStart: eagerStartOf(times, eveningKind),
    stakeAt,
    escalationAllowed: (at) => deadlineAt(at).escalation !== "steady",
    lossAllowed: (at) => deadlineAt(at).lossWords,
    bedtimeAllowed: (at) => deadlineAt(at).bedtime,
    specStakeAt,
  };
}

/**
 * SpecStake from the replayed snapshot (lib/habit, lib/notifications) and the spec's words alone:
 * - target (2.5): today while the headline is at_risk, yesterday while make_up_open.
 * - stake (D-33): none for a run under 2, a child, the streak hidden or LS-2 (lifetime 1 to 7
 *   within 21 days of setup); grace when grace would cover the miss, else streak. A make-up of a
 *   day a grace row already covers can only return that grace day, so its stake is grace.
 * - afterDeadline (2.4): grace when grace covers, else none under 2, hold from 7, else restart.
 * - lossWords (P-04): a streak stake, today in R_day − 1 h to R_day, yesterday from C − 90 min.
 */
function specStakeOf(input: {
  fixture: Fixture;
  clock: DayClock;
  today: LocalDate;
  days: readonly HabitDay[];
  pause: HabitPause | null;
  prayers: ReturnType<typeof createPrayerTimesLookup>;
  rules: HabitRules;
  setupDate: LocalDate | null;
}): (at: Date) => SpecStake {
  const { fixture, clock, today, days, pause, prayers, rules } = input;
  const yesterday = addDays(today, -1);
  const E = clock.at(addDays(today, 1), 0);
  const sleep = fixtureSleepMinutes(fixture);
  const R = sleep < 12 * 60 ? clock.at(addDays(today, 1), sleep) : clock.at(today, sleep);
  const Rday = Math.min(R.getTime(), E.getTime());
  const C = makeUpCutoff({ clock, prayers }, yesterday).getTime();
  const stored = input.setupDate ?? days[0]?.localDate ?? today;
  // 2.6: LS-1 and LS-10 go to LS-2 on the first wird day, so a start after the 21-day window opens it.
  const firstWird = days.find((day) => day.status === "done" || day.status === "made_up")?.localDate ?? null;
  const setup = firstWird !== null && diffDays(stored, firstWird) > 21 ? firstWird : stored;
  const replayByOpen = new Map<number, HabitProjection>();
  return (at) => {
    const ms = at.getTime();
    const openKey = ms < C ? 0 : 1;
    let replay = replayByOpen.get(openKey);
    if (!replay) {
      replay = replayHabit({ habit: { days, pause, rules }, clock, prayers }, today, at);
      replayByOpen.set(openKey, replay);
    }
    const { snapshot } = replay;
    const kind = snapshot.headline.kind;
    const target = kind === "make_up_open" ? "yesterday" : kind === "at_risk" ? "today" : null;
    if (target === null) return { target, stake: "none", afterDeadline: null, lossWords: false };
    const lifetime = replay.days.filter(
      (day) => day.localDate <= today && (day.status === "done" || day.status === "made_up"),
    ).length;
    const firstWeek = lifetime >= 1 && lifetime <= 7 && diffDays(setup, today) <= 21;
    const streak = snapshot.streak.length;
    const graceYesterday =
      target === "yesterday" && replay.days.find((day) => day.localDate === yesterday)?.status === "grace";
    const graceCovers = graceYesterday || snapshot.graceHeld >= 1;
    const excluded = streak < 2 || fixture.profile === "child" || !fixture.showStreak || firstWeek;
    const stake: Stake = excluded ? "none" : graceCovers ? "grace" : "streak";
    const afterDeadline = graceCovers ? "grace" : streak < 2 ? "none" : streak >= 7 ? "hold" : "restart";
    const window = target === "today" ? ms >= Rday - HOUR && ms < Rday : ms >= C - 90 * MINUTE && ms < C;
    return { target, stake, afterDeadline, lossWords: stake === "streak" && window };
  };
}

/** The session-end model for a session that meets the minimum at `session.at`, as recordWirdProgress would. */
function buildSession(
  fixture: Fixture,
  clock: DayClock,
  today: LocalDate,
  days: readonly HabitDay[],
  pause: HabitPause | null,
  prayers: ReturnType<typeof createPrayerTimesLookup>,
  rules: HabitRules,
  setupDate: LocalDate | null,
): SessionModel {
  const session = fixture.session!;
  const at = clock.at(today, minutesOf(session.at));
  const before = createHabitProjector({ habit: { days, pause, rules }, clock, prayers }, today)(today, at).snapshot;
  const madeUp = before.headline.kind === "make_up_open";
  const credited = madeUp ? addDays(today, -1) : today;
  const after = [
    ...days.filter((day) => day.localDate !== credited),
    { localDate: credited, status: madeUp ? "made_up" : "done", fullMet: fixture.future.fullDay === true } as HabitDay,
  ].sort((a, b) => (a.localDate < b.localDate ? -1 : 1));
  const snapshot = createHabitProjector({ habit: { days: after, pause, rules }, clock, prayers }, today)(
    today,
    at,
  ).snapshot;
  const event: SessionHabitInput["event"] = madeUp
    ? { kind: "made_up", madeUpDay: credited, length: snapshot.streak.length }
    : { kind: "minimum_met", length: snapshot.streak.length };
  const overview = overviewOf(snapshot, after, fixture.minimum, rules);
  const sessionSettings = {
    ...overview.settings,
    profile: fixture.profile,
    hafiz: fixture.future.planMethod === "review_only" && fixture.future.memorizedJuz === 30,
  };
  const input: SessionHabitInput = {
    event,
    overview: { ...overview, settings: sessionSettings },
    againCount: session.againCount,
    total: session.total,
    durationMs: session.minutes * MINUTE,
  };
  const model = Object.fromEntries(
    LANGUAGES.map((language) => [
      language,
      sessionEndModel(
        input,
        emptySessionContext({
          remaining: fixture.future.fullDay === true ? 0 : fixture.future.fullDay === false ? 1 : null,
          now: at,
          language,
          clock,
          setupDate,
          offers: {
            ...NO_OFFERS,
            anchor: DEFAULT_ANCHOR,
            permission: session.reminderOffer ? { number: 1, action: "request", anchor: DEFAULT_ANCHOR } : null,
            widget: session.widgetOffer,
          },
        }),
      ),
    ]),
  ) as Record<Language, SessionEndModel>;
  return {
    input,
    model,
    zayt: model.en.zayt?.animation ?? null,
    prompt: model.en.offer,
    commitment: showsCommitment(input),
    todayOpenAfter: snapshot.streak.todayStatus === null,
  };
}

/** Text a widget entry puts on screen or reads aloud. */
export function widgetTexts(entry: WidgetEntry): string[] {
  return [entry.line, entry.note, entry.contentDescription].filter((text): text is string => text !== null);
}

/**
 * The widget's deadline faces follow the cutoff independently of Home and notification tone.
 * Any unclassified pose still fails the catalog check.
 */
export function poseFamily(
  pose: WidgetPose | null,
): "calm" | "warm" | "eager" | "rest" | "celebrate" | "deadline" | "distress" | null {
  switch (pose) {
    case null:
      return null;
    case "playful":
    case "bashful":
    case "balance":
    case "hopeful":
    case "curious":
    case "sleepy":
    case "rest":
    case "wave":
      return "calm";
    case "warm":
    case "warm_halo":
    case "glow":
    case "glow_halo":
    case "open":
    case "open_halo":
      return "warm";
    case "eager":
    case "bounce_up":
    case "lean_in":
    case "antsy":
    case "ready":
      return "eager";
    case "droopy":
    case "peeking":
    case "uneasy":
    case "hourglass":
    case "braced":
    case "jolted":
    case "dashing":
    case "frazzled":
    case "wistful":
    case "startled":
    case "flustered":
    case "worried":
    case "anxious":
    case "panicked":
      return "deadline";
    case "sit":
    case "sit_halo":
      return "rest";
    case "proud":
    case "beaming":
    case "cherish":
    case "shimmer":
    case "shimmer_halo":
    case "milestone":
      return "celebrate";
    default:
      return "distress";
  }
}

/** "HH:MM" local for a message. */
export function hhmmOf(clock: DayClock, at: Date): string {
  const minutes = clock.minutesOf(at);
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}
