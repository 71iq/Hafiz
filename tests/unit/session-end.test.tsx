import React, { type ReactElement } from "react";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { SessionHabitCards, useCommitmentLabel } from "@/components/habit/SessionHabitCards";
import { SessionNextStep, useNextStudyStep } from "@/components/habit/SessionNextStep";
import type { AppDatabase } from "@/lib/database/types";
import { graceEarnedOn } from "@/lib/engagement/facts";
import { fullWeekKey } from "@/lib/engagement/missed-moments";
import type { MonthGoal } from "@/lib/engagement/month";
import {
  cardSettledWithoutRemaining,
  GRACE_MOMENT_KEY,
  KHATM_KEY,
  khatmStateOf,
  NO_OFFERS,
  sessionEndModel,
  type SessionEndContext,
} from "@/lib/engagement/session-end";
import { afterHeldWork, noteSessionEnded, subscribeSessionSettled } from "@/lib/engagement/session-end-hold";
import { addDays, atLocalTime } from "@/lib/habit/dates";
import { isStreakMilestone } from "@/lib/habit/milestones";
import { DEFAULT_WIRD_MINIMUM } from "@/lib/habit/minimum";
import { celebratedKey } from "@/lib/habit/settings";
import type { HabitDay } from "@/lib/habit/types";
import { strings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";
import { loadReviewSittingAhead } from "@/lib/notifications/review-today";
import { readReminderPrefs } from "@/lib/notifications/settings";
import { DEFAULT_ANCHOR } from "@/lib/notifications/types";
import type { DailyQueue } from "@/lib/study/daily-queue";
import { DAILY_SESSION_HREF, loadStudyState, type StudyState } from "@/lib/study/resolve";
import { deferred } from "@/tests/jest/async";
import {
  SE_TODAY,
  seContext,
  seOverview,
  seResult,
  seRun,
  seShownBefore,
} from "@/tests/jest/session-end-fixture";

jest.mock("@/lib/settings/context", () => ({ useSettings: () => ({ isDark: false }) }));
jest.mock("@/components/notifications/ReminderPromptCard", () => ({
  ReminderPromptCard: ({ body }: { body: string | null }) => {
    const { Text } = jest.requireActual<typeof import("react-native")>("react-native");
    return <Text>{body ?? "permission"}</Text>;
  },
  useReminderOffer: () => false,
}));
jest.mock("@/components/habit/WidgetOfferCard", () => ({ WidgetOfferCard: () => null }));
const mockLoad = jest.fn();
const mockRecordOffer = jest.fn(async (..._args: unknown[]) => undefined);
const mockRecordIntention = jest.fn(async (..._args: unknown[]) => undefined);
const mockCelebrations = jest.fn(async (..._args: unknown[]) => undefined);
const mockPostpone = jest.fn(async (..._args: unknown[]) => undefined);
const mockSaveReason = jest.fn(async (..._args: unknown[]) => undefined);
const mockSpeech = jest.fn(async (..._args: unknown[]) => undefined);
const mockPoolClip = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock("@/lib/engagement/session-end-load", () => ({
  ...jest.requireActual<typeof import("@/lib/engagement/session-end-load")>("@/lib/engagement/session-end-load"),
  loadSessionEndContext: (...args: unknown[]) => mockLoad(...args),
  rememberSessionSpeech: (...args: unknown[]) => mockSpeech(...args),
  rememberSessionPoolClip: (...args: unknown[]) => mockPoolClip(...args),
  recordCelebrations: (...args: unknown[]) => mockCelebrations(...args),
  rememberSessionNotes: jest.fn(async () => undefined),
  recordSessionOffer: (...args: unknown[]) => mockRecordOffer(...args),
  recordIntention: (...args: unknown[]) => mockRecordIntention(...args),
  postponeGoalOffer: (...args: unknown[]) => mockPostpone(...args),
  saveReason: (...args: unknown[]) => mockSaveReason(...args),
}));
jest.mock("@/lib/habit/queries", () => ({
  ...jest.requireActual<typeof import("@/lib/habit/queries")>("@/lib/habit/queries"),
  setStreakGoal: jest.fn(async () => undefined),
}));
jest.mock("@/lib/notifications/settings", () => ({
  ...jest.requireActual<typeof import("@/lib/notifications/settings")>("@/lib/notifications/settings"),
  readReminderPrefs: jest.fn(),
}));
jest.mock("@/lib/notifications/review-today", () => ({ loadReviewSittingAhead: jest.fn() }));
jest.mock("@/lib/study/resolve", () => ({
  ...jest.requireActual<typeof import("@/lib/study/resolve")>("@/lib/study/resolve"),
  loadStudyState: jest.fn(),
}));

const EN = strings.en as Readonly<Record<string, string>>;
const METRICS = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } };
const withSafeArea = (node: ReactElement) => <SafeAreaProvider initialMetrics={METRICS}>{node}</SafeAreaProvider>;

const OLD: HabitDay = { localDate: "2026-01-01", status: "done", fullMet: false };
const steady = (length: number, extra: HabitDay[] = []) => [OLD, ...seRun(SE_TODAY, length), ...extra];
const model = (days: HabitDay[], context: Partial<SessionEndContext> = {}, result = {}, settings = {}) => {
  const overview = seOverview(days, { settings });
  const celebrated = context.celebrated ?? seShownBefore(overview, context.language ?? "en");
  return sessionEndModel(seResult(overview, result), seContext({ celebratedRead: true, ...context, celebrated }));
};
const shownPlus = (days: HabitDay[], extra: readonly string[], settings = {}): ReadonlySet<string> =>
  new Set([...seShownBefore(seOverview(days, { settings })), ...extra]);
const graceLength = () =>
  Array.from({ length: 30 }, (_, i) => i + 8).find(
    (n) => !isStreakMilestone(n) && graceEarnedOn(steady(n), SE_TODAY, seOverview(steady(n)).settings.rules),
  )!;
const lineKeys = (m: ReturnType<typeof model>) => m.card?.lines.map((l) => l.key) ?? [];
const lineTexts = (m: ReturnType<typeof model>) => m.card?.lines.map((l) => l.text) ?? [];
const baseMonth = (extra: Partial<MonthGoal> = {}): MonthGoal => ({
  id: "g:2026-12", calendar: "gregorian", month: 12, year: 2026, first: "2026-12-01", last: "2026-12-31",
  percent: 80, planned: 10, target: 8, count: 8, need: 0, met: true, stillPossible: true, left: 0,
  finishStrong: null, firstDay: false, ...extra,
});

