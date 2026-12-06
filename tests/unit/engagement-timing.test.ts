import { engagementTimes, type EngagementClockInput } from "@/lib/engagement/clock";
import { logEngagement, type EngagementEvent } from "@/lib/engagement/log";
import {
  anchorShift,
  DEFAULT_TIMING_STATE,
  eveningOnlyHolds,
  fadeConditionHolds,
  learnedEveningStart,
  learnedMorningOffset,
  learnedTimingInput,
  learnTiming,
  nightSittingStart,
  offerDue,
  timingOffer,
  timingStarts,
  timingSuggestion,
  usualEveningStart,
  withLearnedTiming,
  type LearnedTiming,
  type MorningCue,
  type OfferInput,
  type TimingStart,
} from "@/lib/engagement/timing";
import {
  answerTimingOffer,
  learningSince,
  loadTimingContext,
  noteTimingAnchor,
  readCountedStarts,
  readTimingState,
  TIMING_ANCHOR_KEY,
  updateTimingState,
  writeSleepTime,
} from "@/lib/engagement/timing-load";
import { putUserSetting } from "@/lib/database/user-settings";
import { addDays, diffDays, localDateOf, type LocalDate } from "@/lib/habit/dates";
import { taperHolds } from "@/lib/engagement/lifecycle";
import { toDayMap } from "@/lib/habit/streak";
import type { DayStatus, HabitDay } from "@/lib/habit/types";
import { eveningSlotAt, sleepAt } from "@/lib/notifications/day-times";
import { planNotifications, type PlannerInput } from "@/lib/notifications/planner";
import { loadReminderContext } from "@/lib/notifications/schedule";
import { readReminderPrefs } from "@/lib/notifications/settings";
import { DEFAULT_REMINDER_PREFS, type ReminderAnchor, type ReminderPrefs } from "@/lib/notifications/types";
import type { DayPrayerTimes } from "@/lib/prayer/times";
import { deviceClock, type DayClock } from "@/lib/notifications/clock";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";
import { zonedClock } from "@/tests/jest/zoned-clock";

const RIYADH = zonedClock("Asia/Riyadh");
/** 2026-11-12 is a Thursday. */
const TODAY: LocalDate = "2026-11-12";
const NOW = RIYADH.at(TODAY, 23 * 60 + 30);
/** The default anchor without prayer times: Fajr's fallback 05:00 + 20 min. */
const ANCHOR = 5 * 60 + 20;
const anchorAt = (date: LocalDate) => RIYADH.at(date, ANCHOR);
const NONE: LearnedTiming = {
  learnedOffset: 0,
  offset: 0,
  eveningStart: null,
  nightStart: null,
  fadeUsual: null,
  eveningOnly: false,
};

/** One counted start per entry: [days before today, minute of the day]. */
function starts(entries: readonly (readonly [number, number])[], clock: DayClock = RIYADH): TimingStart[] {
  return timingStarts(
    entries.map(([back, minutes]) => clock.at(addDays(TODAY, -back), minutes)),
    clock,
  );
}

/** A start on each of `count` days ending `endBack` days ago, at `minutes`. */
function daily(count: number, minutes: number, endBack = 0): (readonly [number, number])[] {
  return Array.from({ length: count }, (_, index) => [endBack + count - 1 - index, minutes] as const);
}

const BASE_CLOCK: EngagementClockInput = {
  clock: RIYADH,
  prayers: () => null,
  anchor: { kind: "clock", minutes: ANCHOR },
  ramadanAnchor: null,
  isRamadan: () => false,
  sleepMinutes: 23 * 60,
};

