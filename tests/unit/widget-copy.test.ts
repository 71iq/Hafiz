import { addDays, type LocalDate } from "@/lib/habit/dates";
import type { EarnBack } from "@/lib/habit/earn-back";
import type { HabitHeadline, HabitSnapshot } from "@/lib/habit/snapshot";
import { lifetimeWirdDays, toDayMap } from "@/lib/habit/streak";
import { strings } from "@/lib/i18n/strings";
import { renderCopy, type CopyValues } from "@/lib/engagement/copy";
import { formatMinutes, formatNumber, formatPages } from "@/lib/i18n/count";
import type { DayClock } from "@/lib/notifications/clock";
import type { HabitProjection } from "@/lib/notifications/habit-projection";
import {
  describeWidgetEntry,
  formatWidgetDate,
  joinSentences,
  widgetArt,
  widgetUrgencyAt,
  widgetVariant,
  widgetWeek,
  type WidgetPlanFacts,
} from "@/lib/widget/copy";
import { WIDGET_STATES, type WidgetEntryContent, type WidgetState } from "@/lib/widget/types";

const OFFSET_MS = 3 * 60 * 60_000;
const CLOCK: DayClock = {
  at: (date, minutes) => new Date(Date.parse(`${date}T00:00:00Z`) + minutes * 60_000 - OFFSET_MS),
  dateOf: (at) => new Date(at.getTime() + OFFSET_MS).toISOString().slice(0, 10),
  minutesOf: (at) => {
    const local = new Date(at.getTime() + OFFSET_MS);
    return local.getUTCHours() * 60 + local.getUTCMinutes();
  },
  weekdayOf: (date) => new Date(`${date}T00:00:00Z`).getUTCDay(),
};
const D: LocalDate = "2026-11-23";
const EVENING_STARTS = (date: LocalDate) => CLOCK.at(date, 21 * 60);
const MORNING = CLOCK.at(D, 9 * 60);
const EVENING = CLOCK.at(D, 21 * 60);

type Values = Readonly<{
  length: number;
  longest: number;
  graceHeld: number;
  graceUsed: boolean;
  brokenLength: number;
  daysDone: number;
  cutoffMinutes: number;
  until: LocalDate;
  pagesLeft: number;
  minutesLeft: number;
}>;

/** The longest realistic values: a streak of 9999 days, the whole mushaf left, a late cutoff, December. */
const EXTREME: Values = {
  length: 9999,
  longest: 9999,
  graceHeld: 2,
  graceUsed: true,
  brokenLength: 9999,
  daysDone: 2,
  cutoffMinutes: 12 * 60 + 59,
  until: "2026-12-28",
  pagesLeft: 604,
  minutesLeft: 3020,
};

/** Values that cannot appear by accident, for the Show numbers check. */
const DISTINCT: Values = {
  length: 4321,
  longest: 8765,
  graceHeld: 2,
  graceUsed: true,
  brokenLength: 5432,
  daysDone: 2,
  cutoffMinutes: 12 * 60 + 30,
  until: "2026-11-25",
  pagesLeft: 37,
  minutesLeft: 185,
};

function earnBack(values: Values): EarnBack {
  return {
    brokenLength: values.brokenLength,
    lastDay: "2026-11-20",
    windowStart: "2026-11-22",
    windowEnd: "2026-11-24",
    daysDone: values.daysDone,
    fullDone: 0,
    succeeded: false,
    restoreDays: [],
  };
}

/** A projection whose snapshot leads to `state` at `at`, with `values` in every field the copy reads. */
/** The fixture projections hold every day they mean, so lifetime counts from them here. */
const lifetimeOf = (projection: HabitProjection) => (date: LocalDate) => lifetimeWirdDays(toDayMap(projection.days), date);

