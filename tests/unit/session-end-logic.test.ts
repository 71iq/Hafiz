import { AppState, type AppStateStatus } from "react-native";
import { readDuePages } from "@/lib/engagement/due-page";
import { KHATM_KEY, sessionEndModel } from "@/lib/engagement/session-end";
import {
  holdBackgroundWork,
  holdSessionSettle,
  noteSessionEnded,
  runAfterHeldWork,
  settledFreshness,
  subscribeSessionSettled,
} from "@/lib/engagement/session-end-hold";
import {
  loadSessionEndCard,
  loadSessionEndContext,
  loadSessionEndOffers,
  readSessionRow,
  rememberSessionPoolClip,
  rememberSessionSpeech,
  totalsOf,
} from "@/lib/engagement/session-end-load";
import { addDays, atLocalTime } from "@/lib/habit/dates";
import { loadHabitOverview } from "@/lib/habit/queries";
import type { HabitDay } from "@/lib/habit/types";
import * as dailyPlan from "@/lib/hifz/daily-plan";
import { pageCardId } from "@/lib/hifz/units";
import { loadReminderContext } from "@/lib/notifications/schedule";
import { putSetting } from "@/tests/jest/fsrs";
import { LARGE_SESSION_ID, seedLargeHistory } from "@/tests/jest/large-history";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";
import { SE_NOW, SE_TODAY, seContext, seOverview, seResult, seRun } from "@/tests/jest/session-end-fixture";

jest.mock("expo-router", () => ({ router: { push: jest.fn(), navigate: jest.fn() } }));
jest.mock("@/lib/notifications/permission", () => ({
  ...jest.requireActual<typeof import("@/lib/notifications/permission")>("@/lib/notifications/permission"),
  readPermissionPrompt: jest.fn(async () => null),
}));

