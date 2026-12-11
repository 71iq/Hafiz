/**
 * Habit wird progress on grade, make-up window/attribution, D-02 upgrade rules, settle/excuses/pause,
 * earn-back, recitation errors & mistake inbox, log reconciliation, lighter week, dayTallySql,
 * step-6 memorization, off-app entries (D-16), and local calendar ordinals & DST review stats.
 */
import { DatabaseSync } from "node:sqlite";
import type { SQLiteDatabase } from "expo-sqlite";
import * as fc from "fast-check";
import { putUserSetting } from "@/lib/database/user-settings";
import { dayIndexFromLocalDateKey, dayIndexFromUtcDateKey } from "@/lib/date";
import { DEFAULT_REVIEW_SAVE_CONTEXT, persistReviewTransition, type ReviewSaveContext } from "@/lib/fsrs/persist-review";
import { getReviewStats, setStudyCardMarked } from "@/lib/fsrs/queries";
import { subscribeReviewActivity } from "@/lib/fsrs/review-events";
import { endReviewSession, readReviewSession, startReviewSession } from "@/lib/fsrs/review-sessions";
import { calculateReviewTransition } from "@/lib/fsrs/review-transition";
import { Rating, type Grade } from "@/lib/fsrs/scheduler";
import { makeUpCutoffFor } from "@/lib/habit/cutoff";
import { addDays, atLocalTime, localDateOf } from "@/lib/habit/dates";
import { dayTallySql, STUDY_RULES_FROM, tallyReviews } from "@/lib/habit/minimum";
import { createOffAppQueue } from "@/lib/habit/off-app";
import {
  applyRemoteHabitDay, clearExcusedDay, endHabitPause, loadHabitOverview, markExcusedDays,
  markFullWirdIfComplete, putHabitDay, readHabitDayRow, readSelfReportedDates, recordOffAppDay,
  setHabitPause, settleHabitDays,
} from "@/lib/habit/queries";
import { reconcileHabitDaysFromLogs } from "@/lib/habit/reconcile";
import { HABIT_RULES_CLIENT_KEY, HABIT_SETTING_KEYS, markOldRulesRunsOnce, noteHabitRulesClientOnce, readHabitSettings } from "@/lib/habit/settings";
import { OFF_APP_PREFIX, type HabitDayRow } from "@/lib/habit/types";
import { countMistakeInbox, readMistakeInbox } from "@/lib/hifz/errors";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

const DECK = "default-retention";
const TODAY = "2026-03-10";
const PAGE_PLAN = { studyCounts: false, retentionCounts: false };
let store: OutboxDatabase;