function projectionFor(
  state: WidgetState,
  values: Values,
): { projection: HabitProjection; at: Date; reviewLeft: boolean } {
  const milestoneLength = values.length >= 400 ? Math.floor(values.length / 100) * 100 : 7;
  const headlines: Record<WidgetState, HabitHeadline> = {
    begin: { kind: "empty" },
    fresh_start: { kind: "fresh_start", longest: values.longest },
    open_day: { kind: "at_risk", length: values.length },
    open_evening: { kind: "at_risk", length: values.length },
    make_up: { kind: "make_up_open", length: values.length, cutoff: CLOCK.at(D, values.cutoffMinutes) },
    earn_back_open: { kind: "earn_back", earnBack: earnBack(values) },
    earn_back_done: { kind: "earn_back", earnBack: earnBack(values) },
    done: { kind: "done_today", length: values.length === 7 ? 8 : values.length },
    safe: { kind: "done_today", length: values.length === 7 ? 8 : values.length },
    milestone: { kind: "done_today", length: milestoneLength },
    kept: { kind: "excused_today", length: values.length },
    paused: { kind: "paused", length: values.length, until: values.until },
  };
  const headline = headlines[state];
  // While earning back, the new run counts the days recited since the break; today is one of them once done.
  const length = "length" in headline ? headline.length : state === "earn_back_done" ? values.daysDone : 0;
  const snapshot: HabitSnapshot = {
    today: D,
    restToday: false,
    streak: {
      length,
      startDay: length > 0 ? "2000-01-01" : null,
      lastCoveredDay: length > 0 ? D : null,
      todayStatus: state === "earn_back_done" || headline.kind === "done_today" ? "done" : null,
      doneToday: state === "earn_back_done" || headline.kind === "done_today",
      atRisk: headline.kind === "at_risk",
      makeUpPending: headline.kind === "make_up_open",
    },
    headline,
    longest: values.longest,
    graceHeld: values.graceHeld,
    recentGraceDay: values.graceUsed ? "2026-11-22" : null,
    goal: null,
    nextMilestone: 10_000,
    tier: 6,
  };
  return {
    projection: { snapshot, days: [] },
    at: state === "open_evening" ? EVENING : MORNING,
    reviewLeft: state === "safe",
  };
}

function describe1(
  state: WidgetState,
  values: Values,
  language: "en" | "ar",
  showNumbers: boolean,
  reviewLeft?: boolean,
  atMinutes?: number,
  finishedAtMinutes?: number,
): WidgetEntryContent {
  const { projection, at: stateAt, reviewLeft: stateReviewLeft } = projectionFor(state, values);
  const at = atMinutes === undefined ? stateAt : CLOCK.at(D, atMinutes);
  const plan: WidgetPlanFacts = {
    date: D,
    plan: "pages",
    reviewLeft: reviewLeft ?? stateReviewLeft,
    pagesLeft: values.pagesLeft,
    minutesLeft: values.minutesLeft,
    moreDueAt: null,
  };
  const entry = describeWidgetEntry(projection, at, {
    clock: CLOCK,
    eveningStartsAt: EVENING_STARTS,
    plan,
    language,
    showZayt: true,
    showNumbers,
    todayFinishedAt: finishedAtMinutes === undefined ? null : CLOCK.at(D, finishedAtMinutes),
    lifetimeThrough: lifetimeOf(projection),
  });
  expect(entry.state).toBe(state);
  return entry;
}

/** Every line of an 8.7 family at the fixture's values: the plain line, the Zayt lines and the no-variable fallback. */
function familyTexts(language: "en" | "ar", family: string, extra: CopyValues = {}): string[] {
  const values: CopyValues = {
    step: { unit: "pages", pages: 1 },
    makeUpStep: { unit: "pages", pages: 2 },
    ...extra,
  };
  const keys = Object.keys(strings.en).filter(
    (key) => key === `w.${family}` || key.startsWith(`w.${family}.`) || key.startsWith(`w.${family}2`),
  );
  const extraFallbacks: Record<string, string[]> = { steady: ["w.shortSitting"], antsy: ["w.eager"], makeup: ["w.makeup.plain"] };
  return [...keys, ...(extraFallbacks[family] ?? [])]
    .map((key) => renderCopy(key, values, { language }))
    .filter((text): text is string => text !== null);
}

const texts = (entry: WidgetEntryContent) =>
  [entry.count, entry.line, entry.note, entry.contentDescription].filter((value): value is string => value !== null);