describe("session-end model: moments, celebrations, one-mention and D-55 offers", () => {
  it("handles done, full, hafiz full + 10th full milestone, plain words, kept-day and no-review-left states", () => {
    const fullDays = [...steady(16).slice(0, -1), { localDate: SE_TODAY, status: "done" as const, fullMet: true }];
    const fullHz = model(fullDays, { remaining: 0 }, {}, { hafiz: true });
    expect(fullHz.keys).toContain("se.fullHz");
    expect(fullHz.zayt?.clip).toBe("A06c");
    const minHz = model(steady(16), { remaining: 3 }, {}, { hafiz: true });
    expect(minHz.keys).not.toContain("se.fullHz");
    expect(minHz.keys).not.toContain("se.fullMilestone");

    const earlierFull = Array.from({ length: 9 }, (_, i) => ({ localDate: addDays("2026-01-01", i), status: "done" as const, fullMet: true }));
    const tenthDays = [...earlierFull, ...steady(16).slice(1, -1), { localDate: SE_TODAY, status: "done" as const, fullMet: true }];
    const tenth = model(tenthDays, { remaining: 0 }, {}, { hafiz: true });
    expect(tenth.keys.filter((k) => k === "se.fullMilestone")).toHaveLength(1);
    expect(lineTexts(tenth)).toContain("Full wird days: 10!");
    expect(model(tenthDays, { remaining: 0, notesSeen: { "fullRevision.10": SE_TODAY } }, {}, { hafiz: true }).keys).not.toContain("se.fullMilestone");
    expect(model(tenthDays, { remaining: 0 }).keys).not.toContain("se.fullMilestone");

    const withTalks = model(seRun(SE_TODAY, 1));
    const plain = model(seRun(SE_TODAY, 1), {}, {}, { zaytTalks: false });
    expect(plain.zayt).toMatchObject({ clip: withTalks.zayt?.clip, speech: null });
    expect(plain.card?.title.key).toBe(withTalks.card?.title.key);

    const done = model(steady(20));
    expect(done).toMatchObject({ moment: "done", zayt: { clip: "A06", animation: "A06", card: "result" } });
    expect(done.card?.title.key).toBe("se.done");
    expect(done.card?.eyebrow?.text).toBe("Day 20");
    expect(lineKeys(done)).toContain("se.lifetime");
    expect(done.zayt?.speech?.key).toMatch(/^se\.z\.done\d+$/);

    const full = model(steady(20), { remaining: 0 });
    expect(full.card?.title.key).toBe("se.full");
    expect(full.zayt).toMatchObject({ clip: "A06c", animation: "A06c", firstWeekDay: null });
    expect(full.zayt?.speech?.key).toMatch(/^se\.z\.full\d$/);

    expect(model(steady(20), { remaining: 3, pages: { done: 2, total: 5 } }).card?.title).toEqual({
      key: "se.kept", text: "Today counts. Reviewed 2 of 5 pages.",
    });
    for (const showStreak of [true, false]) {
      const kept = model(steady(20), { remaining: 3, pages: null }, {}, { showStreak });
      expect(kept.card?.title).toEqual({ key: "se.kept.plain", text: "Today counts. More of today's plan is left." });
      expect(JSON.stringify(kept.card)).not.toMatch(/safe/i);
    }
    for (const pages of [null, { done: 0, total: 0 }]) {
      const m = model(steady(20), { remaining: 1, pages });
      expect(m.card?.title.key).toBe("se.kept.plain");
      expect(m.card?.title.text).not.toMatch(/review/i);
      expect(model(steady(20), { remaining: 1, pages, language: "ar" }).card?.title.text).not.toMatch(/مراجعة/);
    }
  });

  it("handles totals, steady surah, milestones, pool clip parity/alternation, near/eve, lifetime tier and month goal", () => {
    const withTotals = model(steady(20), { totals: { pages: 3, minutes: 12, newLines: 5 }, surahNowSteady: "Surah al-Mulk" });
    expect(lineTexts(withTotals)).toEqual(expect.arrayContaining([
      "Reviewed: 3 pages, in 12 minutes.", "New: 5 lines, plus your review.", "Surah al-Mulk is steady again.",
    ]));
    expect(lineTexts(model(steady(20), { language: "ar", totals: { pages: 3, minutes: 12, newLines: 0 }, surahNowSteady: "سورة الملك" }))).toContain("عادت سورة الملك ثابتة في الحفظ.");
    expect(model(steady(20), { totals: { pages: 3, minutes: 12, newLines: 0 }, surahNowSteady: null }).keys).not.toContain("se.result.surah");

    const thirty = model(steady(30));
    expect(thirty.card).toMatchObject({ title: { text: "30 days in a row!" }, celebration: true });
    expect(thirty.keys).not.toContain("se.milestone.next");
    expect(thirty.zayt?.clip).toBe("A07");
    const key30 = celebratedKey(addDays(SE_TODAY, -29), 30);
    expect(thirty.celebrations).toContain(key30);
    expect(model(steady(30), { celebrated: shownPlus(steady(30), [key30]) })).toMatchObject({ card: { celebration: false }, zayt: { clip: "A06" } });

    const p20 = model(steady(20));
    expect(p20.zayt).toMatchObject({ clip: "A06", animation: "A06", lifetimeTier: 1 });
    expect(p20.poolClip).toBe("A06");
    expect(model(steady(21)).zayt).toMatchObject({ clip: "A06b", animation: "A06b" });
    const later = model(steady(22), { poolClip: { today: null, before: p20.poolClip } });
    expect(later).toMatchObject({ poolClip: "A06b", zayt: { clip: "A06b", animation: "A06b" } });
    expect(model(steady(23), { poolClip: { today: null, before: "A06b" } }).zayt?.clip).toBe("A06");
    expect(model(steady(22), { poolClip: { today: "A06", before: "A06" } }).zayt?.clip).toBe("A06");
    expect(model(steady(20), { remaining: 0 }).poolClip).toBeNull();

    expect(lineTexts(model(steady(28)))).toContain("2 days to a 30-day streak.");
    expect(lineTexts(model(steady(29)))).toContain("Tomorrow could be day 30.");
    expect(lineKeys(model(steady(29), {}, {}, { showStreak: false }))).not.toContain("se.eve");

    const life10 = model([...seRun(addDays(SE_TODAY, -40), 3), ...seRun(SE_TODAY, 7)]);
    expect(lineKeys(life10)).toEqual(expect.arrayContaining(["se.lifetimeMilestone", "se.grow.1"]));
    expect(life10.zayt).toMatchObject({ clip: "A07", animation: "A07", lifetimeTier: 1, speech: { key: "se.z.tier" } });
    expect(life10.celebrations).toContain(celebratedKey("life", 10));

    const monthMet = model(steady(20), { month: baseMonth() });
    expect(monthMet.card?.title.key).toBe("se.month.met");
    expect(monthMet.zayt).toMatchObject({ clip: "A07", sound: "glint" });
    expect(monthMet.zayt?.speech?.key).toMatch(/^se\.z\.month\d$/);
    expect(monthMet.card?.month?.line.text).toBe("This month: 8 of 8 wird days.");
    expect(monthMet.celebrations).toContain(celebratedKey("g:2026-12", "met"));
    expect(model(steady(20), { month: baseMonth({ count: 5, need: 3, met: false }) }).card?.month).toMatchObject({
      line: { text: "This month: 5 of 8 wird days." }, progress: 5 / 8,
    });
  });

  it("handles off-app milestones, make-up, earned back, first week, return, partial, extraDone, expect, rest and struggle", () => {
    const yesterday = addDays(SE_TODAY, -1);
    const offAppDays = [OLD, ...seRun(addDays(SE_TODAY, -2), 6), { localDate: yesterday, status: "done" as const, fullMet: false, offApp: true }, { localDate: SE_TODAY, status: "done" as const, fullMet: false }];
    const offApp = model(offAppDays);
    expect(offApp.card?.title).toEqual({ key: "se.offappMilestone", text: "Your practice away from Hafiz brought your streak to 7 days!" });
    expect(offApp.zayt?.clip).toBe("A07");
    const offKey = celebratedKey(addDays(SE_TODAY, -7), 7);
    expect(offApp.celebrations).toContain(offKey);
    expect(model(offAppDays, { celebrated: shownPlus(offAppDays, [offKey]) }).card?.title.key).toBe("se.done");
    const oldOffApp = [OLD, ...seRun(addDays(SE_TODAY, -10), 6), { localDate: addDays(SE_TODAY, -9), status: "done" as const, fullMet: false, offApp: true }, ...seRun(SE_TODAY, 9)];
    expect(model(oldOffApp).card?.title.key).not.toBe("se.offappMilestone");

    const madeUpDays = [OLD, ...seRun(addDays(SE_TODAY, -2), 19), { localDate: yesterday, status: "made_up" as const, fullMet: false }];
    const madeUpEv = { kind: "made_up" as const, madeUpDay: yesterday, length: 20 };
    expect(model(madeUpDays, {}, { event: madeUpEv })).toMatchObject({ card: { title: { key: "se.madeUp" } }, zayt: { clip: "A08" } });
    expect(model(madeUpDays, { now: atLocalTime(SE_TODAY, 120) }, { event: madeUpEv }).card?.title.text).toBe(
      `Counted for ${new Date(`${yesterday}T12:00:00`).toLocaleDateString("en", { weekday: "long" })}.`,
    );
    expect(model([...madeUpDays, { localDate: SE_TODAY, status: "done", fullMet: false }], {}, { event: madeUpEv }).card?.title.key).toBe("se.madeUp.both");

    const madeUpMile = model(
      [OLD, ...seRun(addDays(SE_TODAY, -2), 5), { localDate: yesterday, status: "made_up" as const, fullMet: false }, { localDate: SE_TODAY, status: "done" as const, fullMet: false }],
      {},
      { event: { kind: "made_up", madeUpDay: yesterday, length: 6 } },
    );
    expect(madeUpMile).toMatchObject({ card: { title: { text: "Your streak reached 7 days!" } }, zayt: { clip: "A07" } });
    expect(madeUpMile.celebrations).toContain(celebratedKey(addDays(SE_TODAY, -6), 7));

    expect(model(steady(20), {}, { event: { kind: "earned_back", length: 20, restoredDays: 1 } })).toMatchObject({
      card: { title: { text: "Your streak of 20 days is back." } }, zayt: { clip: "A08s", animation: "A08s" },
    });

    expect([1, 2, 3, 4, 5, 6, 7].map((n) => model(seRun(SE_TODAY, n)).card?.title.key)).toEqual([
      "se.first1", "se.first2", "se.first3", "se.first4", "se.first5", "se.first6", "se.first7",
    ]);
    const hidden = { showStreak: false };
    const firstHidden = model(seRun(SE_TODAY, 1), {}, {}, hidden);
    expect(firstHidden.card?.title.text).not.toMatch(/streak/i);
    expect(lineKeys(firstHidden)).not.toContain("se.first1.rules");
    const restored = model(steady(20), {}, { event: { kind: "earned_back", length: 20, restoredDays: 1 } }, hidden);
    expect(restored.card?.title.text).not.toMatch(/streak/i);
    expect(restored.moment).not.toBe("earnBack");

    const day1 = model(seRun(SE_TODAY, 1));
    expect(lineKeys(day1)).toContain("se.first1.rules");
    expect(day1.zayt).toMatchObject({ clip: "A20", animation: "A20", firstWeekDay: 1, speech: { key: "se.z.first1" } });
    expect(model(seRun(SE_TODAY, 5)).zayt).toMatchObject({ clip: "A20", firstWeekDay: 5 });
    expect(model(seRun(SE_TODAY, 3)).zayt).toMatchObject({ clip: "A07", speech: { key: "se.z.first3" } });
    expect(model(seRun(SE_TODAY, 7)).zayt).toMatchObject({ clip: "A07", firstWeekDay: 7 });
    expect(model([...seRun(addDays(SE_TODAY, -2), 2), { localDate: yesterday, status: "grace", fullMet: false }, { localDate: SE_TODAY, status: "done", fullMet: false }]).card?.title.text).toBe(
      "A grace day covered yesterday. This is your day 3.",
    );

    const lighter = { minimum: { pages: 0.5, minutes: 3 }, until: yesterday, previous: DEFAULT_WIRD_MINIMUM };
    const lighterOv = seOverview([OLD, ...seRun(addDays(SE_TODAY, -2), 20)], { now: atLocalTime(SE_TODAY, 9 * 60), settings: { showZayt: false, storedMinimum: DEFAULT_WIRD_MINIMUM, lighter } });
    expect(lighterOv.streak.makeUpPending).toBe(true);
    const tally = { pageUnits: 0, countedMs: 2 * 60_000, memorizeStep: false };
    expect(sessionEndModel(seResult(lighterOv, { event: null }), seContext({ tally, planUnit: "ayah" })).card?.title.text).toBe(
      "Done today: 2 minutes. Left for a wird day: 1 minute.",
    );

    const ret = model([...seRun("2026-11-01", 9), { localDate: SE_TODAY, status: "done", fullMet: false }]);
    expect(ret.card?.title.text).toBe("Welcome back! You have 10 wird days, and today is one of them.");
    expect(ret.zayt).toMatchObject({ clip: "A21", animation: "A21" });
    expect(ret.zayt?.speech?.key).toMatch(/^se\.z\.return\d$/);
    expect(lineKeys(ret)).not.toContain("se.lifetimeMilestone");
    expect(lineKeys(ret)).not.toContain("se.lifetime");
    expect(ret.celebrations).toContain(celebratedKey("life", 10));

    const partialOv = seOverview([OLD, ...seRun(yesterday, 20)]);
    const partial = sessionEndModel(seResult(partialOv, { event: null }), seContext({ tally, planUnit: "ayah" }));
    expect(partial).toMatchObject({ moment: "partial", zayt: null, speech: { slot: "partial", line: partial.card?.title } });
    expect(partial.card?.title.text).toMatch(/3 minutes/);
    expect(sessionEndModel(seResult(seOverview(partialOv.days, { settings: { showZayt: false } }), { event: null }), seContext({ tally, planUnit: "ayah" })).card?.title.text).toBe(
      "Done today: 2 minutes. Left for a wird day: 3 minutes.",
    );

    expect(model(steady(20), {}, { event: null })).toMatchObject({ card: { title: { key: "se.extraDone" } }, offer: null });

    const d35 = seRun(SE_TODAY, 35);
    const exp = model(d35);
    expect(lineKeys(exp)).toContain("se.expect");
    expect(exp.firstShown).toContain("expect");
    expect(lineKeys(model(d35, { notesSeen: { expect: "2026-12-01" } }))).not.toContain("se.expect");

    expect(model(steady(20), {}, { durationMs: 50 * 60_000 })).toMatchObject({ rest: true, zayt: { card: "rest", animation: "A11" } });
    const hard = { againCount: 5, total: 10 };
    expect(model(steady(20), {}, hard)).toMatchObject({ struggle: true, zayt: { clip: "A10", card: "result", sound: "drop" } });
    expect(model(steady(30), {}, hard).zayt?.clip).toBe("A07");
    expect(model(steady(20), {}, { ...hard, durationMs: 50 * 60_000 }).zayt?.clip).toBe("A11");
  });

  it("handles grace earned, first-grace glint, khatm states, and full week", () => {
    const length = graceLength();
    const first = model(steady(length));
    expect(first).toMatchObject({ moment: "grace", zayt: { clip: "A08s", sound: "glint", slot: "graceEarned" } });
    expect(first.card?.eyebrow?.text).toBe(`Day ${length}`);
    expect(first.card?.grace?.key).toBe("se.graceEarned");
    expect(first.card?.grace?.text).toMatch(/^Grace day earned! You hold \d now\.$/);
    expect(first.zayt?.speech?.key).toMatch(/^se\.z\.grace\d$/);
    expect(first.celebrations).toContain(GRACE_MOMENT_KEY);
    expect(model(steady(length - 1)).card?.grace).toBeNull();
    expect(model(steady(length), {}, {}, { showStreak: false }).card?.grace ?? null).toBeNull();
    expect(model(steady(length), {}, {}, { showStreak: false }).moment).not.toBe("grace");
    expect(model(steady(length), { language: "ar" }).card?.grace?.text).toMatch(/^يوم سماح جديد لك! أيام السماح لديك: [٠-٩]+\.$/);

    const later = model(steady(length), { celebrated: shownPlus(steady(length), [GRACE_MOMENT_KEY]) });
    expect(later.moment).toBe("done");
    expect(later.card?.grace?.key).toBe("se.graceEarned");
    expect(["A06", "A06b"]).toContain(later.zayt?.clip);
    expect(later.zayt?.sound).toBe("drop");
    expect(later.celebrations).not.toContain(GRACE_MOMENT_KEY);

    const khatm = model(steady(20), { khatm: "first" }, {}, { hafiz: true });
    expect(khatm.khatm).toMatchObject({ title: { key: "se.khatm.memorized", text: "You finished memorizing the Quran." }, dua: { key: "se.khatm.dua" } });
    expect(khatm.card?.title.key).toBe("se.done");
    expect(JSON.stringify(khatm.card)).not.toMatch(/se\.khatm/);
    expect(khatm.celebrations).toContain(KHATM_KEY);
    expect(khatm.offer).toBeNull();
    expect(model(steady(20), { khatm: "first", language: "ar" }, {}, { hafiz: true }).khatm?.title.text).toBe("أتممت حفظ القرآن.");
    expect(model(steady(20), { khatm: "held" }, {}, { hafiz: true })).toMatchObject({ khatm: null, celebrations: expect.arrayContaining([KHATM_KEY]) });
    expect(model(steady(20), {}, {}, { hafiz: true }).celebrations).not.toContain(KHATM_KEY);
    expect(model(steady(20), { khatm: "first" }, { event: null }, { hafiz: true })).toMatchObject({
      khatm: { title: { key: "se.khatm.memorized" }, dua: { key: "se.khatm.dua" } }, card: { title: { key: "se.extraDone" } },
    });

    const none = new Set<string>();
    expect(khatmStateOf({ hafiz: true, celebrated: none, declaredWhole: false, completedHere: true })).toBe("first");
    expect(khatmStateOf({ hafiz: true, celebrated: none, declaredWhole: false, completedHere: false })).toBe("held");
    expect(khatmStateOf({ hafiz: true, celebrated: none, declaredWhole: true, completedHere: true })).toBe("held");
    expect(khatmStateOf({ hafiz: false, celebrated: none, declaredWhole: false, completedHere: true })).toBeNull();
    expect(khatmStateOf({ hafiz: true, celebrated: new Set([KHATM_KEY]), declaredWhole: false, completedHere: true })).toBeNull();

    const week = model(steady(20), {}, {}, { weekStart: 5 });
    expect(week).toMatchObject({ moment: "week", zayt: { clip: "A20", firstWeekDay: 6, sound: "drop" }, card: { title: { key: "se.done" } } });
    expect(lineKeys(week)).toContain("se.week");
    expect(model(steady(20)).moment).toBe("done");
    expect(model(steady(4), {}, {}, { weekStart: 5 }).moment).not.toBe("week");
    expect(lineTexts(model(steady(20), { language: "ar" }, {}, { weekStart: 5 }))).toContain("أسبوع كامل من أيام الوِرد.");
  });

  const said = (m: ReturnType<typeof model>) =>
    [m.card?.eyebrow?.text, m.card?.title.text, m.card?.grace?.text, ...lineTexts(m), m.zayt?.speech?.text, m.card?.month?.line.text]
      .filter((t): t is string => !!t).join(" | ");
  const count = (text: string, fig: string) => text.split(fig).length - 1;

  it.each([
    [100, "en", "100", "100 days in a row!"], [100, "ar", "١٠٠", "١٠٠ يوم على التوالي!"],
    [365, "en", "365", "365 days in a row!"], [365, "ar", "٣٦٥", "٣٦٥ يومًا على التوالي!"],
  ] as const)("names day %i once in the title with no next stop (%s)", (days, language, figure, title) => {
    const goal = { target: 500, start: addDays(SE_TODAY, -(days + 30)) };
    const m = model(seRun(SE_TODAY, days), { language }, {}, { goal });
    expect(m.card?.title.text).toBe(title);
    expect(count(said(m), figure)).toBe(1);
    for (const k of ["habitGoalProgress", "se.milestone.next", "se.lifetimeMilestone", "se.lifetime", "se.z.milestone4"]) {
      expect([...lineKeys(m), ...m.keys]).not.toContain(k);
    }
    expect(m.keys.some((k) => k.startsWith("se.grow."))).toBe(true);
    expect(said(m)).not.toMatch(/hundred|مئة/i);
    expect(m.celebrations).toEqual(expect.arrayContaining([celebratedKey(addDays(SE_TODAY, -(days - 1)), days), celebratedKey("life", days)]));
  });

  it("deduplicates running goal progress and restores owed milestones and full weeks (GR2-02)", () => {
    const before = model(steady(30), {}, {}, { goal: { target: 50, start: addDays(SE_TODAY, -60) } });
    expect(before.card?.title.text).toBe("30 days in a row!");
    expect(lineKeys(before)).not.toContain("habitGoalProgress");
    expect(count(said(before), "30")).toBe(1);
    const later = model(steady(30), {}, {}, { goal: { target: 50, start: addDays(SE_TODAY, -9) } });
    expect(lineKeys(later)).toContain("habitGoalProgress");
    expect(said(later)).toContain("Goal: day 10 of 50");

    const d32 = steady(32);
    const k30 = celebratedKey(addDays(SE_TODAY, -31), 30);
    const without30 = new Set([...seShownBefore(seOverview(d32))].filter((i) => i !== k30));
    const owed = model(d32, { celebrated: without30 });
    expect(owed).toMatchObject({ card: { title: { text: "On Tuesday, your streak reached 30 days!" } }, zayt: { clip: "A07" } });
    expect(owed.celebrations).toContain(k30);
    expect(model(d32, { celebrated: without30, language: "ar" }).card?.title.text).toBe("يوم الثلاثاء بلغت سلسلتك ٣٠ يومًا!");
    expect(model(d32, { celebrated: new Set([...without30, k30]) }).card?.title.key).toBe("se.done");
    expect(model(d32, { celebrated: without30, celebratedRead: false }).card?.title.key).toBe("se.done");

    const d30 = steady(30);
    const k30Today = celebratedKey(addDays(SE_TODAY, -29), 30);
    const extraOwed = model(d30, { celebrated: seShownBefore(seOverview(d30)) }, { event: null });
    expect(extraOwed).toMatchObject({ moment: "milestone", card: { title: { text: "30 days in a row!" } }, zayt: { clip: "A07" } });
    expect(extraOwed.celebrations).toContain(k30Today);
    expect(model(d30, { celebrated: new Set([...seShownBefore(seOverview(d30)), k30Today]) }, { event: null }).card?.title.key).toBe("se.extraDone");

    const ws4 = { weekStart: 4 };
    const weekKey = fullWeekKey(addDays(SE_TODAY, -7));
    const withoutWeek = new Set([...seShownBefore(seOverview(steady(20), { settings: ws4 }))].filter((i) => i !== weekKey));
    const owedWeek = model(steady(20), { celebrated: withoutWeek }, {}, ws4);
    expect(owedWeek.moment).toBe("week");
    expect(lineKeys(owedWeek)).toContain("se.week");
    expect(owedWeek.celebrations).toContain(weekKey);
    expect(model(steady(20), {}, {}, { weekStart: 5 }).celebrations).toContain(fullWeekKey(addDays(SE_TODAY, -6)));
  });

  it("enforces the D-55 offer queue, caps, reason, listener and intention wording", () => {
    const offers = (extra: Partial<SessionEndContext["offers"]>) => ({ offers: { ...NO_OFFERS, anchor: DEFAULT_ANCHOR, ...extra } });
    const all = { permission: { number: 1, action: "request" as const, anchor: DEFAULT_ANCHOR }, widget: true, calendarShown: false, listener: "Sara" };
    expect(model(seRun(SE_TODAY, 1), offers(all)).offer).toBe("permission");
    expect(model(seRun(SE_TODAY, 1), offers({ ...all, permission: null })).offer).toBe("intention");
    expect(model(seRun(SE_TODAY, 4), offers({ ...all, permission: null })).offer).toBe("widget");
    expect(model(seRun(SE_TODAY, 6), offers(all)).offer).toBeNull();
    expect(model(seRun(SE_TODAY, 7), offers(all)).offer).toBe("goal");
    expect(model(seRun(SE_TODAY, 3), offers(all)).offer).toBe("intention");
    expect(model(steady(20), offers({ calendarShown: false })).offer).toBe("calendar");
    expect(model(steady(20), offers({})).offer).toBe("goal");
    expect(model(steady(20), { remaining: 0, ...offers({ listener: "Sara" }) }, {}, { goal: { target: 30, start: "2026-12-01" } }).offer).toBe("listener");

    expect(model(steady(20), offers({ shownToday: true })).offer).toBeNull();
    expect(model(steady(20), offers({}), { durationMs: 50 * 60_000 }).offer).toBeNull();
    expect(model(steady(20), offers({}), { againCount: 5 }).offer).toBeNull();
    expect(model(steady(30), offers({ calendarShown: false })).offer).toBeNull();
    expect(model(steady(20), offers({ goalLaterUntil: addDays(SE_TODAY, 1) })).offer).toBeNull();
    expect(model(steady(20), offers({ goalLaterUntil: SE_TODAY })).offer).toBe("goal");
    expect(model(steady(20), offers({}), {}, { showStreak: false }).offer).toBeNull();

    const listener = (extra: Partial<SessionEndContext["offers"]>, s = {}) =>
      model(steady(20), { remaining: 0, ...offers({ listener: "Sara", ...extra }) }, {}, { goal: { target: 30, start: "2026-12-01" }, ...s });
    expect(listener({ listenerShownOn: addDays(SE_TODAY, -6) }).offer).toBeNull();
    expect(listener({ listenerShownOn: addDays(SE_TODAY, -7) }).offer).toBe("listener");
    expect(listener({}).listener?.text).toBe("Recite this page to ⁨Sara⁩ this week?");
    expect(listener({}, { profile: "child" }).offer).toBeNull();

    const askTwo = { number: 2, action: "request" as const, anchor: DEFAULT_ANCHOR };
    expect(model(seRun(SE_TODAY, 2), offers({ reasonDone: false })).reason?.starters).toHaveLength(4);
    expect(model(seRun(SE_TODAY, 2), offers({ reasonDone: false, permission: askTwo })).offer).toBe("reason");
    expect(model(seRun(SE_TODAY, 2), offers({ reasonDone: true, permission: askTwo })).offer).toBe("permission");
    expect(model(seRun(SE_TODAY, 2), offers({ reasonDone: false, permission: askTwo }), {}, { profile: "child" }).offer).toBe("permission");
    expect(model(seRun(SE_TODAY, 2), offers({ reasonDone: false }), {}, { profile: "child" }).offer).toBe("intention");
    expect(model(seRun(SE_TODAY, 2), offers({ reasonDone: true })).offer).toBe("intention");
    expect(model(seRun(SE_TODAY, 5), offers({ reasonDone: false })).offer).toBe("intention");
    expect(model(seRun(SE_TODAY, 3), offers({ reasonDone: true, permission: askTwo })).offer).toBe("intention");
    expect(model(seRun(SE_TODAY, 4), offers({ reasonDone: true, permission: askTwo, widget: true })).offer).toBe("permission");

    const tomorrow = model(seRun(SE_TODAY, 2), offers({}));
    expect(tomorrow.intention).toMatchObject({ title: { text: "Tomorrow" }, forDate: addDays(SE_TODAY, 1) });
    expect(tomorrow.intention?.options.map((o) => o.line.text)).toEqual([
      "Tomorrow after Fajr, in sha' Allah", "After breakfast, in sha' Allah", "After work or school, in sha' Allah",
      "After dinner, in sha' Allah", "After Isha, in sha' Allah", "Before bed, in sha' Allah", "Another time", "Not sure yet",
    ]);
    const yesterday = addDays(SE_TODAY, -1);
    const madeUpAt = (mins: number, extra: Partial<SessionEndContext["offers"]> = {}) =>
      model([...seRun(addDays(SE_TODAY, -2), 1), { localDate: yesterday, status: "made_up", fullMet: false }], { now: atLocalTime(SE_TODAY, mins), ...offers(extra) }, { event: { kind: "made_up", madeUpDay: yesterday, length: 2 } });
    const early = madeUpAt(270);
    expect(early.offer).toBe("intention");
    expect(early.intention).toMatchObject({ title: null, forDate: SE_TODAY });
    expect(early.intention?.options[0].line.text).toBe("Today's wird after Fajr, in sha' Allah");
    expect(early.intention?.options.some((o) => /Tomorrow/.test(o.line.text))).toBe(false);
    expect(madeUpAt(900).offer).toBeNull();
    const clock = { anchor: { kind: "clock" as const, minutes: 20 * 60 } };
    expect(madeUpAt(900, clock).intention?.options[0].line.text).toBe("Today's wird at 8:00 PM, in sha' Allah");
    expect(madeUpAt(900, { anchor: { kind: "clock", minutes: 7 * 60 } }).offer).toBeNull();
    expect(madeUpAt(900, { anchorTodayAt: atLocalTime(SE_TODAY, 16 * 60) }).offer).toBe("intention");
    expect(madeUpAt(900, { ...clock, anchorTodayAt: atLocalTime(SE_TODAY, 14 * 60) }).offer).toBeNull();

    expect(model(seRun(SE_TODAY, 2), offers({ anchor: { kind: "clock", minutes: 7 * 60 } })).intention?.options[0].line.text).toBe("Tomorrow at 7:00 AM, in sha' Allah");
    expect(model(seRun(SE_TODAY, 2), { language: "ar", ...offers({}) }).intention?.options.find((o) => o.id === "event:dinner")?.line.text).toBe("بعد وجبة العشاء إن شاء الله");
  });
});

