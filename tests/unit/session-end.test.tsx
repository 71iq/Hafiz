/**
 * Engagement spec v4 WP-08: the session end per moment (8.6, 5.4, 6.5, 7.2), the D-55 offer queue,
 * the totals read from the session's own review_sessions row (B5), and the rendered cards.
 */
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactElement } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { SessionHabitCards } from "@/components/habit/SessionHabitCards";
import type { AppDatabase } from "@/lib/database/types";
import type { MonthGoal } from "@/lib/engagement/month";
import { fullWeekKey } from "@/lib/engagement/missed-moments";
import {
  GRACE_MOMENT_KEY,
  KHATM_KEY,
  NO_OFFERS,
  cardSettledWithoutRemaining,
  khatmStateOf,
  sessionEndModel,
  type SessionEndContext,
} from "@/lib/engagement/session-end";
import { readSessionRow, totalsOf } from "@/lib/engagement/session-end-load";
import { afterHeldWork, noteSessionEnded, subscribeSessionSettled } from "@/lib/engagement/session-end-hold";
import { addDays, atLocalTime } from "@/lib/habit/dates";
import { celebratedKey } from "@/lib/habit/settings";
import { pageCardId } from "@/lib/hifz/units";
import { graceEarnedOn } from "@/lib/engagement/facts";
import { isStreakMilestone } from "@/lib/habit/milestones";
import { DEFAULT_WIRD_MINIMUM } from "@/lib/habit/minimum";
import type { HabitDay } from "@/lib/habit/types";
import { strings } from "@/lib/i18n/strings";
import { DEFAULT_ANCHOR } from "@/lib/notifications/types";
import { openOutboxDatabase } from "@/tests/jest/outbox-sqlite";
import {
  SE_NOW,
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

const EN = strings.en as Readonly<Record<string, string>>;

/** The khatm's screen is a ResponsiveOverlay, which reads the safe area. */
const METRICS = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } };
const withSafeArea = (node: ReactElement) => <SafeAreaProvider initialMetrics={METRICS}>{node}</SafeAreaProvider>;

/** A first day long ago, so the run below is not a first week. */
const OLD: HabitDay = { localDate: "2026-01-01", status: "done", fullMet: false };
const steady = (length: number, extra: HabitDay[] = []) => [OLD, ...seRun(SE_TODAY, length), ...extra];

/** The session end for `days`, with every earlier moment already shown unless `celebrated` is passed. */
function model(days: HabitDay[], context: Partial<SessionEndContext> = {}, result = {}, settings = {}) {
  const overview = seOverview(days, { settings });
  const celebrated = context.celebrated ?? seShownBefore(overview, context.language ?? "en");
  return sessionEndModel(seResult(overview, result), seContext({ celebratedRead: true, ...context, celebrated }));
}

/** The keys earlier session ends recorded for `days`, plus `extra`. */
function shownPlus(days: HabitDay[], extra: readonly string[], settings = {}): ReadonlySet<string> {
  return new Set([...seShownBefore(seOverview(days, { settings })), ...extra]);
}

