import * as fc from "fast-check";
import { localStartOfTomorrow } from "@/lib/date";
import { buildLocalReviewCounts, calculateLongestStreak } from "@/lib/fsrs/queries";
import { formatStepPreview, formatStepText, parseStepText, validateStepText } from "@/lib/fsrs/review-step-text";
import { calculateReviewTransition, reviewDueCutoff } from "@/lib/fsrs/review-transition";
import { gradeCard, Rating, State, type Grade } from "@/lib/fsrs/scheduler";
import {
  clampDailyReviewLimit,
  clampMaximumInterval,
  clampNewCardsLimit,
  clampRequestRetention,
  isSchedulerDraftChanged,
  schedulerDraftFromSettings,
  schedulerFieldsFromDraft,
  validateDailyReviewLimitText,
} from "@/lib/fsrs/scheduler-draft";
import {
  DEFAULT_DECK_DAILY_REVIEW_LIMIT,
  DEFAULT_DECK_ENABLE_FUZZ,
  DEFAULT_DECK_ENABLE_SHORT_TERM,
  DEFAULT_DECK_LEARNING_STEPS,
  DEFAULT_DECK_MAXIMUM_INTERVAL,
  DEFAULT_DECK_NEW_CARD_LIMIT,
  DEFAULT_DECK_RELEARNING_STEPS,
  DEFAULT_DECK_REQUEST_RETENTION,
  DEFAULT_ENABLED_MODES,
  DEFAULT_NEW_CARD_SORT_ORDER,
  DEFAULT_NEW_REVIEW_ORDER,
  DEFAULT_REVIEW_SORT_ORDER,
  DEFAULT_WORD_TEST_MODES,
  type DeckReviewSettings,
  type SchedulerStep,
  type StudyCardRow,
} from "@/lib/fsrs/types";

const REVIEWED_AT = new Date("2026-08-30T09:15:00.000Z");

const makePolicy = (overrides: Partial<DeckReviewSettings> = {}): DeckReviewSettings => ({
  dailyReviewLimit: DEFAULT_DECK_DAILY_REVIEW_LIMIT,
  newCardsLimit: DEFAULT_DECK_NEW_CARD_LIMIT,
  requestRetention: DEFAULT_DECK_REQUEST_RETENTION,
  maximumInterval: DEFAULT_DECK_MAXIMUM_INTERVAL,
  enableFuzz: DEFAULT_DECK_ENABLE_FUZZ,
  enableShortTerm: DEFAULT_DECK_ENABLE_SHORT_TERM,
  learningSteps: [...DEFAULT_DECK_LEARNING_STEPS],
  relearningSteps: [...DEFAULT_DECK_RELEARNING_STEPS],
  newReviewOrder: DEFAULT_NEW_REVIEW_ORDER,
  reviewSortOrder: DEFAULT_REVIEW_SORT_ORDER,
  newCardSortOrder: DEFAULT_NEW_CARD_SORT_ORDER,
  testModes: [...DEFAULT_ENABLED_MODES],
  wordTestModes: [...DEFAULT_WORD_TEST_MODES],
  ...overrides,
});

const makeStudyCard = (overrides: Partial<StudyCardRow> = {}): StudyCardRow => ({
  id: "2:255",
  deck_id: "retention",
  due: "2026-08-30T08:00:00.000Z",
  stability: 18,
  difficulty: 5.5,
  elapsed_days: 7,
  scheduled_days: 7,
  learning_steps: 0,
  reps: 12,
  lapses: 2,
  state: State.Review,
  last_review: "2026-08-23T09:15:00.000Z",
  suspended_at: null,
  buried_until: null,
  marked_at: "2026-08-24T10:00:00.000Z",
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-08-23T09:15:00.000Z",
  deleted_at: null,
  ...overrides,
});

const NEW_CARD_FIELDS: Partial<StudyCardRow> = {
  state: State.New,
  stability: 0,
  difficulty: 0,
  elapsed_days: 0,
  scheduled_days: 0,
  reps: 0,
  lapses: 0,
  last_review: null,
};

describe("FSRS deck defaults", () => {
  it("keeps Quran memorization FSRS defaults", () => {
    expect(DEFAULT_DECK_REQUEST_RETENTION).toBe(0.95);
    expect(DEFAULT_DECK_MAXIMUM_INTERVAL).toBe(365);
    expect(DEFAULT_ENABLED_MODES).toEqual(expect.arrayContaining(["nextAyah", "translation"]));
  });
});