/** Every state, both languages, Show numbers on and off, and for milestones both review-left cases. */
function* everyEntry(values: Values) {
  for (const language of ["en", "ar"] as const) {
    for (const showNumbers of [true, false]) {
      for (const state of WIDGET_STATES) {
        const reviewCases = state === "milestone" ? [false, true] : [undefined];
        for (const reviewLeft of reviewCases) {
          yield { language, showNumbers, state, entry: describe1(state, values, language, showNumbers, reviewLeft) };
        }
      }
    }
  }
}

describe("widget copy rules (spec 4.3)", () => {
  it("keeps lines to 30 and notes to 40 characters with realistic extremes", () => {
    for (const cutoffMinutes of [0, 11 * 60 + 11, 12 * 60 + 59, 23 * 60 + 59]) {
      for (const until of ["2026-01-01", "2026-09-28", "2026-12-28"]) {
        for (const { language, state, entry } of everyEntry({ ...EXTREME, cutoffMinutes, until })) {
          const where = `${language} ${state}`;
          expect({ where, line: (entry.line ?? "").length <= 30 }).toEqual({ where, line: true });
          expect({ where, note: (entry.note ?? "").length <= 40 }).toEqual({ where, note: true });
          expect(entry.count === null || entry.count.length <= 12).toBe(true);
          expect(entry.contentDescription.length).toBeLessThanOrEqual(400);
        }
      }
    }
  });

  it("never names an excuse, leaves no placeholder and uses each language's digits", () => {
    for (const values of [EXTREME, DISTINCT]) {
      for (const { language, state, entry } of everyEntry(values)) {
        for (const text of texts(entry)) {
          const where = `${language} ${state}: ${text}`;
          expect({ where, excuse: /excus|عذر|معذور|illness|travel|menstruation|مرض|سفر|حيض/i.test(text) }).toEqual({
            where,
            excuse: false,
          });
          expect({ where, placeholder: text.includes("{{") }).toEqual({ where, placeholder: false });
          const wrongDigits = language === "ar" ? /[0-9]/ : /[٠-٩]/;
          expect({ where, wrongDigits: wrongDigits.test(text) }).toEqual({ where, wrongDigits: false });
        }
      }
    }
  });

  it("keeps every figure out of the text and label when Show numbers is off", () => {
    for (const { language, showNumbers, state, entry } of everyEntry(DISTINCT)) {
      if (showNumbers) continue;
      const s = strings[language];
      const where = `${language} ${state}: ${texts(entry).join(" | ")}`;
      expect({ where, count: entry.count }).toEqual({ where, count: null });
      expect({ where, line: entry.line !== null }).toEqual({ where, line: true });
      for (const text of texts(entry)) {
        expect({ where, length: text.includes(formatNumber(DISTINCT.length, language)) }).toEqual({
          where,
          length: false,
        });
        expect({ where, longest: text.includes(formatNumber(DISTINCT.longest, language)) }).toEqual({
          where,
          longest: false,
        });
        expect({ where, broken: text.includes(formatNumber(DISTINCT.brokenLength, language)) }).toEqual({
          where,
          broken: false,
        });
        expect({ where, pages: text.includes(formatPages(DISTINCT.pagesLeft, language)) }).toEqual({
          where,
          pages: false,
        });
        expect({ where, minutes: text.includes(formatMinutes(DISTINCT.minutesLeft, language)) }).toEqual({
          where,
          minutes: false,
        });
      }
      // The earn-back line names the way back, which carries no figure of the user's (8.2.9).
      if (state === "earn_back_open") expect(entry.line).toBe(s["path.today1.short"]);
      if (state === "earn_back_done") expect(familyTexts(language, "earnbackDone")).toContain(entry.line);
    }
  });

  it("chooses the scene, Zayt, flame and tap of each state (spec 4.2, 4.6)", () => {
    const expected: Record<WidgetState, [string, readonly string[], string, string]> = {
      begin: ["dawn", ["wave"], "out", "wird"],
      fresh_start: ["dawn", ["lonely"], "out", "wird"],
      open_day: ["morning", ["rest", "wave"], "unlit", "wird"],
      open_evening: ["dusk", ["worried", "fretful"], "unlit", "wird"],
      make_up: ["dawn_rose", ["worried", "fretful"], "unlit", "wird"],
      earn_back_open: ["morning", ["rest", "wave"], "out", "wird"],
      earn_back_done: ["sunrise", ["open"], "lit", "wird"],
      done: ["radiant", ["shimmer"], "lit", "wird"],
      safe: ["radiant", ["warm"], "lit", "wird"],
      milestone: ["milestone", ["milestone"], "lit", "wird"],
      kept: ["calm", ["sit"], "lit", "home"],
      paused: ["calm", ["sit"], "unlit", "home"],
    };
    for (const state of WIDGET_STATES) {
      const entry = describe1(state, DISTINCT, "en", true);
      const [scene, poses, flame, tap] = expected[state];
      expect([state, entry.scene, poses.includes(entry.pose!), entry.flame, entry.tap]).toEqual([
        state,
        scene,
        true,
        flame,
        tap,
      ]);
    }
    expect(describe1("milestone", DISTINCT, "en", true, true).tap).toBe("wird");
  });

  it("escalates an open day's sky, Zayt and line as midnight nears, and turns a done night gold", () => {
    const at = (minutes: number) =>
      describe1(minutes >= 21 * 60 ? "open_evening" : "open_day", DISTINCT, "en", true, undefined, minutes);
    // DISTINCT holds 2 grace days, so the last two hours are about keeping the grace day (8.7).
    const rows = [
      [9 * 60, "calm", "morning", ["rest", "wave"], "calm"],
      [12 * 60 + 30, "steady", "day", ["eager", "wave"], "steady"],
      [16 * 60 + 30, "nudge", "golden", ["impatient", "warm"], "steady"],
      [21 * 60, "urgent", "dusk", ["worried", "fretful"], "steady"],
      [22 * 60 + 30, "critical", "night", ["anxious_halo", "nervous_halo"], "graceStake"],
      [23 * 60 + 30, "last", "midnight", ["panicked_halo", "frantic_halo"], "graceStake"],
    ] as const;
    for (const [minutes, urgency, scene, poses, family] of rows) {
      const entry = at(minutes);
      expect([minutes, entry.urgency, entry.scene, (poses as readonly string[]).includes(entry.pose!)]).toEqual([
        minutes,
        urgency,
        scene,
        true,
      ]);
      expect([minutes, familyTexts("en", family).includes(entry.line!)]).toEqual([minutes, true]);
    }
    // With no grace day held, the last hours name tonight's step: eager, then antsy at the last hour.
    const noGrace = (minutes: number) =>
      describe1("open_evening", { ...DISTINCT, graceHeld: 0 }, "en", true, undefined, minutes).line!;
    expect(familyTexts("en", "eager")).toContain(noGrace(22 * 60 + 30));
    expect(familyTexts("en", "antsy")).toContain(noGrace(23 * 60 + 30));
    const doneLate = describe1("done", DISTINCT, "en", true, undefined, 22 * 60 + 30, 21 * 60);
    expect([doneLate.urgency, doneLate.scene, doneLate.pose]).toEqual(["none", "radiant_night", "relieved_halo"]);
    const beginLate = describe1("begin", DISTINCT, "en", true, undefined, 21 * 60 + 30);
    expect([beginLate.scene, beginLate.pose]).toEqual(["night", "glow_halo"]);
  });

  it("keeps the last hours to today's step with calm evenings chosen (D-53)", () => {
    const { projection } = projectionFor("open_evening", DISTINCT);
    for (const minutes of [22 * 60 + 30, 23 * 60 + 30]) {
      const entry = describeWidgetEntry(projection, CLOCK.at(D, minutes), {
        clock: CLOCK,
        eveningStartsAt: EVENING_STARTS,
        plan: { date: D, plan: "pages", reviewLeft: false, pagesLeft: DISTINCT.pagesLeft, minutesLeft: DISTINCT.minutesLeft, moreDueAt: null },
        language: "en",
        showZayt: true,
        showNumbers: true,
        todayFinishedAt: null,
        calmEvenings: true,
        lifetimeThrough: lifetimeOf(projection),
      });
      expect([minutes, familyTexts("en", "steady").includes(entry.line!)]).toEqual([minutes, true]);
    }
  });

  it("counts the make-up window down to its cutoff on a reddening dawn, with a last chance from four hours before", () => {
    const at = (minutes: number) => describe1("make_up", DISTINCT, "en", true, undefined, minutes);
    expect([at(8 * 60).urgency, at(8 * 60).scene, at(8 * 60).line]).toEqual([
      "nudge",
      "dawn",
      "Yesterday counts till 12:30\u00A0PM",
    ]);
    expect([at(10 * 60).urgency, at(10 * 60).scene]).toEqual(["urgent", "dawn_rose"]);
    expect(familyTexts("en", "makeup", { time: "12:30\u00A0PM" })).toContain(at(10 * 60).line);
    expect(at(12 * 60).line).toBe("Make up till 12:30\u00A0PM");
    expect(["worried", "fretful"]).toContain(at(10 * 60).pose);
    // The dawn turns red in the last two hours before the cutoff.
    expect([at(11 * 60).urgency, at(11 * 60).scene, at(12 * 60).urgency, at(12 * 60).scene]).toEqual([
      "critical",
      "dawn_red",
      "last",
      "dawn_red",
    ]);
    expect(["anxious", "nervous"]).toContain(at(11 * 60).pose);
    expect(["panicked", "frantic"]).toContain(at(12 * 60).pose);
  });

  it("shows the relieved face only after a late finish, by night", () => {
    const evening = (finishedAt?: number) =>
      describe1("done", DISTINCT, "en", true, undefined, 23 * 60, finishedAt).pose;
    // Under four hours left at the finish is late; 20:00 is exactly four hours before midnight.
    expect([evening(7 * 60), evening(19 * 60 + 59), evening(20 * 60), evening(22 * 60 + 50)]).toEqual([
      "shimmer_halo",
      "shimmer_halo",
      "relieved_halo",
      "relieved_halo",
    ]);
    // An unknown finish, or a time from another day, is not late.
    expect(evening()).toBe("shimmer_halo");
    expect(evening(-60)).toBe("shimmer_halo");
    // By day the done scene stays radiant; a milestone keeps its own still.
    expect(describe1("done", DISTINCT, "en", true, undefined, 15 * 60, 9 * 60).pose).toBe("shimmer");
    expect(describe1("milestone", DISTINCT, "en", true, undefined, 23 * 60, 22 * 60).pose).toBe("milestone");
  });

  it("never shows the face of the level before on the same day", () => {
    const levels = ["calm", "steady", "nudge", "urgent", "critical", "last"] as const;
    for (let offset = 0; offset < 60; offset += 1) {
      const date = addDays(D, offset);
      for (const state of ["open_day", "make_up"] as const) {
        const poses = levels.map((level) => widgetArt(state, level, false, date)[1]);
        for (let index = 1; index < poses.length; index += 1) {
          expect([date, state, index, poses[index] === poses[index - 1]]).toEqual([date, state, index, false]);
        }
      }
    }
  });

  it("names no figure in an urgent line when Show numbers is off", () => {
    for (const graceHeld of [0, 2]) {
      const entry = describe1("open_evening", { ...DISTINCT, graceHeld }, "en", false, undefined, 23 * 60 + 30);
      expect(entry.line).not.toMatch(/\d/);
      expect(entry.line!.length).toBeGreaterThan(0);
    }
  });

  it("never names a loss, a countdown or a last chance on any state and hour (P-04, P-06, 8.12)", () => {
    for (let minutes = 0; minutes < 24 * 60; minutes += 30) {
      for (const graceHeld of [0, 2]) {
        for (const language of ["en", "ar"] as const) {
          for (const state of ["open_day", "open_evening", "make_up"] as const) {
            if (state === "open_evening" && minutes < 21 * 60) continue;
            if (state === "open_day" && minutes >= 21 * 60) continue;
            if (state === "make_up" && minutes >= 12 * 60 + 30) continue;
            const entry = describe1(state, { ...DISTINCT, graceHeld }, language, true, undefined, minutes);
            for (const text of texts(entry)) {
              expect({ text, loss: /lose|at stake|last chance|last hour|hours? left|needs you|don't break|save your|تخسر|على المحك|الفرصة الأخيرة|الساعة الأخيرة|لا تقطع|أنقذ|تحتاجك/i.test(text) }).toEqual({
                text,
                loss: false,
              });
            }
          }
        }
      }
    }
  });

  it("shows a zero streak as 0 with an unlit flame, in each language's digits", () => {
    for (const state of ["begin", "fresh_start"] as const) {
      const english = describe1(state, DISTINCT, "en", true);
      const arabic = describe1(state, DISTINCT, "ar", true);
      expect([state, english.count, arabic.count, english.flame, english.tier]).toEqual([state, "0", "٠", "out", 0]);
      expect(english.line).not.toBeNull();
    }
    expect(familyTexts("en", "begin")).toContain(describe1("begin", DISTINCT, "en", true).line);
  });

  it("gives a done day and a milestone their 8.7 lines, with plain forms when numbers are hidden", () => {
    expect(familyTexts("en", "done")).toContain(describe1("done", DISTINCT, "en", true).line);
    expect(familyTexts("en", "milestone", { days: "4,300\u00A0days" })).toContain(describe1("milestone", DISTINCT, "en", true).line);
    expect(describe1("milestone", DISTINCT, "en", false).line).toBe(strings.en["w.milestone.plain"]);
    expect(familyTexts("en", "done")).toContain(describe1("done", DISTINCT, "en", false).line);
  });

  it("gives the lit flame the streak's stage and leaves Zayt out when Show Zayt is off", () => {
    expect(describe1("done", { ...DISTINCT, length: 6 }, "en", true).tier).toBe(0);
    expect(describe1("done", { ...DISTINCT, length: 31 }, "en", true).tier).toBe(3);
    expect(describe1("done", { ...DISTINCT, length: 401 }, "en", true).tier).toBe(6);
    const { projection, at } = projectionFor("done", DISTINCT);
    const plain = describeWidgetEntry(projection, at, {
      clock: CLOCK,
      eveningStartsAt: EVENING_STARTS,
      plan: { date: D, plan: "none", reviewLeft: false, pagesLeft: 0, minutesLeft: 0, moreDueAt: null },
      language: "en",
      showZayt: false,
      showNumbers: true,
      todayFinishedAt: null,
      lifetimeThrough: lifetimeOf(projection),
    });
    expect([plain.pose, plain.scene]).toEqual([null, "radiant"]);
    // Show Zayt off uses the plain pool.
    expect(plain.line).toBe(strings.en["w.done"]);
  });
});