describe("the session-end result per moment (8.6, 5.4)", () => {
  it("names a full revision day only for a hafiz who completed the whole portion", () => {
    const days = [...steady(16).slice(0, -1), { localDate: SE_TODAY, status: "done" as const, fullMet: true }];
    const full = model(days, { remaining: 0 }, {}, { hafiz: true });
    expect(full.keys).toContain("se.fullHz");
    expect(full.zayt?.clip).toBe("A06c");
    const minimum = model(steady(16), { remaining: 3 }, {}, { hafiz: true });
    expect(minimum.keys).not.toContain("se.fullHz");
    expect(minimum.keys).not.toContain("se.fullMilestone");
  });

  it("celebrates the tenth full wird day of a hafiz once, counting full days under earlier plans", () => {
    const earlier = Array.from({ length: 9 }, (_, i) => ({
      localDate: addDays("2026-01-01", i),
      status: "done" as const,
      fullMet: true,
    }));
    const days = [
      ...earlier,
      ...steady(16).slice(1, -1),
      { localDate: SE_TODAY, status: "done" as const, fullMet: true },
    ];
    const tenth = model(days, { remaining: 0 }, {}, { hafiz: true });
    expect(tenth.keys.filter((key) => key === "se.fullMilestone")).toHaveLength(1);
    expect(tenth.card?.lines.map((line) => line.text)).toContain("Full wird days: 10!");
    expect(
      model(days, { remaining: 0, notesSeen: { "fullRevision.10": SE_TODAY } }, {}, { hafiz: true }).keys,
    ).not.toContain("se.fullMilestone");
    expect(model(days, { remaining: 0 }).keys).not.toContain("se.fullMilestone");
  });

  it("keeps the celebration and its factual result when the user selects plain words", () => {
    const withTalks = model(seRun(SE_TODAY, 1));
    const plain = model(seRun(SE_TODAY, 1), {}, {}, { zaytTalks: false });
    expect(plain.zayt?.clip).toBe(withTalks.zayt?.clip);
    expect(plain.zayt?.speech).toBeNull();
    expect(plain.card?.title.key).toBe(withTalks.card?.title.key);
  });

  it("says today's wird is done, with the wird days and the streak's day, and Zayt's A06 line", () => {
    const m = model(steady(20));
    expect(m.card?.title.key).toBe("se.done");
    expect(m.card?.eyebrow?.text).toBe("Day 20");
    expect(m.card?.lines.map((line) => line.key)).toContain("se.lifetime");
    expect(m.zayt).toMatchObject({ clip: "A06", animation: "A06", card: "result" });
    expect(m.zayt?.speech?.key).toMatch(/^se\.z\.done\d+$/);
    expect(m.moment).toBe("done");
  });

  it("says the full wird with A06c once nothing is left today", () => {
    const m = model(steady(20), { remaining: 0 });
    expect(m.card?.title.key).toBe("se.full");
    expect(m.zayt).toMatchObject({ clip: "A06c", animation: "A06c", firstWeekDay: null });
    expect(m.zayt?.speech?.key).toMatch(/^se\.z\.full\d$/);
  });

  it("says today counts with review left on a page plan, never that the portion was done (DAY-KEPT)", () => {
    const m = model(steady(20), { remaining: 3, pages: { done: 2, total: 5 } });
    expect(m.card?.title).toEqual({ key: "se.kept", text: "Today counts. Reviewed 2 of 5 pages." });
  });

  it("says today counts with review left and no page counts, never that the streak is safe (8.6)", () => {
    for (const showStreak of [true, false]) {
      const m = model(steady(20), { remaining: 3, pages: null }, {}, { showStreak });
      expect(m.card?.title).toEqual({ key: "se.kept.plain", text: "Today counts. More of today's plan is left." });
      expect(JSON.stringify(m.card)).not.toMatch(/safe/i);
    }
  });

  it("names no review left when only today's memorization lesson is open (8.6)", () => {
    // remaining counts the open lesson (memorizeOpen); no review pages are due today.
    for (const pages of [null, { done: 0, total: 0 }]) {
      const m = model(steady(20), { remaining: 1, pages });
      expect(m.card?.title.key).toBe("se.kept.plain");
      expect(m.card?.title.text).not.toMatch(/review/i);
      const ar = model(steady(20), { remaining: 1, pages, language: "ar" });
      expect(ar.card?.title.text).not.toMatch(/مراجعة/);
    }
  });

  it("gives an earned grace day its own moment: a marked line and Zayt's grace line (2.4 graceEarned)", () => {
    const earned = Array.from({ length: 30 }, (_, i) => i + 2).filter((length) =>
      graceEarnedOn(steady(length), SE_TODAY, seOverview(steady(length)).settings.rules),
    );
    expect(earned.length).toBeGreaterThan(0);
    const length = earned.find((n) => !isStreakMilestone(n) && n > 7)!;
    const m = model(steady(length));
    expect(m.card?.title.key).toBe("se.done");
    expect(m.card?.grace?.key).toBe("se.graceEarned");
    expect(m.card?.grace?.text).toMatch(/^Grace day earned! You hold \d now\.$/);
    expect(m.zayt?.speech?.key).toMatch(/^se\.z\.grace\d$/);
    expect(m.zayt?.slot).toBe("graceEarned");
    // The day before earned nothing, and the streak hidden names no grace day (D-17).
    expect(model(steady(length - 1)).card?.grace).toBeNull();
    expect(model(steady(length), {}, {}, { showStreak: false }).card?.grace ?? null).toBeNull();
    // Arabic has its own line.
    expect(model(steady(length), { language: "ar" }).card?.grace?.text).toMatch(
      /^يوم سماح جديد لك! أيام السماح لديك: [٠-٩]+\.$/,
    );
  });

  it("reads totals from the session's own row (se.result.totals) and new lines", () => {
    const m = model(steady(20), { totals: { pages: 3, minutes: 12, newLines: 5 } });
    const texts = m.card?.lines.map((line) => line.text);
    expect(texts).toContain("Reviewed: 3 pages, in 12 minutes.");
    expect(texts).toContain("New: 5 lines, plus your review.");
  });

  it("names a surah this session lifted from weak to steady (se.result.surah, GR1-05), else nothing", () => {
    const m = model(steady(20), { totals: { pages: 3, minutes: 12, newLines: 0 }, surahNowSteady: "Surah al-Mulk" });
    expect(m.card?.lines.map((line) => line.text)).toContain("Surah al-Mulk is steady again.");
    const ar = model(steady(20), {
      language: "ar",
      totals: { pages: 3, minutes: 12, newLines: 0 },
      surahNowSteady: "سورة الملك",
    });
    expect(ar.card?.lines.map((line) => line.text)).toContain("عادت سورة الملك ثابتة في الحفظ.");
    const none = model(steady(20), { totals: { pages: 3, minutes: 12, newLines: 0 }, surahNowSteady: null });
    expect(none.keys).not.toContain("se.result.surah");
  });

  it("celebrates a streak milestone once with A07 and its synced key, and names no next stop", () => {
    const days = steady(30);
    const m = model(days);
    expect(m.card?.title.text).toBe("30 days in a row!");
    expect(m.card?.celebration).toBe(true);
    expect(m.keys).not.toContain("se.milestone.next");
    expect(m.zayt?.clip).toBe("A07");
    const key = celebratedKey(addDays(SE_TODAY, -29), 30);
    expect(m.celebrations).toContain(key);
    // Already celebrated on another device: no second celebration.
    const again = model(days, { celebrated: shownPlus(days, [key]) });
    expect(again.card?.celebration).toBe(false);
    expect(again.zayt?.clip).toBe("A06");
  });

  it("falls back to the parity of wird days for the A06 pool without a device record (5.4 row 9)", () => {
    const today = model(steady(20));
    const tomorrow = model(steady(21));
    expect(today.zayt).toMatchObject({ clip: "A06", animation: "A06", lifetimeTier: 1 });
    expect(today.poolClip).toBe("A06");
    expect(tomorrow.zayt).toMatchObject({ clip: "A06b", animation: "A06b" });
  });

  it("plays the A06 pool clip not shown last on this device, even when the wird days kept their parity", () => {
    // Day L on this device played A06; day L+1 was off-app; day L+2 has the same parity as day L.
    const first = model(steady(20));
    expect(first.zayt?.clip).toBe("A06");
    const later = model(steady(22), { poolClip: { today: null, before: first.poolClip } });
    expect(later.zayt).toMatchObject({ clip: "A06b", animation: "A06b" });
    expect(later.poolClip).toBe("A06b");
    expect(model(steady(23), { poolClip: { today: null, before: "A06b" } }).zayt?.clip).toBe("A06");
    // The clip stored for today stays on a reload of the same day.
    expect(model(steady(22), { poolClip: { today: "A06", before: "A06" } }).zayt?.clip).toBe("A06");
    // Other moments have no pool clip to store.
    expect(model(steady(20), { remaining: 0 }).poolClip).toBeNull();
  });

  it("names the near milestone and the eve while the streak shows", () => {
    expect(model(steady(28)).card?.lines.map((line) => line.text)).toContain("2 days to a 30-day streak.");
    expect(model(steady(29)).card?.lines.map((line) => line.text)).toContain("Tomorrow could be day 30.");
    expect(model(steady(29), {}, {}, { showStreak: false }).card?.lines.map((line) => line.key)).not.toContain(
      "se.eve",
    );
  });

  it("celebrates a lifetime milestone and the new tier's trick (5.9, D-57)", () => {
    // 10 wird days: the first lifetime milestone and tier 1; the run is not a first week.
    const days = [...seRun(addDays(SE_TODAY, -40), 3), ...seRun(SE_TODAY, 7)];
    const m = model(days);
    expect(m.card?.lines.map((line) => line.key)).toEqual(
      expect.arrayContaining(["se.lifetimeMilestone", "se.grow.1"]),
    );
    // The rig plays A07 with the new tier's trick, the hop at tier 1.
    expect(m.zayt).toMatchObject({ clip: "A07", animation: "A07", lifetimeTier: 1 });
    expect(m.zayt?.speech?.key).toBe("se.z.tier");
    expect(m.celebrations).toContain(celebratedKey("life", 10));
  });

  it("celebrates the month goal once when this session fills it", () => {
    const month: MonthGoal = {
      id: "g:2026-12",
      calendar: "gregorian",
      month: 12,
      year: 2026,
      first: "2026-12-01",
      last: "2026-12-31",
      percent: 80,
      planned: 10,
      target: 8,
      count: 8,
      need: 0,
      met: true,
      stillPossible: true,
      left: 0,
      finishStrong: null,
      firstDay: false,
    };
    const m = model(steady(20), { month });
    expect(m.card?.title.key).toBe("se.month.met");
    expect(m.zayt?.speech?.key).toMatch(/^se\.z\.month\d$/);
    expect(m.card?.month?.line.text).toBe("This month: 8 of 8 wird days.");
    expect(m.celebrations).toContain(celebratedKey("g:2026-12", "met"));
    // A ring that is still filling shows its count.
    const filling = model(steady(20), { month: { ...month, count: 5, need: 3, met: false } });
    expect(filling.card?.month).toMatchObject({ line: { text: "This month: 5 of 8 wird days." }, progress: 5 / 8 });
  });

  it("celebrates at the session end a milestone an off-app entry reached since the last session (6.5)", () => {
    // Day 7 of the run was entered away from Hafiz yesterday; the last session was the day before.
    const days = [
      OLD,
      ...seRun(addDays(SE_TODAY, -2), 6),
      { localDate: addDays(SE_TODAY, -1), status: "done" as const, fullMet: false, offApp: true },
      { localDate: SE_TODAY, status: "done" as const, fullMet: false },
    ];
    const m = model(days);
    expect(m.card?.title.text).toBe("Your practice away from Hafiz brought your streak to 7 days!");
    expect(m.zayt?.clip).toBe("A07");
    const key = celebratedKey(addDays(SE_TODAY, -7), 7);
    expect(m.celebrations).toContain(key);
    // Once a session end celebrated it, on any device, it is not celebrated again.
    expect(model(days, { celebrated: shownPlus(days, [key]) }).card?.title.key).toBe("se.done");
    // An entry older than the window is not claimed weeks later.
    const old = [
      OLD,
      ...seRun(addDays(SE_TODAY, -10), 6),
      { localDate: addDays(SE_TODAY, -9), status: "done" as const, fullMet: false, offApp: true },
      ...seRun(SE_TODAY, 9),
    ];
    expect(model(old).card?.title.key).not.toBe("se.offappMilestone");
  });

  it("celebrates an off-app milestone entered on the day of an earlier session below the minimum (5.5)", () => {
    // Yesterday a session ended below the minimum, then the day was finished away from Hafiz and
    // made a 7-day run. Today's session is the next session end: the 7 days are celebrated here.
    const days = [
      OLD,
      ...seRun(addDays(SE_TODAY, -2), 6),
      { localDate: addDays(SE_TODAY, -1), status: "done" as const, fullMet: false, offApp: true },
      { localDate: SE_TODAY, status: "done" as const, fullMet: false },
    ];
    const m = model(days);
    expect(m.card?.title.key).toBe("se.offappMilestone");
    expect(m.celebrations).toContain(celebratedKey(addDays(SE_TODAY, -7), 7));
  });

  it("says yesterday is made up with today still open, and the day it counted for before 04:00", () => {
    const yesterday = addDays(SE_TODAY, -1);
    const days = [
      OLD,
      ...seRun(addDays(SE_TODAY, -2), 19),
      { localDate: yesterday, status: "made_up" as const, fullMet: false },
    ];
    const event = { kind: "made_up" as const, madeUpDay: yesterday, length: 20 };
    const m = model(days, {}, { event });
    expect(m.card?.title.key).toBe("se.madeUp");
    expect(m.zayt).toMatchObject({ clip: "A08" });
    const night = model(days, { now: atLocalTime(SE_TODAY, 2 * 60) }, { event });
    expect(night.card?.title.text).toBe(
      `Counted for ${new Date(`${yesterday}T12:00:00`).toLocaleDateString("en", { weekday: "long" })}.`,
    );
    const both = model([...days, { localDate: SE_TODAY, status: "done", fullMet: false }], {}, { event });
    expect(both.card?.title.key).toBe("se.madeUp.both");
  });

  it("celebrates the streak milestone reached when a make-up and today's minimum both count (6.5)", () => {
    // A 5-day run ending two days ago, yesterday made up and today done in one session: the event
    // was measured at the make-up (6), and the run the session reached is 7.
    const yesterday = addDays(SE_TODAY, -1);
    const days = [
      OLD,
      ...seRun(addDays(SE_TODAY, -2), 5),
      { localDate: yesterday, status: "made_up" as const, fullMet: false },
      { localDate: SE_TODAY, status: "done" as const, fullMet: false },
    ];
    const m = model(days, {}, { event: { kind: "made_up", madeUpDay: yesterday, length: 6 } });
    expect(m.card?.title.text).toBe("Your streak reached 7 days!");
    expect(m.zayt?.clip).toBe("A07");
    expect(m.celebrations).toContain(celebratedKey(addDays(SE_TODAY, -6), 7));
  });

  it("says the streak is back with its length, and A08s", () => {
    const m = model(steady(20), {}, { event: { kind: "earned_back", length: 20, restoredDays: 1 } });
    expect(m.card?.title.text).toBe("Your streak of 20 days is back.");
    expect(m.zayt).toMatchObject({ clip: "A08s", animation: "A08s" });
  });

  it("gives each first-week day its own line and A20 at that day's light, and day 3 its milestone", () => {
    const titles = [1, 2, 3, 4, 5, 6, 7].map((n) => model(seRun(SE_TODAY, n)).card?.title.key);
    expect(titles).toEqual(["se.first1", "se.first2", "se.first3", "se.first4", "se.first5", "se.first6", "se.first7"]);
    const day1 = model(seRun(SE_TODAY, 1));
    expect(day1.card?.lines.map((line) => line.key)).toContain("se.first1.rules");
    expect(day1.zayt).toMatchObject({ clip: "A20", animation: "A20", firstWeekDay: 1, speech: { key: "se.z.first1" } });
    expect(model(seRun(SE_TODAY, 5)).zayt).toMatchObject({ clip: "A20", firstWeekDay: 5 });
    expect(model(seRun(SE_TODAY, 3)).zayt).toMatchObject({ clip: "A07", speech: { key: "se.z.first3" } });
    expect(model(seRun(SE_TODAY, 7)).zayt?.clip).toBe("A07");
  });

  it("says a grace day covered yesterday in the first week", () => {
    const days = [
      ...seRun(addDays(SE_TODAY, -2), 2),
      { localDate: addDays(SE_TODAY, -1), status: "grace" as const, fullMet: false },
      { localDate: SE_TODAY, status: "done" as const, fullMet: false },
    ];
    expect(model(days).card?.title.text).toBe("A grace day covered yesterday. This is your day 3.");
  });

  it("weighs a make-up below the minimum by the missed day's own minimum, a lighter week's last day included (LR-6)", () => {
    const yesterday = addDays(SE_TODAY, -1);
    const lighter = { minimum: { pages: 0.5, minutes: 3 }, until: yesterday, previous: DEFAULT_WIRD_MINIMUM };
    const overview = seOverview([OLD, ...seRun(addDays(SE_TODAY, -2), 20)], {
      now: atLocalTime(SE_TODAY, 9 * 60),
      settings: { showZayt: false, storedMinimum: DEFAULT_WIRD_MINIMUM, lighter },
    });
    expect(overview.streak.makeUpPending).toBe(true);
    const tally = { pageUnits: 0, countedMs: 2 * 60_000, memorizeStep: false };
    const m = sessionEndModel(seResult(overview, { event: null }), seContext({ tally, planUnit: "ayah" }));
    // Yesterday needed 3 minutes, not today's saved 5.
    expect(m.card?.title.text).toBe("Done today: 2 minutes. Left for a wird day: 1 minute.");
  });

  it("welcomes a return with A21 over a milestone it also reaches", () => {
    const days = [...seRun("2026-11-01", 9), { localDate: SE_TODAY, status: "done" as const, fullMet: false }];
    const m = model(days);
    expect(m.card?.title.text).toBe("Welcome back! You have 10 wird days, and today is one of them.");
    expect(m.zayt).toMatchObject({ clip: "A21", animation: "A21" });
    expect(m.zayt?.speech?.key).toMatch(/^se\.z\.return\d$/);
    // The title already names the 10 wird days, so no line says it again; the milestone is recorded.
    expect(m.card?.lines.map((line) => line.key)).not.toContain("se.lifetimeMilestone");
    expect(m.card?.lines.map((line) => line.key)).not.toContain("se.lifetime");
    expect(m.celebrations).toContain(celebratedKey("life", 10));
  });

  it("says what was done and what is left for a wird day after a session below the minimum, with no clip", () => {
    const overview = seOverview([OLD, ...seRun(addDays(SE_TODAY, -1), 20)]);
    const result = seResult(overview, { event: null });
    const tally = { pageUnits: 0, countedMs: 2 * 60_000, memorizeStep: false };
    const plain = sessionEndModel(result, seContext({ tally, planUnit: "ayah" }));
    expect(plain.moment).toBe("partial");
    expect(plain.zayt).toBeNull();
    // The partial line is Zayt's, so it is kept for the 10-day memory like a clip's line.
    expect(plain.speech).toEqual({ slot: "partial", line: plain.card?.title });
    const zaytLine = plain.card?.title.text ?? "";
    expect(zaytLine).toMatch(/3 minutes/);
    const off = sessionEndModel(
      seResult(seOverview(overview.days, { settings: { showZayt: false } }), { event: null }),
      seContext({ tally, planUnit: "ayah" }),
    );
    expect(off.card?.title.text).toBe("Done today: 2 minutes. Left for a wird day: 3 minutes.");
  });

  it("counts extra review on a done day without asking for more (P-08, se.extraDone)", () => {
    const m = model(steady(20), {}, { event: null });
    expect(m.card?.title.key).toBe("se.extraDone");
    expect(m.offer).toBeNull();
  });

  it("shows the expectation line once between lifetime 30 and 40 (6.6)", () => {
    const days = seRun(SE_TODAY, 35);
    const first = model(days);
    expect(first.card?.lines.map((line) => line.key)).toContain("se.expect");
    expect(first.firstShown).toContain("expect");
    expect(model(days, { notesSeen: { expect: "2026-12-01" } }).card?.lines.map((line) => line.key)).not.toContain(
      "se.expect",
    );
  });

  it("puts Zayt in the rest card after 45 minutes, and never in the struggle card", () => {
    const rest = model(steady(20), {}, { durationMs: 50 * 60_000 });
    expect(rest).toMatchObject({ rest: true, zayt: { card: "rest", animation: "A11" } });
    const hard = model(steady(20), {}, { againCount: 5, total: 10 });
    expect(hard.struggle).toBe(true);
    expect(hard.zayt?.card).toBe("result");
  });
});

