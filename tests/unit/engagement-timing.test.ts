/**
 * Engagement timing learning (3.8, D-49, D-63, D-31), timing-load, engagement_log/lock (2.2, 3.13),
 * pace confirmation (6.11), due-page & surah-now-steady (GR1-05).
 */
import { engagementTimes, type EngagementClockInput } from "@/lib/engagement/clock";
import { firstDuePageOn, readDuePages } from "@/lib/engagement/due-page";
import { taperHolds } from "@/lib/engagement/lifecycle";
import { acquireEngagementLock, ENGAGEMENT_LOCK_TTL_MS, releaseEngagementLock, withEngagementLock } from "@/lib/engagement/lock";
import {
  ENGAGEMENT_LOG_RETENTION_DAYS, logEngagement, pruneEngagementLog, readEngagementLog,
  readLastPickBefore, readPick, readPicks, storePick, type EngagementEvent,
} from "@/lib/engagement/log";
import { confirmPace, observePace } from "@/lib/engagement/pace";
import { writeSettingsLock } from "@/lib/engagement/settings-lock";
import { readSurahNowSteady } from "@/lib/engagement/surah-result";
import {
  anchorShift, DEFAULT_TIMING_STATE, eveningOnlyHolds, fadeConditionHolds, learnedEveningStart,
  learnedMorningOffset, learnedTimingInput, learnTiming, nightSittingStart, offerDue, timingOffer,
  timingStarts, timingSuggestion, usualEveningStart, withLearnedTiming,
  type LearnedTiming, type MorningCue, type OfferInput, type TimingStart,
} from "@/lib/engagement/timing";
import {
  setRoutineEnabled, setExactReminderTime, answerTimingOffer, learningSince, loadTimingContext, noteTimingAnchor, readCountedStarts,
  readTimingState, TIMING_ANCHOR_KEY, updateTimingState, writeSleepTime,
} from "@/lib/engagement/timing-load";
import { putUserSetting } from "@/lib/database/user-settings";
import { addDays, atLocalTime, diffDays, localDateOf, type LocalDate } from "@/lib/habit/dates";
import { toDayMap } from "@/lib/habit/streak";
import type { DayStatus, HabitDay } from "@/lib/habit/types";
import { declareMemorizedPages, loadTodayWird } from "@/lib/hifz/pages";
import { applyPreset, DEFAULT_HIFZ_PLAN, presetOf, readHifzPlan, writeHifzPlan, type HifzPlan } from "@/lib/hifz/plan";
import { pageCardId } from "@/lib/hifz/units";
import { deviceClock, type DayClock } from "@/lib/notifications/clock";
import { eveningSlotAt, sleepAt } from "@/lib/notifications/day-times";
import { planNotifications, type PlannerInput } from "@/lib/notifications/planner";
import { loadReminderContext } from "@/lib/notifications/schedule";
import { readReminderPrefs } from "@/lib/notifications/settings";
import { DEFAULT_REMINDER_PREFS, type ReminderAnchor, type ReminderPrefs } from "@/lib/notifications/types";
import type { DayPrayerTimes } from "@/lib/prayer/times";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";
import { zonedClock } from "@/tests/jest/zoned-clock";

const RIYADH = zonedClock("Asia/Riyadh");
const TODAY: LocalDate = "2026-11-12";
const NOW = RIYADH.at(TODAY, 23 * 60 + 30);
const ANCHOR = 5 * 60 + 20;
const anchorAt = (date: LocalDate) => RIYADH.at(date, ANCHOR);
const NONE: LearnedTiming = { learnedOffset: 0, offset: 0, eveningStart: null, nightStart: null, fadeUsual: null, eveningOnly: false };
const BASE_CLOCK: EngagementClockInput = {
  clock: RIYADH, prayers: () => null, anchor: { kind: "clock", minutes: ANCHOR },
  ramadanAnchor: null, isRamadan: () => false, sleepMinutes: 23 * 60,
};

const starts = (entries: readonly (readonly [number, number])[], clock: DayClock = RIYADH): TimingStart[] =>
  timingStarts(entries.map(([back, m]) => clock.at(addDays(TODAY, -back), m)), clock);
const daily = (count: number, minutes: number, endBack = 0): (readonly [number, number])[] =>
  Array.from({ length: count }, (_, i) => [endBack + count - 1 - i, minutes] as const);
const dayRows = (statuses: Record<LocalDate, DayStatus>): HabitDay[] =>
  Object.entries(statuses).sort(([a], [b]) => (a < b ? -1 : 1)).map(([localDate, status]) => ({ localDate, status, fullMet: false }));
const suggestionFor = () => ({ kind: "clock" as const, minutes: 780, anchor: { kind: "clock" as const, minutes: 780 } });

function plannerInput(overrides: Partial<PlannerInput> = {}): PlannerInput {
  const streak: Record<LocalDate, DayStatus> = {};
  for (let b = 1; b <= 5; b += 1) streak[addDays(TODAY, -b)] = "done";
  return {
    now: RIYADH.at(TODAY, 3 * 60), clock: RIYADH, prefs: DEFAULT_REMINDER_PREFS, prayers: () => null,
    isRamadan: () => false, isRamadanStart: () => false, habit: { days: dayRows(streak), pause: null },
    minimum: { pages: 1, minutes: 5 }, weekStart: 1, backoff: 0, delivered: [], remindLater: null,
    facts: () => ({}), random: () => 0, ...overrides,
  };
}