describe("the morning offset (3.8 step 2)", () => {
  const offset = (list: TimingStart[], since: Date | null = null) =>
    learnedMorningOffset({ starts: list, now: NOW, anchorAt, since });

  it("needs 4 of the last 7 starts between A + 15 and A + 120", () => {
    const three = [...daily(3, ANCHOR + 40, 4), ...daily(4, ANCHOR + 200)];
    expect(offset(starts(three))).toBe(0);
    const four = [
      ...daily(3, ANCHOR + 200, 4),
      [3, ANCHOR + 40],
      [2, ANCHOR + 50],
      [1, ANCHOR + 60],
      [0, ANCHOR + 70],
    ] as const;
    // The median of 40, 50, 60 and 70 is 55, less 10 minutes.
    expect(offset(starts(four))).toBe(45);
  });

  it("counts only the last 7 starts and only those within 21 days", () => {
    const old = [...daily(7, ANCHOR + 60, 22)];
    expect(offset(starts(old))).toBe(0);
    // Seven recent starts outside the window push four in-window ones out of the last 7.
    const pushed = [...daily(4, ANCHOR + 60, 8), ...daily(7, ANCHOR + 300)];
    expect(offset(starts(pushed))).toBe(0);
  });

  it("leaves out starts under 15 minutes after the anchor", () => {
    expect(offset(starts(daily(7, ANCHOR + 10)))).toBe(0);
    expect(offset(starts(daily(7, ANCHOR + 15)))).toBe(5);
  });

  it("is at most 90 minutes", () => {
    expect(offset(starts(daily(7, ANCHOR + 115)))).toBe(90);
  });

  it("starts over when the anchor changes (step 9)", () => {
    const list = starts(daily(7, ANCHOR + 60));
    expect(offset(list)).toBe(50);
    // Only 3 starts after the change.
    expect(offset(list, RIYADH.at(addDays(TODAY, -2), 0))).toBe(0);
    expect(offset(list, RIYADH.at(addDays(TODAY, -3), 0))).toBe(50);
  });

  it("is clamped to R_day − 30 min and never moves the anchor into the quiet night", () => {
    const shift = anchorShift(BASE_CLOCK, 90);
    // An anchor at 22:00 moves to 22:30, not 23:30.
    expect(RIYADH.minutesOf(shift(TODAY, RIYADH.at(TODAY, 22 * 60)))).toBe(22 * 60 + 30);
    // One already past 22:30 stays where it is.
    expect(RIYADH.minutesOf(shift(TODAY, RIYADH.at(TODAY, 22 * 60 + 45)))).toBe(22 * 60 + 45);
    // 03:00 + 60 is 04:00, still inside last night's quiet night (W = 06:00), so it stays at 03:00.
    expect(RIYADH.minutesOf(anchorShift(BASE_CLOCK, 60)(TODAY, RIYADH.at(TODAY, 3 * 60)))).toBe(3 * 60);
    // With a sleep time of 21:30, an anchor at 20:00 moves at most to 21:00.
    const early = anchorShift({ ...BASE_CLOCK, sleepMinutes: 21 * 60 + 30 }, 90);
    expect(RIYADH.minutesOf(early(TODAY, RIYADH.at(TODAY, 20 * 60)))).toBe(21 * 60);
  });

  it("moves the anchor on every surface's clock, but never onto the second sitting", () => {
    const learned: LearnedTiming = {
      learnedOffset: 45,
      offset: 45,
      eveningStart: null,
      nightStart: null,
      fadeUsual: null,
      eveningOnly: false,
    };
    expect(RIYADH.minutesOf(engagementTimes(withLearnedTiming(BASE_CLOCK, learned), TODAY).anchorAt)).toBe(ANCHOR + 45);
    const review: ReminderAnchor = { kind: "clock", minutes: ANCHOR + 30 };
    const withReview = withLearnedTiming({ ...BASE_CLOCK, reviewAnchor: review }, learned);
    expect(RIYADH.minutesOf(engagementTimes(withReview, TODAY).anchorAt)).toBe(ANCHOR);
  });
});

describe("the evening slot V (3.8 step 3)", () => {
  it("is learned when 4 of the last 7 evening starts fall within 2 hours", () => {
    const list = starts([...daily(3, 7 * 60, 4), [3, 20 * 60], [2, 20 * 60 + 30], [1, 21 * 60], [0, 21 * 60 + 40]]);
    expect(learnedEveningStart(list, NOW)).toBe(20 * 60 + 45);
    // V is that start − 20 min within the 2.3 bounds: 20:25, under R_day − 120 = 21:00.
    const start = RIYADH.at(TODAY, 20 * 60 + 45);
    expect(RIYADH.minutesOf(eveningSlotAt(BASE_CLOCK, TODAY, { learnedStart: start })!)).toBe(20 * 60 + 25);
  });

  it("is not learned when the evening starts spread wider than 2 hours", () => {
    const spread = starts([
      [3, 17 * 60 + 30],
      [2, 19 * 60 + 45],
      [1, 22 * 60],
      [0, 23 * 60 + 50],
    ]);
    expect(learnedEveningStart(spread, NOW)).toBeNull();
    expect(learnedEveningStart(starts(daily(3, 20 * 60)), NOW)).toBeNull();
  });

  it("moves the planned evening reminder", () => {
    const learned = learnTiming({
      starts: starts(daily(5, 19 * 60, 1)),
      now: RIYADH.at(TODAY, 3 * 60),
      state: DEFAULT_TIMING_STATE,
      anchorAt,
      since: { morning: null, evening: null },
      child: false,
    });
    const plan = planNotifications(plannerInput(learnedTimingInput(learned, RIYADH)));
    const evening = plan.slots.find((slot) => slot.localDate === TODAY && slot.type === "streak_at_risk");
    expect(RIYADH.minutesOf(evening!.at)).toBe(18 * 60 + 40);
  });
});