describe("celebrations and Zayt's range (GR1-06, 5.3, 5.5, 6.5)", () => {
  const graceLength = () =>
    Array.from({ length: 30 }, (_, i) => i + 8).find(
      (n) => !isStreakMilestone(n) && graceEarnedOn(steady(n), SE_TODAY, seOverview(steady(n)).settings.rules),
    )!;

  it("opens the whole Quran memorized on its own screen once, with the du'a apart and the day's card under it (GR2-02)", () => {
    const m = model(steady(20), { khatm: "first" }, {}, { hafiz: true });
    expect(m.khatm?.title).toEqual({ key: "se.khatm.memorized", text: "You finished memorizing the Quran." });
    // D-23: the du'a sits in its own card, never as a line beside Zayt.
    expect(m.khatm?.dua?.key).toBe("se.khatm.dua");
    // The everyday card under it says the day and does not repeat the khatm.
    expect(m.card?.title.key).toBe("se.done");
    expect(JSON.stringify(m.card)).not.toMatch(/se\.khatm/);
    expect(m.celebrations).toContain(KHATM_KEY);
    expect(m.offer).toBeNull();
    // Arabic has its own title.
    expect(model(steady(20), { khatm: "first", language: "ar" }, {}, { hafiz: true }).khatm?.title.text).toBe(
      "أتممت حفظ القرآن.",
    );
    // A Quran that already held is recorded with no moment, and nothing shows once recorded.
    const held = model(steady(20), { khatm: "held" }, {}, { hafiz: true });
    expect(held.khatm).toBeNull();
    expect(held.celebrations).toContain(KHATM_KEY);
    expect(model(steady(20), {}, {}, { hafiz: true }).celebrations).not.toContain(KHATM_KEY);
  });

  it("opens the khatm on a day already counted, when the last lines came in a later session", () => {
    const m = model(steady(20), { khatm: "first" }, { event: null }, { hafiz: true });
    expect(m.khatm?.title.key).toBe("se.khatm.memorized");
    expect(m.khatm?.dua?.key).toBe("se.khatm.dua");
    expect(m.card?.title.key).toBe("se.extraDone");
  });

  it("decides the khatm from isFullHafiz, the declaration, whether this session completed it and the synced key", () => {
    const none = new Set<string>();
    expect(khatmStateOf({ hafiz: true, celebrated: none, declaredWhole: false, completedHere: true })).toBe("first");
    expect(khatmStateOf({ hafiz: true, celebrated: none, declaredWhole: false, completedHere: false })).toBe("held");
    expect(khatmStateOf({ hafiz: true, celebrated: none, declaredWhole: true, completedHere: true })).toBe("held");
    expect(khatmStateOf({ hafiz: false, celebrated: none, declaredWhole: false, completedHere: true })).toBeNull();
    expect(
      khatmStateOf({ hafiz: true, celebrated: new Set([KHATM_KEY]), declaredWhole: false, completedHere: true }),
    ).toBeNull();
  });

  it("plays A08s with the glint for the first grace day earned, once per account, then the ordinary pool", () => {
    const length = graceLength();
    const first = model(steady(length));
    expect(first.moment).toBe("grace");
    expect(first.zayt).toMatchObject({ clip: "A08s", sound: "glint", slot: "graceEarned" });
    expect(first.celebrations).toContain(GRACE_MOMENT_KEY);
    expect(first.card?.eyebrow?.text).toBe(`Day ${length}`);
    const later = model(steady(length), { celebrated: shownPlus(steady(length), [GRACE_MOMENT_KEY]) });
    expect(later.moment).toBe("done");
    expect(later.card?.grace?.key).toBe("se.graceEarned");
    expect(["A06", "A06b"]).toContain(later.zayt?.clip);
    expect(later.zayt?.sound).toBe("drop");
    expect(later.celebrations).not.toContain(GRACE_MOMENT_KEY);
    // With the streak hidden no grace day is named, so no grace moment plays (D-17).
    expect(model(steady(length), {}, {}, { showStreak: false }).moment).not.toBe("grace");
  });

  it("gives a hard session's ordinary result A10's calm smile, never on the struggle card or over a celebration", () => {
    const hard = { againCount: 5, total: 10 };
    const m = model(steady(20), {}, hard);
    expect(m.struggle).toBe(true);
    expect(m.zayt).toMatchObject({ clip: "A10", card: "result", sound: "drop" });
    // A milestone keeps its own clip on a hard day (5.5: the higher rung plays).
    const thirty = model(steady(30), {}, hard);
    expect(thirty.zayt?.clip).toBe("A07");
    // Rest still holds Zayt first.
    expect(model(steady(20), {}, { ...hard, durationMs: 50 * 60_000 }).zayt?.clip).toBe("A11");
  });

  it("marks a full week with A20 at its last light and se.week, from the user's week start", () => {
    // SE_TODAY is a Thursday; a Friday week start makes today the week's seventh day.
    const m = model(steady(20), {}, {}, { weekStart: 5 });
    expect(m.moment).toBe("week");
    expect(m.zayt).toMatchObject({ clip: "A20", firstWeekDay: 6, sound: "drop" });
    expect(m.card?.lines.map((line) => line.key)).toContain("se.week");
    expect(m.card?.title.key).toBe("se.done");
    // Mid-week, or a week with a missed day, is an ordinary day.
    expect(model(steady(20)).moment).toBe("done");
    expect(model(steady(4), {}, {}, { weekStart: 5 }).moment).not.toBe("week");
    expect(model(steady(20), { language: "ar" }, {}, { weekStart: 5 }).card?.lines.map((line) => line.text)).toContain(
      "أسبوع كامل من أيام الوِرد.",
    );
  });

  it("plays A07 with the glint for the month met (5.3)", () => {
    const month: MonthGoal = {
      id: "g:2026-12",
      calendar: "gregorian",
      month: 12,
      year: 2026,
      first: "2026-12-01",
      last: "2026-12-31",
      percent: 25,
      planned: 31,
      target: 8,
      count: 8,
      need: 0,
      met: true,
      stillPossible: true,
      left: 21,
      finishStrong: null,
      firstDay: false,
    };
    const met = model(steady(20), { month });
    expect(met.zayt).toMatchObject({ clip: "A07", sound: "glint" });
  });
});