describe("SessionHabitCards", () => {
  const db = {} as AppDatabase;
  const renderCards = (input: ReturnType<typeof seResult>, lang: "en" | "ar" = "en", safeArea = false) => {
    const node = <SessionHabitCards input={input} db={db} language={lang} isDark={false} s={strings[lang]} />;
    return render(safeArea ? withSafeArea(node) : node);
  };

  beforeEach(() => {
    mockLoad.mockReset();
    for (const fn of [mockRecordOffer, mockRecordIntention, mockCelebrations, mockPostpone, mockSaveReason, mockSpeech, mockPoolClip]) fn.mockClear();
  });

  it("waits for context, shows result, records offer once, and records intention selection", async () => {
    const load = deferred<unknown>();
    mockLoad.mockReturnValue(load.promise);
    const input = seResult(seOverview(seRun(SE_TODAY, 2)));
    const view = renderCards(input);
    expect(screen.queryByText(EN["se.first2"])).toBeNull();
    await act(async () => load.resolve({ widgetRung: null, context: seContext({ offers: { ...NO_OFFERS, anchor: DEFAULT_ANCHOR } }) }));
    expect(screen.getByText(EN["se.first2"])).toBeTruthy();
    expect(screen.getByText("Tomorrow")).toBeTruthy();
    expect(mockRecordOffer).toHaveBeenCalledWith(db, "intention", "shown", SE_TODAY);
    fireEvent.press(screen.getByText("After dinner, in sha' Allah"));
    expect(mockRecordIntention).toHaveBeenCalledWith(db, { choice: "event:dinner", forDate: addDays(SE_TODAY, 1) });
    expect(screen.queryByText("Another time")).toBeNull();
    view.rerender(<SessionHabitCards input={input} db={db} language="en" isDark={false} s={strings.en} />);
    expect(mockRecordOffer).toHaveBeenCalledTimes(2);
  });

  it("renders first stage with hold release, waits when title depends on remaining, and releases hold on unmount (GR2-03)", async () => {
    const stage = deferred<unknown>();
    let onCard: ((v: unknown) => void) | undefined;
    mockLoad.mockImplementation((_db: unknown, _input: unknown, opts: { onCard?: (v: unknown) => void }) => { onCard = opts.onCard; return stage.promise; });
    const input = seResult(seOverview(seRun(SE_TODAY, 2)));
    let held = true;
    const view = renderCards(input);
    void afterHeldWork().then(() => (held = false));
    await act(async () => undefined);
    expect(held).toBe(true);

    const card = seContext({ offers: { ...NO_OFFERS, shownToday: true } });
    await act(async () => onCard?.({ widgetRung: null, context: card }));
    expect(screen.getByText(EN["se.first2"])).toBeTruthy();
    expect(screen.queryByText("Tomorrow")).toBeNull();
    expect(mockSpeech).toHaveBeenCalledTimes(1);
    expect(mockRecordOffer).not.toHaveBeenCalled();
    expect(held).toBe(false);

    await act(async () => stage.resolve({ widgetRung: null, context: { ...card, offers: { ...NO_OFFERS, anchor: DEFAULT_ANCHOR } } }));
    expect(screen.getByText("Tomorrow")).toBeTruthy();
    expect(mockRecordOffer).toHaveBeenCalledWith(db, "intention", "shown", SE_TODAY);
    expect(mockSpeech).toHaveBeenCalledTimes(1);
    view.unmount();

    // Unsettled card waits for remaining
    mockSpeech.mockClear();
    const keptStage = deferred<unknown>();
    mockLoad.mockImplementation((_db: unknown, _input: unknown, opts: { onCard?: (v: unknown) => void }) => { onCard = opts.onCard; return keptStage.promise; });
    const keptInput = seResult(seOverview(steady(20)));
    const keptCard = seContext({ pages: { done: 2, total: 5 }, celebrated: seShownBefore(keptInput.overview!), celebratedRead: true, offers: { ...NO_OFFERS, shownToday: true } });
    expect(cardSettledWithoutRemaining(keptInput, keptCard)).toBe(false);
    const v2 = renderCards(keptInput);
    await act(async () => onCard?.({ widgetRung: null, context: keptCard }));
    expect(screen.queryByText(/2 of 5/)).toBeNull();
    expect(mockSpeech).not.toHaveBeenCalled();
    await act(async () => keptStage.resolve({ widgetRung: null, context: { ...keptCard, remaining: 3, offers: NO_OFFERS } }));
    expect(screen.getByText(sessionEndModel(keptInput, { ...keptCard, remaining: 3 }).card!.title.text)).toBeTruthy();
    v2.unmount();

    // Unmount releases hold
    mockLoad.mockReturnValue(new Promise(() => undefined));
    held = true;
    const v3 = renderCards(seResult(seOverview(steady(20))));
    void afterHeldWork().then(() => (held = false));
    await act(async () => undefined);
    expect(held).toBe(true);
    v3.unmount();
    await act(async () => undefined);
    expect(held).toBe(false);
  });

  it("holds Home's refresh until celebration write and final stage complete (B3-FIX H1, D)", async () => {
    const written = deferred<undefined>();
    mockCelebrations.mockImplementationOnce(() => written.promise);
    mockLoad.mockResolvedValue({ widgetRung: null, context: seContext() });
    const refreshHome = jest.fn();
    const stop = subscribeSessionSettled(refreshHome);
    const v1 = renderCards(seResult(seOverview(steady(30))));
    noteSessionEnded();
    await act(async () => undefined);
    expect(screen.getByText("30 days in a row!")).toBeTruthy();
    expect(refreshHome).not.toHaveBeenCalled();
    await act(async () => written.resolve(undefined));
    expect(refreshHome).toHaveBeenCalledTimes(1);
    v1.unmount();

    const value = { widgetRung: null, context: seContext() };
    const finish = deferred<typeof value>();
    mockLoad.mockImplementationOnce((_db: unknown, _input: unknown, opts: { onCard?: (c: typeof value) => void }) => {
      opts.onCard?.(value);
      return finish.promise;
    });
    const v2 = renderCards(seResult(seOverview(steady(30))));
    noteSessionEnded();
    await act(async () => undefined);
    expect(screen.getByText("30 days in a row!")).toBeTruthy();
    expect(mockCelebrations).toHaveBeenCalled();
    expect(refreshHome).toHaveBeenCalledTimes(1);
    await act(async () => finish.resolve(value));
    expect(refreshHome).toHaveBeenCalledTimes(2);
    v2.unmount();
    stop();
  });

  it("renders goal offer in Arabic, permission ask, milestone celebration, grace line, reason, speech/pool persistence and error fallback", async () => {
    mockLoad.mockResolvedValue({ widgetRung: null, context: seContext({ language: "ar", offers: { ...NO_OFFERS } }) });
    const vGoal = renderCards(seResult(seOverview(steady(20))), "ar");
    await act(async () => undefined);
    expect(screen.getByText(strings.ar["se.goal.title"])).toBeTruthy();
    expect(screen.getByText("أنوي المواظبة على وِردي ٧ أيام إن شاء الله")).toBeTruthy();
    fireEvent.press(screen.getByText(strings.ar["se.goal.later"]));
    expect(mockPostpone).toHaveBeenCalledWith(db, SE_TODAY);
    expect(screen.queryByText(strings.ar["se.goal.title"])).toBeNull();
    vGoal.unmount();

    mockLoad.mockResolvedValue({
      widgetRung: null,
      context: seContext({ offers: { ...NO_OFFERS, permission: { number: 1, action: "request", anchor: DEFAULT_ANCHOR }, anchor: DEFAULT_ANCHOR } }),
    });
    const vPerm = renderCards(seResult(seOverview(seRun(SE_TODAY, 1))));
    await act(async () => undefined);
    expect(screen.getByText(EN["se.first1"])).toBeTruthy();
    expect(screen.getByText("Want a daily reminder after Fajr? Two a day at most, unless you add more.")).toBeTruthy();
    vPerm.unmount();

    mockLoad.mockResolvedValue({ widgetRung: null, context: seContext() });
    const vMile = renderCards(seResult(seOverview(steady(30))));
    await act(async () => undefined);
    expect(screen.getByText("30 days in a row!")).toBeTruthy();
    expect(mockCelebrations).toHaveBeenCalledWith(db, [celebratedKey(addDays(SE_TODAY, -29), 30)]);
    vMile.unmount();

    const vGrace = renderCards(seResult(seOverview(steady(graceLength()))));
    await act(async () => undefined);
    expect(screen.getByText(/^Grace day earned! You hold \d now\.$/)).toBeTruthy();
    vGrace.unmount();

    mockLoad.mockResolvedValue({ widgetRung: null, context: seContext({ offers: { ...NO_OFFERS, reasonDone: false } }) });
    const vReason = renderCards(seResult(seOverview(seRun(SE_TODAY, 2))));
    await act(async () => undefined);
    fireEvent.press(screen.getByText(EN["se.reason.s2"]));
    fireEvent.press(screen.getByText(EN.reasonSave));
    expect(mockSaveReason).toHaveBeenCalledWith(db, EN["se.reason.s2"]);
    expect(mockRecordOffer).toHaveBeenCalledWith(db, "reason", "saved", SE_TODAY);
    expect(screen.queryByText(EN["se.reason.title"])).toBeNull();
    vReason.unmount();

    mockSpeech.mockClear();
    const overview = seOverview([OLD, ...seRun(addDays(SE_TODAY, -1), 20)]);
    mockLoad.mockResolvedValue({ widgetRung: null, context: seContext({ tally: { pageUnits: 0, countedMs: 120_000, memorizeStep: false }, planUnit: "ayah" }) });
    const vPart = renderCards(seResult(overview, { event: null }));
    await act(async () => undefined);
    expect(mockSpeech).toHaveBeenCalledWith(db, { date: SE_TODAY, slot: "partial", key: expect.stringMatching(/^se\.z\.partial\d$/) });
    vPart.unmount();

    mockLoad.mockResolvedValue({ widgetRung: null, context: seContext({ poolClip: { today: null, before: "A06" } }) });
    const vPool1 = renderCards(seResult(seOverview(steady(22))));
    await act(async () => undefined);
    expect(mockPoolClip).toHaveBeenCalledWith(db, { date: SE_TODAY, clip: "A06b" });
    vPool1.unmount();

    mockPoolClip.mockClear();
    mockLoad.mockResolvedValue({ widgetRung: null, context: seContext({ poolClip: { today: "A06b", before: "A06" } }) });
    const vPool2 = renderCards(seResult(seOverview(steady(22))));
    await act(async () => undefined);
    expect(mockPoolClip).not.toHaveBeenCalled();
    vPool2.unmount();

    mockLoad.mockRejectedValue(new Error("synthetic"));
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const vErr = renderCards(seResult(seOverview(steady(20))));
    await act(async () => undefined);
    expect(screen.getByText(EN["se.done"])).toBeTruthy();
    vErr.unmount();
    warn.mockRestore();
  });

  it("opens the khatm overlay over the day's card in English and Arabic (GR2-02)", async () => {
    mockLoad.mockResolvedValue({ widgetRung: null, context: seContext({ khatm: "first" }) });
    const enView = renderCards(seResult(seOverview(steady(20), { settings: { hafiz: true, showZayt: true } })), "en", true);
    await act(async () => undefined);
    expect(screen.getByTestId("khatm-moment")).toBeTruthy();
    expect(screen.getAllByText("You finished memorizing the Quran.")).toHaveLength(1);
    expect(screen.getByText(EN["se.done"])).toBeTruthy();
    expect(screen.getByTestId("session-khatm-dua")).toBeTruthy();
    expect(screen.getByText(EN["se.khatm.dua"])).toBeTruthy();
    expect(screen.getByText(EN["se.khatm.share"])).toBeTruthy();
    expect(mockCelebrations).toHaveBeenCalledWith(db, expect.arrayContaining([KHATM_KEY]));
    fireEvent.press(screen.getByText(EN["se.khatm.done"]));
    expect(screen.queryByTestId("khatm-moment")).toBeNull();
    expect(screen.getByText(EN["se.done"])).toBeTruthy();
    enView.unmount();

    mockLoad.mockResolvedValue({ widgetRung: null, context: seContext({ khatm: "first", language: "ar" }) });
    const arView = renderCards(seResult(seOverview(steady(20), { settings: { hafiz: true } })), "ar", true);
    await act(async () => undefined);
    expect(screen.getByText("أتممت حفظ القرآن.")).toBeTruthy();
    expect(screen.getByText(strings.ar["se.khatm.dua"])).toBeTruthy();
    expect(screen.getByText(strings.ar["se.khatm.done"])).toBeTruthy();
    arView.unmount();
  });
});