describe("the fade (D-49)", () => {
  const V = (date: LocalDate) => eveningSlotAt(BASE_CLOCK, date);
  const holds = (list: TimingStart[]) => fadeConditionHolds({ starts: list, now: NOW, clock: RIYADH, eveningAt: V });

  it("holds only after 21 days in which 5 of the last 7 evening sessions began before V + 60 min", () => {
    // V is 21:00 without prayer times; a 20:00 start is well before 22:00.
    expect(holds(starts(daily(30, 20 * 60)))).toBe(true);
    // Day 20 back (the 21st day) needs 5 evening starts by then: 25 days of history give exactly 5.
    expect(holds(starts(daily(25, 20 * 60)))).toBe(true);
    expect(holds(starts(daily(24, 20 * 60)))).toBe(false);
  });

  it("does not hold on the first day back after a break, from old starts alone", () => {
    // 7 early evenings, then 30 days away: every one of the 21 days still sees those 7 old starts.
    expect(holds(starts(daily(7, 20 * 60, 30)))).toBe(false);
    // Back today after the break: still no early start in the two weeks before this one.
    expect(holds(starts([...daily(7, 20 * 60, 30), [0, 20 * 60]]))).toBe(false);
    // One early evening in each week of the 21 days, with the rest earlier in the 60 days, holds.
    expect(holds(starts([...daily(7, 20 * 60, 30), [14, 20 * 60], [7, 20 * 60], [0, 20 * 60]]))).toBe(true);
  });

  it("does not hold when the sessions start after V + 60 min", () => {
    expect(holds(starts(daily(25, 22 * 60 + 15)))).toBe(false);
    // Two late starts in the last 7 still leave 5 early ones.
    expect(holds(starts([...daily(28, 20 * 60, 2), [1, 22 * 60 + 15], [0, 22 * 60 + 15]]))).toBe(true);
    // Three late starts in the last 7 leave only 4.
    expect(holds(starts([...daily(28, 20 * 60, 3), [2, 22 * 60 + 15], [1, 22 * 60 + 15], [0, 22 * 60 + 15]]))).toBe(
      false,
    );
  });

  it("puts F at the usual start + 60 min, clamped to R_day − 30 min", () => {
    expect(usualEveningStart(starts(daily(7, 20 * 60)), NOW)).toBe(20 * 60);
    expect(usualEveningStart(starts(daily(3, 20 * 60)), NOW)).toBeNull();
    const fade = (usual: number) =>
      engagementTimes(withLearnedTiming(BASE_CLOCK, { ...NONE, fadeUsual: usual }), TODAY).fallbackAt;
    expect(RIYADH.minutesOf(fade(20 * 60)!)).toBe(21 * 60);
    expect(RIYADH.minutesOf(fade(22 * 60 + 15)!)).toBe(22 * 60 + 30);
  });

  it("sends the cue at F only while no session has started today", () => {
    const fadeInput = learnedTimingInput({ ...NONE, fadeUsual: 20 * 60 }, RIYADH);
    const open = planNotifications(plannerInput(fadeInput));
    const tonight = (plan: ReturnType<typeof planNotifications>) =>
      plan.slots.find((slot) => slot.localDate === TODAY && slot.type === "streak_at_risk");
    expect(RIYADH.minutesOf(tonight(open)!.at)).toBe(21 * 60);
    const started = planNotifications(plannerInput({ ...fadeInput, sessionStartedToday: true }));
    expect(tonight(started)).toBeUndefined();
    expect(started.slots.some((slot) => slot.localDate === addDays(TODAY, 1) && slot.type === "streak_at_risk")).toBe(
      true,
    );
    // Without the fade, a session that started but did not meet the minimum keeps the evening cue.
    expect(tonight(planNotifications(plannerInput({ sessionStartedToday: true })))).toBeDefined();
  });
});

describe("the evening-only plan (D-63)", () => {
  const cue = (back: number, converted = false): MorningCue => ({
    at: RIYADH.at(addDays(TODAY, -back), ANCHOR),
    converted,
  });
  const cues = (count: number) => Array.from({ length: count }, (_, index) => cue(count - index));

  it("holds after 14 unconverted morning cues and 10 of the last 14 sessions after 17:00", () => {
    const evenings = starts([...daily(4, 9 * 60, 14), ...daily(10, 20 * 60)]);
    expect(eveningOnlyHolds(cues(14), evenings)).toBe(true);
    expect(eveningOnlyHolds(cues(13), evenings)).toBe(false);
    expect(eveningOnlyHolds([...cues(13), cue(0, true)], evenings)).toBe(false);
    expect(eveningOnlyHolds(cues(14), starts([...daily(5, 9 * 60, 14), ...daily(9, 20 * 60)]))).toBe(false);
    expect(eveningOnlyHolds(cues(14), starts(daily(13, 20 * 60)))).toBe(false);
  });

  it("sends the evening cue from a run of 1 only under the accepted evening-only plan", () => {
    // Long past the first week: 10 wird days a month ago, a gap, then yesterday.
    const history: Record<LocalDate, DayStatus> = { [addDays(TODAY, -1)]: "done" };
    for (let back = 30; back < 40; back += 1) history[addDays(TODAY, -back)] = "done";
    const habit = { days: dayRows(history), pause: null };
    const evening = (prefs: ReminderPrefs, eveningOnlyPlan?: boolean) =>
      planNotifications(plannerInput({ prefs, habit, eveningOnlyPlan })).slots.some(
        (slot) => slot.localDate === TODAY && slot.type === "streak_at_risk",
      );
    expect(evening(DEFAULT_REMINDER_PREFS)).toBe(false);
    const morningOff = { ...DEFAULT_REMINDER_PREFS, types: { ...DEFAULT_REMINDER_PREFS.types, wird_reminder: false } };
    expect(evening(morningOff, true)).toBe(true);
    // A morning reminder turned off without the evening-only plan keeps 3.3's run of 2.
    expect(evening(morningOff)).toBe(false);
    // The plan with the morning reminder turned back on keeps it too.
    expect(evening(DEFAULT_REMINDER_PREFS, true)).toBe(false);
  });
});