describe("the widget's urgency levels (spec 4.6)", () => {
  const deadline = CLOCK.at("2026-11-24", 0);
  const level = (hoursLeft: number) => widgetUrgencyAt(new Date(deadline.getTime() - hoursLeft * 3_600_000), deadline);

  it("steps up at 12, 8, 4, 2 and 1 hours left", () => {
    expect([13, 12, 9, 8, 5, 4, 3, 2, 1.5, 1, 0.25].map(level)).toEqual([
      "calm",
      "steady",
      "steady",
      "nudge",
      "nudge",
      "urgent",
      "urgent",
      "critical",
      "critical",
      "last",
      "last",
    ]);
  });

  it("picks the same variant for a date and level every time, and spreads variants over days", () => {
    expect(widgetVariant(D, "calm", 2)).toBe(widgetVariant(D, "calm", 2));
    const picks = new Set(Array.from({ length: 14 }, (_, day) => widgetVariant(addDays(D, day), "calm", 2)));
    expect(picks).toEqual(new Set([0, 1]));
    // Two levels with two options each do not flip together from day to day.
    const together = Array.from({ length: 60 }, (_, day) => addDays(D, day)).filter(
      (date) => widgetVariant(date, "open:urgent", 2) === widgetVariant(date, "open:critical", 2),
    ).length;
    expect(together).toBeGreaterThan(15);
    expect(together).toBeLessThan(45);
  });
});