describe("review transition", () => {
  it("maps every rating to the persisted card and review record without mutating input", () => {
    for (const rating of [Rating.Again, Rating.Hard, Rating.Good, Rating.Easy] as Grade[]) {
      const source = makeStudyCard();
      const policy = makePolicy({ enableFuzz: false });
      const transition = calculateReviewTransition({ card: source, rating, reviewedAt: REVIEWED_AT, reviewPolicy: policy });
      const expected = gradeCard(
        {
          due: new Date(source.due),
          stability: source.stability,
          difficulty: source.difficulty,
          elapsed_days: source.elapsed_days,
          scheduled_days: source.scheduled_days,
          learning_steps: source.learning_steps,
          reps: source.reps,
          lapses: source.lapses,
          state: State.Review,
          last_review: source.last_review ? new Date(source.last_review) : undefined,
        },
        REVIEWED_AT,
        rating,
        policy,
      );
      expect(transition.updatedCard).toEqual({
        ...source,
        due: expected.card.due.toISOString(),
        stability: expected.card.stability,
        difficulty: expected.card.difficulty,
        elapsed_days: expected.card.elapsed_days,
        scheduled_days: expected.card.scheduled_days,
        learning_steps: expected.card.learning_steps,
        reps: expected.card.reps,
        lapses: expected.card.lapses,
        state: expected.card.state,
        last_review: REVIEWED_AT.toISOString(),
        updated_at: REVIEWED_AT.toISOString(),
      });
      expect(transition.reviewRecord).toEqual({
        rating,
        state: expected.log.state,
        due: expected.log.due.toISOString(),
        stability: expected.log.stability,
        difficulty: expected.log.difficulty,
        elapsedDays: expected.log.elapsed_days,
        scheduledDays: expected.log.scheduled_days,
        reviewedAt: REVIEWED_AT.toISOString(),
      });
      expect(source).toEqual(makeStudyCard());
    }
  });

  it("handles learning-step scheduling and requeue eligibility across card statuses", () => {
    for (const [, learningSteps, deltaMs, requeue] of [
      ["supplied deck policy", ["7m"], 7 * 60_000, true],
      ["within learn-ahead window", ["1m", "10m"], 60_000, true],
      ["hours out of session", ["6h", "1d"], 6 * 3_600_000, false],
    ] as [string, SchedulerStep[], number, boolean][]) {
      const t = calculateReviewTransition({
        card: makeStudyCard(NEW_CARD_FIELDS),
        rating: Rating.Again,
        reviewedAt: REVIEWED_AT,
        reviewPolicy: makePolicy({ enableFuzz: false, learningSteps }),
      });
      expect(new Date(t.updatedCard.due).getTime() - REVIEWED_AT.getTime()).toBe(deltaMs);
      if (requeue) expect(t.updatedCard.due <= reviewDueCutoff(REVIEWED_AT)).toBe(true);
      expect(t.shouldRequeueInSession).toBe(requeue);
    }

    for (const [status, expected] of [
      [{ suspended_at: "2026-08-29T09:15:00.000Z" }, false],
      [{ buried_until: "2026-08-31T09:15:00.000Z" }, false],
      [{ deleted_at: "2026-08-29T09:15:00.000Z" }, false],
      [{ buried_until: "2026-08-30T09:14:59.000Z" }, true],
    ] as [Partial<StudyCardRow>, boolean][]) {
      const t = calculateReviewTransition({
        card: makeStudyCard({ ...NEW_CARD_FIELDS, ...status }),
        rating: Rating.Again,
        reviewedAt: REVIEWED_AT,
        reviewPolicy: makePolicy({ enableFuzz: false, learningSteps: ["1m", "10m"] }),
      });
      expect(t.shouldRequeueInSession).toBe(expected);
    }
  });

  it("does not requeue after local review day and rejects unknown persisted state", () => {
    const easy = calculateReviewTransition({
      card: makeStudyCard(),
      rating: Rating.Easy,
      reviewedAt: REVIEWED_AT,
      reviewPolicy: makePolicy({ enableFuzz: false }),
    });
    expect(new Date(easy.updatedCard.due).getTime()).toBeGreaterThanOrEqual(localStartOfTomorrow(REVIEWED_AT).getTime());
    expect(easy.shouldRequeueInSession).toBe(false);
    expect(() =>
      calculateReviewTransition({ card: makeStudyCard({ state: 99 }), rating: Rating.Good, reviewedAt: REVIEWED_AT }),
    ).toThrow(new RangeError("Unsupported study card state: 99"));
  });
});