describe("night sitters (D-31)", () => {
  it("finds 4 of the last 7 starts between 00:00 and 04:00 and plans R an hour after their median", () => {
    const night = starts([
      [6, 20 * 60],
      [5, 21 * 60],
      [4, 22 * 60],
      [3, 30],
      [2, 60],
      [1, 90],
      [0, 120],
    ]);
    expect(nightSittingStart(night, NOW)).toBe(75);
    expect(
      nightSittingStart(
        starts([
          [3, 30],
          [2, 60],
          [1, 90],
        ]),
        NOW,
      ),
    ).toBeNull();
    const clock = withLearnedTiming(BASE_CLOCK, { ...NONE, nightStart: 75 });
    const r = sleepAt(clock, TODAY);
    expect(RIYADH.dateOf(r)).toBe(addDays(TODAY, 1));
    expect(RIYADH.minutesOf(r)).toBe(2 * 60 + 15);
  });

  it("follows the current night sittings, and keeps the accepted start while they lapse", () => {
    const state = { ...DEFAULT_TIMING_STATE, night: { start: 60 } };
    const base = { now: NOW, state, anchorAt, since: { morning: null, evening: null }, child: false };
    expect(
      learnTiming({
        ...base,
        starts: starts([
          [3, 120],
          [2, 150],
          [1, 180],
          [0, 150],
        ]),
      }).nightStart,
    ).toBe(150);
    expect(learnTiming({ ...base, starts: [] }).nightStart).toBe(60);
  });
});

describe("what applies (3.8 steps 8, 9)", () => {
  const list = starts([...daily(4, 20 * 60, 8), ...daily(7, ANCHOR + 60)]);
  const base = { starts: list, now: NOW, anchorAt, since: { morning: null, evening: null }, child: false };

  it("keeps the learned offset for Settings but applies none with the exact time chosen", () => {
    expect(learnTiming({ ...base, state: DEFAULT_TIMING_STATE }).offset).toBe(50);
    const exact = learnTiming({ ...base, state: { ...DEFAULT_TIMING_STATE, exact: true } });
    expect(exact).toMatchObject({ learnedOffset: 50, offset: 0 });
  });

  it("learns nothing for a child, whose times a parent sets (2.1)", () => {
    expect(learnTiming({ ...base, state: { ...DEFAULT_TIMING_STATE, fade: { usual: 1200 } }, child: true })).toEqual(
      NONE,
    );
  });

  it("learns from the recorded anchor, from now after a change, and from now with no record", () => {
    const record = { anchor: "clock:320", since: "2026-11-01T00:00:00.000Z", from: "2026-10-01T00:00:00.000Z" };
    expect(learningSince(record, "clock:320", NOW)).toEqual({
      morning: new Date(record.since),
      evening: new Date(record.from),
    });
    expect(learningSince(record, "clock:330", NOW)).toEqual({ morning: NOW, evening: new Date(record.from) });
    expect(learningSince(null, "clock:320", NOW)).toEqual({ morning: NOW, evening: NOW });
  });
});

describe("other prayer windows (3.8 step 4)", () => {
  const prayers = (date: LocalDate): DayPrayerTimes => ({
    fajr: RIYADH.at(date, 4 * 60 + 50),
    sunrise: RIYADH.at(date, 6 * 60 + 10),
    dhuhr: RIYADH.at(date, 11 * 60 + 45),
    asr: RIYADH.at(date, 14 * 60 + 50),
    maghrib: RIYADH.at(date, 17 * 60),
    isha: RIYADH.at(date, 18 * 60 + 30),
  });

  it("suggests the prayer most of the starts follow, with an offset of their median − 10", () => {
    const anchor: ReminderAnchor = { kind: "prayer", prayer: "fajr", offsetMinutes: 35 };
    const fajrAt = (date: LocalDate) => RIYADH.at(date, 4 * 60 + 50 + 35);
    const list = starts([
      ...daily(3, 6 * 60, 4),
      [3, 17 * 60 + 25],
      [2, 17 * 60 + 30],
      [1, 17 * 60 + 35],
      [0, 17 * 60 + 40],
    ]);
    expect(
      timingSuggestion({ starts: list, now: NOW, clock: RIYADH, anchor, prayers, anchorAt: fajrAt, since: null }),
    ).toEqual({
      kind: "prayer",
      prayer: "maghrib",
      anchor: { kind: "prayer", prayer: "maghrib", offsetMinutes: 25 },
    });
    // Starts near the anchor's own time suggest nothing.
    expect(
      timingSuggestion({
        starts: starts(daily(7, 6 * 60)),
        now: NOW,
        clock: RIYADH,
        anchor,
        prayers,
        anchorAt: fajrAt,
        since: null,
      }),
    ).toBeNull();
  });

  it("suggests a clock time for a clock anchor", () => {
    const anchor: ReminderAnchor = { kind: "clock", minutes: ANCHOR };
    const list = starts([
      [3, 13 * 60],
      [2, 13 * 60 + 10],
      [1, 13 * 60 + 20],
      [0, 13 * 60 + 30],
    ]);
    expect(timingSuggestion({ starts: list, now: NOW, clock: RIYADH, anchor, prayers, anchorAt, since: null })).toEqual(
      {
        kind: "clock",
        // The median 13:15, less 10 minutes, down to the quarter hour.
        minutes: 13 * 60,
        anchor: { kind: "clock", minutes: 13 * 60 },
      },
    );
  });
});