describe("one mention and owed moments at the session end (GR2-02)", () => {
  /** Every text the result card and Zayt say. */
  const said = (m: ReturnType<typeof model>) =>
    [m.card?.eyebrow?.text, m.card?.title.text, m.card?.grace?.text, ...(m.card?.lines.map((line) => line.text) ?? []), m.zayt?.speech?.text, m.card?.month?.line.text]
      .filter((text): text is string => !!text)
      .join(" | ");
  const count = (text: string, figure: string) => text.split(figure).length - 1;
  const lineKeys = (m: ReturnType<typeof model>) => m.card?.lines.map((line) => line.key) ?? [];

  it.each([
    [100, "en", "100", "100 days in a row!"],
    [100, "ar", "١٠٠", "١٠٠ يوم على التوالي!"],
    [365, "en", "365", "365 days in a row!"],
    [365, "ar", "٣٦٥", "٣٦٥ يومًا على التوالي!"],
  ] as const)("names day %i once, in the title, with no next stop (%s)", (days, language, figure, title) => {
    // The whole history is this run, so the streak and the wird days reach the same number. A goal
    // set before the run counts from the run's first day, so its progress is the same number too.
    const goal = { target: 500, start: addDays(SE_TODAY, -(days + 30)) };
    const m = model(seRun(SE_TODAY, days), { language }, {}, { goal });
    expect(m.card?.title.text).toBe(title);
    expect(count(said(m), figure)).toBe(1);
    expect(lineKeys(m)).not.toContain("habitGoalProgress");
    expect(m.keys).not.toContain("se.milestone.next");
    expect(m.keys).not.toContain("se.lifetimeMilestone");
    expect(m.keys).not.toContain("se.lifetime");
    expect(m.keys).not.toContain("se.z.milestone4");
    // The new tier's trick is still said, without the count (5.9).
    expect(m.keys.some((key) => key.startsWith("se.grow."))).toBe(true);
    expect(said(m)).not.toMatch(/hundred|مئة/i);
    // Both milestones are recorded, though only one is named.
    expect(m.celebrations).toEqual(
      expect.arrayContaining([celebratedKey(addDays(SE_TODAY, -(days - 1)), days), celebratedKey("life", days)]),
    );
  });

  it("says a running goal's progress only when it is not the title's number", () => {
    // A 50-day goal set before this run: day 30's title names 30, so "Goal: day 30 of 50" would repeat it.
    const before = model(steady(30), {}, {}, { goal: { target: 50, start: addDays(SE_TODAY, -60) } });
    expect(before.card?.title.text).toBe("30 days in a row!");
    expect(lineKeys(before)).not.toContain("habitGoalProgress");
    expect(count(said(before), "30")).toBe(1);
    // A goal set during the run counts from its own start, a different number, so it is said.
    const later = model(steady(30), {}, {}, { goal: { target: 50, start: addDays(SE_TODAY, -9) } });
    expect(lineKeys(later)).toContain("habitGoalProgress");
    expect(said(later)).toContain("Goal: day 10 of 50");
  });

  it("brings back a milestone whose session end closed before its card filled, once, with its weekday", () => {
    const days = steady(32);
    const key = celebratedKey(addDays(SE_TODAY, -31), 30);
    const celebrated = new Set([...seShownBefore(seOverview(days))].filter((item) => item !== key));
    const m = model(days, { celebrated });
    expect(m.card?.title.text).toBe("On Tuesday, your streak reached 30 days!");
    expect(m.zayt?.clip).toBe("A07");
    expect(m.celebrations).toContain(key);
    expect(model(days, { celebrated, language: "ar" }).card?.title.text).toBe("يوم الثلاثاء بلغت سلسلتك ٣٠ يومًا!");
    // Recorded, it is not shown again.
    expect(model(days, { celebrated: new Set([...celebrated, key]) }).card?.title.key).toBe("se.done");
    // Nothing is owed when the celebrations could not be read.
    expect(model(days, { celebrated, celebratedRead: false }).card?.title.key).toBe("se.done");
  });

  it("shows an owed milestone at the next session end of the same day, after extra review", () => {
    const days = steady(30);
    const key = celebratedKey(addDays(SE_TODAY, -29), 30);
    const m = model(days, { celebrated: seShownBefore(seOverview(days)) }, { event: null });
    expect(m.card?.title.text).toBe("30 days in a row!");
    expect(m.moment).toBe("milestone");
    expect(m.zayt?.clip).toBe("A07");
    expect(m.celebrations).toContain(key);
    expect(model(days, { celebrated: new Set([...seShownBefore(seOverview(days)), key]) }, { event: null }).card?.title.key).toBe(
      "se.extraDone",
    );
  });

  it("brings back an earlier full week and records today's own full week by its key", () => {
    // SE_TODAY is a Thursday; a Thursday week start closed a full week yesterday.
    const settings = { weekStart: 4 };
    const days = steady(20);
    const weekKey = fullWeekKey(addDays(SE_TODAY, -7));
    const celebrated = new Set([...seShownBefore(seOverview(days, { settings }))].filter((item) => item !== weekKey));
    const m = model(days, { celebrated }, {}, settings);
    expect(m.moment).toBe("week");
    expect(m.card?.lines.map((line) => line.key)).toContain("se.week");
    expect(m.celebrations).toContain(weekKey);
    // A Friday start makes today the seventh day: today's week is recorded once it shows.
    const today = model(days, {}, {}, { weekStart: 5 });
    expect(today.celebrations).toContain(fullWeekKey(addDays(SE_TODAY, -6)));
  });
});