describe("timing learning (3.8, D-49, D-63, D-31)", () => {
  it("learns morning offset, clamps away from quiet night/second sitting, and learns evening V", () => {
    const off = (list: TimingStart[], since: Date | null = null) => learnedMorningOffset({ starts: list, now: NOW, anchorAt, since });
    expect(off(starts([...daily(3, ANCHOR + 40, 4), ...daily(4, ANCHOR + 200)]))).toBe(0);
    expect(off(starts([...daily(3, ANCHOR + 200, 4), [3, ANCHOR + 40], [2, ANCHOR + 50], [1, ANCHOR + 60], [0, ANCHOR + 70]]))).toBe(45);
    expect(off(starts(daily(7, ANCHOR + 60, 22)))).toBe(0);
    expect(off(starts([...daily(4, ANCHOR + 60, 8), ...daily(7, ANCHOR + 300)]))).toBe(0);
    expect([off(starts(daily(7, ANCHOR + 10))), off(starts(daily(7, ANCHOR + 15))), off(starts(daily(7, ANCHOR + 115)))]).toEqual([0, 5, 90]);
    const list7 = starts(daily(7, ANCHOR + 60));
    expect([off(list7), off(list7, RIYADH.at(addDays(TODAY, -2), 0)), off(list7, RIYADH.at(addDays(TODAY, -3), 0))]).toEqual([50, 0, 50]);

    const shift = anchorShift(BASE_CLOCK, 90);
    expect(RIYADH.minutesOf(shift(TODAY, RIYADH.at(TODAY, 22 * 60)))).toBe(22 * 60 + 30);
    expect(RIYADH.minutesOf(shift(TODAY, RIYADH.at(TODAY, 22 * 60 + 45)))).toBe(22 * 60 + 45);
    expect(RIYADH.minutesOf(anchorShift(BASE_CLOCK, 60)(TODAY, RIYADH.at(TODAY, 3 * 60)))).toBe(3 * 60);
    expect(RIYADH.minutesOf(anchorShift({ ...BASE_CLOCK, sleepMinutes: 21 * 60 + 30 }, 90)(TODAY, RIYADH.at(TODAY, 20 * 60)))).toBe(21 * 60);

    const learned: LearnedTiming = { ...NONE, learnedOffset: 45, offset: 45 };
    expect(RIYADH.minutesOf(engagementTimes(withLearnedTiming(BASE_CLOCK, learned), TODAY).anchorAt)).toBe(ANCHOR + 45);
    expect(RIYADH.minutesOf(engagementTimes(withLearnedTiming({ ...BASE_CLOCK, reviewAnchor: { kind: "clock", minutes: ANCHOR + 30 } }, learned), TODAY).anchorAt)).toBe(ANCHOR);

    const evStarts = starts([...daily(3, 7 * 60, 4), [3, 20 * 60], [2, 20 * 60 + 30], [1, 21 * 60], [0, 21 * 60 + 40]]);
    expect(learnedEveningStart(evStarts, NOW)).toBe(20 * 60 + 45);
    expect(RIYADH.minutesOf(eveningSlotAt(BASE_CLOCK, TODAY, { learnedStart: RIYADH.at(TODAY, 20 * 60 + 45) })!)).toBe(20 * 60 + 25);
    expect(learnedEveningStart(starts([[3, 17 * 60 + 30], [2, 19 * 60 + 45], [1, 22 * 60], [0, 23 * 60 + 50]]), NOW)).toBeNull();
    expect(learnedEveningStart(starts(daily(3, 20 * 60)), NOW)).toBeNull();

    const learnedEv = learnTiming({ starts: starts(daily(5, 19 * 60, 1)), now: RIYADH.at(TODAY, 3 * 60), state: DEFAULT_TIMING_STATE, anchorAt, since: { morning: null, evening: null }, child: false });
    const evSlot = planNotifications(plannerInput(learnedTimingInput(learnedEv, RIYADH))).slots.find((s) => s.localDate === TODAY && s.type === "streak_at_risk");
    expect(RIYADH.minutesOf(evSlot!.at)).toBe(18 * 60 + 40);
  });

  it("handles fade (D-49), evening-only (D-63), night sitters (D-31), exact/child/since, and prayer/clock suggestions", () => {
    const holds = (list: TimingStart[]) => fadeConditionHolds({ starts: list, now: NOW, clock: RIYADH, eveningAt: (d) => eveningSlotAt(BASE_CLOCK, d) });
    expect([
      holds(starts(daily(30, 20 * 60))), holds(starts(daily(25, 20 * 60))), holds(starts(daily(24, 20 * 60))),
      holds(starts(daily(7, 20 * 60, 30))), holds(starts([...daily(7, 20 * 60, 30), [0, 20 * 60]])),
      holds(starts([...daily(7, 20 * 60, 30), [14, 20 * 60], [7, 20 * 60], [0, 20 * 60]])),
      holds(starts(daily(25, 22 * 60 + 15))),
      holds(starts([...daily(28, 20 * 60, 2), [1, 22 * 60 + 15], [0, 22 * 60 + 15]])),
      holds(starts([...daily(28, 20 * 60, 3), [2, 22 * 60 + 15], [1, 22 * 60 + 15], [0, 22 * 60 + 15]])),
    ]).toEqual([true, true, false, false, false, true, false, true, false]);

    expect([usualEveningStart(starts(daily(7, 20 * 60)), NOW), usualEveningStart(starts(daily(3, 20 * 60)), NOW)]).toEqual([20 * 60, null]);
    const fadeAt = (u: number) => RIYADH.minutesOf(engagementTimes(withLearnedTiming(BASE_CLOCK, { ...NONE, fadeUsual: u }), TODAY).fallbackAt!);
    expect([fadeAt(20 * 60), fadeAt(22 * 60 + 15)]).toEqual([21 * 60, 22 * 60 + 30]);

    const fadeInput = learnedTimingInput({ ...NONE, fadeUsual: 20 * 60 }, RIYADH);
    const tonight = (p: ReturnType<typeof planNotifications>) => p.slots.find((s) => s.localDate === TODAY && s.type === "streak_at_risk");
    expect(RIYADH.minutesOf(tonight(planNotifications(plannerInput(fadeInput)))!.at)).toBe(21 * 60);
    const started = planNotifications(plannerInput({ ...fadeInput, sessionStartedToday: true }));
    expect(tonight(started)).toBeUndefined();
    expect(started.slots.some((s) => s.localDate === addDays(TODAY, 1) && s.type === "streak_at_risk")).toBe(true);
    expect(tonight(planNotifications(plannerInput({ sessionStartedToday: true })))).toBeDefined();

    const cue = (b: number, converted = false): MorningCue => ({ at: RIYADH.at(addDays(TODAY, -b), ANCHOR), converted });
    const cues = (n: number) => Array.from({ length: n }, (_, i) => cue(n - i));
    const ev10 = starts([...daily(4, 9 * 60, 14), ...daily(10, 20 * 60)]);
    expect([
      eveningOnlyHolds(cues(14), ev10), eveningOnlyHolds(cues(13), ev10),
      eveningOnlyHolds([...cues(13), cue(0, true)], ev10),
      eveningOnlyHolds(cues(14), starts([...daily(5, 9 * 60, 14), ...daily(9, 20 * 60)])),
      eveningOnlyHolds(cues(14), starts(daily(13, 20 * 60))),
    ]).toEqual([true, false, false, false, false]);

    const hist: Record<LocalDate, DayStatus> = { [addDays(TODAY, -1)]: "done" };
    for (let b = 30; b < 40; b += 1) hist[addDays(TODAY, -b)] = "done";
    const hasEv = (prefs: ReminderPrefs, eveningOnlyPlan?: boolean) =>
      planNotifications(plannerInput({ prefs, habit: { days: dayRows(hist), pause: null }, eveningOnlyPlan })).slots.some((s) => s.localDate === TODAY && s.type === "streak_at_risk");
    const morningOff = { ...DEFAULT_REMINDER_PREFS, types: { ...DEFAULT_REMINDER_PREFS.types, wird_reminder: false } };
    expect([hasEv(DEFAULT_REMINDER_PREFS), hasEv(morningOff, true), hasEv(morningOff), hasEv(DEFAULT_REMINDER_PREFS, true)]).toEqual([false, true, false, false]);

    expect(nightSittingStart(starts([[6, 20 * 60], [5, 21 * 60], [4, 22 * 60], [3, 30], [2, 60], [1, 90], [0, 120]]), NOW)).toBe(75);
    expect(nightSittingStart(starts([[3, 30], [2, 60], [1, 90]]), NOW)).toBeNull();
    const r = sleepAt(withLearnedTiming(BASE_CLOCK, { ...NONE, nightStart: 75 }), TODAY);
    expect([RIYADH.dateOf(r), RIYADH.minutesOf(r)]).toEqual([addDays(TODAY, 1), 2 * 60 + 15]);
    const nightBase = { now: NOW, state: { ...DEFAULT_TIMING_STATE, night: { start: 60 } }, anchorAt, since: { morning: null, evening: null }, child: false };
    expect(learnTiming({ ...nightBase, starts: starts([[3, 120], [2, 150], [1, 180], [0, 150]]) }).nightStart).toBe(150);
    expect(learnTiming({ ...nightBase, starts: [] }).nightStart).toBe(60);

    const mix = starts([...daily(4, 20 * 60, 8), ...daily(7, ANCHOR + 60)]);
    const learnBase = { starts: mix, now: NOW, anchorAt, since: { morning: null, evening: null }, child: false };
    expect(learnTiming({ ...learnBase, state: DEFAULT_TIMING_STATE }).offset).toBe(50);
    expect(learnTiming({ ...learnBase, state: { ...DEFAULT_TIMING_STATE, exact: true } })).toMatchObject({ learnedOffset: 50, offset: 0 });
    expect(learnTiming({ ...learnBase, state: { ...DEFAULT_TIMING_STATE, fade: { usual: 1200 } }, child: true })).toEqual(NONE);

    const rec = { anchor: "clock:320", since: "2026-11-01T00:00:00.000Z", from: "2026-10-01T00:00:00.000Z" };
    expect(learningSince(rec, "clock:320", NOW)).toEqual({ morning: new Date(rec.since), evening: new Date(rec.from) });
    expect(learningSince(rec, "clock:330", NOW)).toEqual({ morning: NOW, evening: new Date(rec.from) });
    expect(learningSince(null, "clock:320", NOW)).toEqual({ morning: NOW, evening: NOW });

    const prayers = (date: LocalDate): DayPrayerTimes => ({
      fajr: RIYADH.at(date, 4 * 60 + 50), sunrise: RIYADH.at(date, 6 * 60 + 10), dhuhr: RIYADH.at(date, 11 * 60 + 45),
      asr: RIYADH.at(date, 14 * 60 + 50), maghrib: RIYADH.at(date, 17 * 60), isha: RIYADH.at(date, 18 * 60 + 30),
    });
    const fajrAnchor: ReminderAnchor = { kind: "prayer", prayer: "fajr", offsetMinutes: 35 };
    const fajrAt = (d: LocalDate) => RIYADH.at(d, 4 * 60 + 85);
    expect(timingSuggestion({
      starts: starts([...daily(3, 6 * 60, 4), [3, 17 * 60 + 25], [2, 17 * 60 + 30], [1, 17 * 60 + 35], [0, 17 * 60 + 40]]),
      now: NOW, clock: RIYADH, anchor: fajrAnchor, prayers, anchorAt: fajrAt, since: null,
    })).toEqual({ kind: "prayer", prayer: "maghrib", anchor: { kind: "prayer", prayer: "maghrib", offsetMinutes: 25 } });
    expect(timingSuggestion({ starts: starts(daily(7, 6 * 60)), now: NOW, clock: RIYADH, anchor: fajrAnchor, prayers, anchorAt: fajrAt, since: null })).toBeNull();
    expect(timingSuggestion({
      starts: starts([[3, 13 * 60], [2, 13 * 60 + 10], [1, 13 * 60 + 20], [0, 13 * 60 + 30]]),
      now: NOW, clock: RIYADH, anchor: { kind: "clock", minutes: ANCHOR }, prayers, anchorAt, since: null,
    })).toEqual({ kind: "clock", minutes: 13 * 60, anchor: { kind: "clock", minutes: 13 * 60 } });
  });

  it("Home timing card: moved announcement, offer priority, taper & cooldowns", () => {
    const base: OfferInput = {
      today: TODAY, child: false, doneToday: true, lifetime: 40, prefs: { enabled: true, wird: true, evening: true },
      anchorKey: "clock:320", state: DEFAULT_TIMING_STATE, learned: NONE, movedAt: null, nightStart: null,
      eveningOnly: false, suggestion: null, fadeDue: null, fade: null, events: [],
    };
    const offer = (date: LocalDate, key: string, choice: string | null): EngagementEvent => ({
      id: `${key}${date}`, kind: "offer", localDate: date, at: `${date}T10:00:00.000Z`, surface: null, slot: null, key, data: { choice },
    });
    const fade = { at: RIYADH.at(TODAY, 21 * 60), usual: 20 * 60 };

    const moved = { ...base, learned: { ...NONE, learnedOffset: 45, offset: 45 }, movedAt: RIYADH.at(TODAY, ANCHOR + 45), doneToday: false };
    const shown = { ...moved, state: { ...DEFAULT_TIMING_STATE, moved: { anchor: "clock:320", date: TODAY } } };
    expect([
      timingOffer(moved)?.kind, timingOffer(shown)?.kind,
      timingOffer({ ...shown, events: [offer(TODAY, "timing.moved", "accept")] }),
      timingOffer({ ...shown, today: addDays(TODAY, 1) }),
      timingOffer({ ...shown, anchorKey: "clock:330" })?.kind,
      timingOffer({ ...moved, state: { ...DEFAULT_TIMING_STATE, exact: true } }),
    ]).toEqual(["moved", "moved", null, null, "moved", null]);

    const all = { ...base, nightStart: 60, eveningOnly: true, suggestion: suggestionFor(), fadeDue: "starts" as const, fade };
    expect([
      timingOffer(all)?.kind, timingOffer({ ...all, nightStart: null })?.kind,
      timingOffer({ ...all, nightStart: null, eveningOnly: false })?.kind,
      timingOffer({ ...all, nightStart: null, eveningOnly: false, suggestion: null })?.kind,
      timingOffer({ ...all, nightStart: null, doneToday: false }),
      timingOffer({ ...all, doneToday: false })?.kind,
    ]).toEqual(["night", "eveningOnly", "suggest", "fade", null, "night"]);

    const fadeOnly = { ...base, fadeDue: "starts" as const, fade };
    expect(timingOffer(fadeOnly)).toMatchObject({ kind: "fade", because: "starts" });
    expect(timingOffer({ ...fadeOnly, fadeDue: "answer" })).toMatchObject({ kind: "fade", because: "answer" });
    expect([
      timingOffer({ ...fadeOnly, lifetime: 7 }), timingOffer({ ...fadeOnly, prefs: { ...base.prefs, evening: false } }),
      timingOffer({ ...fadeOnly, state: { ...DEFAULT_TIMING_STATE, fade: { usual: 1200 } } }),
      timingOffer({ ...base, eveningOnly: true })?.kind,
      timingOffer({ ...base, eveningOnly: true, prefs: { ...base.prefs, wird: false } }),
      timingOffer({ ...base, eveningOnly: true, child: true }),
      timingOffer({ ...base, eveningOnly: true, prefs: { ...base.prefs, enabled: false } }),
    ]).toEqual([null, null, null, "eveningOnly", null, null, null]);

    const taper = { ...base, taperDue: true };
    expect([
      timingOffer(taper)?.kind, timingOffer({ ...taper, fadeDue: "starts" as const, fade })?.kind,
      timingOffer({ ...taper, taperDue: false }), timingOffer({ ...taper, prefs: { ...base.prefs, evening: false } }),
      timingOffer({ ...taper, prefs: { ...base.prefs, wird: false } }), timingOffer({ ...taper, doneToday: false }),
      timingOffer({ ...taper, child: true }), timingOffer({ ...taper, state: { ...DEFAULT_TIMING_STATE, taper: true } }),
      timingOffer({ ...taper, events: [offer(addDays(TODAY, -100), "taper", "keep")] }),
    ]).toEqual(["taper", "fade", null, null, null, null, null, null, null]);

    const steady = (missed: readonly number[], len = 150) => toDayMap(
      Array.from({ length: len }, (_, i) => addDays(TODAY, -len + i))
        .filter((d) => !missed.includes(diffDays(d, TODAY)))
        .map((localDate) => ({ localDate, status: "done" as const, fullMet: false })),
    );
    const restMissed = steady([7, 14, 21, 28, 35, 42, 49]);
    expect([
      taperHolds(steady([]), TODAY), taperHolds(steady([3, 10, 20, 30, 40, 50]), TODAY),
      taperHolds(steady([3, 10, 20, 30, 40, 50, 55]), TODAY), taperHolds(steady([], 100), TODAY),
      taperHolds(restMissed, TODAY),
      taperHolds(restMissed, TODAY, (d) => [7, 14, 21, 28, 35, 42, 49].includes(diffDays(d, TODAY))),
      taperHolds(steady([20, 21, 22, 23, 24, 25], 200), TODAY), taperHolds(steady([20, 40], 200), TODAY),
    ]).toEqual([true, true, false, false, false, true, false, true]);

    expect([
      offerDue([offer(TODAY, "fade", null)], "fade", 90, TODAY),
      offerDue([offer(TODAY, "fade", "keep")], "fade", 90, TODAY),
      offerDue([offer(addDays(TODAY, -89), "fade", "keep")], "fade", 90, TODAY),
      offerDue([offer(addDays(TODAY, -90), "fade", "keep")], "fade", 90, TODAY),
      offerDue([offer(addDays(TODAY, -29), "night", null)], "night", 30, TODAY),
      offerDue([offer(addDays(TODAY, -59), "eveningOnly", "keep")], "eveningOnly", 60, TODAY),
      offerDue([offer(addDays(TODAY, -60), "eveningOnly", "keep")], "eveningOnly", 60, TODAY),
    ]).toEqual([true, false, false, true, false, false, true]);
  });
});

