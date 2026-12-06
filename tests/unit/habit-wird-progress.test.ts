import fc from "fast-check";
import { persistReviewTransition, DEFAULT_REVIEW_SAVE_CONTEXT, type ReviewSaveContext } from "@/lib/fsrs/persist-review";
import { setStudyCardMarked } from "@/lib/fsrs/queries";
import { subscribeReviewActivity } from "@/lib/fsrs/review-events";
import { calculateReviewTransition } from "@/lib/fsrs/review-transition";
import { endReviewSession, readReviewSession, startReviewSession } from "@/lib/fsrs/review-sessions";
import { Rating, type Grade } from "@/lib/fsrs/scheduler";
import { addDays, atLocalTime, localDateOf } from "@/lib/habit/dates";
import {
  clearExcusedDay,
  endHabitPause,
  loadHabitOverview,
  setHabitPause,
  markExcusedDays,
  markFullWirdIfComplete,
  applyRemoteHabitDay,
  putHabitDay,
  readHabitDayRow,
  readSelfReportedDates,
  recordOffAppDay,
  settleHabitDays,
} from "@/lib/habit/queries";
import { createOffAppQueue } from "@/lib/habit/off-app";
import { makeUpCutoffFor } from "@/lib/habit/cutoff";
import { OFF_APP_PREFIX } from "@/lib/habit/types";
import { reconcileHabitDaysFromLogs } from "@/lib/habit/reconcile";
import { HABIT_RULES_CLIENT_KEY, HABIT_SETTING_KEYS, markOldRulesRunsOnce, noteHabitRulesClientOnce, readHabitSettings } from "@/lib/habit/settings";
import type { HabitDayRow } from "@/lib/habit/types";
import { putUserSetting } from "@/lib/database/user-settings";
import { dayTallySql, STUDY_RULES_FROM, tallyReviews } from "@/lib/habit/minimum";

const PAGE_PLAN = { studyCounts: false, retentionCounts: false };
import { countMistakeInbox, readMistakeInbox } from "@/lib/hifz/errors";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

const DECK = "default-retention";
const TODAY = "2026-03-10";
let store: OutboxDatabase;

