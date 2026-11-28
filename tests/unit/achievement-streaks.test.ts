import {
  backfillAchievements,
  getUnseenUnlocks,
  recordAchievementEvent,
  subscribeAchievementUnlocks,
} from "@/lib/achievements/queries";
import type { AchievementUnlock } from "@/lib/achievements/types";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import { HABIT_RULES_FROM, oldRulesMarkerKey } from "@/lib/habit/rules-date";
import type { DayStatus } from "@/lib/habit/types";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

/**
 * D-44, WP-30: streak badges count wird days in a row from habit_days with the D-02 rules, not days
 * with any review in study_log. Synthetic data only.
 */
const TODAY: LocalDate = addDays(HABIT_RULES_FROM, 30);
const AT = "2026-01-01T00:00:00.000Z";

let store: OutboxDatabase;
let heard: AchievementUnlock[];
let unsubscribe: () => void;

function localNoon(date: LocalDate): Date {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(year!, month! - 1, day!, 12);
}

beforeEach(async () => {
  // Only the clock is fake: the SQLite owner still needs real timers.
  jest.useFakeTimers({
    now: localNoon(TODAY),
    doNotFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "setImmediate",
      "clearImmediate",
      "nextTick",
      "queueMicrotask",
    ],
  });
  store = await openOutboxDatabase();
  heard = [];
  unsubscribe = subscribeAchievementUnlocks((unlock) => heard.push(unlock));
});

afterEach(async () => {
  unsubscribe();
  await store.close();
  jest.useRealTimers();
});