describe("the D-55 offer queue", () => {
  const offers = (extra: Partial<SessionEndContext["offers"]>) => ({
    offers: { ...NO_OFFERS, anchor: DEFAULT_ANCHOR, ...extra },
  });

  it("follows the queue: permission, intention, widget, calendar, goal, listener", () => {
    const all = {
      permission: { number: 1, action: "request" as const, anchor: DEFAULT_ANCHOR },
      widget: true,
      calendarShown: false,
      listener: "Sara",
    };
    // Day 1: permission when not yet asked, else the intention.
    expect(model(seRun(SE_TODAY, 1), offers(all)).offer).toBe("permission");
    expect(model(seRun(SE_TODAY, 1), offers({ ...all, permission: null })).offer).toBe("intention");
    // Day 4 is the widget's (D-55), day 6 has no offer, day 7 only the goal.
    expect(model(seRun(SE_TODAY, 4), offers({ ...all, permission: null })).offer).toBe("widget");
    expect(model(seRun(SE_TODAY, 6), offers(all)).offer).toBeNull();
    expect(model(seRun(SE_TODAY, 7), offers(all)).offer).toBe("goal");
    // Day 3's milestone keeps the intention only.
    expect(model(seRun(SE_TODAY, 3), offers(all)).offer).toBe("intention");
    // After the first week: calendar from lifetime 8, then the goal, then the listener on a done day.
    expect(model(steady(20), offers({ calendarShown: false })).offer).toBe("calendar");
    expect(model(steady(20), offers({})).offer).toBe("goal");
    expect(
      model(
        steady(20),
        { remaining: 0, ...offers({ listener: "Sara" }) },
        {},
        { goal: { target: 30, start: "2026-12-01" } },
      ).offer,
    ).toBe("listener");
  });

  it("shows one offer a day, none with rest or the struggle card, and none on a milestone day", () => {
    expect(model(steady(20), offers({ shownToday: true })).offer).toBeNull();
    expect(model(steady(20), offers({}), { durationMs: 50 * 60_000 }).offer).toBeNull();
    expect(model(steady(20), offers({}), { againCount: 5 }).offer).toBeNull();
    expect(model(steady(30), offers({ calendarShown: false })).offer).toBeNull();
  });

  it("holds the goal after Not now for 14 days, and never offers it with the streak hidden", () => {
    expect(model(steady(20), offers({ goalLaterUntil: addDays(SE_TODAY, 1) })).offer).toBeNull();
    expect(model(steady(20), offers({ goalLaterUntil: SE_TODAY })).offer).toBe("goal");
    expect(model(steady(20), offers({}), {}, { showStreak: false }).offer).toBeNull();
  });

  it("offers the listener weekly at most, never to a child", () => {
    const listener = (extra: Partial<SessionEndContext["offers"]>, settings = {}) =>
      model(
        steady(20),
        { remaining: 0, ...offers({ listener: "Sara", ...extra }) },
        {},
        { goal: { target: 30, start: "2026-12-01" }, ...settings },
      );
    expect(listener({ listenerShownOn: addDays(SE_TODAY, -6) }).offer).toBeNull();
    expect(listener({ listenerShownOn: addDays(SE_TODAY, -7) }).offer).toBe("listener");
    expect(listener({}).listener?.text).toBe("Recite this page to ⁨Sara⁩ this week?");
    expect(listener({}, { profile: "child" }).offer).toBeNull();
  });

  it("asks the reason on day 2 before the intention, never for a child or once answered (7.1, 7.2)", () => {
    expect(model(seRun(SE_TODAY, 2), offers({ reasonDone: false })).offer).toBe("reason");
    expect(model(seRun(SE_TODAY, 2), offers({ reasonDone: false })).reason?.starters).toHaveLength(4);
    expect(model(seRun(SE_TODAY, 2), offers({ reasonDone: false }), {}, { profile: "child" }).offer).toBe("intention");
    expect(model(seRun(SE_TODAY, 2), offers({ reasonDone: true })).offer).toBe("intention");
    expect(model(seRun(SE_TODAY, 5), offers({ reasonDone: false })).offer).toBe("intention");
  });

  it("keeps day 2 for the reason card after an in-app Not now on day 1, then asks again on the next offer day", () => {
    // Day 1's in-app decline starts no gap, so ask 2 is due on day 2; the reason card has only day 2.
    const askTwo = { number: 2, action: "request" as const, anchor: DEFAULT_ANCHOR };
    expect(model(seRun(SE_TODAY, 2), offers({ reasonDone: false, permission: askTwo })).offer).toBe("reason");
    // Answered, or a child who never sees it: ask 2 takes day 2.
    expect(model(seRun(SE_TODAY, 2), offers({ reasonDone: true, permission: askTwo })).offer).toBe("permission");
    expect(
      model(seRun(SE_TODAY, 2), offers({ reasonDone: false, permission: askTwo }), {}, { profile: "child" }).offer,
    ).toBe("permission");
    // Day 3's milestone keeps the intention; day 4 asks again ahead of the widget.
    expect(model(seRun(SE_TODAY, 3), offers({ reasonDone: true, permission: askTwo })).offer).toBe("intention");
    expect(model(seRun(SE_TODAY, 4), offers({ reasonDone: true, permission: askTwo, widget: true })).offer).toBe(
      "permission",
    );
  });

  it("words the intention for tomorrow, and for today after a make-up while today's anchor is ahead", () => {
    const tomorrow = model(seRun(SE_TODAY, 2), offers({}));
    expect(tomorrow.intention?.title?.text).toBe("Tomorrow");
    expect(tomorrow.intention?.forDate).toBe(addDays(SE_TODAY, 1));
    expect(tomorrow.intention?.options.map((option) => option.line.text)).toEqual([
      "Tomorrow after Fajr, in sha' Allah",
      "After breakfast, in sha' Allah",
      "After work or school, in sha' Allah",
      "After dinner, in sha' Allah",
      "After Isha, in sha' Allah",
      "Before bed, in sha' Allah",
      "Another time",
      "Not sure yet",
    ]);
    const yesterday = addDays(SE_TODAY, -1);
    const madeUpAt = (minutes: number, extra: Partial<SessionEndContext["offers"]> = {}) =>
      model(
        [...seRun(addDays(SE_TODAY, -2), 1), { localDate: yesterday, status: "made_up", fullMet: false }],
        { now: atLocalTime(SE_TODAY, minutes), ...offers(extra) },
        { event: { kind: "made_up", madeUpDay: yesterday, length: 2 } },
      );
    // 04:30, before Fajr's fallback time: today's Fajr is still ahead.
    const early = madeUpAt(4 * 60 + 30);
    expect(early.offer).toBe("intention");
    expect(early.intention?.title).toBeNull();
    expect(early.intention?.forDate).toBe(SE_TODAY);
    expect(early.intention?.options[0].line.text).toBe("Today's wird after Fajr, in sha' Allah");
    expect(early.intention?.options.some((option) => /Tomorrow/.test(option.line.text))).toBe(false);
    // 15:00: today's Fajr has passed, so no card asks for it.
    expect(madeUpAt(15 * 60).offer).toBeNull();
    // A clock anchor still ahead is named, one that passed is not; the loader's instant wins.
    const clock = { anchor: { kind: "clock" as const, minutes: 20 * 60 } };
    expect(madeUpAt(15 * 60, clock).intention?.options[0].line.text).toBe("Today's wird at 8:00 PM, in sha' Allah");
    expect(madeUpAt(15 * 60, { anchor: { kind: "clock", minutes: 7 * 60 } }).offer).toBeNull();
    expect(madeUpAt(15 * 60, { anchorTodayAt: atLocalTime(SE_TODAY, 16 * 60) }).offer).toBe("intention");
    expect(madeUpAt(15 * 60, { ...clock, anchorTodayAt: atLocalTime(SE_TODAY, 14 * 60) }).offer).toBeNull();
  });

  it("names a clock anchor's time in the intention", () => {
    const m = model(seRun(SE_TODAY, 2), offers({ anchor: { kind: "clock", minutes: 7 * 60 } }));
    expect(m.intention?.options[0].line.text).toBe("Tomorrow at 7:00 AM, in sha' Allah");
  });

  it("names dinner as the meal in Arabic, not the Isha prayer", () => {
    const m = model(seRun(SE_TODAY, 2), { language: "ar", ...offers({}) });
    const dinner = m.intention?.options.find((option) => option.id === "event:dinner");
    expect(dinner?.line.text).toBe("بعد وجبة العشاء إن شاء الله");
  });
});