describe("Home's timing card (3.8 steps 2, 4 to 7)", () => {
  const learned: LearnedTiming = { ...NONE, learnedOffset: 45, offset: 45 };
  const base: OfferInput = {
    today: TODAY,
    child: false,
    doneToday: true,
    lifetime: 40,
    prefs: { enabled: true, wird: true, evening: true },
    anchorKey: "clock:320",
    state: DEFAULT_TIMING_STATE,
    learned: NONE,
    movedAt: null,
    nightStart: null,
    eveningOnly: false,
    suggestion: null,
    fadeDue: null,
    fade: null,
    events: [],
  };
  const offer = (date: LocalDate, key: string, choice: string | null): EngagementEvent => ({
    id: `${key}${date}`,
    kind: "offer",
    localDate: date,
    at: `${date}T10:00:00.000Z`,
    surface: null,
    slot: null,
    key,
    data: { choice },
  });
  const fade = { at: RIYADH.at(TODAY, 21 * 60), usual: 20 * 60 };

  it("announces the moved reminder once per anchor, on any day", () => {
    const moved = { ...base, learned, movedAt: RIYADH.at(TODAY, ANCHOR + 45), doneToday: false };
    expect(timingOffer(moved)?.kind).toBe("moved");
    const shown = { ...moved, state: { ...DEFAULT_TIMING_STATE, moved: { anchor: "clock:320", date: TODAY } } };
    expect(timingOffer(shown)?.kind).toBe("moved");
    expect(timingOffer({ ...shown, events: [offer(TODAY, "timing.moved", "accept")] })).toBeNull();
    expect(timingOffer({ ...shown, today: addDays(TODAY, 1) })).toBeNull();
    expect(timingOffer({ ...shown, anchorKey: "clock:330" })?.kind).toBe("moved");
    expect(timingOffer({ ...moved, state: { ...DEFAULT_TIMING_STATE, exact: true } })).toBeNull();
  });

  it("offers one thing at a time, after the wird is done, in order", () => {
    const all = {
      ...base,
      nightStart: 60,
      eveningOnly: true,
      suggestion: suggestionFor(),
      fadeDue: "starts" as const,
      fade,
    };
    expect(timingOffer(all)?.kind).toBe("night");
    expect(timingOffer({ ...all, nightStart: null })?.kind).toBe("eveningOnly");
    expect(timingOffer({ ...all, nightStart: null, eveningOnly: false })?.kind).toBe("suggest");
    expect(timingOffer({ ...all, nightStart: null, eveningOnly: false, suggestion: null })?.kind).toBe("fade");
    expect(timingOffer({ ...all, nightStart: null, doneToday: false })).toBeNull();
    // The night offer comes before the day's wird, since a night sitting can count for yesterday.
    expect(timingOffer({ ...all, doneToday: false })?.kind).toBe("night");
  });

  it("keeps the fade and the evening-only plan for L3+ and for the reminders they change", () => {
    const fadeOnly = { ...base, fadeDue: "starts" as const, fade };
    expect(timingOffer(fadeOnly)).toMatchObject({ kind: "fade", because: "starts" });
    // The 90-day answer alone makes the offer, which then says nothing about starting on one's own.
    expect(timingOffer({ ...fadeOnly, fadeDue: "answer" })).toMatchObject({ kind: "fade", because: "answer" });
    expect(timingOffer({ ...fadeOnly, lifetime: 7 })).toBeNull();
    expect(timingOffer({ ...fadeOnly, prefs: { ...base.prefs, evening: false } })).toBeNull();
    expect(timingOffer({ ...fadeOnly, state: { ...DEFAULT_TIMING_STATE, fade: { usual: 1200 } } })).toBeNull();
    const eveningOnly = { ...base, eveningOnly: true };
    expect(timingOffer(eveningOnly)?.kind).toBe("eveningOnly");
    expect(timingOffer({ ...eveningOnly, prefs: { ...base.prefs, wird: false } })).toBeNull();
    expect(timingOffer({ ...eveningOnly, child: true })).toBeNull();
    expect(timingOffer({ ...eveningOnly, prefs: { ...base.prefs, enabled: false } })).toBeNull();
  });

  it("asks a steady user with both reminders once whether one is enough, after every other offer (3.10)", () => {
    const taper = { ...base, taperDue: true };
    expect(timingOffer(taper)?.kind).toBe("taper");
    expect(timingOffer({ ...taper, fadeDue: "starts" as const, fade })?.kind).toBe("fade");
    expect(timingOffer({ ...taper, taperDue: false })).toBeNull();
    expect(timingOffer({ ...taper, prefs: { ...base.prefs, evening: false } })).toBeNull();
    expect(timingOffer({ ...taper, prefs: { ...base.prefs, wird: false } })).toBeNull();
    expect(timingOffer({ ...taper, doneToday: false })).toBeNull();
    expect(timingOffer({ ...taper, child: true })).toBeNull();
    expect(timingOffer({ ...taper, state: { ...DEFAULT_TIMING_STATE, taper: true } })).toBeNull();
    expect(timingOffer({ ...taper, events: [offer(addDays(TODAY, -100), "taper", "keep")] })).toBeNull();
  });

  it("finds 60 days in LS-4 with 90 percent kept before the taper offer (3.10)", () => {
    const steady = (missed: readonly number[], length = 150) =>
      toDayMap(
        Array.from({ length }, (_, index) => addDays(TODAY, -length + index))
          .filter((date) => !missed.includes(diffDays(date, TODAY)))
          .map((localDate) => ({ localDate, status: "done" as const, fullMet: false })),
      );
    expect(taperHolds(steady([]), TODAY)).toBe(true);
    // Six misses in the 60 days leave 54 kept, exactly 90 percent; a seventh does not.
    expect(taperHolds(steady([3, 10, 20, 30, 40, 50]), TODAY)).toBe(true);
    expect(taperHolds(steady([3, 10, 20, 30, 40, 50, 55]), TODAY)).toBe(false);
    // Only 100 wird days: 60 days ago the lifetime was under 60, so not LS-4 the whole time.
    expect(taperHolds(steady([], 100), TODAY)).toBe(false);
    // Rest weekdays count as kept.
    const restMissed = steady([7, 14, 21, 28, 35, 42, 49]);
    expect(taperHolds(restMissed, TODAY)).toBe(false);
    expect(taperHolds(restMissed, TODAY, (date) => [7, 14, 21, 28, 35, 42, 49].includes(diffDays(date, TODAY)))).toBe(true);
    // Six days missed in a row 20 days ago: 54 of 60 kept and 20 of 28 still read, but days 2 to 6 of
    // that lapse were LS-5, so not LS-4 the whole time.
    expect(taperHolds(steady([20, 21, 22, 23, 24, 25], 200), TODAY)).toBe(false);
    // A single missed day (gap 1) stays LS-4.
    expect(taperHolds(steady([20, 40], 200), TODAY)).toBe(true);
  });

  it("waits out each offer's cooldown, and keeps one shown today on screen", () => {
    expect(offerDue([offer(TODAY, "fade", null)], "fade", 90, TODAY)).toBe(true);
    expect(offerDue([offer(TODAY, "fade", "keep")], "fade", 90, TODAY)).toBe(false);
    expect(offerDue([offer(addDays(TODAY, -89), "fade", "keep")], "fade", 90, TODAY)).toBe(false);
    expect(offerDue([offer(addDays(TODAY, -90), "fade", "keep")], "fade", 90, TODAY)).toBe(true);
    expect(offerDue([offer(addDays(TODAY, -29), "night", null)], "night", 30, TODAY)).toBe(false);
    expect(offerDue([offer(addDays(TODAY, -59), "eveningOnly", "keep")], "eveningOnly", 60, TODAY)).toBe(false);
    expect(offerDue([offer(addDays(TODAY, -60), "eveningOnly", "keep")], "eveningOnly", 60, TODAY)).toBe(true);
  });
});