describe("on-device timing-load, engagement_log/lock, pace, due-page & surah-result", () => {
  let store: OutboxDatabase;
  beforeEach(async () => {
    store = await openOutboxDatabase();
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(async () => {
    await store.close();
    jest.restoreAllMocks();
  });

  const now = new Date();
  const today = localDateOf(now);
  const insertSession = async (id: string, started: Date, deleted = false) => {
    const s = started.toISOString();
    await store.db.runAsync(
      `INSERT INTO review_sessions (id, kind, deck_id, started_at, ended_at, duration_ms, local_date, tz, cards_reviewed,
        pages_reviewed, new_lines, clean_pages, errors, minimum_met, full_met, source, created_at, updated_at, deleted_at)
       VALUES (?, 'cards', NULL, ?, ?, 60000, ?, 'UTC', 3, 0, 0, 0, 0, 1, 0, 'app', ?, ?, ?)`,
      [id, s, s, localDateOf(started), s, s, deleted ? s : null],
    );
  };
  const insertDay = async (date: LocalDate, status: DayStatus, sessionId: string | null) => {
    const s = now.toISOString();
    await store.db.runAsync(
      `INSERT INTO habit_days (local_date, status, earned_status, reason, excuse_updated_at, minimum_met, full_met,
        manzil_cycle_completed, source_session_id, credited_through, tz, created_at, updated_at)
       VALUES (?, ?, ?, NULL, NULL, 1, 0, 0, ?, NULL, 'UTC', ?, ?)`,
      [date, status, status === "excused" ? null : status, sessionId, s, s],
    );
  };

  it("uses only counted, permitted history and drops the profile on opt-out or reset", async () => {
    const prefs = { anchor: { kind: "clock" as const, minutes: 840 }, ramadanAnchor: null };
    await noteTimingAnchor(store.db, prefs.anchor, deviceClock.at(addDays(today, -25), 0));
    for (let i = 1; i <= 14; i++) {
      const date = addDays(today, -i);
      await insertSession("routine-" + i, deviceClock.at(date, 900));
      await insertDay(date, "done", "routine-" + i);
    }
    const params = { now, clock: deviceClock, prefs, prayers: () => null, profile: "self" as const };
    const load = async () => (await loadTimingContext(store.db, params)).routineFor?.(today);
    expect(await load()).toMatchObject({ strong: true, center: deviceClock.at(today, 900) });
    expect((await loadTimingContext(store.db, { ...params, profile: "child" })).routineFor).toBeUndefined();
    expect(
      (await loadTimingContext(store.db, { ...params, plannedCues: new Map([[today, "work"]]) })).routineFor?.(today),
    ).toBeNull();
    await setExactReminderTime(store.db, true);
    expect(await load()).toBeUndefined();
    await setExactReminderTime(store.db, false);
    await setRoutineEnabled(store.db, false);
    expect(await load()).toBeUndefined();
    await setRoutineEnabled(store.db, true);
    expect(await load()).toBeNull();
    expect(
      store.sql.prepare("SELECT COUNT(*) AS n FROM sync_queue WHERE row_id LIKE 'device_engagement_%'").get()?.n,
    ).toBe(0);
  });

  it("timing-load: counted starts, anchor record, learned offset, offers, fallback stop, sleep sync, device-only", async () => {
    const at = (b: number, m: number) => deviceClock.at(addDays(today, -b), m);
    await insertSession("s1", at(3, 6 * 60));
    await insertSession("s2", at(2, 7 * 60));
    await insertSession("s3", at(1, 8 * 60));
    await insertSession("s4", at(1, 9 * 60), true);
    await insertSession("s5", at(4, 10 * 60));
    await insertDay(addDays(today, -3), "done", "s1");
    await insertDay(addDays(today, -2), "made_up", "s2");
    await insertDay(addDays(today, -1), "earned_back", "s3");
    await insertDay(addDays(today, -5), "done", "s4");
    await insertDay(addDays(today, -6), "done", "!offapp:x");
    expect(await readCountedStarts(store.db, at(30, 0))).toEqual([at(3, 6 * 60), at(2, 7 * 60), at(1, 8 * 60)].map((v) => v.toISOString()));

    await noteTimingAnchor(store.db, { kind: "clock", minutes: ANCHOR }, new Date("2026-11-01T00:00:00.000Z"));
    await noteTimingAnchor(store.db, { kind: "clock", minutes: ANCHOR }, new Date("2026-11-05T00:00:00.000Z"));
    const readAnchor = () => JSON.parse(String(store.sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(TIMING_ANCHOR_KEY)?.value));
    expect(readAnchor()).toEqual({ zone: Intl.DateTimeFormat().resolvedOptions().timeZone, anchor: "clock:320", since: "2026-11-01T00:00:00.000Z", from: "2026-11-01T00:00:00.000Z" });
    await noteTimingAnchor(store.db, { kind: "clock", minutes: 6 * 60 }, new Date("2026-11-08T00:00:00.000Z"));
    expect(readAnchor()).toEqual({ zone: Intl.DateTimeFormat().resolvedOptions().timeZone, anchor: "clock:360", since: "2026-11-08T00:00:00.000Z", from: "2026-11-01T00:00:00.000Z" });

    // Sleep time sync & device-only state
    await updateTimingState(store.db, (st) => ({ ...st, night: { start: 60 }, fade: { usual: 1200 } }));
    await writeSleepTime(store.db, 90);
    expect(store.sql.prepare("SELECT value FROM user_settings WHERE key = 'habit_sleep_time'").get()?.value).toBe("01:30");
    expect((await readTimingState(store.db)).night).toBeNull();
    expect(Number(store.sql.prepare("SELECT COUNT(*) AS count FROM sync_queue WHERE row_id = 'habit_sleep_time'").get()?.count)).toBe(1);
    await logEngagement(store.db, { kind: "offer", key: "fade", data: { choice: null } });
    expect(Number(store.sql.prepare("SELECT COUNT(*) AS count FROM sync_queue WHERE row_id LIKE 'device_engagement_timing%'").get()?.count)).toBe(0);
    await putUserSetting(store.db, "device_engagement_timing", "not json");
    expect(await readTimingState(store.db)).toEqual(DEFAULT_TIMING_STATE);
  });

  it("timing-load: learns offset in context, applies all offer answers, and stops fallback only for today's sessions", async () => {
    const prefs = await readReminderPrefs(store.db);
    await noteTimingAnchor(store.db, prefs.anchor, deviceClock.at(addDays(today, -10), 0));
    for (let b = 1; b <= 5; b += 1) {
      await insertSession(`o${b}`, deviceClock.at(addDays(today, -b), ANCHOR + 60));
      await insertDay(addDays(today, -b), "done", `o${b}`);
    }
    expect((await loadTimingContext(store.db, { now, clock: deviceClock, prefs, prayers: () => null, profile: "self" })).learned.offset).toBe(50);
    const rem = await loadReminderContext(store.db, { now, clock: deviceClock });
    expect([rem.input.learnedOffsetMinutes, rem.input.sessionStartedToday]).toEqual([50, false]);

    const yesterday = addDays(today, -1);
    const review = (sid: string, when: Date, makeupFor: LocalDate | null) => store.db.runAsync(
      `INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at, session_id, local_date, tz, makeup_for)
       VALUES ('chunk:1', 3, 2, ?, 1, 5, 1, 1, ?, ?, ?, 'UTC', ?)`,
      [when.toISOString(), when.toISOString(), sid, localDateOf(when), makeupFor],
    );
    await insertSession("night", deviceClock.at(today, 40));
    await review("night", deviceClock.at(today, 40), yesterday);
    const morning = deviceClock.at(today, Math.min(9 * 60, deviceClock.minutesOf(now)));
    await insertSession("makeup", morning);
    await review("makeup", morning, yesterday);
    expect((await loadReminderContext(store.db, { now, clock: deviceClock })).input.sessionStartedToday).toBe(false);
    await insertSession("own", now);
    await review("own", now, null);
    expect((await loadReminderContext(store.db, { now, clock: deviceClock })).input.sessionStartedToday).toBe(true);
    await store.db.runAsync("DELETE FROM review_sessions WHERE id = 'own'");
    expect((await loadReminderContext(store.db, { now, clock: deviceClock })).input.sessionStartedToday).toBe(false);
    await insertSession("listen", now);
    expect((await loadReminderContext(store.db, { now, clock: deviceClock })).input.sessionStartedToday).toBe(true);

    await updateTimingState(store.db, (st) => ({ ...st, exact: true }));
    expect((await loadTimingContext(store.db, { now, clock: deviceClock, prefs, prayers: () => null, profile: "self" })).learned).toMatchObject({ learnedOffset: 50, offset: 0 });
    expect((await loadReminderContext(store.db, { now, clock: deviceClock })).input.learnedOffsetMinutes).toBe(0);

    let tick = 0;
    const next = () => new Date(now.getTime() + (tick += 1000));
    const load = (offer: Parameters<typeof answerTimingOffer>[1]["offer"]) => ({ offer, anchorKey: "clock:320", anchor: { kind: "clock", minutes: ANCHOR } as ReminderAnchor });
    await answerTimingOffer(store.db, load({ kind: "taper" }), "keep", next());
    expect([(await readTimingState(store.db)).taper, (await readReminderPrefs(store.db)).types.streak_at_risk]).toEqual([true, true]);
    await answerTimingOffer(store.db, load({ kind: "taper" }), "accept", next());
    expect((await readReminderPrefs(store.db)).types.streak_at_risk).toBe(false);
    await answerTimingOffer(store.db, load({ kind: "eveningOnly" }), "accept", next());
    expect([(await readReminderPrefs(store.db)).types.wird_reminder, (await readTimingState(store.db)).eveningOnly, (await loadReminderContext(store.db, { now, clock: deviceClock })).input.eveningOnlyPlan]).toEqual([false, true, true]);
    await answerTimingOffer(store.db, load({ kind: "fade", at: now, usual: 1200, because: "starts" }), "keep", next());
    expect((await readTimingState(store.db)).fade).toBeNull();
    await answerTimingOffer(store.db, load({ kind: "fade", at: now, usual: 1200, because: "starts" }), "accept", next());
    expect((await readTimingState(store.db)).fade).toEqual({ usual: 1200 });
    await answerTimingOffer(store.db, load({ kind: "night", start: 60 }), "accept", next());
    expect((await readTimingState(store.db)).night).toEqual({ start: 60 });
    await answerTimingOffer(store.db, load({ kind: "moved", at: now }), "keep", next());
    expect((await readTimingState(store.db)).exact).toBe(true);
    await answerTimingOffer(store.db, load({ kind: "suggest", suggestion: suggestionFor() }), "accept", next());
    expect((await readReminderPrefs(store.db)).anchor).toEqual({ kind: "clock", minutes: 780 });
    const logged = store.sql.prepare("SELECT key, data FROM engagement_log WHERE kind = 'offer' ORDER BY at, id").all();
    expect(logged.map((r) => [r.key, JSON.parse(String(r.data)).choice])).toEqual([
      ["taper", "keep"], ["taper", "accept"], ["eveningOnly", "accept"], ["fade", "keep"],
      ["fade", "accept"], ["night", "accept"], ["timing.moved", "keep"], ["timing.suggest", "accept"],
    ]);
  });

  it("engagement_log picks/pruning/filtering, engagement_lock TTL/contention, and legacy schema migration", async () => {
    const T = new Date("2026-11-20T10:00:00.000Z");
    const d = localDateOf(T);
    await storePick(store.db, { surface: "notification", date: d, slot: "evening", key: "notifTGainZ3", now: T });
    await storePick(store.db, { surface: "widget", date: d, slot: "2026-11-20T18:00", key: "w.calm.z2", now: T });
    expect(await readPick(store.db, { surface: "notification", date: d, slot: "evening" })).toBe("notifTGainZ3");
    await storePick(store.db, { surface: "notification", date: d, slot: "evening", key: "notifTGainZ5", now: T });
    expect(await readPick(store.db, { surface: "notification", date: d, slot: "evening" })).toBe("notifTGainZ5");
    expect((await readPicks(store.db, "notification", d)).map((p) => p.key)).toEqual(["notifTGainZ5"]);
    expect(await readPick(store.db, { surface: "home", date: d, slot: "evening" })).toBeNull();

    for (const [off, slot, key] of [[-40, "clip.a06", "A06b"], [-30, "clip.a06", "A06"], [-1, "done", "se.z.done3"], [0, "clip.a06", "A06b"]] as const) {
      await storePick(store.db, { surface: "session", date: addDays(d, off), slot, key, now: T });
    }
    expect(await readLastPickBefore(store.db, { surface: "session", slot: "clip.a06", before: d })).toBe("A06");
    expect(await readLastPickBefore(store.db, { surface: "home", slot: "clip.a06", before: d })).toBeNull();

    await store.db.runAsync("DELETE FROM engagement_log");
    const kept = new Date(T.getTime() - ENGAGEMENT_LOG_RETENTION_DAYS * 86_400_000);
    const old = new Date(T.getTime() - (ENGAGEMENT_LOG_RETENTION_DAYS + 1) * 86_400_000);
    await logEngagement(store.db, { kind: "motivation", data: { answer: "a1" }, now: old });
    await logEngagement(store.db, { kind: "motivation_skip", now: kept });
    await storePick(store.db, { surface: "home", date: addDays(d, -200), slot: "open", key: "home.open", now: old });
    await pruneEngagementLog(store.db, T);
    expect((await readEngagementLog(store.db)).map((r) => r.kind)).toEqual(["motivation_skip"]);

    await logEngagement(store.db, { kind: "offer", key: "calm", data: { choice: null, source: "motivation" }, now: T });
    await logEngagement(store.db, { kind: "open", data: { open: true }, now: T });
    expect(await readEngagementLog(store.db, { kinds: ["offer"], since: d })).toEqual([
      expect.objectContaining({ kind: "offer", key: "calm", data: { choice: null, source: "motivation" }, localDate: d }),
    ]);

    expect(await acquireEngagementLock(store.db, "foreground", T)).toBe(true);
    expect(await acquireEngagementLock(store.db, "background", T)).toBe(false);
    expect(await acquireEngagementLock(store.db, "foreground", new Date(T.getTime() + 60_000))).toBe(true);
    await releaseEngagementLock(store.db, "foreground");
    expect(await acquireEngagementLock(store.db, "background", T)).toBe(true);
    await releaseEngagementLock(store.db, "background");
    expect(await acquireEngagementLock(store.db, "killed", T)).toBe(true);
    expect(await acquireEngagementLock(store.db, "foreground", new Date(T.getTime() + ENGAGEMENT_LOCK_TTL_MS - 1))).toBe(false);
    expect(await acquireEngagementLock(store.db, "foreground", new Date(T.getTime() + ENGAGEMENT_LOCK_TTL_MS + 1))).toBe(true);
    await releaseEngagementLock(store.db, "foreground");

    const work = jest.fn(async () => {
      expect(await withEngagementLock(store.db, "background", async () => "ran", T)).toBeNull();
      return "done";
    });
    expect(await withEngagementLock(store.db, "foreground", work, T)).toBe("done");
    expect(work).toHaveBeenCalledTimes(1);
    await expect(withEngagementLock(store.db, "foreground", async () => { throw new Error("plan failed"); }, T)).rejects.toThrow("plan failed");
    expect(await store.db.getFirstAsync("SELECT COUNT(*) AS n FROM engagement_lock")).toEqual({ n: 0 });

    const legacy = await openOutboxDatabase((sql) => {
      sql.exec(`
        CREATE TABLE notification_log (id TEXT PRIMARY KEY, type TEXT NOT NULL, template_id TEXT NOT NULL, local_date TEXT NOT NULL, scheduled_for TEXT NOT NULL, os_id TEXT, delivered_at TEXT, opened_at TEXT, converted INTEGER NOT NULL DEFAULT 0, cancelled_at TEXT);
        INSERT INTO notification_log (id, type, template_id, local_date, scheduled_for) VALUES ('n1', 'wird_reminder', '3', '2026-11-19', '2026-11-19T05:00:00.000Z');
      `);
    });
    try {
      const tables = await legacy.db.getAllAsync<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('engagement_log', 'engagement_lock', 'excuse_detail') ORDER BY name");
      expect(tables.map((r) => r.name)).toEqual(["engagement_lock", "engagement_log", "excuse_detail"]);
      expect(await legacy.db.getFirstAsync("SELECT id FROM notification_log")).toEqual({ id: "n1" });
      const idx = await legacy.db.getAllAsync<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'engagement_log' AND name LIKE 'idx_%' ORDER BY name");
      expect(idx.map((r) => r.name)).toEqual(["idx_engagement_log_kind_date", "idx_engagement_log_pick"]);
    } finally {
      await legacy.close();
    }
  });

  it("pace confirmation: restores changed pace/preset while preserving anchor, honors lock/concurrent edit/thresholds", async () => {
    const small = { ...DEFAULT_HIFZ_PLAN, newPerDay: 0.5 };
    const large = { ...small, newPerDay: 1 };
    await writeHifzPlan(store.db, small);
    expect(await observePace(store.db, small, false)).toBeNull();
    await writeHifzPlan(store.db, large);
    const rev1 = await observePace(store.db, large, false);
    expect(rev1?.field).toBe("newPerDay");
    await confirmPace(store.db, rev1!, false);
    const anchor1 = { kind: "clock" as const, minutes: 720 };
    await writeHifzPlan(store.db, { ...large, anchor: anchor1 });
    expect(await confirmPace(store.db, rev1!, true)).toBe(true);
    expect(await readHifzPlan(store.db)).toMatchObject({ newPerDay: 0.5, anchor: anchor1 });

    let plan = { ...DEFAULT_HIFZ_PLAN, method: "review_only" as const, cycleDays: 30 };
    await writeHifzPlan(store.db, plan);
    await observePace(store.db, plan, true);
    plan = { ...plan, cycleDays: 20 };
    await writeHifzPlan(store.db, plan);
    expect(await observePace(store.db, plan, true)).toBeNull();
    plan = { ...plan, cycleDays: 10 };
    await writeHifzPlan(store.db, plan);
    const rev2 = await observePace(store.db, plan, true);
    expect(rev2?.field).toBe("cycleDays");
    await writeSettingsLock(store.db, true);
    expect(await confirmPace(store.db, rev2!, true)).toBe(false);
    await writeSettingsLock(store.db, false);
    await writeHifzPlan(store.db, { ...plan, cycleDays: 12 });
    expect(await confirmPace(store.db, rev2!, true)).toBe(false);
    expect((await readHifzPlan(store.db))?.cycleDays).toBe(12);

    const adult = applyPreset(DEFAULT_HIFZ_PLAN, "part_time_adult");
    const fullTime = applyPreset(adult, "full_time");
    await writeHifzPlan(store.db, adult);
    expect(await observePace(store.db, adult, false)).toBeNull();
    await writeHifzPlan(store.db, fullTime);
    const rev3 = await observePace(store.db, fullTime, false);
    expect(rev3?.field).toBe("newPerDay");
    const anchor2 = { kind: "clock" as const, minutes: 1200 };
    await writeHifzPlan(store.db, { ...fullTime, anchor: anchor2 });
    expect(await confirmPace(store.db, rev3!, true)).toBe(true);
    const saved = await readHifzPlan(store.db);
    expect(saved).toMatchObject({ newPerDay: adult.newPerDay, cycleDays: adult.cycleDays, recentDays: adult.recentDays, recentEvery: adult.recentEvery, dailyBudgetMin: adult.dailyBudgetMin, anchor: anchor2 });
    expect(presetOf(saved!)).toBe("part_time_adult");
    expect(await observePace(store.db, saved!, false)).toBeNull();

    let std = { ...DEFAULT_HIFZ_PLAN, cycleDays: 30 };
    await writeHifzPlan(store.db, std);
    expect(await observePace(store.db, std, false)).toBeNull();
    std = { ...std, cycleDays: 20 };
    await writeHifzPlan(store.db, std);
    expect(await observePace(store.db, std, false)).toBeNull();
    std = { ...std, cycleDays: 10 };
    await writeHifzPlan(store.db, std);
    const rev4 = await observePace(store.db, std, false);
    expect(rev4?.field).toBe("cycleDays");
    expect(await confirmPace(store.db, rev4!, true)).toBe(true);
    expect((await readHifzPlan(store.db))?.cycleDays).toBe(20);
  });

  it("firstDuePageOn & readDuePages: null cases, read-only parity, suspended/deleted filtering, and multi-day forecast", async () => {
    const D: LocalDate = "2026-11-20";
    const PLAN: HifzPlan = { ...DEFAULT_HIFZ_PLAN, cycleDays: 10, newPerDay: 0, method: "review_only" };
    const ins = store.sql.prepare("INSERT INTO quran_text (surah, ayah, text_uthmani, text_clean, v2_page) VALUES (?, ?, 'x', 'x', ?)");
    for (let p = 1; p <= 20; p += 1) { const s = p === 1 ? 1 : p <= 11 ? 2 : 3; ins.run(s, p * 2, p); ins.run(s, p * 2 + 1, p); }
    const at = atLocalTime(D, 600);

    expect(await firstDuePageOn(store.db, D, { now: at })).toBeNull();
    await writeHifzPlan(store.db, PLAN);
    expect(await firstDuePageOn(store.db, D, { now: at })).toBeNull();
    await declareMemorizedPages(store.db, { pages: [1, 2, 3], cycleDays: 10, now: atLocalTime(addDays(D, -20), 600) });
    expect(await firstDuePageOn(store.db, addDays(D, -1), { now: at })).toBeNull();
    await writeHifzPlan(store.db, { ...PLAN, unit: "ayah" });
    expect(await firstDuePageOn(store.db, D, { now: at })).toBeNull();

    // Read-only parity & suspended/deleted drop
    const s2 = await openOutboxDatabase();
    try {
      const ins2 = s2.sql.prepare("INSERT INTO quran_text (surah, ayah, text_uthmani, text_clean, v2_page) VALUES (?, ?, 'x', 'x', ?)");
      for (let p = 1; p <= 20; p += 1) { const s = p === 1 ? 1 : p <= 11 ? 2 : 3; ins2.run(s, p * 2, p); ins2.run(s, p * 2 + 1, p); }
      await writeHifzPlan(s2.db, PLAN);
      await declareMemorizedPages(s2.db, { pages: Array.from({ length: 20 }, (_, i) => i + 1), cycleDays: 10, now: atLocalTime(addDays(D, -12), 600) });
      const before = s2.statements.length;
      const early = await firstDuePageOn(s2.db, D, { now: at });
      expect(s2.statements.slice(before).filter((q) => /^\s*(INSERT|UPDATE|DELETE)/i.test(q))).toEqual([]);
      const wird = (await loadTodayWird(s2.db, at))!;
      expect(wird.todo.length).toBeGreaterThan(2);
      const first = wird.todo[0].page;
      const expected = { page: first, surah: first === 1 ? 1 : first <= 11 ? 2 : 3, pages: wird.todo.length };
      expect([early, await firstDuePageOn(s2.db, D, { now: at })]).toEqual([expected, expected]);

      const [p1, p2] = wird.todo;
      s2.sql.prepare("UPDATE study_cards SET suspended_at = ? WHERE id = ?").run(at.toISOString(), p1.cardId);
      s2.sql.prepare("UPDATE study_cards SET deleted_at = ? WHERE id = ?").run(at.toISOString(), p2.cardId);
      const wird2 = (await loadTodayWird(s2.db, at))!;
      expect(wird2.todo.map((p) => p.page)).not.toContain(p1.page);
      expect(wird2.todo.map((p) => p.page)).not.toContain(p2.page);
      const p3 = wird2.todo[0].page;
      expect(await firstDuePageOn(s2.db, D, { now: at })).toEqual({ page: p3, surah: p3 === 1 ? 1 : p3 <= 11 ? 2 : 3, pages: wird2.todo.length });
    } finally {
      await s2.close();
    }

    const s3 = await openOutboxDatabase();
    try {
      const ins3 = s3.sql.prepare("INSERT INTO quran_text (surah, ayah, text_uthmani, text_clean, v2_page) VALUES (?, ?, 'x', 'x', ?)");
      for (let p = 1; p <= 20; p += 1) { const s = p === 1 ? 1 : p <= 11 ? 2 : 3; ins3.run(s, p * 2, p); ins3.run(s, p * 2 + 1, p); }
      await writeHifzPlan(s3.db, PLAN);
      await declareMemorizedPages(s3.db, { pages: Array.from({ length: 20 }, (_, i) => i + 1), cycleDays: 10, now: atLocalTime(addDays(D, -2), 600) });
      const dates = [1, 2, 3, 4, 5].map((n) => addDays(D, n));
      const forecast = await readDuePages(s3.db, dates, { now: at });
      expect(forecast.size).toBeGreaterThan(0);
      for (const date of dates) {
        const wird = (await loadTodayWird(s3.db, atLocalTime(date, 600)))!;
        if (wird.todo.length === 0) expect(forecast.get(date)).toBeUndefined();
        else expect(forecast.get(date)).toMatchObject({ page: wird.todo[0].page, pages: wird.todo.length });
      }
    } finally {
      await s3.close();
    }
  });

  it("readSurahNowSteady: lifted weak page, incomplete/deleted surah, already steady, and intra-session stumble", async () => {
    const seed = (s: OutboxDatabase) => {
      const qt = s.sql.prepare("INSERT INTO quran_text (surah, ayah, text_uthmani, text_clean, v2_page) VALUES (?, ?, 'x', 'x', ?)");
      for (const r of [[1, 1, 1], [2, 1, 2], [2, 2, 3], [3, 1, 3], [3, 2, 4]] as const) qt.run(...r);
      const sc = s.sql.prepare(`INSERT INTO study_cards (id, deck_id, due, stability, difficulty, elapsed_days, scheduled_days, learning_steps, reps, lapses, state, created_at, updated_at) VALUES (?, 'hifz-pages', '2026-11-30T00:00:00.000Z', 1, 5, 0, 0, 0, 1, 0, 2, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')`);
      for (const p of [1, 2, 3, 4]) sc.run(pageCardId(p));
    };
    const grade = (s: OutboxDatabase, page: number, rating: number, at: string, session: string | null) =>
      s.sql.prepare(`INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at, session_id) VALUES (?, ?, 2, '2026-12-01T00:00:00.000Z', 1, 5, 0, 1, ?, ?)`).run(pageCardId(page), rating, at, session);

    seed(store);
    grade(store, 2, 3, "2026-11-10T08:00:00.000Z", "old");
    grade(store, 3, 1, "2026-11-10T08:05:00.000Z", "old");
    grade(store, 3, 3, "2026-11-20T08:00:00.000Z", "s1");
    expect(await readSurahNowSteady(store.db, "s1")).toBe(2);

    const runFresh = async (fn: (s: OutboxDatabase) => Promise<void>) => {
      const s = await openOutboxDatabase();
      try { seed(s); await fn(s); } finally { await s.close(); }
    };
    await runFresh(async (s) => {
      grade(s, 3, 1, "2026-11-10T08:05:00.000Z", "old");
      grade(s, 3, 4, "2026-11-20T08:00:00.000Z", "s1");
      expect(await readSurahNowSteady(s.db, "s1")).toBeNull();
      grade(s, 2, 2, "2026-11-11T08:00:00.000Z", "old");
      expect(await readSurahNowSteady(s.db, "s1")).toBeNull();
      s.sql.prepare("UPDATE study_cards SET deleted_at = '2026-11-12T00:00:00.000Z' WHERE id = ?").run(pageCardId(2));
      grade(s, 2, 3, "2026-11-20T08:01:00.000Z", "s1");
      expect(await readSurahNowSteady(s.db, "s1")).toBeNull();
    });
    await runFresh(async (s) => {
      grade(s, 1, 3, "2026-11-10T08:00:00.000Z", "old");
      grade(s, 1, 4, "2026-11-20T08:00:00.000Z", "s1");
      expect(await readSurahNowSteady(s.db, "s1")).toBeNull();
      grade(s, 2, 1, "2026-11-10T08:00:00.000Z", "old");
      expect([await readSurahNowSteady(s.db, "s1"), await readSurahNowSteady(s.db, null), await readSurahNowSteady(s.db, "nothing")]).toEqual([null, null, null]);
    });
    await runFresh(async (s) => {
      grade(s, 1, 3, "2026-11-10T08:00:00.000Z", "old");
      grade(s, 1, 1, "2026-11-20T08:00:00.000Z", "s1");
      grade(s, 1, 3, "2026-11-20T08:10:00.000Z", "s1");
      expect(await readSurahNowSteady(s.db, "s1")).toBeNull();
    });
  });
});