describe("review findings: today's recitation, restored days and the spoken line", () => {
  it("lights the flame and today's mark when today was recited while yesterday awaits a make-up", () => {
    const { projection, at } = projectionFor("make_up", DISTINCT);
    const recited: HabitProjection = {
      snapshot: {
        ...projection.snapshot,
        streak: { ...projection.snapshot.streak, doneToday: true, todayStatus: "done" },
      },
      days: [{ localDate: D, status: "done", fullMet: false }],
    };
    const entry = describeWidgetEntry(recited, at, {
      clock: CLOCK,
      eveningStartsAt: EVENING_STARTS,
      plan: { date: D, plan: "none", reviewLeft: false, pagesLeft: 0, minutesLeft: 0, moreDueAt: null },
      language: "en",
      showZayt: true,
      showNumbers: true,
      todayFinishedAt: null,
      lifetimeThrough: lifetimeOf(recited),
    });
    expect([entry.state, entry.flame, entry.week[6].mark]).toEqual(["make_up", "lit", "lit"]);
  });

  it("speaks the line the screen shows in every state, once, in both languages", () => {
    for (const { language, state, entry } of everyEntry(DISTINCT)) {
      if (entry.line === null) continue;
      const where = `${language} ${state}`;
      expect({ where, spoken: entry.contentDescription.includes(entry.line) }).toEqual({ where, spoken: true });
      expect({ where, once: entry.contentDescription.split(entry.line).length - 1 }).toEqual({ where, once: 1 });
    }
  });

  it("speaks the line the screen shows in the last hour, in both languages", () => {
    for (const language of ["en", "ar"] as const) {
      const entry = describe1("open_evening", DISTINCT, language, true, undefined, 23 * 60 + 20);
      expect(entry.urgency).toBe("last");
      expect(entry.contentDescription).toContain(entry.line!);
      expect(entry.contentDescription).not.toContain(strings[language].notifTitleLate);
    }
  });
});