describe("useCommitmentLabel (STR-20, REMIND-07)", () => {
  const db = {} as AppDatabase;
  type Prefs = Awaited<ReturnType<typeof readReminderPrefs>>;
  const withAnchor = (anchor: Prefs["anchor"]) => jest.mocked(readReminderPrefs).mockResolvedValue({ anchor } as Prefs);
  const FAJR = { kind: "prayer", prayer: "fajr", offsetMinutes: 20 } as const;
  const MAGHRIB = { kind: "prayer", prayer: "maghrib", offsetMinutes: 20 } as const;

  beforeEach(() => {
    jest.mocked(readReminderPrefs).mockReset();
    jest.mocked(loadReviewSittingAhead).mockReset().mockResolvedValue(null);
  });

  it.each([
    ["en", FAJR, null, undefined, "I'll be back tomorrow after Fajr"],
    ["ar", FAJR, null, undefined, "سأعود غدًا بعد الفجر"],
    ["en", { kind: "clock", minutes: 7 * 60 + 30 } as const, null, undefined, "I'll be back tomorrow at 7:30 AM"],
    ["en", FAJR, MAGHRIB, { session: 1 }, "I'll finish my review after Maghrib"],
    ["ar", FAJR, MAGHRIB, { session: 1 }, "سأكمل مراجعتي بعد المغرب"],
    ["en", FAJR, { kind: "clock", minutes: 20 * 60 } as const, { session: 1 }, "I'll finish my review at 8:00 PM"],
  ] as const)("formats commitment for %s", async (lang, anchor, ahead, ended, expected) => {
    withAnchor(anchor);
    jest.mocked(loadReviewSittingAhead).mockResolvedValue(ahead);
    const { result } = renderHook(() => useCommitmentLabel(db, strings[lang], lang, ended));
    expect(result.current).toBe(strings[lang].habitCommitTomorrow);
    await waitFor(() => expect(result.current).toBe(expected));
  });

  it("falls back on error, rereads when session ends, and waits while session result is null", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    jest.mocked(readReminderPrefs).mockRejectedValueOnce(new Error("Synthetic read failure"));
    const err = renderHook(() => useCommitmentLabel(db, strings.en, "en"));
    await waitFor(() => expect(warn).toHaveBeenCalled());
    expect(err.result.current).toBe(strings.en.habitCommitTomorrow);
    err.unmount();
    warn.mockRestore();

    withAnchor(FAJR);
    jest.mocked(loadReviewSittingAhead).mockClear();
    jest.mocked(loadReviewSittingAhead).mockResolvedValueOnce(MAGHRIB).mockResolvedValue(null);
    const ended = renderHook(({ e }: { e: unknown }) => useCommitmentLabel(db, strings.en, "en", e), { initialProps: { e: undefined as unknown } });
    await waitFor(() => expect(ended.result.current).toBe("I'll finish my review after Maghrib"));
    ended.rerender({ e: { event: "minimum_met" } });
    await waitFor(() => expect(ended.result.current).toBe("I'll be back tomorrow after Fajr"));
    expect(loadReviewSittingAhead).toHaveBeenCalledTimes(2);
    ended.unmount();

    jest.mocked(loadReviewSittingAhead).mockReset().mockResolvedValue(MAGHRIB);
    const waiting = renderHook(() => useCommitmentLabel(db, strings.en, "en", null));
    await waitFor(() => expect(waiting.result.current).toBe("I'll be back tomorrow after Fajr"));
    expect(loadReviewSittingAhead).not.toHaveBeenCalled();
  });
});