const count = (table: string, where = "1 = 1") => Number(store.sql.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE ${where}`).get()?.count);
const doneDay = (date: string): HabitDayRow => {
  const at = atLocalTime(date, 20 * 60).toISOString();
  return { local_date: date, status: "done", earned_status: "done", reason: null, excuse_updated_at: null, minimum_met: 1, full_met: 0, manzil_cycle_completed: 0, source_session_id: null, credited_through: null, tz: "Asia/Amman", created_at: at, updated_at: at };
};
const seedDone = (dates: string[]) => store.db.withTransactionAsync(async (tx) => { for (const d of dates) await putHabitDay(tx, doneDay(d)); });

async function grade(cardId: string, at: Date, rating: Grade = Rating.Good, context: Partial<ReviewSaveContext> = {}) {
  const card = await setStudyCardMarked(store.db, DECK, cardId, false);
  return persistReviewTransition({ db: store.db, cardId, transition: calculateReviewTransition({ card, rating, reviewedAt: at }), context: { ...DEFAULT_REVIEW_SAVE_CONTEXT, ...context } });
}

async function reciteMinimum(date: string, startMin: number, n = 10, prefix = "2") {
  let last;
  for (let i = 0; i < n; i += 1) last = await grade(`${prefix}:${startMin + i + 1}`, atLocalTime(date, startMin + i));
  return last!;
}

beforeEach(async () => {
  store = await openOutboxDatabase();
  jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  await store.db.getFirstAsync("SELECT 1");
  await store.close();
  jest.restoreAllMocks();
});

describe("wird progress on grade, make-up window & attribution (STR-01, STR-07, STR-08, D-28)", () => {
  const yesterday = addDays(TODAY, -1);

  it("completes minimum once, publishes milestone, stores log detail, meets by time, and rolls back on queue failure", async () => {
    let ev;
    for (let i = 0; i < 9; i += 1) ev = await grade(`2:${i + 1}`, atLocalTime(TODAY, 600 + i));
    expect([ev!.wird, await readHabitDayRow(store.db, TODAY)]).toEqual([{ kind: "none" }, null]);
    expect((await grade("2:10", atLocalTime(TODAY, 610))).wird).toEqual({ kind: "minimum_met", length: 1 });
    expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ status: "done", minimum_met: 1 });
    expect([(await grade("2:11", atLocalTime(TODAY, 611))).wird, count("sync_queue", "table_name = 'habit_days'")]).toEqual([{ kind: "none" }, 1]);

    // Rollback on queue insert failure (3rd insert = habit_days)
    const s2 = await openOutboxDatabase();
    try {
      const card = await setStudyCardMarked(s2.db, DECK, "page:madani15:1", false);
      s2.failQueueInsert(3);
      await expect(persistReviewTransition({ db: s2.db, cardId: card.id, transition: calculateReviewTransition({ card, rating: Rating.Good, reviewedAt: atLocalTime(TODAY, 600) }) })).rejects.toThrow("Synthetic sync_queue write failure");
      expect([Number(s2.sql.prepare("SELECT COUNT(*) AS n FROM study_log").get()?.n), Number(s2.sql.prepare("SELECT COUNT(*) AS n FROM habit_days").get()?.n), s2.sql.prepare("SELECT reps FROM study_cards WHERE id = ?").get(card.id)]).toEqual([0, 0, { reps: card.reps }]);
    } finally { await s2.close(); }

    // Milestone publish + log detail + 5-min duration
    await store.close();
    store = await openOutboxDatabase();
    await seedDone([addDays(TODAY, -2), addDays(TODAY, -1)]);
    const heard = jest.fn();
    const unsub = subscribeReviewActivity(heard);
    try {
      await reciteMinimum(TODAY, 600);
      await grade("2:255", atLocalTime(TODAY, 611), Rating.Hard, { durationMs: 42_000, supportLevel: 3, proposedRating: 2 });
      expect(heard.mock.calls.map(([e]) => e).filter((e) => e.kind !== "none")).toEqual([{ kind: "minimum_met", length: 3 }]);
    } finally { unsub(); }
    const log = store.sql.prepare("SELECT * FROM study_log WHERE card_id = '2:255'").get();
    expect(log).toMatchObject({ local_date: TODAY, duration_ms: 42_000, support_level: 3, proposed_rating: 2, grader: "self", error_count: 0 });
    expect(typeof log?.tz).toBe("string");
    const queued = JSON.parse(String(store.sql.prepare("SELECT data FROM sync_queue WHERE table_name = 'study_log' ORDER BY id DESC LIMIT 1").get()?.data));
    expect(queued).toMatchObject({ local_date: TODAY, duration_ms: 42_000, support_level: 3, grader: "self" });

    await store.close();
    store = await openOutboxDatabase();
    await grade("2:1", atLocalTime(TODAY, 600), Rating.Good, { durationMs: 180_000 });
    expect((await grade("2:2", atLocalTime(TODAY, 604), Rating.Good, { durationMs: 120_000 })).wird.kind).toBe("minimum_met");
  });

  it("credits make-up before cutoff, handles remote done/grace/excuse, after-cutoff, unsettled gaps & rest days", async () => {
    const fresh = async (fn: () => Promise<void>) => { await store.close(); store = await openOutboxDatabase(); await fn(); };
    const restOn = async (date: string) => store.db.withTransactionAsync((tx) =>
      putUserSetting(tx, HABIT_SETTING_KEYS.restWeekdays, JSON.stringify({ weekdays: [new Date(`${date}T12:00:00Z`).getUTCDay()], from: "2026-01-01", previous: null })),
    );

    // Basic make-up + makeup_for attribution + today separate
    await seedDone([addDays(TODAY, -3), addDays(TODAY, -2)]);
    expect((await reciteMinimum(TODAY, 9 * 60)).wird).toEqual({ kind: "made_up", madeUpDay: yesterday, length: 3 });
    expect(await readHabitDayRow(store.db, yesterday)).toMatchObject({ status: "made_up", credited_through: atLocalTime(TODAY, 9 * 60 + 9).toISOString() });
    expect(await readHabitDayRow(store.db, TODAY)).toBeNull();
    expect(await loadHabitOverview(store.db, { now: atLocalTime(TODAY, 10 * 60) })).toMatchObject({ minimumProgressToday: 0, streak: { length: 3, atRisk: true } });
    await grade("3:1", atLocalTime(TODAY, 9 * 60 + 30));
    const mf = store.sql.prepare("SELECT makeup_for FROM study_log ORDER BY reviewed_at").all() as { makeup_for: string | null }[];
    expect([mf.slice(0, 10).every((r) => r.makeup_for === yesterday), mf[10]]).toEqual([true, { makeup_for: null }]);
    for (let i = 0; i < 8; i += 1) await grade(`4:${i + 1}`, atLocalTime(TODAY, 10 * 60 + i));
    expect((await grade("4:9", atLocalTime(TODAY, 10 * 60 + 8))).wird).toEqual({ kind: "minimum_met", length: 4 });

    // Remote done on yesterday keeps credited reviews off today
    await fresh(async () => {
      await seedDone([addDays(TODAY, -3), addDays(TODAY, -2)]);
      await reciteMinimum(TODAY, 9 * 60);
      await applyRemoteHabitDay(store.db, doneDay(yesterday));
      expect(await readHabitDayRow(store.db, yesterday)).toMatchObject({ status: "done", credited_through: expect.any(String) });
      expect((await loadHabitOverview(store.db, { now: atLocalTime(TODAY, 10 * 60) })).minimumProgressToday).toBe(0);
      for (let i = 0; i < 9; i += 1) expect((await grade(`3:${i + 1}`, atLocalTime(TODAY, 10 * 60 + i))).wird).toEqual({ kind: "none" });
      expect((await grade("3:10", atLocalTime(TODAY, 10 * 60 + 9))).wird).toEqual({ kind: "minimum_met", length: 4 });
    });

    // Remote grace before this device's later Dhuhr cutoff still allows finishing make-up
    await fresh(async () => {
      const dhuhr = (d: string) => atLocalTime(d, 13 * 60);
      await seedDone([addDays(TODAY, -3), addDays(TODAY, -2)]);
      for (let i = 0; i < 5; i += 1) await grade(`2:${i + 1}`, atLocalTime(TODAY, 10 * 60 + i), Rating.Good, { dhuhr });
      await applyRemoteHabitDay(store.db, { ...doneDay(yesterday), status: "grace", earned_status: "grace", minimum_met: 0 });
      expect(await loadHabitOverview(store.db, { now: atLocalTime(TODAY, 12 * 60 + 35), dhuhr })).toMatchObject({ streak: { makeUpPending: true, length: 3 }, minimumProgressToday: 0.5 });
      let ev;
      for (let i = 0; i < 5; i += 1) ev = await grade(`3:${i + 1}`, atLocalTime(TODAY, 12 * 60 + 40 + i), Rating.Good, { dhuhr });
      expect(ev!.wird).toEqual({ kind: "made_up", madeUpDay: yesterday, length: 3 });
      expect([await readHabitDayRow(store.db, yesterday), await readHabitDayRow(store.db, TODAY), (await loadHabitOverview(store.db, { now: atLocalTime(TODAY, 14 * 60), dhuhr })).minimumProgressToday]).toEqual([expect.objectContaining({ status: "made_up", earned_status: "made_up" }), null, 0]);
    });

    // Excused yesterday, after-cutoff, ended streak, and unsettled earlier gap
    await fresh(async () => {
      await seedDone([addDays(TODAY, -3), addDays(TODAY, -2)]);
      await markExcusedDays(store.db, { from: yesterday, to: yesterday, reason: "illness", now: atLocalTime(TODAY, 8 * 60) });
      expect((await reciteMinimum(TODAY, 9 * 60)).wird).toEqual({ kind: "minimum_met", length: 4 });
      expect(await readHabitDayRow(store.db, yesterday)).toMatchObject({ status: "excused" });
    });
    await fresh(async () => {
      await seedDone([addDays(TODAY, -3), addDays(TODAY, -2)]);
      expect((await reciteMinimum(TODAY, 13 * 60)).wird).toEqual({ kind: "minimum_met", length: 1 });
      expect(await readHabitDayRow(store.db, yesterday)).toBeNull();
    });
    await fresh(async () => {
      await seedDone([addDays(TODAY, -4)]);
      expect((await reciteMinimum(TODAY, 9 * 60)).wird).toEqual({ kind: "minimum_met", length: 1 });
    });
    await fresh(async () => {
      await seedDone([addDays(TODAY, -5), addDays(TODAY, -4), addDays(TODAY, -3)]);
      expect((await loadHabitOverview(store.db, { now: atLocalTime(TODAY, 8 * 60) })).headline.kind).toBe("make_up_open");
      expect((await reciteMinimum(TODAY, 9 * 60)).wird).toMatchObject({ kind: "made_up", madeUpDay: yesterday });
    });

    // Unsettled rest days
    await fresh(async () => {
      await seedDone([addDays(TODAY, -3), addDays(TODAY, -2)]);
      await restOn(yesterday);
      const before = await loadHabitOverview(store.db, { now: atLocalTime(TODAY, 8 * 60) });
      expect([before.streak.makeUpPending, before.headline.kind, before.days.find((d) => d.localDate === yesterday)?.status]).toEqual([false, "at_risk", "paused"]);
      expect((await reciteMinimum(TODAY, 9 * 60)).wird).toEqual({ kind: "minimum_met", length: 3 });
      expect([await readHabitDayRow(store.db, TODAY), await readHabitDayRow(store.db, yesterday), count("study_log", "makeup_for IS NOT NULL")]).toEqual([expect.objectContaining({ status: "done" }), null, 0]);
      await settleHabitDays(store.db, { now: atLocalTime(TODAY, 10 * 60) });
      expect([await readHabitDayRow(store.db, yesterday), (await loadHabitOverview(store.db, { now: atLocalTime(TODAY, 10 * 60) })).streak.length]).toEqual([expect.objectContaining({ status: "paused" }), 3]);
    });
    await fresh(async () => {
      await seedDone([addDays(TODAY, -3)]);
      await restOn(addDays(TODAY, -2));
      expect((await loadHabitOverview(store.db, { now: atLocalTime(TODAY, 8 * 60) })).headline.kind).toBe("make_up_open");
      expect((await reciteMinimum(TODAY, 9 * 60)).wird).toEqual({ kind: "made_up", madeUpDay: yesterday, length: 2 });
      expect([await readHabitDayRow(store.db, yesterday), await readHabitDayRow(store.db, TODAY)]).toEqual([expect.objectContaining({ status: "made_up" }), null]);
    });
    await fresh(async () => {
      await seedDone([addDays(TODAY, -5)]);
      await restOn(yesterday);
      expect((await reciteMinimum(TODAY, 9 * 60)).wird).toEqual({ kind: "minimum_met", length: 1 });
      expect(await readHabitDayRow(store.db, yesterday)).toBeNull();
    });
  });

  it("session-level make-up pinning, unfinished make-up isolation, and multi-device make-up reconciliation", async () => {
    const fresh = async (fn: () => Promise<void>) => { await store.close(); store = await openOutboxDatabase(); await fn(); };
    const insertMu = (cardId: string, at: Date, makeupFor: string | null) =>
      store.sql.prepare(`INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at, local_date, grader, makeup_for) VALUES (?, 3, 2, ?, 1, 1, 0, 1, ?, ?, 'self', ?)`).run(cardId, at.toISOString(), at.toISOString(), localDateOf(at), makeupFor);
    const rec = (dates: string[]) => store.db.withTransactionAsync(async (tx) => { await reconcileHabitDaysFromLogs(tx, { now: atLocalTime(TODAY, 14 * 60), dates: new Set(dates) }); });

    await seedDone([addDays(TODAY, -3), addDays(TODAY, -2)]);
    const s1 = startReviewSession("wird", { now: atLocalTime(TODAY, 9 * 60) });
    for (let i = 0; i < 10; i += 1) await grade(`2:${i + 1}`, atLocalTime(TODAY, 9 * 60 + i), Rating.Good, { session: s1 });
    expect(await readHabitDayRow(store.db, yesterday)).toMatchObject({ status: "made_up", source_session_id: s1.id });
    for (let i = 0; i < 10; i += 1) await grade(`3:${i + 1}`, atLocalTime(TODAY, 9 * 60 + 20 + i), Rating.Good, { session: s1 });
    for (let i = 0; i < 10; i += 1) await grade(`4:${i + 1}`, atLocalTime(TODAY, 13 * 60 + i), Rating.Good, { session: s1 });
    expect([await readHabitDayRow(store.db, TODAY), store.sql.prepare("SELECT DISTINCT makeup_for FROM study_log WHERE session_id = ?").all(s1.id)]).toEqual([null, [{ makeup_for: yesterday }]]);
    const s2 = startReviewSession("wird", { now: atLocalTime(TODAY, 15 * 60) });
    for (let i = 0; i < 10; i += 1) await grade(`5:${i + 1}`, atLocalTime(TODAY, 15 * 60 + i), Rating.Good, { session: s2 });
    expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ status: "done", source_session_id: s2.id });

    // Sync replacing source_session_id or turning yesterday into done still keeps session pinned to yesterday
    for (const sqlUpdate of [
      "UPDATE habit_days SET source_session_id = 'session-other-device' WHERE local_date = ?",
      "UPDATE habit_days SET status = 'done', earned_status = 'done' WHERE local_date = ?",
    ]) {
      await fresh(async () => {
        await seedDone([addDays(TODAY, -3), addDays(TODAY, -2)]);
        const s = startReviewSession("wird", { now: atLocalTime(TODAY, 9 * 60) });
        for (let i = 0; i < 10; i += 1) await grade(`2:${i + 1}`, atLocalTime(TODAY, 9 * 60 + i), Rating.Good, { session: s });
        store.sql.prepare(sqlUpdate).run(yesterday);
        for (let i = 0; i < 10; i += 1) await grade(`3:${i + 1}`, atLocalTime(TODAY, 9 * 60 + 20 + i), Rating.Good, { session: s });
        expect([await readHabitDayRow(store.db, TODAY), store.sql.prepare("SELECT DISTINCT makeup_for FROM study_log WHERE session_id = ?").all(s.id)]).toEqual([null, [{ makeup_for: yesterday }]]);
      });
    }

    // Unfinished make-up session before cutoff does not finish late, counts later grades for today; unfinished non-session grades stay off today
    await fresh(async () => {
      await seedDone([addDays(TODAY, -3), addDays(TODAY, -2)]);
      const s = startReviewSession("wird", { now: atLocalTime(TODAY, 11 * 60) });
      for (let i = 0; i < 5; i += 1) await grade(`2:${i + 1}`, atLocalTime(TODAY, 11 * 60 + i), Rating.Good, { session: s });
      for (let i = 0; i < 10; i += 1) await grade(`3:${i + 1}`, atLocalTime(TODAY, 13 * 60 + i), Rating.Good, { session: s });
      expect((await readHabitDayRow(store.db, yesterday))?.status ?? null).not.toBe("made_up");
      expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ status: "done" });
    });
    await fresh(async () => {
      await seedDone([addDays(TODAY, -3), addDays(TODAY, -2)]);
      for (let i = 0; i < 5; i += 1) await grade(`2:${i + 1}`, atLocalTime(TODAY, 9 * 60 + i));
      for (let i = 0; i < 9; i += 1) expect((await grade(`3:${i + 1}`, atLocalTime(TODAY, 13 * 60 + i))).wird).toEqual({ kind: "none" });
      expect((await grade("3:10", atLocalTime(TODAY, 13 * 60 + 9))).wird).toEqual({ kind: "minimum_met", length: 1 });
      expect(await readHabitDayRow(store.db, yesterday)).toBeNull();
    });

    // Pulled & split-device make-up reconciliation
    await fresh(async () => {
      await seedDone([addDays(TODAY, -3), addDays(TODAY, -2)]);
      for (let i = 0; i < 10; i += 1) insertMu(`2:${i + 1}`, atLocalTime(TODAY, 9 * 60 + i), yesterday);
      await rec([TODAY, yesterday]);
      expect([await readHabitDayRow(store.db, yesterday), await readHabitDayRow(store.db, TODAY)]).toEqual([expect.objectContaining({ status: "made_up" }), null]);
    });
    await fresh(async () => {
      await seedDone([addDays(TODAY, -3), addDays(TODAY, -2)]);
      insertMu("half:madani15:5:a", atLocalTime(TODAY, 9 * 60), yesterday);
      insertMu("half:madani15:5:b", atLocalTime(TODAY, 10 * 60), yesterday);
      await rec([TODAY, yesterday]);
      expect([await readHabitDayRow(store.db, yesterday), await readHabitDayRow(store.db, TODAY)]).toEqual([expect.objectContaining({ status: "made_up" }), null]);
    });
  });
});

describe("upgrade rules, settle/excuses/pause, earn-back, errors, reconcile, lighter week, step-6 & off-app", () => {
  it("D-02 upgrade markers on existing vs fresh install and multi-device LWW sync", async () => {
    const days = ["2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-21"];
    const d = "2026-12-22";
    const now = atLocalTime(d, 15 * 60);
    const graceRow = (): HabitDayRow => ({ ...doneDay("2026-12-20"), status: "grace", earned_status: "grace", minimum_met: 0 });
    const dbStart = () => store.db.withTransactionAsync(async (tx) => { await noteHabitRulesClientOnce(tx, now); await markOldRulesRunsOnce(tx, now); });
    const seedOld = async () => { await seedDone(days); await store.db.withTransactionAsync(async (tx) => { await putHabitDay(tx, graceRow()); }); };

    await seedOld();
    await dbStart();
    expect([
      store.sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(HABIT_RULES_CLIENT_KEY)?.value,
      store.sql.prepare("SELECT value FROM user_settings WHERE key = 'habit_old_rules_run_2026-12-21'").get()?.value,
      count("sync_queue", "table_name = 'user_settings' AND row_id = 'habit_old_rules_run_2026-12-21'"),
      count("sync_queue", `table_name = 'user_settings' AND row_id = '${HABIT_RULES_CLIENT_KEY}'`),
      (await readHabitSettings(store.db)).rules.oldRulesThrough,
      (await loadHabitOverview(store.db, { now })).streak.length,
    ]).toEqual(["done", "2026-12-21", 1, 0, "2026-12-21", 7]);
    await settleHabitDays(store.db, { now });
    await dbStart();
    expect([(await loadHabitOverview(store.db, { now })).streak.length, count("sync_queue", "table_name = 'user_settings' AND row_id LIKE 'habit_old_rules_run%'")]).toEqual([7, 1]);

    // Fresh install pulls same days -> counts wird days only (6)
    await store.close();
    store = await openOutboxDatabase();
    await dbStart();
    await seedOld();
    await settleHabitDays(store.db, { now });
    await dbStart();
    expect([count("user_settings", "key LIKE 'habit_old_rules_run%'"), (await loadHabitOverview(store.db, { now })).streak.length]).toEqual([0, 6]);

    // Two devices keep both markers through LWW
    const rows = new Map<string, { value: string; updated_at: string }>();
    const [phone, tablet] = [await openOutboxDatabase(), await openOutboxDatabase()];
    try {
      const startOn = async (dev: OutboxDatabase, dates: string[], at: Date) => {
        await dev.db.withTransactionAsync(async (tx) => { for (const dt of dates) await putHabitDay(tx, doneDay(dt)); });
        await dev.db.withTransactionAsync(async (tx) => { await noteHabitRulesClientOnce(tx, at); await markOldRulesRunsOnce(tx, at); });
        for (const r of dev.sql.prepare("SELECT key, value, updated_at FROM user_settings WHERE key LIKE 'habit_old_rules_run%'").all() as { key: string; value: string; updated_at: string }[]) {
          const ex = rows.get(r.key);
          if (!ex || ex.updated_at < r.updated_at) rows.set(r.key, { value: r.value, updated_at: r.updated_at });
        }
      };
      await startOn(phone, ["2026-12-15", "2026-12-16", "2026-12-24", "2026-12-25", "2026-12-26"], atLocalTime("2026-12-26", 9 * 60));
      await startOn(tablet, ["2026-12-15", "2026-12-16", "2026-12-17"], atLocalTime("2027-01-03", 9 * 60));
      for (const dev of [phone, tablet]) {
        for (const [k, r] of rows) dev.sql.prepare("INSERT OR REPLACE INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, ?, ?, NULL)").run(k, r.value, r.updated_at);
        expect((await readHabitSettings(dev.db)).rules.oldRulesThrough).toBe("2026-12-26");
      }
    } finally { await phone.close(); await tablet.close(); }
  });

  it("settle pass, excuses, pause, full wird, earn-back (3 days & 2 full wirds), and mistake inbox", async () => {
    const fresh = async (fn: () => Promise<void>) => { await store.close(); store = await openOutboxDatabase(); await fn(); };

    await seedDone([addDays(TODAY, -4), addDays(TODAY, -3), addDays(TODAY, -2)]);
    expect(await settleHabitDays(store.db, { now: atLocalTime(TODAY, 9 * 60) })).toEqual([]);
    expect(await settleHabitDays(store.db, { now: atLocalTime(TODAY, 13 * 60) })).toEqual([{ localDate: addDays(TODAY, -1), status: "grace" }]);
    expect(await settleHabitDays(store.db, { now: atLocalTime(TODAY, 14 * 60) })).toEqual([]);
    expect(await loadHabitOverview(store.db, { now: atLocalTime(TODAY, 14 * 60) })).toMatchObject({ graceHeld: 0, recentGraceDay: addDays(TODAY, -1), headline: { kind: "at_risk", length: 4 } });

    await fresh(async () => {
      await seedDone([addDays(TODAY, -6), addDays(TODAY, -5), addDays(TODAY, -4), addDays(TODAY, -2)]);
      expect(await settleHabitDays(store.db, { now: atLocalTime(TODAY, 9 * 60) })).toEqual([{ localDate: addDays(TODAY, -3), status: "grace" }]);
      expect((await loadHabitOverview(store.db, { now: atLocalTime(TODAY, 9 * 60) })).streak).toMatchObject({ length: 5, makeUpPending: true });
    });

    await fresh(async () => {
      const now = atLocalTime(TODAY, 600);
      await markExcusedDays(store.db, { from: addDays(TODAY, -1), to: addDays(TODAY, 1), reason: "illness", now });
      expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ status: "excused", reason: "other" });
      await expect(markExcusedDays(store.db, { from: addDays(TODAY, -4), to: TODAY, reason: "travel", now })).rejects.toThrow(RangeError);
      await reciteMinimum(TODAY, 700);
      await clearExcusedDay(store.db, { date: TODAY, now: atLocalTime(TODAY, 800) });
      await clearExcusedDay(store.db, { date: addDays(TODAY, 1), now: atLocalTime(TODAY, 800) });
      expect([await readHabitDayRow(store.db, TODAY), await readHabitDayRow(store.db, addDays(TODAY, 1))]).toEqual([expect.objectContaining({ status: "done", reason: null }), expect.objectContaining({ status: null, reason: null })]);
    });

    await fresh(async () => {
      const [yest, end, now] = [addDays(TODAY, -1), addDays(TODAY, 5), atLocalTime(TODAY, 15 * 60)];
      await setHabitPause(store.db, { start: yest, end, now: atLocalTime(yest, 15 * 60) });
      await settleHabitDays(store.db, { now });
      expect((await loadHabitOverview(store.db, { now })).headline).toMatchObject({ kind: "paused", until: end });
      await endHabitPause(store.db);
      const ov = await loadHabitOverview(store.db, { now });
      expect([ov.settings.pause, ov.headline, await readHabitDayRow(store.db, yest), await readHabitDayRow(store.db, TODAY)]).toEqual([null, { kind: "kept_today", length: 0 }, expect.objectContaining({ status: "paused" }), expect.objectContaining({ status: "paused" })]);
      await reciteMinimum(TODAY, 16 * 60);
      expect((await loadHabitOverview(store.db, { now: atLocalTime(TODAY, 17 * 60) })).headline.kind).toBe("done_today");
    });

    await fresh(async () => {
      const now = atLocalTime(TODAY, 900);
      expect(await markFullWirdIfComplete(store.db, { now, remaining: 0 })).toBe(false);
      await reciteMinimum(TODAY, 600);
      expect([await markFullWirdIfComplete(store.db, { now, remaining: 2 }), await markFullWirdIfComplete(store.db, { now, remaining: 0 })]).toEqual([false, true]);
      expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ full_met: 1 });
    });

    // Earn-back: 3 recited days and 2 full wirds
    const lastDay = "2026-02-10";
    await fresh(async () => {
      await seedDone(Array.from({ length: 8 }, (_, i) => addDays(lastDay, -7 + i)));
      expect((await reciteMinimum(addDays(lastDay, 2), 14 * 60)).wird.kind).toBe("minimum_met");
      expect((await reciteMinimum(addDays(lastDay, 3), 14 * 60)).wird.kind).toBe("minimum_met");
      expect((await reciteMinimum(addDays(lastDay, 4), 14 * 60)).wird).toEqual({ kind: "earned_back", length: 12, restoredDays: 1 });
      expect(await readHabitDayRow(store.db, addDays(lastDay, 1))).toMatchObject({ status: "earned_back" });
    });
    await fresh(async () => {
      await seedDone(Array.from({ length: 8 }, (_, i) => addDays(lastDay, -7 + i)));
      const [f1, f2] = [addDays(lastDay, 2), addDays(lastDay, 3)];
      await reciteMinimum(f1, 14 * 60);
      expect(await markFullWirdIfComplete(store.db, { now: atLocalTime(f1, 15 * 60), remaining: 0 })).toBe(true);
      expect((await reciteMinimum(f2, 14 * 60)).wird.kind).toBe("minimum_met");
      expect(await readHabitDayRow(store.db, addDays(lastDay, 1))).toBeNull();
      expect(await markFullWirdIfComplete(store.db, { now: atLocalTime(f2, 15 * 60), remaining: 0 })).toBe(true);
      expect([await readHabitDayRow(store.db, addDays(lastDay, 1)), (await loadHabitOverview(store.db, { now: atLocalTime(f2, 16 * 60) })).streak.length]).toEqual([expect.objectContaining({ status: "earned_back" }), 11]);
    });

    // Recitation errors & mistake inbox
    await fresh(async () => {
      const session = startReviewSession("cards", { now: atLocalTime(TODAY, 590) });
      await grade("2:255", atLocalTime(TODAY, 600), Rating.Again, {
        session, supportLevel: 4,
        errors: [{ type: "skip_word", corrected: "none", surah: 2, ayah: 255, word: 4 }, { type: "wrong_word", corrected: "self", surah: 2, ayah: 255, word: 7 }, { type: "tajweed", corrected: "none", surah: 2, ayah: 255, word: 9 }],
      });
      expect([count("recitation_errors"), await countMistakeInbox(store.db, TODAY), store.sql.prepare("SELECT error_count FROM study_log").get()]).toEqual([3, 1, { error_count: 3 }]);
      expect(await readReviewSession(store.db, session.id)).toMatchObject({ cards_reviewed: 1, errors: 3, local_date: TODAY });
      await grade("2:255", atLocalTime(TODAY, 700), Rating.Good, { supportLevel: 4 });
      expect(await countMistakeInbox(store.db, TODAY)).toBe(1);
      await grade("2:255", atLocalTime(addDays(TODAY, 1), 600), Rating.Good, { supportLevel: 4 });
      await grade("2:255", atLocalTime(addDays(TODAY, 1), 700), Rating.Good, { supportLevel: 4 });
      expect((await readMistakeInbox(store.db, addDays(TODAY, 1)))[0]).toMatchObject({ cleanCount: 1 });
      await grade("2:255", atLocalTime(addDays(TODAY, 2), 600), Rating.Good, { supportLevel: 2 });
      expect(await countMistakeInbox(store.db, addDays(TODAY, 2))).toBe(1);
      expect((await grade("2:255", atLocalTime(addDays(TODAY, 2), 700), Rating.Easy, { supportLevel: 4 })).resolvedInboxItems).toBe(1);
      expect(await countMistakeInbox(store.db, addDays(TODAY, 2))).toBe(0);
      expect(await endReviewSession(store.db, { session, now: atLocalTime(TODAY, 620) })).toMatchObject({ ended_at: atLocalTime(TODAY, 620).toISOString(), duration_ms: 30 * 60_000 });
    });
    await fresh(async () => {
      await grade("2:255", atLocalTime(TODAY, 600), Rating.Again, { supportLevel: 4, errors: [{ type: "skip_word", corrected: "none", surah: 2, ayah: 255, word: 4 }] });
      await grade("2:255", atLocalTime(addDays(TODAY, 1), 600), Rating.Good, { supportLevel: null });
      await grade("2:255", atLocalTime(addDays(TODAY, 2), 600), Rating.Good, { supportLevel: null });
      await grade("2:255", atLocalTime(addDays(TODAY, 3), 600), Rating.Good, { supportLevel: 4, grader: "salah" });
      await grade("2:255", atLocalTime(addDays(TODAY, 4), 600), Rating.Good, { supportLevel: 4, grader: "salah" });
      expect([await countMistakeInbox(store.db, addDays(TODAY, 4)), await countMistakeInbox(store.db, addDays(TODAY, 28)), await countMistakeInbox(store.db, addDays(TODAY, 29))]).toEqual([1, 1, 0]);
    });
  });

  it("reconciles logs, lighter week (LR-6), step-6 chunks (STR-01) & off-app entries (D-16)", async () => {
    const fresh = async (fn: () => Promise<void>) => { await store.close(); store = await openOutboxDatabase(); await fn(); };
    const insLog = (cardId: string, at: Date, grader: string | null, rating = 3, duration = 60000, makeupFor: string | null = null) =>
      store.sql.prepare(`INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at, local_date, grader, duration_ms, makeup_for) VALUES (?, ?, 1, ?, 1, 1, 0, 1, ?, ?, ?, ?, ?)`).run(cardId, rating, at.toISOString(), at.toISOString(), localDateOf(at), grader, duration, makeupFor);

    // Reconcile grace -> done + legacy vs new minimum
    await store.db.withTransactionAsync(async (tx) => { await putHabitDay(tx, { ...doneDay(addDays(TODAY, -1)), status: "grace", earned_status: "grace" }); });
    insLog("2:1", atLocalTime(addDays(TODAY, -1), 600), null);
    await store.db.withTransactionAsync(async (tx) => { await reconcileHabitDaysFromLogs(tx, { now: atLocalTime(TODAY, 600) }); });
    expect(await readHabitDayRow(store.db, addDays(TODAY, -1))).toMatchObject({ status: "done", earned_status: "done" });

    await fresh(async () => {
      insLog("2:1", atLocalTime(addDays(TODAY, -3), 600), null, 3, 0);
      insLog("2:2", atLocalTime(addDays(TODAY, -2), 600), "self", 3, 0);
      insLog("page:madani15:3", atLocalTime(addDays(TODAY, -1), 600), "self", 3, 0);
      await store.db.withTransactionAsync(async (tx) => { await reconcileHabitDaysFromLogs(tx, { now: atLocalTime(TODAY, 600) }); });
      expect([await readHabitDayRow(store.db, addDays(TODAY, -3)), await readHabitDayRow(store.db, addDays(TODAY, -2)), await readHabitDayRow(store.db, addDays(TODAY, -1))]).toEqual([expect.objectContaining({ status: "done" }), null, expect.objectContaining({ status: "done" })]);
    });

    // Lighter week (LR-6)
    const LIGHTER = { minimum: { pages: 0.5, minutes: 3 }, until: addDays(TODAY, 5), previous: { pages: 1, minutes: 5 } };
    await fresh(async () => {
      await putUserSetting(store.db, HABIT_SETTING_KEYS.lighter, JSON.stringify(LIGHTER));
      expect((await reciteMinimum(TODAY, 600, 5, "3")).wird).toEqual({ kind: "minimum_met", length: 1 });
      const kept = await readHabitDayRow(store.db, TODAY);
      expect([kept, (await readHabitSettings(store.db)).storedMinimum, count("user_settings", `key = '${HABIT_SETTING_KEYS.minimum}'`)]).toEqual([expect.objectContaining({ status: "done", minimum_met: 1 }), { pages: 1, minutes: 5 }, 0]);
      // Mixed versions: older client without habit_lighter keeps the day
      store.sql.prepare("DELETE FROM user_settings WHERE key = ?").run(HABIT_SETTING_KEYS.lighter);
      await store.db.withTransactionAsync(async (tx) => { await reconcileHabitDaysFromLogs(tx, { now: atLocalTime(TODAY, 900) }); });
      await applyRemoteHabitDay(store.db, { ...kept!, status: null, earned_status: null, minimum_met: 0 } as unknown as HabitDayRow);
      expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ status: "done", earned_status: "done", minimum_met: 1 });
    });
    for (const wk of [{ ...LIGHTER, until: addDays(TODAY, -1) }, { ...LIGHTER, previous: { pages: 2, minutes: 5 } }]) {
      await fresh(async () => {
        await putUserSetting(store.db, HABIT_SETTING_KEYS.lighter, JSON.stringify(wk));
        expect([(await reciteMinimum(TODAY, 600, 5, "3")).wird, await readHabitDayRow(store.db, TODAY)]).toEqual([{ kind: "none" }, null]);
      });
    }
    await fresh(async () => {
      await putUserSetting(store.db, HABIT_SETTING_KEYS.lighter, JSON.stringify({ ...LIGHTER, until: addDays(TODAY, 4) }));
      for (const date of [addDays(TODAY, -1), addDays(TODAY, -3)]) for (let i = 0; i < 5; i += 1) insLog(`4:${i + 1}`, atLocalTime(date, 600 + i), "self", 3, 0);
      await store.db.withTransactionAsync(async (tx) => { await reconcileHabitDaysFromLogs(tx, { now: atLocalTime(TODAY, 600) }); });
      expect([await readHabitDayRow(store.db, addDays(TODAY, -1)), await readHabitDayRow(store.db, addDays(TODAY, -3))]).toEqual([expect.objectContaining({ status: "done" }), null]);
    });

    // Step-6 chunk rules
    const tallyStep = async (d: string) => Number((await store.db.getFirstAsync<{ memorize_step: number }>(dayTallySql(PAGE_PLAN), [d]))?.memorize_step) > 0;
    await fresh(async () => {
      insLog("chunk:madani15:5:1-3", atLocalTime(TODAY, 9 * 60), "self", 3);
      expect(await tallyStep(TODAY)).toBe(true);
      await store.db.withTransactionAsync(async (tx) => { await reconcileHabitDaysFromLogs(tx, { now: atLocalTime(TODAY, 14 * 60), dates: new Set([TODAY]) }); });
      expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ status: "done" });
    });
    await fresh(async () => {
      insLog("chunk:madani15:7:1-3", atLocalTime(TODAY, 9 * 60), "self", 3, 60000, addDays(TODAY, -1));
      insLog("chunk:madani15:7:1-3", atLocalTime(TODAY, 19 * 60), "self", 3, 60000, null);
      expect(await tallyStep(TODAY)).toBe(false);
      await store.db.withTransactionAsync(async (tx) => { await reconcileHabitDaysFromLogs(tx, { now: atLocalTime(TODAY, 20 * 60), dates: new Set([TODAY]) }); });
      expect(await readHabitDayRow(store.db, TODAY)).toBeNull();
    });
    await fresh(async () => {
      insLog("chunk:madani15:5:1-3", atLocalTime(TODAY, 9 * 60), "self", 1);
      insLog("chunk:madani15:6:1-3", atLocalTime(addDays(TODAY, -1), 9 * 60), "self", 3);
      insLog("chunk:madani15:6:1-3", atLocalTime(TODAY, 9 * 60), "self", 3);
      expect([await tallyStep(TODAY), await tallyStep(addDays(TODAY, -1))]).toEqual([false, true]);
    });
    await fresh(async () => {
      const [first, between, later] = [addDays(TODAY, -3), addDays(TODAY, -2), addDays(TODAY, -1)];
      insLog("chunk:madani15:9:1-3", atLocalTime(first, 9 * 60), "self", 3);
      insLog("chunk:madani15:9:1-3", atLocalTime(later, 9 * 60), "self", 3);
      await store.db.withTransactionAsync(async (tx) => { await reconcileHabitDaysFromLogs(tx, { now: atLocalTime(TODAY, 14 * 60) }); });
      expect(await readHabitDayRow(store.db, later)).toBeNull();
      insLog("chunk:madani15:9:1-3", atLocalTime(between, 9 * 60), "self", 1);
      expect(await tallyStep(later)).toBe(true);
      await store.db.withTransactionAsync(async (tx) => { await reconcileHabitDaysFromLogs(tx, { now: atLocalTime(TODAY, 14 * 60), dates: new Set([between]) }); });
      expect(await readHabitDayRow(store.db, later)).toMatchObject({ status: "done" });
    });
    await fresh(async () => {
      const yest = addDays(TODAY, -1);
      insLog("chunk:madani15:8:1-3", atLocalTime(yest, 9 * 60), "self", 3);
      insLog("chunk:madani15:8:1-3", atLocalTime(yest, 9 * 60 + 10), "self", 1);
      insLog("chunk:madani15:8:1-3", atLocalTime(TODAY, 9 * 60), "self", 3);
      insLog("chunk:madani15:8:1-3", atLocalTime(TODAY, 9 * 60 + 10), "self", 3);
      expect([await tallyStep(yest), await tallyStep(TODAY)]).toEqual([true, true]);
      await store.db.withTransactionAsync(async (tx) => { await reconcileHabitDaysFromLogs(tx, { now: atLocalTime(TODAY, 14 * 60), dates: new Set([TODAY]) }); });
      expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ status: "done" });
    });

    // Off-app entry (D-16, 6.2)
    const yest = addDays(TODAY, -1);
    const ctx = { surface: "home" as const, stakeDay: false, phase: "open" };
    const offApp = (target: "today" | "yesterday", mins: number, id = "6f1c2b9e-0d4a-4c1e-9a77-2f0b5d3c8e10") =>
      recordOffAppDay(store.db, { id, date: target === "today" ? TODAY : yest, target, enteredAt: atLocalTime(TODAY, mins), now: atLocalTime(TODAY, mins + 0.15), context: ctx });

    await fresh(async () => {
      const commit = jest.fn(() => offApp("today", 20 * 60).then(() => undefined));
      let fire: (() => void) | null = null;
      const q = createOffAppQueue({ setTimer: (r) => { fire = r; return 1; }, clearTimer: () => { fire = null; } });
      q.stage({ id: "a", date: TODAY, target: "today", commit });
      expect([q.undo("a"), fire]).toEqual([true, null]);
      await q.flush();
      expect([commit.mock.calls.length, await readHabitDayRow(store.db, TODAY), count("sync_queue", "table_name = 'habit_days'"), count("engagement_log", "kind = 'offapp'")]).toEqual([0, null, 0, 0]);

      await seedDone([addDays(TODAY, -2), yest]);
      expect(await offApp("today", 20 * 60)).toBe(true);
      expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ status: "done", minimum_met: 1, source_session_id: `${OFF_APP_PREFIX}6f1c2b9e-0d4a-4c1e-9a77-2f0b5d3c8e10` });
      expect(count("sync_queue", "table_name = 'habit_days'")).toBe(3);
      expect(JSON.parse((store.sql.prepare("SELECT data FROM engagement_log WHERE kind = 'offapp'").get() as { data: string }).data)).toMatchObject({ target: "today", date: TODAY, stakeDay: false, phase: "open", listener: false });
      expect(await offApp("today", 20 * 60 + 1)).toBe(false);
      const ov = await loadHabitOverview(store.db, { now: atLocalTime(TODAY, 20 * 60 + 2) });
      expect([ov.streak.length, ov.days.find((d) => d.localDate === TODAY)]).toEqual([3, expect.objectContaining({ status: "done", offApp: true })]);
    });
    await fresh(async () => {
      await seedDone([addDays(TODAY, -2)]);
      const cut = makeUpCutoffFor(yest);
      expect([await offApp("yesterday", cut.getHours() * 60 + cut.getMinutes()), await readHabitDayRow(store.db, yest)]).toEqual([false, null]);
      expect(await recordOffAppDay(store.db, { id: "0a9d7e21-5b3c-4f60-8e14-7c2a9b1d4f33", date: yest, target: "yesterday", enteredAt: new Date(cut.getTime() - 3_000), now: new Date(cut.getTime() + 5_000), context: ctx })).toBe(true);
      expect(await readHabitDayRow(store.db, yest)).toMatchObject({ status: "made_up", minimum_met: 1 });
    });
    await fresh(async () => {
      await offApp("today", 9 * 60);
      const s = startReviewSession("wird", { now: atLocalTime(TODAY, 10 * 60) });
      let ev;
      for (let i = 0; i < 10; i += 1) ev = await grade(`2:${i + 1}`, atLocalTime(TODAY, 10 * 60 + i), Rating.Good, { session: s });
      expect([ev!.wird, await readHabitDayRow(store.db, TODAY), await readSelfReportedDates(store.db)]).toEqual([{ kind: "minimum_met", length: 1 }, expect.objectContaining({ status: "done", source_session_id: s.id }), new Set()]);
    });
    await fresh(async () => {
      await offApp("today", 9 * 60);
      const real = { ...doneDay(TODAY), source_session_id: "3b7e9c10-2d4f-4a8b-9c61-5e0f1a2b3c4d" };
      await store.db.withTransactionAsync((tx) => applyRemoteHabitDay(tx, real));
      expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ source_session_id: real.source_session_id });
      await offApp("today", 9 * 60 + 5, "ffffffff-ffff-4fff-8fff-ffffffffffff");
      expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ source_session_id: real.source_session_id });
    });
    await fresh(async () => {
      await offApp("today", 9 * 60);
      expect(await readSelfReportedDates(store.db)).toEqual(new Set([TODAY]));
      insLog("2:1", atLocalTime(TODAY, 8 * 60), "self", 3, 0);
      await store.db.withTransactionAsync((tx) => applyRemoteHabitDay(tx, doneDay(TODAY)));
      expect([await readHabitDayRow(store.db, TODAY), await readSelfReportedDates(store.db)]).toEqual([expect.objectContaining({ source_session_id: expect.stringMatching(/^!offapp:/) }), new Set()]);
    });
  });

  it("SQL dayTallySql matches tallyReviews across card mixes and chunk line ranges", async () => {
    const prefixes = ["page:madani15:", "chunk:", "half:", "seam:", "word:", "qiraat:", "asbab:", "2:", "similar:", "mutashabihat:2:", "mutashabihat:nq-sim-8b30dec1a07d6e:", "similar-tail:nq-tail-52e3e141729932:"];
    const days = [addDays(STUDY_RULES_FROM, -1), STUDY_RULES_FROM, addDays(STUDY_RULES_FROM, 3)];
    await fc.assert(fc.asyncProperty(
      fc.array(fc.record({ prefix: fc.constantFrom(...prefixes), n: fc.integer({ min: 1, max: 600 }), duration: fc.option(fc.integer({ min: -5_000, max: 30 * 60_000 }), { nil: null }) }), { maxLength: 40 }),
      fc.boolean(), fc.boolean(), fc.constantFrom(...days),
      async (reviews, studyCounts, retentionCounts, day) => {
        store.sql.prepare("DELETE FROM study_log").run();
        const ins = store.sql.prepare(`INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at, local_date, duration_ms) VALUES (?, 3, 2, ?, 1, 1, 0, 1, ?, ?, ?)`);
        const at = atLocalTime(day, 600).toISOString();
        for (const r of reviews) ins.run(`${r.prefix}${r.n}`, at, at, day, r.duration);
        const opts = { studyCounts, retentionCounts };
        const row = await store.db.getFirstAsync<{ page_units: number; counted_ms: number }>(dayTallySql(opts), [day]);
        const exp = tallyReviews(reviews.map((r) => ({ cardId: `${r.prefix}${r.n}`, durationMs: r.duration, localDate: day })), opts);
        expect({ pageUnits: Number(row?.page_units), countedMs: Number(row?.counted_ms) }).toEqual({ pageUnits: exp.pageUnits, countedMs: exp.countedMs });
      },
    ), { numRuns: 80 });

    const chunkId = fc.oneof(
      fc.record({ page: fc.integer({ min: 1, max: 604 }), from: fc.integer({ min: 0, max: 20 }), to: fc.integer({ min: 0, max: 20 }) }).map(({ page, from, to }) => `chunk:madani15:${page}:${from}-${to}`),
      fc.constantFrom("chunk:madani15:5:3-", "chunk:madani15:5:-4", "chunk:madani15:5:a-4", "chunk:madani15:5:3-4-5", "chunk:madani15:5:3--4", "chunk:madani15:5", "chunk:7", "chunk:madani15:5:07-09"),
    );
    await fc.assert(fc.asyncProperty(fc.array(chunkId, { maxLength: 20 }), async (ids) => {
      store.sql.prepare("DELETE FROM study_log").run();
      const ins = store.sql.prepare(`INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at, local_date, duration_ms) VALUES (?, 3, 2, ?, 1, 1, 0, 1, ?, ?, 0)`);
      const at = atLocalTime(TODAY, 600).toISOString();
      for (const id of ids) ins.run(id, at, at, TODAY);
      const row = await store.db.getFirstAsync<{ page_units: number }>(dayTallySql(PAGE_PLAN), [TODAY]);
      expect(Number(row?.page_units)).toBe(tallyReviews(ids.map((cardId) => ({ cardId, durationMs: 0, localDate: TODAY })), PAGE_PLAN).pageUnits);
    }), { numRuns: 80 });
  });

  it("local calendar ordinals and SQLite review stats across daylight saving transitions", async () => {
    for (const [k, idx] of [["1970-01-01", 0], ["1970-01-02", 1], ["1969-12-31", -1], ["2026-01-01", 20454], ["2024-02-29", 19782]] as const) {
      expect(dayIndexFromLocalDateKey(k)).toBe(idx);
    }
    expect([
      dayIndexFromLocalDateKey("2026-0-0"), dayIndexFromLocalDateKey("2026-02-30"), dayIndexFromLocalDateKey("99-1-1"),
      dayIndexFromLocalDateKey("0-1-1"), Number.isNaN(dayIndexFromLocalDateKey("invalid")), Number.isNaN(dayIndexFromLocalDateKey("Infinity-1-1")),
      dayIndexFromLocalDateKey("100-1-0.1"), dayIndexFromLocalDateKey("100-1-1"), dayIndexFromLocalDateKey("99-12-31"),
    ]).toEqual([20454, dayIndexFromUtcDateKey("2026-03-02"), dayIndexFromUtcDateKey("1999-01-01"), dayIndexFromUtcDateKey("1900-01-01"), true, true, -683004, -683003, 10956]);
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect([dayIndexFromLocalDateKey("2011-12-30"), dayIndexFromUtcDateKey("2011-12-30")]).toEqual([dayIndexFromUtcDateKey(zone === "Pacific/Apia" ? "2011-12-31" : "2011-12-30"), 15338]);

    for (const dates of [["2026-03-28", "2026-03-29", "2026-03-30", "2026-03-31"], ["2026-10-24", "2026-10-25", "2026-10-26", "2026-10-27"]]) {
      const sql = new DatabaseSync(":memory:");
      try {
        jest.useFakeTimers();
        jest.setSystemTime(new Date(`${dates[3]}T12:00:00`));
        sql.exec("CREATE TABLE study_log (reviewed_at TEXT NOT NULL)");
        const ins = sql.prepare("INSERT INTO study_log (reviewed_at) VALUES (?)");
        for (const k of [...dates, dates[0]]) ins.run(`${k}T12:00:00`);
        sql.prepare("INSERT INTO study_log VALUES (?)").run("invalid");
        const db = { getAllAsync: async (q: string) => sql.prepare(q).all() } as unknown as SQLiteDatabase;
        await expect(getReviewStats(db, 4)).resolves.toEqual({ activity: dates.map((date, i) => ({ date, count: i === 0 ? 2 : 1 })), activeDays: 4, totalReviews: 5 });
        expect(sql.prepare("SELECT COUNT(*) AS count FROM study_log").get()).toEqual({ count: 6 });
      } finally {
        jest.useRealTimers();
        sql.close();
      }
    }
  });
});