function putDays(start: LocalDate, statuses: readonly DayStatus[]): void {
  const insert = store.sql.prepare(
    `INSERT INTO habit_days (local_date, status, earned_status, reason, excuse_updated_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  statuses.forEach((status, index) => {
    const excused = status === "excused";
    insert.run(
      addDays(start, index),
      status,
      excused ? null : status,
      excused ? "other" : null,
      excused ? AT : null,
      AT,
      AT,
    );
  });
}

function putReviewDays(start: LocalDate, count: number): void {
  const insert = store.sql.prepare(
    `INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at)
     VALUES ('1:1', 3, 2, ?, 1, 5, 0, 1, ?)`,
  );
  for (let index = 0; index < count; index += 1) {
    const at = localNoon(addDays(start, index)).toISOString();
    insert.run(at, at);
  }
}

function putSetting(key: string, value: string): void {
  store.sql
    .prepare("INSERT OR REPLACE INTO user_settings (key, value, updated_at) VALUES (?, ?, ?)")
    .run(key, value, AT);
}

function streakUnlocks(): string[] {
  return store.sql
    .prepare(
      "SELECT achievement_id FROM achievement_unlocks WHERE achievement_id LIKE 'streak_%' ORDER BY achievement_id",
    )
    .all()
    .map((row) => String(row.achievement_id));
}

function streakProgress(): number | undefined {
  const row = store.sql
    .prepare("SELECT current_value FROM achievement_progress WHERE achievement_id = 'streak_3'")
    .get();
  return row === undefined ? undefined : Number(row.current_value);
}

describe("streak achievements from habit days (D-44)", () => {
  it("counts wird days, not days with a review, when study_log and habit_days differ", async () => {
    const start = addDays(HABIT_RULES_FROM, -60);
    // Ten days in a row with a review, which the deployed rule counted as a 10-day streak.
    putReviewDays(start, 10);
    // The wird was kept on only some of those days: 2, a missed day, then 4.
    putDays(start, ["done", "done"]);
    putDays(addDays(start, 3), ["done", "done", "done", "done"]);

    await backfillAchievements(store.db);

    expect(streakUnlocks()).toEqual(["streak_3"]);
    expect(streakProgress()).toBe(4);
  });

  it("unlocks from wird days that have no review in study_log", async () => {
    putDays(addDays(HABIT_RULES_FROM, -40), Array<DayStatus>(7).fill("made_up"));

    await backfillAchievements(store.db);

    expect(streakUnlocks()).toEqual(["streak_3", "streak_7"]);
  });

  it("counts only wird days in a run that starts on or after the rules date", async () => {
    putDays(addDays(HABIT_RULES_FROM, 1), ["done", "grace", "done", "excused", "earned_back", "paused", "done"]);

    await backfillAchievements(store.db);

    expect(streakUnlocks()).toEqual(["streak_3"]);
    expect(streakProgress()).toBe(3);
  });

  it("keeps the deployed weights for a run that started before the rules date", async () => {
    putDays(addDays(HABIT_RULES_FROM, -5), [
      "done",
      "grace",
      "done",
      "excused",
      "earned_back",
      "paused",
      "done",
      "grace",
    ]);

    await backfillAchievements(store.db);

    // Every covered day but the paused one adds to an old-rule run.
    expect(streakUnlocks()).toEqual(["streak_3", "streak_7"]);
    expect(streakProgress()).toBe(7);
  });

  it("keeps the deployed weights for a run an older client counted (grandfather marker)", async () => {
    const start = addDays(HABIT_RULES_FROM, 2);
    putDays(start, ["done", "grace", "done", "excused", "earned_back", "done", "done"]);
    putSetting(oldRulesMarkerKey(addDays(start, 6)), addDays(start, 6));

    await backfillAchievements(store.db);

    expect(streakUnlocks()).toEqual(["streak_3", "streak_7"]);
  });

  it("keeps a streak badge already unlocked by the deployed rule", async () => {
    store.sql
      .prepare(
        `INSERT INTO achievement_unlocks (achievement_id, unlocked_at, seen_at, local_payload, public_payload, sync_status)
         VALUES ('streak_7', ?, ?, '{}', '{"streak":7}', 'synced')`,
      )
      .run(AT, AT);
    putReviewDays(addDays(HABIT_RULES_FROM, -20), 7);

    await backfillAchievements(store.db);

    expect(streakUnlocks()).toEqual(["streak_7"]);
    expect(streakProgress()).toBe(0);
  });

  it("ignores excused days marked ahead of today", async () => {
    // An old-rule run (grandfather marker), where excused days count: without the through-today
    // filter the three excused days ahead would make it 5 and unlock streak_3.
    putDays(addDays(TODAY, -1), ["done", "done", "excused", "excused", "excused"]);
    putSetting(oldRulesMarkerKey(TODAY), TODAY);

    await backfillAchievements(store.db);

    expect(streakUnlocks()).toEqual([]);
    expect(streakProgress()).toBe(2);
  });

  it("updates after a graded review through the review_logged event", async () => {
    putDays(addDays(TODAY, -2), ["done", "done", "done"]);

    await recordAchievementEvent(store.db, { type: "review_logged", cardId: "1:1", rating: 3, reviewedAt: AT });

    expect(streakUnlocks()).toEqual(["streak_3"]);
    expect(heard.map((unlock) => unlock.achievementId)).toContain("streak_3");
  });
});

describe("streak badges with the streak hidden (D-17)", () => {
  it("records a new streak badge as seen and announces nothing", async () => {
    putSetting("habit_show_streak", "false");
    putDays(addDays(TODAY, -2), ["done", "done", "done"]);

    await backfillAchievements(store.db, { notify: true });

    expect(streakUnlocks()).toEqual(["streak_3"]);
    expect(heard.filter((unlock) => unlock.achievementId.startsWith("streak_"))).toEqual([]);
    expect(
      store.sql.prepare("SELECT seen_at FROM achievement_unlocks WHERE achievement_id = 'streak_3'").get(),
    ).toEqual({
      seen_at: localNoon(TODAY).toISOString(),
    });
    expect((await getUnseenUnlocks(store.db)).map((unlock) => unlock.achievementId)).not.toContain("streak_3");
  });

  it("takes an unseen streak badge out of the notice queue while the streak is hidden", async () => {
    store.sql
      .prepare(
        `INSERT INTO achievement_unlocks (achievement_id, unlocked_at, seen_at, local_payload, public_payload, sync_status)
         VALUES ('streak_3', ?, NULL, '{}', '{}', 'pending'), ('first_review', ?, NULL, '{}', '{}', 'pending')`,
      )
      .run(AT, AT);

    expect((await getUnseenUnlocks(store.db)).map((unlock) => unlock.achievementId).sort()).toEqual([
      "first_review",
      "streak_3",
    ]);
    putSetting("habit_show_streak", "false");
    expect((await getUnseenUnlocks(store.db)).map((unlock) => unlock.achievementId)).toEqual(["first_review"]);
  });
});