describe("the session's own review_sessions row (B5)", () => {
  it("is the row the wird event's habit day names, else the latest that ended today", async () => {
    const store = await openOutboxDatabase();
    const insert = (id: string, endedMinutes: number, pages: number) =>
      store.sql
        .prepare(
          `INSERT INTO review_sessions (id, kind, started_at, ended_at, duration_ms, local_date, tz, pages_reviewed, new_lines, created_at, updated_at)
           VALUES (?, 'wird', ?, ?, ?, ?, 'UTC', ?, 0, ?, ?)`,
        )
        .run(
          id,
          atLocalTime(SE_TODAY, endedMinutes - 10).toISOString(),
          atLocalTime(SE_TODAY, endedMinutes).toISOString(),
          10 * 60_000,
          SE_TODAY,
          pages,
          SE_NOW.toISOString(),
          SE_NOW.toISOString(),
        );
    insert("session_a", 600, 2);
    insert("session_b", 700, 5);
    const overview = seOverview(steady(20));
    const event = { kind: "minimum_met" as const, length: 20 };
    expect((await readSessionRow(store.db, seResult(overview, { event }), SE_TODAY))?.id).toBe("session_b");
    store.sql
      .prepare(
        `INSERT INTO habit_days (local_date, status, minimum_met, source_session_id, created_at, updated_at) VALUES (?, 'done', 1, 'session_a', ?, ?)`,
      )
      .run(SE_TODAY, SE_NOW.toISOString(), SE_NOW.toISOString());
    const row = await readSessionRow(store.db, seResult(overview, { event }), SE_TODAY);
    expect(row?.id).toBe("session_a");
    expect(totalsOf(row, 0)).toEqual({ pages: 2, minutes: 10, newLines: 0 });
    expect(totalsOf(null, 0)).toBeNull();
    await store.close();
  });
});

describe("the session end's device record of the A06 pool clip (5.4 row 9)", () => {
  it("reads the clip from this device's log apart from Zayt's lines", async () => {
    const { loadSessionEndContext, rememberSessionPoolClip, rememberSessionSpeech } = jest.requireActual<
      typeof import("@/lib/engagement/session-end-load")
    >("@/lib/engagement/session-end-load");
    const store = await openOutboxDatabase();
    // Shown 12 days ago, outside the 10-day line memory, and nothing since.
    await rememberSessionPoolClip(store.db, { date: addDays(SE_TODAY, -12), clip: "A06" });
    await rememberSessionSpeech(store.db, { date: addDays(SE_TODAY, -2), slot: "done", key: "se.z.done3" });
    const input = seResult(seOverview(steady(22)));
    const before = (await loadSessionEndContext(store.db, input, { language: "en", now: SE_NOW })).context;
    expect(before.poolClip).toEqual({ today: null, before: "A06" });
    expect(before.speech.shown).toEqual([{ key: "se.z.done3", date: addDays(SE_TODAY, -2) }]);
    expect(sessionEndModel(input, seContext({ poolClip: before.poolClip })).zayt?.clip).toBe("A06b");

    await rememberSessionPoolClip(store.db, { date: SE_TODAY, clip: "A06b" });
    const after = (await loadSessionEndContext(store.db, input, { language: "en", now: SE_NOW })).context;
    expect(after.poolClip).toEqual({ today: "A06b", before: "A06" });
    expect(after.speech.today).toEqual({});
    await store.close();
  });
});

describe("the session end's khatm read from SQLite (6.5, GR1-06)", () => {
  const { loadSessionEndContext } = jest.requireActual<typeof import("@/lib/engagement/session-end-load")>(
    "@/lib/engagement/session-end-load",
  );
  const startedAt = new Date(SE_NOW.getTime() - 20 * 60_000).toISOString();
  const endedAt = new Date(SE_NOW.getTime() - 60_000).toISOString();
  const earlier = "2026-01-01T08:00:00.000Z";

  /** 603 page cards memorized long ago, the session's row with new_lines 0 as every grade leaves it, and page 604 at `lastAt`. */
  async function seeded(lastAt: string) {
    const store = await openOutboxDatabase();
    store.sql.exec(`WITH RECURSIVE n(page) AS (SELECT 1 UNION ALL SELECT page + 1 FROM n WHERE page < 604)
      INSERT INTO study_cards (id, deck_id, due, stability, difficulty, elapsed_days, scheduled_days, learning_steps, created_at, updated_at)
      SELECT '${pageCardId(1).slice(0, -1)}' || page, 'hifz-pages', '${earlier}', 1, 5, 0, 1, 0,
             CASE WHEN page = 604 THEN '${lastAt}' ELSE '${earlier}' END, '${earlier}' FROM n`);
    store.sql
      .prepare(
        `INSERT INTO review_sessions (id, kind, started_at, ended_at, duration_ms, local_date, tz, new_lines, created_at, updated_at)
         VALUES ('s1', 'memorize', ?, ?, 1140000, ?, 'UTC', 0, ?, ?)`,
      )
      .run(startedAt, endedAt, SE_TODAY, startedAt, endedAt);
    return store;
  }

  it("is the first khatm when this session memorized the last page, though new_lines stays 0", async () => {
    const store = await seeded(new Date(SE_NOW.getTime() - 5 * 60_000).toISOString());
    const input = seResult(seOverview(steady(22)));
    const loaded = (await loadSessionEndContext(store.db, input, { language: "en", now: SE_NOW })).context;
    expect(loaded.totals?.newLines).toBe(0);
    expect(loaded.khatm).toBe("first");
    expect(sessionEndModel(input, loaded).khatm?.title.key).toBe("se.khatm.memorized");
    await store.close();
  });

  it("is held when the last page came more than 7 days ago, or the whole Quran was declared", async () => {
    const before = await seeded("2026-12-01T08:00:00.000Z");
    const input = seResult(seOverview(steady(22)));
    expect((await loadSessionEndContext(before.db, input, { language: "en", now: SE_NOW })).context.khatm).toBe("held");
    await before.close();

    const declared = await seeded(new Date(SE_NOW.getTime() - 5 * 60_000).toISOString());
    declared.sql.exec(
      `INSERT INTO user_settings (key, value, updated_at) VALUES ('habit_declared_whole_quran', 'true', '${earlier}')`,
    );
    expect((await loadSessionEndContext(declared.db, input, { language: "en", now: SE_NOW })).context.khatm).toBe(
      "held",
    );
    await declared.close();
  });

  it("is still the first khatm 3 days later when no session end showed it (GR2-02)", async () => {
    const store = await seeded(new Date(SE_NOW.getTime() - 3 * 86_400_000).toISOString());
    const input = seResult(seOverview(steady(22)));
    expect((await loadSessionEndContext(store.db, input, { language: "en", now: SE_NOW })).context.khatm).toBe("first");
    store.sql.exec(
      `INSERT INTO user_settings (key, value, updated_at) VALUES ('${KHATM_KEY}', '${earlier}', '${earlier}')`,
    );
    expect((await loadSessionEndContext(store.db, input, { language: "en", now: SE_NOW })).context.khatm).toBeNull();
    await store.close();
  });

  it("is the first khatm when quran_complete unlocked during this session", async () => {
    const store = await seeded("2026-12-01T08:00:00.000Z");
    store.sql
      .prepare("INSERT INTO achievement_unlocks (achievement_id, unlocked_at) VALUES ('quran_complete', ?)")
      .run(endedAt);
    const input = seResult(seOverview(steady(22)));
    expect((await loadSessionEndContext(store.db, input, { language: "en", now: SE_NOW })).context.khatm).toBe("first");
    await store.close();
  });
});