describe("on the device (timing-load)", () => {
  let store: OutboxDatabase;
  const now = new Date();
  const today = localDateOf(now);

  beforeEach(async () => {
    store = await openOutboxDatabase();
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(async () => {
    await store.close();
    jest.restoreAllMocks();
  });

  async function session(id: string, started: Date, deleted = false) {
    const stamp = started.toISOString();
    await store.db.runAsync(
      `INSERT INTO review_sessions (id, kind, deck_id, started_at, ended_at, duration_ms, local_date, tz, cards_reviewed,
        pages_reviewed, new_lines, clean_pages, errors, minimum_met, full_met, source, created_at, updated_at, deleted_at)
       VALUES (?, 'cards', NULL, ?, ?, 60000, ?, 'UTC', 3, 0, 0, 0, 0, 1, 0, 'app', ?, ?, ?)`,
      [id, stamp, stamp, localDateOf(started), stamp, stamp, deleted ? stamp : null],
    );
  }

  async function day(date: LocalDate, status: DayStatus, sessionId: string | null) {
    const stamp = now.toISOString();
    await store.db.runAsync(
      `INSERT INTO habit_days (local_date, status, earned_status, reason, excuse_updated_at, minimum_met, full_met,
        manzil_cycle_completed, source_session_id, credited_through, tz, created_at, updated_at)
       VALUES (?, ?, ?, NULL, NULL, 1, 0, 0, ?, NULL, 'UTC', ?, ?)`,
      [date, status, status === "excused" ? null : status, sessionId, stamp, stamp],
    );
  }

  it("reads the starts of sessions that counted, and no other", async () => {
    const at = (back: number, minutes: number) => deviceClock.at(addDays(today, -back), minutes);
    await session("s1", at(3, 6 * 60));
    await session("s2", at(2, 7 * 60));
    await session("s3", at(1, 8 * 60));
    await session("s4", at(1, 9 * 60), true);
    await session("s5", at(4, 10 * 60));
    await day(addDays(today, -3), "done", "s1");
    await day(addDays(today, -2), "made_up", "s2");
    await day(addDays(today, -1), "earned_back", "s3");
    await day(addDays(today, -5), "done", "s4");
    await day(addDays(today, -6), "done", "!offapp:x");
    const read = await readCountedStarts(store.db, at(30, 0));
    expect(read).toEqual([at(3, 6 * 60), at(2, 7 * 60), at(1, 8 * 60)].map((value) => value.toISOString()));
  });

  it("records the anchor once, and starts the morning learning over when it changes", async () => {
    const first: ReminderAnchor = { kind: "clock", minutes: ANCHOR };
    await noteTimingAnchor(store.db, first, new Date("2026-11-01T00:00:00.000Z"));
    await noteTimingAnchor(store.db, first, new Date("2026-11-05T00:00:00.000Z"));
    const read = () => store.sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(TIMING_ANCHOR_KEY)?.value;
    expect(JSON.parse(String(read()))).toEqual({
      anchor: "clock:320",
      since: "2026-11-01T00:00:00.000Z",
      from: "2026-11-01T00:00:00.000Z",
    });
    await noteTimingAnchor(store.db, { kind: "clock", minutes: 6 * 60 }, new Date("2026-11-08T00:00:00.000Z"));
    expect(JSON.parse(String(read()))).toEqual({
      anchor: "clock:360",
      since: "2026-11-08T00:00:00.000Z",
      from: "2026-11-01T00:00:00.000Z",
    });
  });

  it("learns the offset from counted sessions after the anchor was recorded", async () => {
    const prefs = await readReminderPrefs(store.db);
    await noteTimingAnchor(store.db, prefs.anchor, deviceClock.at(addDays(today, -10), 0));
    for (let back = 1; back <= 5; back += 1) {
      const id = `s${back}`;
      await session(id, deviceClock.at(addDays(today, -back), 5 * 60 + 20 + 60));
      await day(addDays(today, -back), "done", id);
    }
    const context = await loadTimingContext(store.db, {
      now,
      clock: deviceClock,
      prefs,
      prayers: () => null,
      profile: "self",
    });
    expect(context.learned.offset).toBe(50);
    // The reminder plan reads the same offset, and today's session for F.
    const reminders = await loadReminderContext(store.db, { now, clock: deviceClock });
    expect(reminders.input.learnedOffsetMinutes).toBe(50);
    expect(reminders.input.sessionStartedToday).toBe(false);
    await session("today", now);
    expect((await loadReminderContext(store.db, { now, clock: deviceClock })).input.sessionStartedToday).toBe(true);
    await updateTimingState(store.db, (state) => ({ ...state, exact: true }));
    const exact = await loadTimingContext(store.db, {
      now,
      clock: deviceClock,
      prefs,
      prayers: () => null,
      profile: "self",
    });
    expect(exact.learned).toMatchObject({ learnedOffset: 50, offset: 0 });
    expect((await loadReminderContext(store.db, { now, clock: deviceClock })).input.learnedOffsetMinutes).toBe(0);
  });

  it("applies each answer: the evening-only plan, a new time, the fade, Keep my time", async () => {
    let tick = 0;
    const next = () => new Date(now.getTime() + (tick += 1000));
    const load = <K extends "eveningOnly" | "fade" | "moved" | "night" | "taper">(
      offer: Extract<Parameters<typeof answerTimingOffer>[1]["offer"], { kind: K }>,
    ) => ({
      offer,
      anchorKey: "clock:320",
      anchor: { kind: "clock", minutes: ANCHOR } as ReminderAnchor,
    });
    // 3.10: Keep both records the one offer; One is enough turns the evening reminder off.
    await answerTimingOffer(store.db, load({ kind: "taper" }), "keep", next());
    expect([(await readTimingState(store.db)).taper, (await readReminderPrefs(store.db)).types.streak_at_risk]).toEqual([true, true]);
    await answerTimingOffer(store.db, load({ kind: "taper" }), "accept", next());
    expect((await readReminderPrefs(store.db)).types.streak_at_risk).toBe(false);
    await answerTimingOffer(store.db, load({ kind: "eveningOnly" }), "accept", next());
    expect((await readReminderPrefs(store.db)).types.wird_reminder).toBe(false);
    expect((await readTimingState(store.db)).eveningOnly).toBe(true);
    expect((await loadReminderContext(store.db, { now, clock: deviceClock })).input.eveningOnlyPlan).toBe(true);
    await answerTimingOffer(store.db, load({ kind: "fade", at: now, usual: 1200, because: "starts" }), "keep", next());
    expect((await readTimingState(store.db)).fade).toBeNull();
    await answerTimingOffer(
      store.db,
      load({ kind: "fade", at: now, usual: 1200, because: "starts" }),
      "accept",
      next(),
    );
    expect((await readTimingState(store.db)).fade).toEqual({ usual: 1200 });
    await answerTimingOffer(store.db, load({ kind: "night", start: 60 }), "accept", next());
    expect((await readTimingState(store.db)).night).toEqual({ start: 60 });
    await answerTimingOffer(store.db, load({ kind: "moved", at: now }), "keep", next());
    expect((await readTimingState(store.db)).exact).toBe(true);
    const suggestion = { kind: "clock" as const, minutes: 780, anchor: { kind: "clock" as const, minutes: 780 } };
    await answerTimingOffer(
      store.db,
      { offer: { kind: "suggest", suggestion }, anchorKey: "clock:320", anchor: { kind: "clock", minutes: ANCHOR } },
      "accept",
      next(),
    );
    expect((await readReminderPrefs(store.db)).anchor).toEqual({ kind: "clock", minutes: 780 });
    const offers = store.sql.prepare("SELECT key, data FROM engagement_log WHERE kind = 'offer' ORDER BY at, id").all();
    expect(offers.map((row) => [row.key, JSON.parse(String(row.data)).choice])).toEqual([
      ["taper", "keep"],
      ["taper", "accept"],
      ["eveningOnly", "accept"],
      ["fade", "keep"],
      ["fade", "accept"],
      ["night", "accept"],
      ["timing.moved", "keep"],
      ["timing.suggest", "accept"],
    ]);
  });

  it("stops today's fallback cue only for a session toward today's wird, not a make-up for yesterday", async () => {
    const started = async () =>
      (await loadReminderContext(store.db, { now, clock: deviceClock })).input.sessionStartedToday;
    const yesterday = addDays(today, -1);
    const review = (sessionId: string, at: Date, makeupFor: LocalDate | null) =>
      store.db.runAsync(
        `INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days,
          reviewed_at, session_id, local_date, tz, makeup_for)
         VALUES ('chunk:1', 3, 2, ?, 1, 5, 1, 1, ?, ?, ?, 'UTC', ?)`,
        [at.toISOString(), at.toISOString(), sessionId, localDateOf(at), makeupFor],
      );
    // A sitting after midnight that counted for yesterday (D-42).
    const night = deviceClock.at(today, 40);
    await session("night", night);
    await review("night", night, yesterday);
    // A morning make-up for yesterday before C.
    const morning = deviceClock.at(today, Math.min(9 * 60, deviceClock.minutesOf(now)));
    await session("makeup", morning);
    await review("makeup", morning, yesterday);
    expect(await started()).toBe(false);
    // A session whose reviews count for today stops it, as does one with no reviews (listening).
    await session("own", now);
    await review("own", now, null);
    expect(await started()).toBe(true);
    await store.db.runAsync("DELETE FROM review_sessions WHERE id = 'own'");
    expect(await started()).toBe(false);
    await session("listen", now);
    expect(await started()).toBe(true);
  });

  it("stores the sleep time as HH:MM in the synced key and ends the night plan", async () => {
    await updateTimingState(store.db, (state) => ({ ...state, night: { start: 60 } }));
    await writeSleepTime(store.db, 90);
    const row = store.sql.prepare("SELECT value FROM user_settings WHERE key = 'habit_sleep_time'").get();
    expect(row?.value).toBe("01:30");
    expect((await readTimingState(store.db)).night).toBeNull();
    const queued = store.sql
      .prepare("SELECT COUNT(*) AS count FROM sync_queue WHERE row_id = 'habit_sleep_time'")
      .get();
    expect(Number(queued?.count)).toBe(1);
  });

  it("keeps the learned times on this device only", async () => {
    await updateTimingState(store.db, (state) => ({ ...state, fade: { usual: 1200 } }));
    await noteTimingAnchor(store.db, { kind: "clock", minutes: ANCHOR }, now);
    await logEngagement(store.db, { kind: "offer", key: "fade", data: { choice: null } });
    const queued = store.sql
      .prepare("SELECT COUNT(*) AS count FROM sync_queue WHERE row_id LIKE 'device_engagement_timing%'")
      .get();
    expect(Number(queued?.count)).toBe(0);
    await putUserSetting(store.db, "device_engagement_timing", "not json");
    expect(await readTimingState(store.db)).toEqual(DEFAULT_TIMING_STATE);
  });
});

function suggestionFor() {
  return { kind: "clock" as const, minutes: 780, anchor: { kind: "clock" as const, minutes: 780 } };
}

function dayRows(statuses: Record<LocalDate, DayStatus>): HabitDay[] {
  return Object.entries(statuses)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([localDate, status]) => ({ localDate, status, fullMet: false }));
}

function plannerInput(overrides: Partial<PlannerInput> = {}): PlannerInput {
  const streak: Record<LocalDate, DayStatus> = {};
  for (let back = 1; back <= 5; back += 1) streak[addDays(TODAY, -back)] = "done";
  return {
    now: RIYADH.at(TODAY, 3 * 60),
    clock: RIYADH,
    prefs: DEFAULT_REMINDER_PREFS,
    prayers: () => null,
    isRamadan: () => false,
    isRamadanStart: () => false,
    habit: { days: dayRows(streak), pause: null },
    minimum: { pages: 1, minutes: 5 },
    weekStart: 1,
    backoff: 0,
    delivered: [],
    remindLater: null,
    facts: () => ({}),
    random: () => 0,
    ...overrides,
  };
}