describe("the 4 by 2 widget's week row (spec 4.7)", () => {
  const day = (localDate: LocalDate, status: "done" | "made_up" | "earned_back" | "excused" | "paused" | "grace") => ({
    localDate,
    status,
    fullMet: false,
  });

  it("marks recited days lit, grace, excuses and pauses kept, and nothing as an empty ring", () => {
    const week = widgetWeek(
      [
        day("2026-11-17", "done"),
        day("2026-11-18", "grace"),
        day("2026-11-20", "made_up"),
        day("2026-11-21", "excused"),
      ],
      D,
      false,
      "en",
    );
    expect(week.map((entry) => entry.mark)).toEqual(["lit", "kept", "empty", "lit", "kept", "empty", "open"]);
    expect(week.map((entry) => entry.label).join("")).toBe("TWTFSSM");
  });

  it("shows a day restored by earn-back as kept, not recited", () => {
    expect(widgetWeek([day("2026-11-21", "earned_back")], D, false, "en")[4].mark).toBe("kept");
  });

  it("lights today once it counts, keeps an excused today, and writes Arabic weekday letters", () => {
    expect(widgetWeek([], D, true, "en")[6].mark).toBe("lit");
    expect(widgetWeek([day(D, "excused")], D, true, "en")[6].mark).toBe("kept");
    expect(
      widgetWeek([], D, false, "ar")
        .map((entry) => entry.label)
        .join(""),
    ).toBe("ثرخجسحن");
  });
});

describe("widget copy helpers", () => {
  it("formats the pause date in the interface language, on the stored local date", () => {
    expect(formatWidgetDate("2026-11-25", "en")).toBe("Nov 25");
    expect(formatWidgetDate("2026-11-25", "ar")).toMatch(/^٢٥ /);
    expect(formatWidgetDate("2026-01-01", "en")).toBe("Jan 1");
  });

  it("joins sentences with one period each", () => {
    expect(joinSentences(["Hafiz", " Streak: 12 days ", "Done.", null, "", "Note"])).toBe(
      "Hafiz. Streak: 12 days. Done. Note.",
    );
    expect(joinSentences([])).toBe("");
    expect(joinSentences(["Hafiz", "Wird time?", "Last hour!", "وقت الوِرد؟"])).toBe(
      "Hafiz. Wird time? Last hour! وقت الوِرد؟",
    );
  });
});