describe("SessionHabitCards", () => {
  const db = {} as AppDatabase;

  beforeEach(() => {
    mockLoad.mockReset();
    mockRecordOffer.mockClear();
    mockRecordIntention.mockClear();
    mockCelebrations.mockClear();
    mockPostpone.mockClear();
    mockSaveReason.mockClear();
    mockSpeech.mockClear();
    mockPoolClip.mockClear();
  });

  it("waits for its context, then shows the result and records the one offer once", async () => {
    let resolve: (value: unknown) => void = () => undefined;
    mockLoad.mockReturnValue(new Promise((done) => (resolve = done)));
    const input = seResult(seOverview(seRun(SE_TODAY, 2)));
    const view = render(<SessionHabitCards input={input} db={db} language="en" isDark={false} s={strings.en} />);
    expect(screen.queryByText(EN["se.first2"])).toBeNull();
    await act(async () =>
      resolve({ widgetRung: null, context: seContext({ offers: { ...NO_OFFERS, anchor: DEFAULT_ANCHOR } }) }),
    );
    expect(screen.getByText(EN["se.first2"])).toBeTruthy();
    expect(screen.getByText("Tomorrow")).toBeTruthy();
    expect(mockRecordOffer).toHaveBeenCalledWith(db, "intention", "shown", SE_TODAY);
    fireEvent.press(screen.getByText("After dinner, in sha' Allah"));
    expect(mockRecordIntention).toHaveBeenCalledWith(db, { choice: "event:dinner", forDate: addDays(SE_TODAY, 1) });
    expect(screen.queryByText("Another time")).toBeNull();
    view.rerender(<SessionHabitCards input={input} db={db} language="en" isDark={false} s={strings.en} />);
    expect(mockRecordOffer).toHaveBeenCalledTimes(2);
  });

  it("shows the card at the first stage with no offer, records it, then adds the offer below (GR2-03)", async () => {
    let resolve: (value: unknown) => void = () => undefined;
    let onCard: ((value: unknown) => void) | undefined;
    mockLoad.mockImplementation((_db: unknown, _input: unknown, options: { onCard?: (value: unknown) => void }) => {
      onCard = options.onCard;
      return new Promise((done) => (resolve = done));
    });
    const input = seResult(seOverview(seRun(SE_TODAY, 2)));
    let held = true;
    render(<SessionHabitCards input={input} db={db} language="en" isDark={false} s={strings.en} />);
    void afterHeldWork().then(() => (held = false));
    await act(async () => undefined);
    // The card's reads hold the reminder replan and the widget publish.
    expect(held).toBe(true);
    const card = seContext({ offers: { ...NO_OFFERS, shownToday: true } });
    await act(async () => onCard?.({ widgetRung: null, context: card }));
    expect(screen.getByText(EN["se.first2"])).toBeTruthy();
    expect(screen.queryByText("Tomorrow")).toBeNull();
    expect(mockSpeech).toHaveBeenCalledTimes(1);
    expect(mockRecordOffer).not.toHaveBeenCalled();
    // Released once the card rendered, before the offers are read.
    expect(held).toBe(false);
    await act(async () =>
      resolve({ widgetRung: null, context: { ...card, offers: { ...NO_OFFERS, anchor: DEFAULT_ANCHOR } } }),
    );
    expect(screen.getByText(EN["se.first2"])).toBeTruthy();
    expect(screen.getByText("Tomorrow")).toBeTruthy();
    expect(mockRecordOffer).toHaveBeenCalledWith(db, "intention", "shown", SE_TODAY);
    expect(mockSpeech).toHaveBeenCalledTimes(1);
  });

  it("waits for what is left today when the card's title depends on it (GR2-03)", async () => {
    let resolve: (value: unknown) => void = () => undefined;
    let onCard: ((value: unknown) => void) | undefined;
    mockLoad.mockImplementation((_db: unknown, _input: unknown, options: { onCard?: (value: unknown) => void }) => {
      onCard = options.onCard;
      return new Promise((done) => (resolve = done));
    });
    // An ordinary kept day: the title is "kept" with pages left, or "full" with nothing left.
    const input = seResult(seOverview(steady(20)));
    const pages = { done: 2, total: 5 };
    const card = seContext({ pages, celebrated: seShownBefore(input.overview!), celebratedRead: true, offers: { ...NO_OFFERS, shownToday: true } });
    expect(cardSettledWithoutRemaining(input, card)).toBe(false);
    render(<SessionHabitCards input={input} db={db} language="en" isDark={false} s={strings.en} />);
    await act(async () => onCard?.({ widgetRung: null, context: card }));
    expect(screen.queryByText(/2 of 5/)).toBeNull();
    expect(mockSpeech).not.toHaveBeenCalled();
    await act(async () => resolve({ widgetRung: null, context: { ...card, remaining: 3, offers: NO_OFFERS } }));
    expect(sessionEndModel(input, { ...card, remaining: 3 }).card?.title.key).toBe("se.kept");
    expect(screen.getByText(sessionEndModel(input, { ...card, remaining: 3 }).card!.title.text)).toBeTruthy();
  });

  it("releases the hold when the session end closes before its card loads (GR2-03)", async () => {
    mockLoad.mockReturnValue(new Promise(() => undefined));
    let held = true;
    const view = render(
      <SessionHabitCards input={seResult(seOverview(steady(20)))} db={db} language="en" isDark={false} s={strings.en} />,
    );
    void afterHeldWork().then(() => (held = false));
    await act(async () => undefined);
    expect(held).toBe(true);
    view.unmount();
    await act(async () => undefined);
    expect(held).toBe(false);
  });

  it("offers the goal as the user's intention with Not now holding it, in Arabic", async () => {
    mockLoad.mockResolvedValue({ widgetRung: null, context: seContext({ language: "ar", offers: { ...NO_OFFERS } }) });
    render(
      <SessionHabitCards
        input={seResult(seOverview(steady(20)))}
        db={db}
        language="ar"
        isDark={false}
        s={strings.ar}
      />,
    );
    await act(async () => undefined);
    expect(screen.getByText(strings.ar["se.goal.title"])).toBeTruthy();
    expect(screen.getByText("أنوي المواظبة على وِردي ٧ أيام إن شاء الله")).toBeTruthy();
    fireEvent.press(screen.getByText(strings.ar["se.goal.later"]));
    expect(mockPostpone).toHaveBeenCalledWith(db, SE_TODAY);
    expect(screen.queryByText(strings.ar["se.goal.title"])).toBeNull();
  });

  it("records a milestone's celebration and shows the session end's own permission ask", async () => {
    mockLoad.mockResolvedValue({
      widgetRung: null,
      context: seContext({
        offers: {
          ...NO_OFFERS,
          permission: { number: 1, action: "request" as const, anchor: DEFAULT_ANCHOR },
          anchor: DEFAULT_ANCHOR,
        },
      }),
    });
    render(
      <SessionHabitCards
        input={seResult(seOverview(seRun(SE_TODAY, 1)))}
        db={db}
        language="en"
        isDark={false}
        s={strings.en}
      />,
    );
    await act(async () => undefined);
    expect(screen.getByText(EN["se.first1"])).toBeTruthy();
    expect(screen.getByText("Want a daily reminder after Fajr? Two a day at most, unless you add more.")).toBeTruthy();

    mockLoad.mockResolvedValue({ widgetRung: null, context: seContext() });
    render(
      <SessionHabitCards
        input={seResult(seOverview(steady(30)))}
        db={db}
        language="en"
        isDark={false}
        s={strings.en}
      />,
    );
    await act(async () => undefined);
    expect(screen.getByText("30 days in a row!")).toBeTruthy();
    expect(mockCelebrations).toHaveBeenCalledWith(db, [celebratedKey(addDays(SE_TODAY, -29), 30)]);
  });

  it("holds Home's refresh behind the session end until its celebration is written (B3-FIX H1)", async () => {
    let written: () => void = () => undefined;
    mockCelebrations.mockImplementationOnce(() => new Promise<undefined>((resolve) => (written = () => resolve(undefined))));
    mockLoad.mockResolvedValue({ widgetRung: null, context: seContext() });
    const refreshHome = jest.fn();
    const stop = subscribeSessionSettled(refreshHome);
    render(<SessionHabitCards input={seResult(seOverview(steady(30)))} db={db} language="en" isDark={false} s={strings.en} />);
    noteSessionEnded();
    await act(async () => undefined);
    expect(screen.getByText("30 days in a row!")).toBeTruthy();
    // The card is on screen, but Home would read the milestone as still owed until its key is written.
    expect(refreshHome).not.toHaveBeenCalled();
    await act(async () => written());
    expect(refreshHome).toHaveBeenCalledTimes(1);
    stop();
  });

  it("holds Home's refresh until the session end's final stage has rendered (B3-FIX D)", async () => {
    const value = { widgetRung: null, context: seContext() };
    let finish: () => void = () => undefined;
    mockLoad.mockImplementationOnce((_db: unknown, _input: unknown, options: { onCard?: (card: typeof value) => void }) => {
      options.onCard?.(value);
      return new Promise((resolve) => (finish = () => resolve(value)));
    });
    const refreshHome = jest.fn();
    const stop = subscribeSessionSettled(refreshHome);
    render(<SessionHabitCards input={seResult(seOverview(steady(30)))} db={db} language="en" isDark={false} s={strings.en} />);
    noteSessionEnded();
    await act(async () => undefined);
    // The celebration shows at the first stage and its key is written, but the end screen still reads
    // what is left today and the offer. Home's refresh waits for those.
    expect(screen.getByText("30 days in a row!")).toBeTruthy();
    expect(mockCelebrations).toHaveBeenCalled();
    expect(refreshHome).not.toHaveBeenCalled();
    await act(async () => finish());
    expect(refreshHome).toHaveBeenCalledTimes(1);
    stop();
  });

  it("shows an earned grace day under the title", async () => {
    const length = Array.from({ length: 30 }, (_, i) => i + 8).find(
      (n) => !isStreakMilestone(n) && graceEarnedOn(steady(n), SE_TODAY, seOverview(steady(n)).settings.rules),
    )!;
    mockLoad.mockResolvedValue({ widgetRung: null, context: seContext() });
    render(
      <SessionHabitCards
        input={seResult(seOverview(steady(length)))}
        db={db}
        language="en"
        isDark={false}
        s={strings.en}
      />,
    );
    await act(async () => undefined);
    expect(screen.getByText(/^Grace day earned! You hold \d now\.$/)).toBeTruthy();
  });

  it("opens the khatm on its own screen over the day's card, with the du'a apart, Share and Done (GR2-02)", async () => {
    mockLoad.mockResolvedValue({ widgetRung: null, context: seContext({ khatm: "first" }) });
    render(
      withSafeArea(
        <SessionHabitCards
          input={seResult(seOverview(steady(20), { settings: { hafiz: true, showZayt: true } }))}
          db={db}
          language="en"
          isDark={false}
          s={strings.en}
        />,
      ),
    );
    await act(async () => undefined);
    const moment = screen.getByTestId("khatm-moment");
    expect(moment).toBeTruthy();
    // The title is said once, on the khatm's screen, and the card under it says the day.
    expect(screen.getAllByText("You finished memorizing the Quran.")).toHaveLength(1);
    expect(screen.getByText(EN["se.done"])).toBeTruthy();
    expect(screen.getByTestId("session-khatm-dua")).toBeTruthy();
    expect(screen.getByText(EN["se.khatm.dua"])).toBeTruthy();
    expect(screen.getByText(EN["se.khatm.share"])).toBeTruthy();
    expect(mockCelebrations).toHaveBeenCalledWith(db, expect.arrayContaining([KHATM_KEY]));
    fireEvent.press(screen.getByText(EN["se.khatm.done"]));
    expect(screen.queryByTestId("khatm-moment")).toBeNull();
    expect(screen.getByText(EN["se.done"])).toBeTruthy();
  });

  it("opens the khatm's screen in Arabic", async () => {
    mockLoad.mockResolvedValue({ widgetRung: null, context: seContext({ khatm: "first", language: "ar" }) });
    render(
      withSafeArea(
        <SessionHabitCards
          input={seResult(seOverview(steady(20), { settings: { hafiz: true } }))}
          db={db}
          language="ar"
          isDark={false}
          s={strings.ar}
        />,
      ),
    );
    await act(async () => undefined);
    expect(screen.getByText("أتممت حفظ القرآن.")).toBeTruthy();
    expect(screen.getByText(strings.ar["se.khatm.dua"])).toBeTruthy();
    expect(screen.getByText(strings.ar["se.khatm.done"])).toBeTruthy();
  });

  it("keeps the reason the user writes or picks on this device", async () => {
    mockLoad.mockResolvedValue({
      widgetRung: null,
      context: seContext({ offers: { ...NO_OFFERS, reasonDone: false } }),
    });
    render(
      <SessionHabitCards
        input={seResult(seOverview(seRun(SE_TODAY, 2)))}
        db={db}
        language="en"
        isDark={false}
        s={strings.en}
      />,
    );
    await act(async () => undefined);
    fireEvent.press(screen.getByText(EN["se.reason.s2"]));
    fireEvent.press(screen.getByText(EN.reasonSave));
    expect(mockSaveReason).toHaveBeenCalledWith(db, EN["se.reason.s2"]);
    expect(mockRecordOffer).toHaveBeenCalledWith(db, "reason", "saved", SE_TODAY);
    expect(screen.queryByText(EN["se.reason.title"])).toBeNull();
  });

  it("stores Zayt's partial line for the 10-day memory (D-10, 3.9)", async () => {
    const overview = seOverview([OLD, ...seRun(addDays(SE_TODAY, -1), 20)]);
    const tally = { pageUnits: 0, countedMs: 2 * 60_000, memorizeStep: false };
    mockLoad.mockResolvedValue({ widgetRung: null, context: seContext({ tally, planUnit: "ayah" }) });
    render(
      <SessionHabitCards
        input={seResult(overview, { event: null })}
        db={db}
        language="en"
        isDark={false}
        s={strings.en}
      />,
    );
    await act(async () => undefined);
    expect(mockSpeech).toHaveBeenCalledWith(db, {
      date: SE_TODAY,
      slot: "partial",
      key: expect.stringMatching(/^se\.z\.partial\d$/),
    });
  });

  it("stores the A06 pool clip it shows, and not again when today's record already names it (5.4 row 9)", async () => {
    const input = seResult(seOverview(steady(22)));
    mockLoad.mockResolvedValue({
      widgetRung: null,
      context: seContext({ poolClip: { today: null, before: "A06" } }),
    });
    render(<SessionHabitCards input={input} db={db} language="en" isDark={false} s={strings.en} />);
    await act(async () => undefined);
    expect(mockPoolClip).toHaveBeenCalledWith(db, { date: SE_TODAY, clip: "A06b" });

    mockPoolClip.mockClear();
    mockLoad.mockResolvedValue({
      widgetRung: null,
      context: seContext({ poolClip: { today: "A06b", before: "A06" } }),
    });
    render(
      <SessionHabitCards
        input={seResult(seOverview(steady(22)))}
        db={db}
        language="en"
        isDark={false}
        s={strings.en}
      />,
    );
    await act(async () => undefined);
    expect(mockPoolClip).not.toHaveBeenCalled();
  });

  it("still shows the result when its context cannot be read", async () => {
    mockLoad.mockRejectedValue(new Error("synthetic"));
    jest.spyOn(console, "warn").mockImplementation(() => {});
    render(
      <SessionHabitCards
        input={seResult(seOverview(steady(20)))}
        db={db}
        language="en"
        isDark={false}
        s={strings.en}
      />,
    );
    await act(async () => undefined);
    expect(screen.getByText(EN["se.done"])).toBeTruthy();
    jest.restoreAllMocks();
  });
});