function count(table: string, where = "1 = 1") {
  return Number(store.sql.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE ${where}`).get()?.count);
}

async function settle() {
  await store.db.getFirstAsync("SELECT 1");
}

async function grade(cardId: string, at: Date, rating: Grade = Rating.Good, context: Partial<ReviewSaveContext> = {}) {
  const card = await setStudyCardMarked(store.db, DECK, cardId, false);
  const transition = calculateReviewTransition({ card, rating, reviewedAt: at });
  return persistReviewTransition({ db: store.db, cardId, transition, context: { ...DEFAULT_REVIEW_SAVE_CONTEXT, ...context } });
}

/** Ten ayah reviews make one page, the default minimum. */
async function reciteMinimum(date: string, startMinutes: number) {
  let last;
  for (let i = 0; i < 10; i += 1) {
    last = await grade(`2:${startMinutes + i + 1}`, atLocalTime(date, startMinutes + i));
  }
  return last!;
}

function doneDay(date: string): HabitDayRow {
  const at = atLocalTime(date, 20 * 60).toISOString();
  return {
    local_date: date,
    status: "done",
    earned_status: "done",
    reason: null,
    excuse_updated_at: null,
    minimum_met: 1,
    full_met: 0,
    manzil_cycle_completed: 0,
    source_session_id: null,
    credited_through: null,
    tz: "Asia/Amman",
    created_at: at,
    updated_at: at,
  };
}

async function seedDone(dates: string[]) {
  await store.db.withTransactionAsync(async (tx) => {
    for (const date of dates) await putHabitDay(tx, doneDay(date));
  });
}

beforeEach(async () => {
  store = await openOutboxDatabase();
  jest.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  await settle();
  await store.close();
  jest.restoreAllMocks();
});

describe("wird progress on grade (STR-01, DB-01)", () => {
  it("marks the day done on the review that completes the minimum, once", async () => {
    let event;
    for (let i = 0; i < 9; i += 1) event = await grade(`2:${i + 1}`, atLocalTime(TODAY, 600 + i));
    expect(event!.wird).toEqual({ kind: "none" });
    expect(await readHabitDayRow(store.db, TODAY)).toBeNull();

    event = await grade("2:10", atLocalTime(TODAY, 610));
    expect(event.wird).toEqual({ kind: "minimum_met", length: 1 });
    expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ status: "done", minimum_met: 1 });

    event = await grade("2:11", atLocalTime(TODAY, 611));
    expect(event.wird).toEqual({ kind: "none" });
    expect(count("sync_queue", "table_name = 'habit_days'")).toBe(1);
  });

  it("publishes the earned streak milestone once after real grades commit", async () => {
    await seedDone([addDays(TODAY, -2), addDays(TODAY, -1)]);
    const heard = jest.fn();
    const unsubscribe = subscribeReviewActivity(heard);
    try {
      await reciteMinimum(TODAY, 600);
      await grade("2:11", atLocalTime(TODAY, 611));
      const events = heard.mock.calls.map(([event]) => event).filter((event) => event.kind !== "none");
      expect(events).toEqual([{ kind: "minimum_met", length: 3 }]);
    } finally {
      unsubscribe();
    }
  });

  it("stores each review's local date, zone and detail", async () => {
    await grade("2:255", atLocalTime(TODAY, 600), Rating.Hard, { durationMs: 42_000, supportLevel: 3, proposedRating: 2 });
    const log = store.sql.prepare("SELECT * FROM study_log").get();
    expect(log).toMatchObject({
      local_date: TODAY,
      duration_ms: 42_000,
      support_level: 3,
      proposed_rating: 2,
      grader: "self",
      error_count: 0,
    });
    expect(typeof log?.tz).toBe("string");
    const queued = JSON.parse(String(store.sql.prepare("SELECT data FROM sync_queue WHERE table_name = 'study_log'").get()?.data));
    expect(queued).toMatchObject({ local_date: TODAY, duration_ms: 42_000, support_level: 3, grader: "self" });
  });

  it("meets the minimum by five minutes of graded review", async () => {
    await grade("2:1", atLocalTime(TODAY, 600), Rating.Good, { durationMs: 180_000 });
    const event = await grade("2:2", atLocalTime(TODAY, 604), Rating.Good, { durationMs: 120_000 });
    expect(event.wird.kind).toBe("minimum_met");
  });

  it("saves nothing when the wird day's upload cannot be queued", async () => {
    const card = await setStudyCardMarked(store.db, DECK, "page:madani15:1", false);
    const transition = calculateReviewTransition({ card, rating: Rating.Good, reviewedAt: atLocalTime(TODAY, 600) });
    // Queue order inside the grade: card, review log, then the wird day.
    store.failQueueInsert(3);
    await expect(persistReviewTransition({ db: store.db, cardId: card.id, transition })).rejects.toThrow(
      "Synthetic sync_queue write failure",
    );
    expect(count("study_log")).toBe(0);
    expect(count("habit_days")).toBe(0);
    expect(store.sql.prepare("SELECT reps FROM study_cards WHERE id = ?").get(card.id)).toEqual({ reps: card.reps });
  });
});

describe("make-up window (STR-07, STR-08)", () => {
  const yesterday = addDays(TODAY, -1);

  it("credits the first minimum before 12:30 to yesterday, and only later reviews to today", async () => {
    await seedDone([addDays(TODAY, -3), addDays(TODAY, -2)]);
    const madeUp = await reciteMinimum(TODAY, 9 * 60);
    expect(madeUp.wird).toEqual({ kind: "made_up", madeUpDay: yesterday, length: 3 });
    const row = await readHabitDayRow(store.db, yesterday);
    expect(row).toMatchObject({ status: "made_up", credited_through: atLocalTime(TODAY, 9 * 60 + 9).toISOString() });
    expect(await readHabitDayRow(store.db, TODAY)).toBeNull();

    // The same reviews never count for today too.
    const overview = await loadHabitOverview(store.db, { now: atLocalTime(TODAY, 10 * 60) });
    expect(overview.minimumProgressToday).toBe(0);
    expect(overview.streak).toMatchObject({ length: 3, atRisk: true });

    const own = await reciteMinimum(TODAY, 10 * 60);
    expect(own.wird).toEqual({ kind: "minimum_met", length: 4 });
  });

  it("keeps the credited reviews off today after another device also marks yesterday done", async () => {
    await seedDone([addDays(TODAY, -3), addDays(TODAY, -2)]);
    await reciteMinimum(TODAY, 9 * 60);
    await applyRemoteHabitDay(store.db, doneDay(yesterday));
    expect(await readHabitDayRow(store.db, yesterday)).toMatchObject({ status: "done", credited_through: expect.any(String) });

    const overview = await loadHabitOverview(store.db, { now: atLocalTime(TODAY, 10 * 60) });
    expect(overview.minimumProgressToday).toBe(0);
    for (let i = 0; i < 9; i += 1) {
      expect((await grade(`3:${i + 1}`, atLocalTime(TODAY, 10 * 60 + i))).wird).toEqual({ kind: "none" });
    }
    expect((await grade("3:10", atLocalTime(TODAY, 10 * 60 + 9))).wird).toEqual({ kind: "minimum_met", length: 4 });
  });

  it("finishes a make-up after another device with an earlier cutoff settled the day as grace", async () => {
    // This device has Dhuhr at 13:00; the other device has no prayer times, so its cutoff is 12:30.
    const dhuhr = (date: string) => atLocalTime(date, 13 * 60);
    await seedDone([addDays(TODAY, -3), addDays(TODAY, -2)]);
    for (let i = 0; i < 5; i += 1) await grade(`2:${i + 1}`, atLocalTime(TODAY, 10 * 60 + i), Rating.Good, { dhuhr });
    await applyRemoteHabitDay(store.db, { ...doneDay(yesterday), status: "grace", earned_status: "grace", minimum_met: 0 });

    const open = await loadHabitOverview(store.db, { now: atLocalTime(TODAY, 12 * 60 + 35), dhuhr });
    expect(open.streak).toMatchObject({ makeUpPending: true, length: 3 });
    expect(open.minimumProgressToday).toBe(0.5);

    let event;
    for (let i = 0; i < 5; i += 1) event = await grade(`3:${i + 1}`, atLocalTime(TODAY, 12 * 60 + 40 + i), Rating.Good, { dhuhr });
    expect(event!.wird).toEqual({ kind: "made_up", madeUpDay: yesterday, length: 3 });
    expect(await readHabitDayRow(store.db, yesterday)).toMatchObject({ status: "made_up", earned_status: "made_up" });
    expect(await readHabitDayRow(store.db, TODAY)).toBeNull();
    const after = await loadHabitOverview(store.db, { now: atLocalTime(TODAY, 14 * 60), dhuhr });
    expect(after.minimumProgressToday).toBe(0);
  });

  it("does not make up a day that an excuse already covers", async () => {
    await seedDone([addDays(TODAY, -3), addDays(TODAY, -2)]);
    await markExcusedDays(store.db, { from: yesterday, to: yesterday, reason: "illness", now: atLocalTime(TODAY, 8 * 60) });
    const event = await reciteMinimum(TODAY, 9 * 60);
    expect(event.wird).toEqual({ kind: "minimum_met", length: 4 });
    expect(await readHabitDayRow(store.db, yesterday)).toMatchObject({ status: "excused" });
  });

  it("counts reviews after the cutoff for today, leaving yesterday missed", async () => {
    await seedDone([addDays(TODAY, -3), addDays(TODAY, -2)]);
    const event = await reciteMinimum(TODAY, 13 * 60);
    expect(event.wird).toEqual({ kind: "minimum_met", length: 1 });
    expect(await readHabitDayRow(store.db, yesterday)).toBeNull();
  });

  describe("rest days settle has not written yet (D-28)", () => {
    /** Rest days on `date`'s weekday, in force long before the test dates. */
    async function restOn(date: string) {
      const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
      await store.db.withTransactionAsync((tx) =>
        putUserSetting(tx, HABIT_SETTING_KEYS.restWeekdays, JSON.stringify({ weekdays: [weekday], from: "2026-01-01", previous: null })),
      );
    }

    it("credits today, not yesterday's rest day, before the cutoff", async () => {
      await seedDone([addDays(TODAY, -3), addDays(TODAY, -2)]);
      await restOn(yesterday);

      const before = await loadHabitOverview(store.db, { now: atLocalTime(TODAY, 8 * 60) });
      expect(before.streak.makeUpPending).toBe(false);
      expect(before.headline.kind).toBe("at_risk");
      expect(before.days.find((day) => day.localDate === yesterday)?.status).toBe("paused");

      const event = await reciteMinimum(TODAY, 9 * 60);
      expect(event.wird).toEqual({ kind: "minimum_met", length: 3 });
      expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ status: "done" });
      expect(await readHabitDayRow(store.db, yesterday)).toBeNull();
      expect(count("study_log", "makeup_for IS NOT NULL")).toBe(0);

      // The length matches what Home shows once settle writes the rest row.
      await settleHabitDays(store.db, { now: atLocalTime(TODAY, 10 * 60) });
      expect(await readHabitDayRow(store.db, yesterday)).toMatchObject({ status: "paused" });
      expect((await loadHabitOverview(store.db, { now: atLocalTime(TODAY, 10 * 60) })).streak.length).toBe(3);
    });

    it("makes up yesterday when the day before it is a rest day after a kept day", async () => {
      await seedDone([addDays(TODAY, -3)]);
      await restOn(addDays(TODAY, -2));

      const before = await loadHabitOverview(store.db, { now: atLocalTime(TODAY, 8 * 60) });
      expect(before.headline.kind).toBe("make_up_open");

      const event = await reciteMinimum(TODAY, 9 * 60);
      expect(event.wird).toEqual({ kind: "made_up", madeUpDay: yesterday, length: 2 });
      expect(await readHabitDayRow(store.db, yesterday)).toMatchObject({ status: "made_up" });
      expect(await readHabitDayRow(store.db, TODAY)).toBeNull();
    });

    it("has nothing to make up on a rest day after a lapse", async () => {
      await seedDone([addDays(TODAY, -5)]);
      await restOn(yesterday);
      const event = await reciteMinimum(TODAY, 9 * 60);
      expect(event.wird).toEqual({ kind: "minimum_met", length: 1 });
      expect(await readHabitDayRow(store.db, yesterday)).toBeNull();
    });
  });

  it("grades toward the make-up the overview shows when an earlier gap is not settled yet", async () => {
    // The day before yesterday was missed and never settled; settle would give it grace, so
    // yesterday is makeable on Home, and the session screens and the grade must agree.
    await seedDone([addDays(TODAY, -5), addDays(TODAY, -4), addDays(TODAY, -3)]);
    const before = await loadHabitOverview(store.db, { now: atLocalTime(TODAY, 8 * 60) });
    expect(before.headline.kind).toBe("make_up_open");
    const event = await reciteMinimum(TODAY, 9 * 60);
    expect(event.wird).toMatchObject({ kind: "made_up", madeUpDay: yesterday });
  });

  it("does not make up a day when the streak had already ended", async () => {
    await seedDone([addDays(TODAY, -4)]);
    const event = await reciteMinimum(TODAY, 9 * 60);
    expect(event.wird).toEqual({ kind: "minimum_met", length: 1 });
  });
});

describe("rules date on upgrade (D-02, P-13)", () => {
  // After HABIT_RULES_FROM: a 7-day run with a grace day counts 7 the deployed way, 6 the new way.
  const days = ["2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-21"];
  const today = "2026-12-22";
  const now = atLocalTime(today, 15 * 60);
  const graceDay = (): HabitDayRow => ({ ...doneDay("2026-12-20"), status: "grace", earned_status: "grace", minimum_met: 0 });
  const setting = (key: string) => store.sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(key)?.value;
  /** The database start's habit steps, in lib/database/init.ts order (reconcile has nothing to add here). */
  const databaseStart = () =>
    store.db.withTransactionAsync(async (tx) => {
      await noteHabitRulesClientOnce(tx, now);
      await markOldRulesRunsOnce(tx, now);
    });
  const seedOlderClientDays = async () => {
    await seedDone(days);
    await store.db.withTransactionAsync(async (tx) => {
      await putHabitDay(tx, graceDay());
    });
  };

  it("marks the older client's runs at database start, before any settle, and syncs the marker", async () => {
    await seedOlderClientDays();
    await databaseStart();
    expect(setting(HABIT_RULES_CLIENT_KEY)).toBe("done");
    expect(setting("habit_old_rules_run_2026-12-21")).toBe("2026-12-21");
    expect(count("sync_queue", "table_name = 'user_settings' AND row_id = 'habit_old_rules_run_2026-12-21'")).toBe(1);
    expect(count("sync_queue", `table_name = 'user_settings' AND row_id = '${HABIT_RULES_CLIENT_KEY}'`)).toBe(0);
    // A reader that runs before any settle (widget, reminders, a session opened from a reminder).
    expect((await readHabitSettings(store.db)).rules.oldRulesThrough).toBe("2026-12-21");
    expect((await loadHabitOverview(store.db, { now })).streak.length).toBe(7);
    // Settling and starting again change nothing.
    await settleHabitDays(store.db, { now });
    await databaseStart();
    expect((await loadHabitOverview(store.db, { now })).streak.length).toBe(7);
    expect(count("sync_queue", "table_name = 'user_settings' AND row_id LIKE 'habit_old_rules_run%'")).toBe(1);
  });

  it("counts wird days only on a fresh install that pulled the same days", async () => {
    await databaseStart();
    expect(setting(HABIT_RULES_CLIENT_KEY)).toBe("done");
    await seedOlderClientDays();
    await settleHabitDays(store.db, { now });
    await databaseStart();
    expect(count("user_settings", "key LIKE 'habit_old_rules_run%'")).toBe(0);
    expect((await loadHabitOverview(store.db, { now })).streak.length).toBe(6);
  });

  it("keeps both devices' markers through last-write-wins sync", async () => {
    // Phone A updated on Dec 12 after its run from Dec 10; tablet B last synced Dec 3 and updates
    // later, writing its marker after A's. Each key syncs on its own, newer row wins.
    const rows = new Map<string, { value: string; updated_at: string }>();
    const push = (key: string, value: string, updatedAt: string) => {
      const existing = rows.get(key);
      if (!existing || existing.updated_at < updatedAt) rows.set(key, { value, updated_at: updatedAt });
    };
    const phone = await openOutboxDatabase();
    const tablet = await openOutboxDatabase();
    try {
      const startOn = async (device: OutboxDatabase, through: string[], at: Date) => {
        await device.db.withTransactionAsync(async (tx) => {
          for (const date of through) await putHabitDay(tx, doneDay(date));
        });
        await device.db.withTransactionAsync(async (tx) => {
          await noteHabitRulesClientOnce(tx, at);
          await markOldRulesRunsOnce(tx, at);
        });
        for (const row of device.sql
          .prepare("SELECT key, value, updated_at FROM user_settings WHERE key LIKE 'habit_old_rules_run%'")
          .all() as { key: string; value: string; updated_at: string }[]) {
          push(row.key, row.value, row.updated_at);
        }
      };
      await startOn(phone, ["2026-12-15", "2026-12-16", "2026-12-24", "2026-12-25", "2026-12-26"], atLocalTime("2026-12-26", 9 * 60));
      await startOn(tablet, ["2026-12-15", "2026-12-16", "2026-12-17"], atLocalTime("2027-01-03", 9 * 60));
      for (const device of [phone, tablet]) {
        for (const [key, row] of rows) {
          device.sql
            .prepare("INSERT OR REPLACE INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, ?, ?, NULL)")
            .run(key, row.value, row.updated_at);
        }
        expect((await readHabitSettings(device.db)).rules.oldRulesThrough).toBe("2026-12-26");
      }
    } finally {
      await phone.close();
      await tablet.close();
    }
  });
});

describe("settle pass, excuses and pause", () => {
  it("records a grace day once yesterday's make-up window closes, and only once", async () => {
    await seedDone([addDays(TODAY, -4), addDays(TODAY, -3), addDays(TODAY, -2)]);
    expect(await settleHabitDays(store.db, { now: atLocalTime(TODAY, 9 * 60) })).toEqual([]);
    expect(await settleHabitDays(store.db, { now: atLocalTime(TODAY, 13 * 60) })).toEqual([
      { localDate: addDays(TODAY, -1), status: "grace" },
    ]);
    expect(await settleHabitDays(store.db, { now: atLocalTime(TODAY, 14 * 60) })).toEqual([]);
    const overview = await loadHabitOverview(store.db, { now: atLocalTime(TODAY, 14 * 60) });
    expect(overview).toMatchObject({ graceHeld: 0, recentGraceDay: addDays(TODAY, -1) });
    expect(overview.headline).toEqual({ kind: "at_risk", length: 4 });
  });

  it("gives grace to an earlier gap that was never settled before a later wird day", async () => {
    await seedDone([addDays(TODAY, -6), addDays(TODAY, -5), addDays(TODAY, -4), addDays(TODAY, -2)]);
    expect(await settleHabitDays(store.db, { now: atLocalTime(TODAY, 9 * 60) })).toEqual([
      { localDate: addDays(TODAY, -3), status: "grace" },
    ]);
    const overview = await loadHabitOverview(store.db, { now: atLocalTime(TODAY, 9 * 60) });
    expect(overview.streak).toMatchObject({ length: 5, makeUpPending: true });
  });

  it("marks and withdraws excused days within 3 days back and 30 ahead", async () => {
    const now = atLocalTime(TODAY, 600);
    await markExcusedDays(store.db, { from: addDays(TODAY, -1), to: addDays(TODAY, 1), reason: "illness", now });
    // D-29: the day stores 'other'; the true reason stays in excuse_detail on this device.
    expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ status: "excused", reason: "other" });
    await expect(
      markExcusedDays(store.db, { from: addDays(TODAY, -4), to: TODAY, reason: "travel", now }),
    ).rejects.toThrow(RangeError);

    // A recited day keeps its status when the excuse is withdrawn.
    await reciteMinimum(TODAY, 700);
    await clearExcusedDay(store.db, { date: TODAY, now: atLocalTime(TODAY, 800) });
    await clearExcusedDay(store.db, { date: addDays(TODAY, 1), now: atLocalTime(TODAY, 800) });
    expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ status: "done", reason: null });
    expect(await readHabitDayRow(store.db, addDays(TODAY, 1))).toMatchObject({ status: null, reason: null });
  });

  it("ends the active pause and keeps days already paused when Home reopens", async () => {
    const yesterday = addDays(TODAY, -1);
    const end = addDays(TODAY, 5);
    const now = atLocalTime(TODAY, 15 * 60);
    await setHabitPause(store.db, { start: yesterday, end, now: atLocalTime(yesterday, 15 * 60) });
    await settleHabitDays(store.db, { now });
    expect((await loadHabitOverview(store.db, { now })).headline).toMatchObject({ kind: "paused", until: end });

    await endHabitPause(store.db);
    const overview = await loadHabitOverview(store.db, { now });
    expect(overview.settings.pause).toBeNull();
    expect(overview.headline).toEqual({ kind: "kept_today", length: 0 });
    expect(await readHabitDayRow(store.db, yesterday)).toMatchObject({ status: "paused" });
    expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ status: "paused" });
    await reciteMinimum(TODAY, 16 * 60);
    expect((await loadHabitOverview(store.db, { now: atLocalTime(TODAY, 17 * 60) })).headline.kind).toBe("done_today");
  });

  it("marks the full wird only after the minimum and when nothing is left", async () => {
    const now = atLocalTime(TODAY, 900);
    expect(await markFullWirdIfComplete(store.db, { now, remaining: 0 })).toBe(false);
    await reciteMinimum(TODAY, 600);
    expect(await markFullWirdIfComplete(store.db, { now, remaining: 2 })).toBe(false);
    expect(await markFullWirdIfComplete(store.db, { now, remaining: 0 })).toBe(true);
    expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ full_met: 1 });
  });
});

describe("earn-back on grade (STR-17)", () => {
  it("restores the missed day after 3 recited days in the window", async () => {
    const lastDay = "2026-02-10";
    await seedDone(Array.from({ length: 8 }, (_, i) => addDays(lastDay, -7 + i)));
    // Return after the make-up cutoff two days later.
    expect((await reciteMinimum(addDays(lastDay, 2), 14 * 60)).wird.kind).toBe("minimum_met");
    expect((await reciteMinimum(addDays(lastDay, 3), 14 * 60)).wird.kind).toBe("minimum_met");
    const restored = await reciteMinimum(addDays(lastDay, 4), 14 * 60);
    expect(restored.wird).toEqual({ kind: "earned_back", length: 12, restoredDays: 1 });
    expect(await readHabitDayRow(store.db, addDays(lastDay, 1))).toMatchObject({ status: "earned_back" });
  });
});

describe("earn-back by full wird (STR-17, GOAL-04)", () => {
  it("restores the missed day when the second full wird is marked", async () => {
    const lastDay = "2026-02-10";
    await seedDone(Array.from({ length: 8 }, (_, i) => addDays(lastDay, -7 + i)));
    const first = addDays(lastDay, 2);
    const second = addDays(lastDay, 3);
    await reciteMinimum(first, 14 * 60);
    expect(await markFullWirdIfComplete(store.db, { now: atLocalTime(first, 15 * 60), remaining: 0 })).toBe(true);
    expect((await reciteMinimum(second, 14 * 60)).wird.kind).toBe("minimum_met");
    expect(await readHabitDayRow(store.db, addDays(lastDay, 1))).toBeNull();
    expect(await markFullWirdIfComplete(store.db, { now: atLocalTime(second, 15 * 60), remaining: 0 })).toBe(true);
    expect(await readHabitDayRow(store.db, addDays(lastDay, 1))).toMatchObject({ status: "earned_back" });
    const overview = await loadHabitOverview(store.db, { now: atLocalTime(second, 16 * 60) });
    expect(overview.streak.length).toBe(11);
  });
});

describe("recitation errors and the mistake inbox (ERR-01 to ERR-04)", () => {
  it("logs errors with the grade and resolves them after clean recalls on two later days", async () => {
    const session = startReviewSession("cards", { now: atLocalTime(TODAY, 590) });
    await grade("2:255", atLocalTime(TODAY, 600), Rating.Again, {
      session,
      supportLevel: 4,
      errors: [
        { type: "skip_word", corrected: "none", surah: 2, ayah: 255, word: 4 },
        { type: "wrong_word", corrected: "self", surah: 2, ayah: 255, word: 7 },
        { type: "tajweed", corrected: "none", surah: 2, ayah: 255, word: 9 },
      ],
    });
    expect(count("recitation_errors")).toBe(3);
    expect(await countMistakeInbox(store.db, TODAY)).toBe(1);
    expect(store.sql.prepare("SELECT error_count FROM study_log").get()).toEqual({ error_count: 3 });
    expect(await readReviewSession(store.db, session.id)).toMatchObject({ cards_reviewed: 1, errors: 3, local_date: TODAY });

    // A clean recall the same day does not count; two later days resolve it.
    await grade("2:255", atLocalTime(TODAY, 700), Rating.Good, { supportLevel: 4 });
    expect(await countMistakeInbox(store.db, TODAY)).toBe(1);
    await grade("2:255", atLocalTime(addDays(TODAY, 1), 600), Rating.Good, { supportLevel: 4 });
    await grade("2:255", atLocalTime(addDays(TODAY, 1), 700), Rating.Good, { supportLevel: 4 });
    expect((await readMistakeInbox(store.db, addDays(TODAY, 1)))[0]).toMatchObject({ cleanCount: 1 });
    // A recall with prompts does not count.
    await grade("2:255", atLocalTime(addDays(TODAY, 2), 600), Rating.Good, { supportLevel: 2 });
    expect(await countMistakeInbox(store.db, addDays(TODAY, 2))).toBe(1);
    const resolving = await grade("2:255", atLocalTime(addDays(TODAY, 2), 700), Rating.Easy, { supportLevel: 4 });
    expect(resolving.resolvedInboxItems).toBe(1);
    expect(await countMistakeInbox(store.db, addDays(TODAY, 2))).toBe(0);

    const ended = await endReviewSession(store.db, { session, now: atLocalTime(TODAY, 620) });
    expect(ended).toMatchObject({ ended_at: atLocalTime(TODAY, 620).toISOString(), duration_ms: 30 * 60_000 });
  });

  it("does not resolve an item from a recall with no support level or one recited in salah", async () => {
    await grade("2:255", atLocalTime(TODAY, 600), Rating.Again, {
      supportLevel: 4,
      errors: [{ type: "skip_word", corrected: "none", surah: 2, ayah: 255, word: 4 }],
    });
    await grade("2:255", atLocalTime(addDays(TODAY, 1), 600), Rating.Good, { supportLevel: null });
    await grade("2:255", atLocalTime(addDays(TODAY, 2), 600), Rating.Good, { supportLevel: null });
    await grade("2:255", atLocalTime(addDays(TODAY, 3), 600), Rating.Good, { supportLevel: 4, grader: "salah" });
    await grade("2:255", atLocalTime(addDays(TODAY, 4), 600), Rating.Good, { supportLevel: 4, grader: "salah" });
    expect(await countMistakeInbox(store.db, addDays(TODAY, 4))).toBe(1);
  });

  it("expires inbox items after 28 days", async () => {
    await grade("2:255", atLocalTime(TODAY, 600), Rating.Again, {
      errors: [{ type: "skip_ayah", corrected: "fath", surah: 2, ayah: 255, word: null }],
    });
    expect(await countMistakeInbox(store.db, addDays(TODAY, 28))).toBe(1);
    expect(await countMistakeInbox(store.db, addDays(TODAY, 29))).toBe(0);
  });
});

describe("reconciling wird days from the review log", () => {
  function insertLog(cardId: string, at: Date, grader: string | null) {
    store.sql
      .prepare(
        `INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at,
          local_date, grader) VALUES (?, 3, 2, ?, 1, 1, 0, 1, ?, ?, ?)`,
      )
      .run(cardId, at.toISOString(), at.toISOString(), localDateOf(at), grader);
  }

  it("raises a grace day to done when reviews from an older version prove it", async () => {
    const graced = { ...doneDay(addDays(TODAY, -1)), status: "grace" as const, earned_status: "grace" as const };
    await store.db.withTransactionAsync(async (tx) => {
      await putHabitDay(tx, graced);
    });
    insertLog("2:1", atLocalTime(addDays(TODAY, -1), 600), null);
    await store.db.withTransactionAsync(async (tx) => {
      await reconcileHabitDaysFromLogs(tx, { now: atLocalTime(TODAY, 600) });
    });
    expect(await readHabitDayRow(store.db, addDays(TODAY, -1))).toMatchObject({ status: "done", earned_status: "done" });
  });

  it("keeps the old any-review rule for reviews from older app versions and the minimum for newer ones", async () => {
    insertLog("2:1", atLocalTime(addDays(TODAY, -3), 600), null);
    insertLog("2:2", atLocalTime(addDays(TODAY, -2), 600), "self");
    insertLog("page:madani15:3", atLocalTime(addDays(TODAY, -1), 600), "self");
    const written = await store.db.withTransactionAsync(async (tx) => {
      await reconcileHabitDaysFromLogs(tx, { now: atLocalTime(TODAY, 600) });
    });
    expect(written).toBeUndefined();
    expect(await readHabitDayRow(store.db, addDays(TODAY, -3))).toMatchObject({ status: "done" });
    expect(await readHabitDayRow(store.db, addDays(TODAY, -2))).toBeNull();
    expect(await readHabitDayRow(store.db, addDays(TODAY, -1))).toMatchObject({ status: "done" });
  });
});

describe("lighter week (LR-6, GR1-03)", () => {
  const LIGHTER = { minimum: { pages: 0.5, minutes: 3 }, until: addDays(TODAY, 5), previous: { pages: 1, minutes: 5 } };

  async function chooseLighter(week = LIGHTER) {
    await putUserSetting(store.db, HABIT_SETTING_KEYS.lighter, JSON.stringify(week));
  }

  async function reciteHalfPage(date: string, startMinutes: number) {
    let last;
    for (let i = 0; i < 5; i += 1) last = await grade(`3:${startMinutes + i + 1}`, atLocalTime(date, startMinutes + i));
    return last!;
  }

  it("keeps a day in the lighter week with the lighter minimum, and leaves the saved minimum alone", async () => {
    await chooseLighter();
    const event = await reciteHalfPage(TODAY, 600);
    expect(event.wird).toEqual({ kind: "minimum_met", length: 1 });
    expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ status: "done", minimum_met: 1 });
    const settings = await readHabitSettings(store.db);
    expect(settings.storedMinimum).toEqual({ pages: 1, minutes: 5 });
    expect(count("user_settings", `key = '${HABIT_SETTING_KEYS.minimum}'`)).toBe(0);
  });

  it.each([
    ["the week ended", { ...LIGHTER, until: addDays(TODAY, -1) }],
    ["the minimum changed in Settings since", { ...LIGHTER, previous: { pages: 2, minutes: 5 } }],
  ])("asks the saved minimum again once %s", async (_, week) => {
    await chooseLighter(week);
    expect((await reciteHalfPage(TODAY, 600)).wird).toEqual({ kind: "none" });
    expect(await readHabitDayRow(store.db, TODAY)).toBeNull();
  });

  it("reconciles each date by the minimum that kept it", async () => {
    await chooseLighter({ ...LIGHTER, until: addDays(TODAY, 4) });
    // The week runs from TODAY - 2: half a page keeps TODAY - 1, and not TODAY - 3.
    for (const date of [addDays(TODAY, -1), addDays(TODAY, -3)]) {
      for (let i = 0; i < 5; i += 1) {
        const at = atLocalTime(date, 600 + i);
        store.sql
          .prepare(
            `INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at,
              local_date, grader) VALUES (?, 3, 2, ?, 1, 1, 0, 1, ?, ?, 'self')`,
          )
          .run(`4:${i + 1}`, at.toISOString(), at.toISOString(), date);
      }
    }
    await store.db.withTransactionAsync(async (tx) => {
      await reconcileHabitDaysFromLogs(tx, { now: atLocalTime(TODAY, 600) });
    });
    expect(await readHabitDayRow(store.db, addDays(TODAY, -1))).toMatchObject({ status: "done" });
    expect(await readHabitDayRow(store.db, addDays(TODAY, -3))).toBeNull();
  });

  it("mixed versions: a client that ignores habit_lighter (1.0.17 to 1.0.21) keeps the day the lighter week kept", async () => {
    await chooseLighter();
    await reciteHalfPage(TODAY, 600);
    const kept = await readHabitDayRow(store.db, TODAY);
    // The older client's view: no lighter week, the full minimum, the same reviews and the pulled row.
    store.sql.prepare("DELETE FROM user_settings WHERE key = ?").run(HABIT_SETTING_KEYS.lighter);
    await store.db.withTransactionAsync(async (tx) => {
      await reconcileHabitDaysFromLogs(tx, { now: atLocalTime(TODAY, 900) });
    });
    expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ status: "done", minimum_met: 1 });
    // Its own upload for the day, with nothing earned under the full minimum, merges without lowering it.
    await applyRemoteHabitDay(store.db, { ...kept!, status: null, earned_status: null, minimum_met: 0 } as unknown as HabitDayRow);
    expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ status: "done", earned_status: "done", minimum_met: 1 });
  });
});

describe("SQL day tally (dayTallySql)", () => {
  const prefixes = [
    "page:madani15:",
    "chunk:",
    "half:",
    "seam:",
    "word:",
    "qiraat:",
    "asbab:",
    "2:",
    "similar:",
    "mutashabihat:2:",
    "mutashabihat:nq-sim-8b30dec1a07d6e:",
    "similar-tail:nq-tail-52e3e141729932:",
  ];
  // Either side of the date the daily-study rules start.
  const days = [addDays(STUDY_RULES_FROM, -1), STUDY_RULES_FROM, addDays(STUDY_RULES_FROM, 3)];

  it("matches tallyReviews for any mix of cards, durations, flags and dates", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            prefix: fc.constantFrom(...prefixes),
            n: fc.integer({ min: 1, max: 600 }),
            duration: fc.option(fc.integer({ min: -5_000, max: 30 * 60_000 }), { nil: null }),
          }),
          { maxLength: 40 },
        ),
        fc.boolean(),
        fc.boolean(),
        fc.constantFrom(...days),
        async (reviews, studyCounts, retentionCounts, day) => {
          store.sql.prepare("DELETE FROM study_log").run();
          const insert = store.sql.prepare(
            `INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days,
              reviewed_at, local_date, duration_ms) VALUES (?, 3, 2, ?, 1, 1, 0, 1, ?, ?, ?)`,
          );
          const at = atLocalTime(day, 600).toISOString();
          for (const review of reviews) insert.run(`${review.prefix}${review.n}`, at, at, day, review.duration);
          const options = { studyCounts, retentionCounts };
          const row = await store.db.getFirstAsync<{ page_units: number; counted_ms: number }>(dayTallySql(options), [day]);
          const expected = tallyReviews(
            reviews.map((review) => ({ cardId: `${review.prefix}${review.n}`, durationMs: review.duration, localDate: day })),
            options,
          );
          expect({ pageUnits: Number(row?.page_units), countedMs: Number(row?.counted_ms) }).toEqual({
            pageUnits: expected.pageUnits,
            countedMs: expected.countedMs,
          });
        },
      ),
      { numRuns: 80 },
    );
  });

  it("weighs chunks by their lines, the same in SQL as in tallyReviews", async () => {
    const chunkId = fc.oneof(
      fc
        .record({ page: fc.integer({ min: 1, max: 604 }), from: fc.integer({ min: 0, max: 20 }), to: fc.integer({ min: 0, max: 20 }) })
        .map(({ page, from, to }) => `chunk:madani15:${page}:${from}-${to}`),
      fc.constantFrom(
        "chunk:madani15:5:3-",
        "chunk:madani15:5:-4",
        "chunk:madani15:5:a-4",
        "chunk:madani15:5:3-4-5",
        "chunk:madani15:5:3--4",
        "chunk:madani15:5",
        "chunk:7",
        "chunk:madani15:5:07-09",
      ),
    );
    await fc.assert(
      fc.asyncProperty(fc.array(chunkId, { maxLength: 20 }), async (ids) => {
        store.sql.prepare("DELETE FROM study_log").run();
        const insert = store.sql.prepare(
          `INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days,
            reviewed_at, local_date, duration_ms) VALUES (?, 3, 2, ?, 1, 1, 0, 1, ?, ?, 0)`,
        );
        const at = atLocalTime(TODAY, 600).toISOString();
        for (const id of ids) insert.run(id, at, at, TODAY);
        const row = await store.db.getFirstAsync<{ page_units: number }>(dayTallySql(PAGE_PLAN), [TODAY]);
        const expected = tallyReviews(
          ids.map((cardId) => ({ cardId, durationMs: 0, localDate: TODAY })),
          PAGE_PLAN,
        );
        expect(Number(row?.page_units)).toBe(expected.pageUnits);
      }),
      { numRuns: 80 },
    );
  });
});

describe("a completed new memorization step 6 (STR-01)", () => {
  function insertLog(cardId: string, date: string, rating: number, makeupFor: string | null = null) {
    const at = atLocalTime(date, 9 * 60).toISOString();
    store.sql
      .prepare(
        `INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at,
          local_date, grader, duration_ms, makeup_for) VALUES (?, ?, 1, ?, 1, 1, 0, 0, ?, ?, 'self', 60000, ?)`,
      )
      .run(cardId, rating, at, at, date, makeupFor);
  }
  const tally = async (day: string) => {
    const row = await store.db.getFirstAsync<{ memorize_step: number }>(dayTallySql(PAGE_PLAN), [day]);
    return Number(row?.memorize_step) > 0;
  };

  it("counts a short chunk's first pass as a wird day, in SQL and in sync reconciliation", async () => {
    // Three lines and one minute: 12 sixtieths and well under five minutes, yet a completed step 6.
    insertLog("chunk:madani15:5:1-3", TODAY, 3);
    expect(await tally(TODAY)).toBe(true);
    await store.db.withTransactionAsync(async (tx) => {
      await reconcileHabitDaysFromLogs(tx, { now: atLocalTime(TODAY, 14 * 60), dates: new Set([TODAY]) });
    });
    expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ status: "done" });
  });

  it("counts only a chunk's earliest passing review, not a same-day second look in another session", async () => {
    const at = (minutes: number) => atLocalTime(TODAY, minutes).toISOString();
    const insertAt = (cardId: string, reviewedAt: string, makeupFor: string | null) =>
      store.sql
        .prepare(
          `INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at,
            local_date, grader, duration_ms, makeup_for) VALUES (?, 3, 1, ?, 1, 1, 0, 0, ?, ?, 'self', 60000, ?)`,
        )
        .run(cardId, reviewedAt, reviewedAt, TODAY, makeupFor);
    // The morning pass made yesterday up; the evening look is a later review of the same chunk.
    insertAt("chunk:madani15:7:1-3", at(9 * 60), addDays(TODAY, -1));
    insertAt("chunk:madani15:7:1-3", at(19 * 60), null);
    expect(await tally(TODAY)).toBe(false);
    await store.db.withTransactionAsync(async (tx) => {
      await reconcileHabitDaysFromLogs(tx, { now: atLocalTime(TODAY, 20 * 60), dates: new Set([TODAY]) });
    });
    expect(await readHabitDayRow(store.db, TODAY)).toBeNull();
  });

  it("does not count a failed check, or a chunk's second look on a later day, as a step 6", async () => {
    insertLog("chunk:madani15:5:1-3", TODAY, 1);
    expect(await tally(TODAY)).toBe(false);
    insertLog("chunk:madani15:6:1-3", addDays(TODAY, -1), 3);
    insertLog("chunk:madani15:6:1-3", TODAY, 3);
    expect(await tally(TODAY)).toBe(false);
    expect(await tally(addDays(TODAY, -1))).toBe(true);
  });

  it("reconciles a later day whose step 6 a pulled review changes, though only the pulled review's day is given", async () => {
    const [first, between, later] = [addDays(TODAY, -3), addDays(TODAY, -2), addDays(TODAY, -1)];
    // Two passes of one chunk: the later one is no step, so its day has no wird.
    insertLog("chunk:madani15:9:1-3", first, 3);
    insertLog("chunk:madani15:9:1-3", later, 3);
    await store.db.withTransactionAsync(async (tx) => {
      await reconcileHabitDaysFromLogs(tx, { now: atLocalTime(TODAY, 14 * 60) });
    });
    expect(await readHabitDayRow(store.db, later)).toBeNull();
    // Sync brings a failed check between them, so the later pass learns the chunk again.
    insertLog("chunk:madani15:9:1-3", between, 1);
    expect(await tally(later)).toBe(true);
    await store.db.withTransactionAsync(async (tx) => {
      await reconcileHabitDaysFromLogs(tx, { now: atLocalTime(TODAY, 14 * 60), dates: new Set([between]) });
    });
    expect(await readHabitDayRow(store.db, later)).toMatchObject({ status: "done" });
  });

  it("counts a chunk learned again after a failed check as a step 6 on that day, in SQL and in reconciliation", async () => {
    const yesterday = addDays(TODAY, -1);
    const insertAt = (rating: number, at: Date) =>
      store.sql
        .prepare(
          `INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at,
            local_date, grader, duration_ms, makeup_for) VALUES ('chunk:madani15:8:1-3', ?, 1, ?, 1, 1, 0, 0, ?, ?, 'self', 60000, NULL)`,
        )
        .run(rating, at.toISOString(), at.toISOString(), localDateOf(at));
    // Yesterday: step 6 saved Good, then the fluent check failed, so the lines are offered again.
    insertAt(3, atLocalTime(yesterday, 9 * 60));
    insertAt(1, atLocalTime(yesterday, 9 * 60 + 10));
    // Today: the lesson again, step 6 then a passed check. Only step 6 is a step.
    insertAt(3, atLocalTime(TODAY, 9 * 60));
    insertAt(3, atLocalTime(TODAY, 9 * 60 + 10));
    expect(await tally(yesterday)).toBe(true);
    expect(await tally(TODAY)).toBe(true);
    await store.db.withTransactionAsync(async (tx) => {
      await reconcileHabitDaysFromLogs(tx, { now: atLocalTime(TODAY, 14 * 60), dates: new Set([TODAY]) });
    });
    expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ status: "done" });
  });
});

describe("make-up attribution on each review (STR-08)", () => {
  const yesterday = addDays(TODAY, -1);

  function insertLog(cardId: string, at: Date, makeupFor: string | null) {
    store.sql
      .prepare(
        `INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at,
          local_date, grader, makeup_for) VALUES (?, 3, 2, ?, 1, 1, 0, 1, ?, ?, 'self', ?)`,
      )
      .run(cardId, at.toISOString(), at.toISOString(), localDateOf(at), makeupFor);
  }
  async function reconcile(dates: string[]) {
    await store.db.withTransactionAsync(async (tx) => {
      await reconcileHabitDaysFromLogs(tx, { now: atLocalTime(TODAY, 14 * 60), dates: new Set(dates) });
    });
  }

  it("stores the missed day on reviews graded toward a make-up, and only until it is made up", async () => {
    await seedDone([addDays(TODAY, -3), addDays(TODAY, -2)]);
    await reciteMinimum(TODAY, 9 * 60);
    await grade("3:1", atLocalTime(TODAY, 9 * 60 + 30));
    const rows = store.sql.prepare("SELECT makeup_for FROM study_log ORDER BY reviewed_at").all() as { makeup_for: string | null }[];
    expect(rows.slice(0, 10).every((row) => row.makeup_for === yesterday)).toBe(true);
    expect(rows[10]).toEqual({ makeup_for: null });
  });

  it("keeps the rest of the session that made yesterday up with yesterday, even past the cutoff", async () => {
    await seedDone([addDays(TODAY, -3), addDays(TODAY, -2)]);
    const session = startReviewSession("wird", { now: atLocalTime(TODAY, 9 * 60) });
    for (let i = 0; i < 10; i += 1) await grade(`2:${i + 1}`, atLocalTime(TODAY, 9 * 60 + i), Rating.Good, { session });
    expect(await readHabitDayRow(store.db, yesterday)).toMatchObject({ status: "made_up", source_session_id: session.id });

    // The same session goes on, before and after the cutoff: nothing of it counts for today.
    for (let i = 0; i < 10; i += 1) await grade(`3:${i + 1}`, atLocalTime(TODAY, 9 * 60 + 20 + i), Rating.Good, { session });
    for (let i = 0; i < 10; i += 1) await grade(`4:${i + 1}`, atLocalTime(TODAY, 13 * 60 + i), Rating.Good, { session });
    expect(await readHabitDayRow(store.db, TODAY)).toBeNull();
    const fromSession = store.sql
      .prepare("SELECT DISTINCT makeup_for FROM study_log WHERE session_id = ?")
      .all(session.id) as { makeup_for: string | null }[];
    expect(fromSession).toEqual([{ makeup_for: yesterday }]);

    // The next session counts for today as usual.
    const next = startReviewSession("wird", { now: atLocalTime(TODAY, 15 * 60) });
    for (let i = 0; i < 10; i += 1) await grade(`5:${i + 1}`, atLocalTime(TODAY, 15 * 60 + i), Rating.Good, { session: next });
    expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ status: "done", source_session_id: next.id });
  });

  it("keeps a make-up session with yesterday when sync replaces the made-up day's source session", async () => {
    await seedDone([addDays(TODAY, -3), addDays(TODAY, -2)]);
    const session = startReviewSession("wird", { now: atLocalTime(TODAY, 9 * 60) });
    for (let i = 0; i < 10; i += 1) await grade(`2:${i + 1}`, atLocalTime(TODAY, 9 * 60 + i), Rating.Good, { session });
    expect(await readHabitDayRow(store.db, yesterday)).toMatchObject({ status: "made_up", source_session_id: session.id });
    // Another device's made-up row wins the merge, with its own session id.
    store.sql.prepare("UPDATE habit_days SET source_session_id = 'session-other-device' WHERE local_date = ?").run(yesterday);

    for (let i = 0; i < 10; i += 1) await grade(`3:${i + 1}`, atLocalTime(TODAY, 9 * 60 + 20 + i), Rating.Good, { session });
    expect(await readHabitDayRow(store.db, TODAY)).toBeNull();
    const fromSession = store.sql
      .prepare("SELECT DISTINCT makeup_for FROM study_log WHERE session_id = ?")
      .all(session.id) as { makeup_for: string | null }[];
    expect(fromSession).toEqual([{ makeup_for: yesterday }]);
  });

  it("keeps a make-up session with yesterday when sync turns the made-up day into another device's done day", async () => {
    await seedDone([addDays(TODAY, -3), addDays(TODAY, -2)]);
    const session = startReviewSession("wird", { now: atLocalTime(TODAY, 9 * 60) });
    for (let i = 0; i < 10; i += 1) await grade(`2:${i + 1}`, atLocalTime(TODAY, 9 * 60 + i), Rating.Good, { session });
    // Another device recorded yesterday as a genuine done day; the merge keeps the stronger status.
    store.sql.prepare("UPDATE habit_days SET status = 'done', earned_status = 'done' WHERE local_date = ?").run(yesterday);

    for (let i = 0; i < 10; i += 1) await grade(`3:${i + 1}`, atLocalTime(TODAY, 9 * 60 + 20 + i), Rating.Good, { session });
    expect(await readHabitDayRow(store.db, TODAY)).toBeNull();
  });

  it("lets a make-up session that did not finish before the cutoff count for today, never completing the make-up late", async () => {
    await seedDone([addDays(TODAY, -3), addDays(TODAY, -2)]);
    const session = startReviewSession("wird", { now: atLocalTime(TODAY, 11 * 60) });
    // Five ayat before the cutoff: half the minimum, so yesterday stays missed.
    for (let i = 0; i < 5; i += 1) await grade(`2:${i + 1}`, atLocalTime(TODAY, 11 * 60 + i), Rating.Good, { session });
    for (let i = 0; i < 10; i += 1) await grade(`3:${i + 1}`, atLocalTime(TODAY, 13 * 60 + i), Rating.Good, { session });
    expect((await readHabitDayRow(store.db, yesterday))?.status ?? null).not.toBe("made_up");
    expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ status: "done" });
  });

  it("credits reviews pulled from another device to the day they made up, never to today", async () => {
    await seedDone([addDays(TODAY, -3), addDays(TODAY, -2)]);
    for (let i = 0; i < 10; i += 1) insertLog(`2:${i + 1}`, atLocalTime(TODAY, 9 * 60 + i), yesterday);
    await reconcile([TODAY, yesterday]);
    expect(await readHabitDayRow(store.db, yesterday)).toMatchObject({ status: "made_up" });
    expect(await readHabitDayRow(store.db, TODAY)).toBeNull();
  });

  it("makes up a day from reviews two devices graded toward it together", async () => {
    await seedDone([addDays(TODAY, -3), addDays(TODAY, -2)]);
    insertLog("half:madani15:5:a", atLocalTime(TODAY, 9 * 60), yesterday);
    insertLog("half:madani15:5:b", atLocalTime(TODAY, 10 * 60), yesterday);
    await reconcile([TODAY, yesterday]);
    expect(await readHabitDayRow(store.db, yesterday)).toMatchObject({ status: "made_up" });
    expect(await readHabitDayRow(store.db, TODAY)).toBeNull();
  });

  it("keeps the reviews of an unfinished make-up off today after the cutoff", async () => {
    await seedDone([addDays(TODAY, -3), addDays(TODAY, -2)]);
    for (let i = 0; i < 5; i += 1) await grade(`2:${i + 1}`, atLocalTime(TODAY, 9 * 60 + i));
    for (let i = 0; i < 9; i += 1) {
      expect((await grade(`3:${i + 1}`, atLocalTime(TODAY, 13 * 60 + i))).wird).toEqual({ kind: "none" });
    }
    expect((await grade("3:10", atLocalTime(TODAY, 13 * 60 + 9))).wird).toEqual({ kind: "minimum_met", length: 1 });
    expect(await readHabitDayRow(store.db, yesterday)).toBeNull();
  });
});

describe("off-app entry (D-16, 6.2)", () => {
  const yesterday = addDays(TODAY, -1);
  const context = { surface: "home" as const, stakeDay: false, phase: "open" };
  const offApp = (target: "today" | "yesterday", minutes: number, id = "6f1c2b9e-0d4a-4c1e-9a77-2f0b5d3c8e10") =>
    recordOffAppDay(store.db, {
      id,
      date: target === "today" ? TODAY : yesterday,
      target,
      enteredAt: atLocalTime(TODAY, minutes),
      now: atLocalTime(TODAY, minutes + 0.15),
      context,
    });

  it("an undo before the toast ends writes nothing", async () => {
    const commit = jest.fn(() => offApp("today", 20 * 60).then(() => undefined));
    let fire: (() => void) | null = null;
    const queue = createOffAppQueue({
      setTimer: (run) => {
        fire = run;
        return 1;
      },
      clearTimer: () => {
        fire = null;
      },
    });
    queue.stage({ id: "a", date: TODAY, target: "today", commit });
    expect(queue.undo("a")).toBe(true);
    expect(fire).toBeNull();
    await queue.flush();
    expect(commit).not.toHaveBeenCalled();
    expect(await readHabitDayRow(store.db, TODAY)).toBeNull();
    expect(count("sync_queue", "table_name = 'habit_days'")).toBe(0);
    expect(count("engagement_log", "kind = 'offapp'")).toBe(0);
  });

  it("commits once when the toast ends: today done with the !offapp: id, queued for sync and logged", async () => {
    await seedDone([addDays(TODAY, -2), yesterday]);
    expect(await offApp("today", 20 * 60)).toBe(true);
    expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({
      status: "done",
      minimum_met: 1,
      source_session_id: `${OFF_APP_PREFIX}6f1c2b9e-0d4a-4c1e-9a77-2f0b5d3c8e10`,
    });
    expect(count("sync_queue", "table_name = 'habit_days'")).toBe(3);
    const log = store.sql.prepare("SELECT data FROM engagement_log WHERE kind = 'offapp'").get() as { data: string };
    expect(JSON.parse(log.data)).toMatchObject({ target: "today", date: TODAY, stakeDay: false, phase: "open", listener: false });
    // A second commit of the same day changes nothing.
    expect(await offApp("today", 20 * 60 + 1)).toBe(false);
    const overview = await loadHabitOverview(store.db, { now: atLocalTime(TODAY, 20 * 60 + 2) });
    expect(overview.streak.length).toBe(3);
    expect(overview.days.find((day) => day.localDate === TODAY)).toMatchObject({ status: "done", offApp: true });
  });

  it("makes yesterday up only for a tap before the cutoff, whenever it commits", async () => {
    await seedDone([addDays(TODAY, -2)]);
    const cutoff = makeUpCutoffFor(yesterday);
    const cutoffMinutes = cutoff.getHours() * 60 + cutoff.getMinutes();
    expect(await offApp("yesterday", cutoffMinutes)).toBe(false);
    expect(await readHabitDayRow(store.db, yesterday)).toBeNull();
    const tappedBefore = await recordOffAppDay(store.db, {
      id: "0a9d7e21-5b3c-4f60-8e14-7c2a9b1d4f33",
      date: yesterday,
      target: "yesterday",
      enteredAt: new Date(cutoff.getTime() - 3_000),
      now: new Date(cutoff.getTime() + 5_000),
      context,
    });
    expect(tappedBefore).toBe(true);
    expect(await readHabitDayRow(store.db, yesterday)).toMatchObject({ status: "made_up", minimum_met: 1 });
  });

  it("a real session on this device takes the day over, so the Board counts it", async () => {
    await offApp("today", 9 * 60);
    const session = startReviewSession("wird", { now: atLocalTime(TODAY, 10 * 60) });
    let event;
    for (let i = 0; i < 10; i += 1) event = await grade(`2:${i + 1}`, atLocalTime(TODAY, 10 * 60 + i), Rating.Good, { session });
    expect(event!.wird).toEqual({ kind: "minimum_met", length: 1 });
    expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ status: "done", source_session_id: session.id });
    expect(await readSelfReportedDates(store.db)).toEqual(new Set());
  });

  it("a real session pulled from another device wins the tie, and a later off-app pull changes nothing", async () => {
    await offApp("today", 9 * 60);
    const real = { ...doneDay(TODAY), source_session_id: "3b7e9c10-2d4f-4a8b-9c61-5e0f1a2b3c4d" };
    await store.db.withTransactionAsync((tx) => applyRemoteHabitDay(tx, real));
    expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ source_session_id: real.source_session_id });
    await offApp("today", 9 * 60 + 5, "ffffffff-ffff-4fff-8fff-ffffffffffff");
    expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ source_session_id: real.source_session_id });
  });

  it("outlines only days no review backs: a reconcile row the review log proves is never shown as off-app", async () => {
    await offApp("today", 9 * 60);
    expect(await readSelfReportedDates(store.db)).toEqual(new Set([TODAY]));
    // Another device's reviews for the same date arrive; the off-app id still wins the tie with a
    // reconcile row (null session), but the review log now backs the date.
    store.sql
      .prepare(
        `INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at,
          local_date, grader) VALUES ('2:1', 3, 2, ?, 1, 1, 0, 1, ?, ?, 'self')`,
      )
      .run(atLocalTime(TODAY, 8 * 60).toISOString(), atLocalTime(TODAY, 8 * 60).toISOString(), TODAY);
    await store.db.withTransactionAsync((tx) => applyRemoteHabitDay(tx, doneDay(TODAY)));
    expect(await readHabitDayRow(store.db, TODAY)).toMatchObject({ source_session_id: expect.stringMatching(/^!offapp:/) });
    expect(await readSelfReportedDates(store.db)).toEqual(new Set());
  });
});