describe("review activity counts and streaks", () => {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const noon = (day: string) => ({ reviewed_at: `${day}T12:00:00` });

  it("counts local days, preserves first-seen order, leap/year/DST boundaries, offsets and frozen inputs", () => {
    expect([...buildLocalReviewCounts([])]).toEqual([]);
    expect([...buildLocalReviewCounts([{ reviewed_at: "invalid" }, { reviewed_at: "" }])]).toEqual([]);
    expect([
      ...buildLocalReviewCounts([noon("2026-01-02"), noon("2026-01-02"), { reviewed_at: "2026-01-02T23:59:59" }]),
    ]).toEqual([["2026-01-02", 3]]);
    expect([
      ...buildLocalReviewCounts([noon("2026-01-04"), noon("2026-01-02"), noon("2026-01-04"), noon("2026-01-03")]),
    ]).toEqual([["2026-01-04", 2], ["2026-01-02", 1], ["2026-01-03", 1]]);
    expect([
      ...buildLocalReviewCounts([noon("2024-02-29"), { reviewed_at: "invalid" }, noon("2025-12-31"), noon("2026-01-01")]),
    ]).toEqual([["2024-02-29", 1], ["2025-12-31", 1], ["2026-01-01", 1]]);

    const frozen = Object.freeze([Object.freeze(noon("2026-01-02"))]);
    expect([...buildLocalReviewCounts(frozen as unknown as { reviewed_at: string }[])]).toEqual([["2026-01-02", 1]]);
    expect(frozen).toEqual([{ reviewed_at: "2026-01-02T12:00:00" }]);

    const offsetExpected = zone === "America/New_York" ? "2025-12-31" : "2026-01-01";
    expect([...buildLocalReviewCounts([{ reviewed_at: "2026-01-01T00:30:00Z" }])]).toEqual([[offsetExpected, 1]]);

    const dst = ["2026-03-28", "2026-03-29", "2026-03-30", "2026-10-24", "2026-10-25", "2026-10-26"];
    expect([...buildLocalReviewCounts(dst.map(noon))]).toEqual(dst.map((d) => [d, 1]));
  });

  it("counts arbitrary repeated local days with stable insertion order", () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 1, max: 5 }), { maxLength: 50 }), (days) => {
        const expected = [...new Set(days)].map((d) => [`2026-01-0${d}`, days.filter((o) => o === d).length]);
        expect([...buildLocalReviewCounts(days.map((d) => noon(`2026-01-0${d}`)))]).toEqual(expected);
      }),
      { seed: 6301, numRuns: 500 },
    );
  });

  it("computes longest streak across gaps, duplicates, invalid keys, leap days, year/DST boundaries without mutating input", () => {
    for (const [keys, expected] of [
      [[], 0],
      [["2026-01-01"], 1],
      [["2026-01-01", "2026-01-02", "2026-01-03"], 3],
      [["2026-01-01", "2026-01-03", "2026-01-04", "2026-01-05"], 3],
      [["2026-01-01", "2026-01-02", "2026-01-04", "2026-01-05"], 2],
      [["2026-01-03", "2026-01-02", "2026-01-01"], 1],
      [["2026-01-01", "2026-01-02", "2026-01-02", "2026-01-03"], 2],
      [["invalid", "2026-01-01", "2026-01-02"], 2],
      [["2026-01-01", "invalid", "2026-01-02"], 1],
      [["invalid"], 1],
      [["2024-02-28", "2024-02-29", "2024-03-01"], 3],
      [["2025-12-31", "2026-01-01"], 2],
      [["2026-03-28", "2026-03-29", "2026-03-30", "2026-03-31"], 4],
      [["2026-10-24", "2026-10-25", "2026-10-26", "2026-10-27"], 4],
    ] as [string[], number][]) {
      const original = [...keys];
      Object.freeze(keys);
      expect(calculateLongestStreak(keys)).toBe(expected);
      expect(keys).toEqual(original);
    }
  });

  it("matches an independent longest-run oracle for arbitrary January gaps", () => {
    fc.assert(
      fc.property(fc.array(fc.boolean(), { minLength: 31, maxLength: 31 }), (mask) => {
        const keys = mask.flatMap((present, i) => (present ? [`2026-01-${String(i + 1).padStart(2, "0")}`] : []));
        const expected = Math.max(0, ...mask.map((p) => (p ? "1" : "0")).join("").split("0").map((r) => r.length));
        expect(calculateLongestStreak(keys)).toBe(expected);
      }),
      { seed: 6302, numRuns: 500 },
    );
  });
});