describe("session end hold (GR2-03, B3-FIX D)", () => {
  let listeners: ((state: AppStateStatus) => void)[] = [];
  const emit = (state: AppStateStatus) => {
    for (const listener of [...listeners]) listener(state);
  };

  beforeEach(() => {
    jest.useFakeTimers();
    listeners = [];
    jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
      const entry = listener as (state: AppStateStatus) => void;
      listeners.push(entry);
      return { remove: () => (listeners = listeners.filter((other) => other !== entry)) } as ReturnType<typeof AppState.addEventListener>;
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it.each(["background", "inactive"] as const)("runs queued replan immediately when the app goes %s", (state) => {
    const reschedule = jest.fn();
    const r1 = holdBackgroundWork();
    const r2 = holdBackgroundWork();
    runAfterHeldWork(reschedule);
    emit("active");
    expect(reschedule).not.toHaveBeenCalled();

    emit(state);
    expect(reschedule).toHaveBeenCalledTimes(1);
    expect(listeners).toHaveLength(0);
    r1();
    r2();
    jest.advanceTimersByTime(20_000);
    expect(reschedule).toHaveBeenCalledTimes(1);
    const next = jest.fn();
    runAfterHeldWork(next);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("waits in foreground, holds post-session refresh separately, and tracks same-day settled freshness", () => {
    const replan = jest.fn();
    const release = holdBackgroundWork();
    runAfterHeldWork(replan);
    jest.advanceTimersByTime(19_999);
    expect(replan).not.toHaveBeenCalled();
    release();
    expect(replan).toHaveBeenCalledTimes(1);
    expect(listeners).toHaveLength(0);

    const refreshHome = jest.fn();
    const stop = subscribeSessionSettled(refreshHome);
    const releaseCard = holdBackgroundWork();
    const releaseReads = holdSessionSettle();
    runAfterHeldWork(replan);
    noteSessionEnded();
    releaseCard();
    expect(replan).toHaveBeenCalledTimes(2);
    expect(refreshHome).not.toHaveBeenCalled();
    releaseReads();
    expect(refreshHome).toHaveBeenCalledTimes(1);

    const releaseAgain = holdSessionSettle();
    noteSessionEnded();
    emit("background");
    expect(refreshHome).toHaveBeenCalledTimes(2);
    releaseAgain();
    stop();

    jest.setSystemTime(new Date(2026, 11, 6, 23, 59, 0));
    const fresh = settledFreshness();
    expect(fresh.take()).toBe(false);
    fresh.mark();
    expect(fresh.take()).toBe(true);
    expect(fresh.take()).toBe(false);
    fresh.mark();
    fresh.clear();
    expect(fresh.take()).toBe(false);
    fresh.mark();
    jest.setSystemTime(new Date(2026, 11, 7, 0, 0, 10));
    expect(fresh.take()).toBe(false);
  });
});

describe("session-end SQLite reads: session row, pool clip and khatm (B5, 5.4, 6.5)", () => {
  const OLD: HabitDay = { localDate: "2026-01-01", status: "done", fullMet: false };
  const steady = (length: number) => [OLD, ...seRun(SE_TODAY, length)];
  const startedAt = new Date(SE_NOW.getTime() - 20 * 60_000).toISOString();
  const endedAt = new Date(SE_NOW.getTime() - 60_000).toISOString();
  const earlier = "2026-01-01T08:00:00.000Z";

  async function seedKhatm(lastAt: string) {
    const store = await openOutboxDatabase();
    store.sql.exec(`WITH RECURSIVE n(page) AS (SELECT 1 UNION ALL SELECT page + 1 FROM n WHERE page < 604)
      INSERT INTO study_cards (id, deck_id, due, stability, difficulty, elapsed_days, scheduled_days, learning_steps, created_at, updated_at)
      SELECT '${pageCardId(1).slice(0, -1)}' || page, 'hifz-pages', '${earlier}', 1, 5, 0, 1, 0,
             CASE WHEN page = 604 THEN '${lastAt}' ELSE '${earlier}' END, '${earlier}' FROM n`);
    store.sql
      .prepare(`INSERT INTO review_sessions (id, kind, started_at, ended_at, duration_ms, local_date, tz, new_lines, created_at, updated_at) VALUES ('s1', 'memorize', ?, ?, 1140000, ?, 'UTC', 0, ?, ?)`)
      .run(startedAt, endedAt, SE_TODAY, startedAt, endedAt);
    return store;
  }

  it("reads the session row named by habit_days or the latest ended today, and stores pool clip apart from speech", async () => {
    const store = await openOutboxDatabase();
    try {
      const insert = (id: string, endedMinutes: number, pages: number) =>
        store.sql
          .prepare(`INSERT INTO review_sessions (id, kind, started_at, ended_at, duration_ms, local_date, tz, pages_reviewed, new_lines, created_at, updated_at) VALUES (?, 'wird', ?, ?, ?, ?, 'UTC', ?, 0, ?, ?)`)
          .run(id, atLocalTime(SE_TODAY, endedMinutes - 10).toISOString(), atLocalTime(SE_TODAY, endedMinutes).toISOString(), 10 * 60_000, SE_TODAY, pages, SE_NOW.toISOString(), SE_NOW.toISOString());
      insert("session_a", 600, 2);
      insert("session_b", 700, 5);
      const overview = seOverview(steady(20));
      const event = { kind: "minimum_met" as const, length: 20 };
      expect((await readSessionRow(store.db, seResult(overview, { event }), SE_TODAY))?.id).toBe("session_b");
      store.sql
        .prepare("INSERT INTO habit_days (local_date, status, minimum_met, source_session_id, created_at, updated_at) VALUES (?, 'done', 1, 'session_a', ?, ?)")
        .run(SE_TODAY, SE_NOW.toISOString(), SE_NOW.toISOString());
      const row = await readSessionRow(store.db, seResult(overview, { event }), SE_TODAY);
      expect(row?.id).toBe("session_a");
      expect(totalsOf(row, 0)).toEqual({ pages: 2, minutes: 10, newLines: 0 });
      expect(totalsOf(null, 0)).toBeNull();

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
    } finally {
      await store.close();
    }
  });

  it("classifies khatm as first, held, or null from page timestamps, declaration, and achievement unlock", async () => {
    const input = seResult(seOverview(steady(22)));

    // Memorized last page in this session (new_lines 0)
    const fresh = await seedKhatm(new Date(SE_NOW.getTime() - 5 * 60_000).toISOString());
    try {
      const loaded = (await loadSessionEndContext(fresh.db, input, { language: "en", now: SE_NOW })).context;
      expect(loaded.totals?.newLines).toBe(0);
      expect(loaded.khatm).toBe("first");
      expect(sessionEndModel(input, loaded).khatm?.title.key).toBe("se.khatm.memorized");

      // Declared whole Quran -> held
      putSetting(fresh.sql, "habit_declared_whole_quran", "true", earlier);
      expect((await loadSessionEndContext(fresh.db, input, { language: "en", now: SE_NOW })).context.khatm).toBe("held");
    } finally {
      await fresh.close();
    }

    // 3 days later still first, then null once KHATM_KEY recorded
    const threeDays = await seedKhatm(new Date(SE_NOW.getTime() - 3 * 86_400_000).toISOString());
    try {
      expect((await loadSessionEndContext(threeDays.db, input, { language: "en", now: SE_NOW })).context.khatm).toBe("first");
      putSetting(threeDays.sql, KHATM_KEY, earlier, earlier);
      expect((await loadSessionEndContext(threeDays.db, input, { language: "en", now: SE_NOW })).context.khatm).toBeNull();
    } finally {
      await threeDays.close();
    }

    // >7 days ago -> held, unless quran_complete unlocked during this session
    const older = await seedKhatm("2026-12-01T08:00:00.000Z");
    try {
      expect((await loadSessionEndContext(older.db, input, { language: "en", now: SE_NOW })).context.khatm).toBe("held");
      older.sql.prepare("INSERT INTO achievement_unlocks (achievement_id, unlocked_at) VALUES ('quran_complete', ?)").run(endedAt);
      expect((await loadSessionEndContext(older.db, input, { language: "en", now: SE_NOW })).context.khatm).toBe("first");
    } finally {
      await older.close();
    }
  });
});

describe("session-end and replan read cost on a large history (GR2-03)", () => {
  const HORIZON = Array.from({ length: 15 }, (_, i) => addDays(SE_TODAY, i));
  let store: OutboxDatabase;
  let plans: jest.SpyInstance;

  beforeAll(async () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    plans = jest.spyOn(dailyPlan, "buildDailyPlan");
    store = await openOutboxDatabase();
    await seedLargeHistory(store, { today: SE_TODAY, now: SE_NOW });
  }, 120_000);

  afterAll(async () => {
    await store.close();
    jest.restoreAllMocks();
  });

  async function counted<T>(work: () => Promise<T>) {
    plans.mockClear();
    const before = store.statements.length;
    const value = await work();
    return { value, plans: plans.mock.calls.length, statements: store.statements.slice(before) };
  }

  async function sessionResult() {
    const overview = await loadHabitOverview(store.db, { now: SE_NOW });
    return { event: { kind: "minimum_met" as const, length: overview.streak.length }, overview, againCount: 0, total: 20, durationMs: 20 * 60_000 };
  }

  it("splits card and offers into two 1-plan stages and gates khatm window reads behind the whole-Quran precheck", async () => {
    const result = await sessionResult();
    const card = await counted(() => loadSessionEndCard(store.db, result, { language: "en", now: SE_NOW }));
    expect(card.plans).toBe(1);
    expect(card.value.context.offers.shownToday).toBe(true);
    expect(card.value.context.remaining).toBeNull();

    const offers = await counted(() => loadSessionEndOffers(store.db, result, card.value, { now: SE_NOW }));
    expect(offers.plans).toBe(1);
    expect(offers.value.context.remaining).not.toBeNull();

    const { value: whole, statements } = await counted(() => loadSessionEndContext(store.db, result, { language: "en", now: SE_NOW }));
    expect(statements.length).toBeLessThanOrEqual(card.statements.length + offers.statements.length);
    expect(offers.value.context).toEqual({ ...whole.context, now: offers.value.context.now });
    expect(whole.context.totals).toEqual({ pages: 20, minutes: 20, newLines: 0 });
    expect(whole.context.khatm).toBe("held");

    const pageLists = (stmts: string[]) => stmts.filter((s) => s.includes("SELECT id, suspended_at FROM study_cards")).length;
    const windows = (stmts: string[]) => stmts.filter((s) => s.includes("awarded_before")).length;

    putSetting(store.sql, KHATM_KEY, SE_NOW.toISOString(), SE_NOW.toISOString());
    const recorded = await counted(() => loadSessionEndCard(store.db, result, { language: "en", now: SE_NOW }));
    expect(windows(recorded.statements)).toBe(0);
    expect(recorded.value.context.khatm).toBeNull();
    store.sql.prepare("DELETE FROM user_settings WHERE key = ?").run(KHATM_KEY);

    const full = await counted(() => loadSessionEndCard(store.db, result, { language: "en", now: SE_NOW }));
    expect(pageLists(full.statements)).toBe(pageLists(recorded.statements) + 1);
    expect(windows(full.statements)).toBe(1);
    expect(full.value.context.khatm).toBe("held");

    store.sql.prepare("UPDATE study_cards SET suspended_at = ? WHERE id = ?").run(SE_NOW.toISOString(), pageCardId(604));
    const short = await counted(() => loadSessionEndCard(store.db, result, { language: "en", now: SE_NOW }));
    expect(pageLists(short.statements)).toBe(pageLists(recorded.statements) + 1);
    expect(windows(short.statements)).toBe(0);
    expect(short.value.context.khatm).toBeNull();
    store.sql.prepare("UPDATE study_cards SET suspended_at = NULL WHERE id = ?").run(pageCardId(604));
  });

  it("caches future daily plans across due-page, widget and reminder replans until history changes", async () => {
    const first = await counted(() => readDuePages(store.db, HORIZON, { now: SE_NOW, today: SE_TODAY }));
    expect(first.plans).toBeLessThanOrEqual(HORIZON.length);
    const again = await counted(() => readDuePages(store.db, HORIZON, { now: SE_NOW, today: SE_TODAY }));
    expect(again.plans).toBe(1);
    expect(again.value).toEqual(first.value);

    const widget = await counted(() => readDuePages(store.db, HORIZON.slice(1, 9), { now: SE_NOW, today: SE_TODAY }));
    expect(widget.plans).toBe(0);

    const later = first.value.get(addDays(SE_TODAY, 3))!;
    expect(later).toBeDefined();
    const stamp = new Date(SE_NOW.getTime() + 60_000).toISOString();
    store.sql
      .prepare(`INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at, session_id, local_date, tz) VALUES (?, 3, 2, ?, 30, 5, 30, 30, ?, ?, ?, 'UTC')`)
      .run(pageCardId(later.page), addDays(SE_TODAY, 30), stamp, LARGE_SESSION_ID, SE_TODAY);
    store.sql
      .prepare("UPDATE study_cards SET last_review = ?, due = ? WHERE id = ?")
      .run(stamp, atLocalTime(addDays(SE_TODAY, 30), 0).toISOString(), pageCardId(later.page));

    const after = await counted(() => readDuePages(store.db, HORIZON, { now: SE_NOW, today: SE_TODAY }));
    expect(after.plans).toBe(HORIZON.length);
    let fresh: Map<string, unknown> | null = null;
    await jest.isolateModulesAsync(async () => {
      const isolated = jest.requireActual<typeof import("@/lib/engagement/due-page")>("@/lib/engagement/due-page");
      fresh = await isolated.readDuePages(store.db, HORIZON, { now: SE_NOW, today: SE_TODAY });
    });
    expect(after.value).toEqual(fresh);
    expect(after.value.get(addDays(SE_TODAY, 3))?.page).not.toBe(later.page);

    await loadReminderContext(store.db, { now: SE_NOW, language: "en" });
    const replan = await counted(() => loadReminderContext(store.db, { now: SE_NOW, language: "en" }));
    expect(replan.plans).toBeLessThanOrEqual(3);
  });
});