describe("SessionNextStep and useNextStudyStep (SPEC 3.1)", () => {
  const s = strings.en;
  const makeState = (step: StudyState["step"], heldBack = 0, left = 0): StudyState => ({
    step,
    queue: { heldBack, baseBudget: 20, cards: Array.from({ length: left }, () => ({})) } as unknown as DailyQueue,
    remediationDue: 0, memorizeOpen: false, secondLooksDue: 0, planLeft: 0,
  });
  const renderStep = (props: Partial<React.ComponentProps<typeof SessionNextStep>> & { state: StudyState | null }) => {
    const handlers = { onContinue: jest.fn(), onStudyMore: jest.fn(async () => {}), onDone: jest.fn() };
    const view = render(<SessionNextStep commitment={null} language="en" s={s} {...handlers} {...props} />);
    return { view, handlers };
  };

  it("renders loading, Continue, Study more, unspent-budget guard, commitment, ownContinue and Arabic labels", async () => {
    const loading = renderStep({ state: null });
    fireEvent.press(loading.view.getByText(s.flashcardsSummaryDone));
    expect(loading.handlers.onDone).toHaveBeenCalledTimes(1);
    expect(loading.view.queryByText(s.studyContinue)).toBeNull();
    loading.view.unmount();

    const step = { kind: "cards", href: DAILY_SESSION_HREF } as const;
    const cont = renderStep({ state: makeState(step) });
    expect(cont.view.getByText(interpolate(s.studyNext, { step: s.studyStepCards }))).toBeTruthy();
    fireEvent.press(cont.view.getByText(s.studyContinue));
    expect(cont.handlers.onContinue).toHaveBeenCalledWith(step);
    fireEvent.press(cont.view.getByText(s.studyDoneForNow));
    expect(cont.handlers.onDone).toHaveBeenCalledTimes(1);
    cont.view.unmount();

    const more = renderStep({ state: makeState({ kind: "home", reason: "done" }, 45) });
    expect(more.view.getByText(interpolate(s.studyMoreAdds, { cards: "20 cards" }))).toBeTruthy();
    await act(async () => { fireEvent.press(more.view.getByText(s.studyMore)); });
    expect(more.handlers.onStudyMore).toHaveBeenCalledTimes(1);
    expect(more.view.getByText(s.flashcardsSummaryDone)).toBeTruthy();
    more.view.unmount();

    const unspent = renderStep({ state: makeState({ kind: "home", reason: "no_plan" }, 5, 20) });
    expect(unspent.view.queryByText(s.studyMore)).toBeNull();
    expect(unspent.view.getByText(s.flashcardsSummaryDone)).toBeTruthy();
    unspent.view.unmount();

    const committed = renderStep({ state: makeState({ kind: "home", reason: "done" }), commitment: "Back after Fajr" });
    expect(committed.view.getByText("Back after Fajr")).toBeTruthy();
    expect(committed.view.queryByText(s.studyMore)).toBeNull();
    expect(committed.view.queryByText(s.studyContinue)).toBeNull();
    committed.view.unmount();

    const own = renderStep({ state: makeState({ kind: "memorize", href: "/hifz/memorize" }), ownContinue: true });
    expect(own.view.queryByText(s.studyContinue)).toBeNull();
    expect(own.view.getByText(s.flashcardsSummaryDone)).toBeTruthy();
    own.view.unmount();

    const ar = renderStep({ state: makeState({ kind: "review", href: "/hifz/review" }), language: "ar", s: strings.ar });
    expect(ar.view.getByText(interpolate(strings.ar.studyNext, { step: strings.ar.studyStepReview }))).toBeTruthy();
    expect(ar.view.getByText(strings.ar.studyDoneForNow)).toBeTruthy();
    ar.view.unmount();
  });

  it("useNextStudyStep resolves only when ready and clears when screen moves on", async () => {
    const db = {} as AppDatabase;
    const { Text } = jest.requireActual<typeof import("react-native")>("react-native");
    const Probe = ({ ready }: { ready: boolean }) => {
      const next = useNextStudyStep(db, ready);
      return next ? <Text>{next.step.kind}</Text> : null;
    };
    jest.mocked(loadStudyState).mockReset().mockResolvedValue(makeState({ kind: "cards", href: DAILY_SESSION_HREF }));
    const view = render(<Probe ready={false} />);
    expect(loadStudyState).not.toHaveBeenCalled();
    view.rerender(<Probe ready />);
    await waitFor(() => expect(view.getByText("cards")).toBeTruthy());
    view.rerender(<Probe ready={false} />);
    expect(view.queryByText("cards")).toBeNull();
  });
});