describe("review settings clamps, validation and draft codec", () => {
  it("clamps daily limit, new-card limit, retention and maximum interval across boundary values", () => {
    const check = (fn: (v: number) => number, cases: [number, number][]) => {
      for (const [v, expected] of cases) expect(fn(v)).toBe(expected);
    };
    check(clampDailyReviewLimit, [
      [-Infinity, 10], [-1, 10], [-0, 10], [0, 10], [9.99, 10], [10, 10],
      [10.25, 10.25], [99999, 99999], [Number.MAX_VALUE, Number.MAX_VALUE], [Infinity, Infinity], [NaN, NaN],
    ]);
    check(clampNewCardsLimit, [
      [-Infinity, 0], [-1, 0], [-0, 0], [0, 0], [Number.MIN_VALUE, Number.MIN_VALUE],
      [0.25, 0.25], [99999, 99999], [Number.MAX_VALUE, Number.MAX_VALUE], [Infinity, Infinity], [NaN, NaN],
    ]);
    check(clampRequestRetention, [
      [-Infinity, 0.8], [-1, 0.8], [-0, 0.8], [0, 0.8], [0.7999, 0.8], [0.8, 0.8], [0.804, 0.8],
      [0.805, 0.81], [0.814, 0.81], [0.815, 0.81], [0.825, 0.82], [0.826, 0.83], [0.984, 0.98],
      [0.985, 0.98], [0.986, 0.99], [0.99, 0.99], [0.991, 0.99], [1, 0.99], [Infinity, 0.99], [NaN, NaN],
    ]);
    check(clampMaximumInterval, [
      [-Infinity, 30], [-1, 30], [-0, 30], [0, 30], [29.99, 30], [30, 30], [30.25, 30.25],
      [100.125, 100.125], [3649.99, 3649.99], [3650, 3650], [3650.01, 3650],
      [Number.MAX_VALUE, 3650], [Infinity, 3650], [NaN, NaN],
    ]);
  });

  it("validates typed daily limits and tracks scheduler draft dirtiness and serialization", () => {
    for (const [text, value] of [["10", 10], ["750", 750], ["٢٠", 20], [" 1000 ", 1000], ["020", 20]] as const) {
      expect(validateDailyReviewLimitText(text)).toEqual({ ok: true, value });
    }
    for (const bad of ["", "9", "0", "-20", "+20", "12.5", "1e3", "2O", "99999999999999999999"]) {
      expect(validateDailyReviewLimitText(bad)).toEqual({ ok: false });
    }
    const base: DeckReviewSettings = {
      dailyReviewLimit: 20, newCardsLimit: 10, requestRetention: 0.9, maximumInterval: 365,
      enableFuzz: true, enableShortTerm: true, learningSteps: ["1m", "10m"], relearningSteps: ["10m"],
      newReviewOrder: "mixed", reviewSortOrder: "random", newCardSortOrder: "random",
      testModes: ["nextAyah"], wordTestModes: ["wordMeaningArabic"],
    };
    const draft = schedulerDraftFromSettings({ ...base, learningSteps: [...base.learningSteps], relearningSteps: [...base.relearningSteps], testModes: [...base.testModes], wordTestModes: [...base.wordTestModes] }, false);
    expect(isSchedulerDraftChanged(draft, base)).toBe(false);
    expect(isSchedulerDraftChanged({ ...draft, learningStepsText: "1m 10m" }, base)).toBe(false);
    expect(isSchedulerDraftChanged({ ...draft, learningStepsText: "1m bad" }, base)).toBe(true);
    expect(isSchedulerDraftChanged({ ...draft, dailyLimitText: "30" }, base)).toBe(true);
    expect(schedulerFieldsFromDraft({ ...draft, dailyLimitText: "9" })).toBeNull();
    expect(schedulerFieldsFromDraft({ ...draft, dailyLimitText: "600" })?.dailyReviewLimit).toBe(600);
  });
});

describe("review step-text codec and strict validation", () => {
  const fallback: SchedulerStep[] = ["10m", "1d"];

  it("formats canonical steps, Arabic units, previews and never mutates inputs", () => {
    const steps: SchedulerStep[] = ["1m", "2m", "1h", "2h", "1d", "2d", "1.5h"];
    expect(formatStepText(steps)).toBe("1m, 2m, 1h, 2h, 1d, 2d, 1.5h");
    expect(formatStepText(steps, true)).toBe("١ دقيقة، ٢ دقائق، ١ ساعة، ٢ ساعات، ١ يوم، ٢ أيام، ١.٥ ساعات");
    expect(formatStepText([], true)).toBe("");
    expect(formatStepPreview(["1m", "10m", "1h", "2d"], "en")).toBe("1 min, 10 min, 1 hour, 2 days");
    expect(formatStepPreview(["1m", "10m"], "ar")).toBe("١ دقيقة، ١٠ دقائق");

    const original: SchedulerStep[] = ["10m", "1d"];
    const result = parseStepText("unrecognized", original);
    expect(result).toEqual(original);
    expect(result).not.toBe(original);
    result.push("2h");
    expect(original).toEqual(["10m", "1d"]);
    const sample: SchedulerStep[] = ["1m", "2h"];
    formatStepText(sample, true);
    expect(sample).toEqual(["1m", "2h"]);
  });

  it("parses English, Arabic, Persian, dual-form, and invalid step inputs leniently without mutating fallback", () => {
    for (const [input, expected] of [
      ["", []], ["  ", []], ["1m, bad, 2h", ["1m", "2h"]], ["1m 2h", ["1m", "2h"]],
      [" 1 M ، 2 H ", ["1m", "2h"]], ["١ دقيقة، ٢ ساعات، ٣ أيام", ["1m", "2h", "3d"]],
      ["۱ ساعة، ۲ دقائق", ["1h", "2m"]], ["1.5h", ["1.5h"]], ["bad, nope", ["10m", "1d"]],
      ["-1m, .5h, 2s", ["10m", "1d"]], ["1 دقيقة 2 ساعات", ["10m", "1d"]],
      ["دقيقتان، ساعتان، يومان", ["2m", "2h", "2d"]], ["دقيقتين، ٢ ساعتين، يومين", ["2m", "2h", "2d"]],
      ["دقيقتان ساعتان", ["2m", "2h"]],
    ] as [string, SchedulerStep[]][]) {
      expect(parseStepText(input, fallback)).toEqual(expected);
      expect(fallback).toEqual(["10m", "1d"]);
    }
  });

  it("validates step text strictly for the settings editor", () => {
    const valid: [string, SchedulerStep[]][] = [
      ["", []], ["1m, 10m", ["1m", "10m"]], ["1m 10m", ["1m", "10m"]], ["01m, 1.50h", ["1m", "1.5h"]],
      ["1m, 10m,", ["1m", "10m"]], ["١ دقيقة، ١٠ دقائق", ["1m", "10m"]],
      ["1 دقيقة 2 ساعات", ["1m", "2h"]], ["دقيقتان ساعتان", ["2m", "2h"]],
    ];
    for (const [input, steps] of valid) expect(validateStepText(input)).toEqual({ ok: true, steps });
    for (const bad of ["1m, bad, 2h", "bad", "-1m", ".5h", "2s", "1m 10", "1 2 3"]) {
      expect(validateStepText(bad)).toEqual({ ok: false });
      expect(parseStepText(bad, fallback)).not.toEqual([]);
    }
  });

  const step = fc
    .tuple(fc.integer({ min: 0, max: 100000 }), fc.constantFrom("m", "h", "d"))
    .map(([tenths, unit]): SchedulerStep => `${tenths / 10}${unit}`);

  it("round-trips generated steps in both locales and retains valid steps past invalid tokens", () => {
    fc.assert(
      fc.property(fc.array(step, { maxLength: 40 }), (steps) => {
        for (const rtl of [false, true]) expect(parseStepText(formatStepText(steps, rtl), fallback)).toEqual(steps);
      }),
      { seed: 117001, numRuns: 500 },
    );
    fc.assert(
      fc.property(fc.array(step, { minLength: 1, maxLength: 30 }), (steps) => {
        const input = steps.flatMap((value, i) => [value, `invalid-${i}`]).join(", ");
        expect(parseStepText(input, fallback)).toEqual(steps);
      }),
      { seed: 117002, numRuns: 500 },
    );
  });
});
