import fs from "node:fs";
import path from "node:path";
import type { SQLiteDatabase } from "expo-sqlite";
import {
  backfillAchievements,
  getUnseenUnlocks,
  markAchievementsSeen,
  recordAchievementEvent,
  subscribeAchievementUnlocks,
} from "@/lib/achievements/queries";
import type { AchievementUnlock } from "@/lib/achievements/types";
import { useAuthStore } from "@/lib/auth/store";
import type { AppDatabase } from "@/lib/database/types";
import { updateProfileStats } from "@/lib/fsrs/leaderboard-sync";
import { getMemorizedAyahCardCount, getReviewStats, getTotalAyahCardCount } from "@/lib/fsrs/queries";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import type { HabitOverview } from "@/lib/habit/queries";
import { HABIT_RULES_FROM, oldRulesMarkerKey } from "@/lib/habit/rules-date";
import type { DayStatus } from "@/lib/habit/types";
import type { ProfileSurahProgress } from "@/lib/profile/progress";
import {
  averageReviewsPerActiveDay,
  consistencyFromHabit,
  loadStudyMetrics,
  memorizedSharePercent,
} from "@/lib/progress/metrics";
import {
  PUBLIC_PAGE_CONTENT,
  PUBLIC_PAGE_LABELS,
  TABLE_OF_CONTENTS_MIN_SECTIONS,
  type PublicPageContent,
  type PublicPageKey,
  type PublicPageLanguage,
} from "@/lib/public-pages/content";
import { makeSession } from "@/tests/jest/auth";
import { putSetting as putSettingRow } from "@/tests/jest/fsrs";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

type Operation = { table: string; kind: "select" | "upsert" | "delete"; data?: unknown; filters: Array<[string, unknown]> };

const mockOperations: Operation[] = [];
const mockLocalProgress = jest.fn<Promise<ProfileSurahProgress[]>, [SQLiteDatabase]>();
const mockRestored = jest.fn<Promise<boolean>, [SQLiteDatabase, string]>();
const mockPause = jest.fn<Promise<"pending_consent" | "cancelled" | null>, [SQLiteDatabase, string]>();
let mockRemoteRows: unknown[] = [];
let mockConfigured = true;
let mockBeforeSelect: (() => void) | null = null;
let mockUpsertError: unknown = null;

function mockBuilder(table: string) {
  return {
    select: (_columns: string) => {
      const op: Operation = { table, kind: "select", filters: [] };
      mockOperations.push(op);
      return {
        eq: (column: string, value: unknown) => {
          op.filters.push([column, value]);
          mockBeforeSelect?.();
          return Promise.resolve({ data: mockRemoteRows, error: null });
        },
      };
    },
    upsert: (data: unknown) => {
      mockOperations.push({ table, kind: "upsert", data, filters: [] });
      return Promise.resolve({ error: mockUpsertError });
    },
    delete: () => ({
      eq: (column: string, value: unknown) => {
        mockOperations.push({ table, kind: "delete", filters: [[column, value]] });
        return Promise.resolve({ error: null });
      },
    }),
  };
}

jest.mock("@/lib/fsrs/queries", () => ({
  getMemorizedAyahCardCount: jest.fn(),
  getReviewStats: jest.fn(),
  getTotalAyahCardCount: jest.fn(),
}));
jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => mockConfigured,
  supabase: {
    from: (table: string) => mockBuilder(table),
    auth: {
      getSession: async () => ({ data: { session: null }, error: null }),
      signOut: async () => ({ error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
    },
  },
  updateOwnedPassword: jest.fn(),
  signOutOwnedSession: jest.fn(),
  restoreOwnedSession: jest.fn(),
  readOwnedSession: jest.fn(),
}));
jest.mock("@/lib/profile/progress", () => ({
  getLocalSurahProgress: (db: SQLiteDatabase) => mockLocalProgress(db),
}));
jest.mock("@/lib/database/sync", () => ({
  hasCompletedAccountRestore: (db: SQLiteDatabase, id: string) => mockRestored(db, id),
  readRestorePause: (db: SQLiteDatabase, id: string) => mockPause(db, id),
}));
jest.mock("@/lib/auth/oauth", () => ({ startAppOAuth: jest.fn() }));
jest.mock("@/lib/quran-foundation/config", () => ({ isQfSyncEnabled: () => false, isQfLoginEnabled: () => false }));
jest.mock("@/lib/quran-foundation/user", () => ({ connectQfFromSession: jest.fn() }));

describe("streak achievements from habit days (D-44, D-17)", () => {
  const TODAY: LocalDate = addDays(HABIT_RULES_FROM, 30);
  const AT = "2026-01-01T00:00:00.000Z";
  let store: OutboxDatabase;
  let heard: AchievementUnlock[];
  let unsubscribe: () => void;

  const localNoon = (date: LocalDate): Date => {
    const [year, month, day] = date.split("-").map(Number);
    return new Date(year!, month! - 1, day!, 12);
  };
  const putDays = (start: LocalDate, statuses: readonly DayStatus[]) => {
    const insert = store.sql.prepare(
      `INSERT INTO habit_days (local_date, status, earned_status, reason, excuse_updated_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    statuses.forEach((status, i) => {
      const excused = status === "excused";
      insert.run(addDays(start, i), status, excused ? null : status, excused ? "other" : null, excused ? AT : null, AT, AT);
    });
  };
  const putReviewDays = (start: LocalDate, count: number) => {
    const insert = store.sql.prepare(
      `INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at)
       VALUES ('1:1', 3, 2, ?, 1, 5, 0, 1, ?)`,
    );
    for (let i = 0; i < count; i += 1) {
      const at = localNoon(addDays(start, i)).toISOString();
      insert.run(at, at);
    }
  };
  const streakUnlocks = () =>
    store.sql
      .prepare("SELECT achievement_id FROM achievement_unlocks WHERE achievement_id LIKE 'streak_%' ORDER BY achievement_id")
      .all()
      .map((row) => String(row.achievement_id));
  const streakProgress = () => {
    const row = store.sql.prepare("SELECT current_value FROM achievement_progress WHERE achievement_id = 'streak_3'").get();
    return row === undefined ? undefined : Number(row.current_value);
  };

  beforeEach(async () => {
    jest.useFakeTimers({
      now: localNoon(TODAY),
      doNotFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "clearImmediate", "nextTick", "queueMicrotask"],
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

  it("earns a 365-day badge once, after 364 qualifying days plus one", async () => {
    putDays(addDays(TODAY, -364), Array(364).fill("done"));
    await backfillAchievements(store.db);
    expect(streakUnlocks()).not.toContain("streak_365");
    putDays(TODAY, ["done"]);
    await backfillAchievements(store.db, { notify: true });
    await backfillAchievements(store.db, { notify: true });
    expect(heard.map((entry) => entry.achievementId)).toEqual(["streak_365"]);
    expect(heard[0]?.publicPayload).toEqual({ streak: 365 });
  });

  it("counts any 15 distinct juz, keeps the full backfill, and acknowledges the group without deleting badges", async () => {
    for (let juz = 2; juz <= 16; juz++) {
      store.sql.prepare("INSERT INTO quran_text (surah, ayah, text_uthmani, text_clean) VALUES (?, 1, '', '')").run(juz);
      store.sql.prepare("INSERT INTO juz_map VALUES (?, ?, 1, 1)").run(juz, juz);
      store.sql.prepare(`INSERT INTO study_cards
        (id, deck_id, due, stability, difficulty, elapsed_days, scheduled_days, learning_steps, state, created_at, updated_at)
        VALUES (?, 'test', ?, 1, 1, 1, 1, 1, ?, ?, ?)`).run(`${juz}:1`, AT, juz === 16 ? 1 : 2, AT, AT);
    }
    await backfillAchievements(store.db);
    const ids = async () => (await getUnseenUnlocks(store.db)).map((entry) => entry.achievementId);
    expect(await ids()).not.toContain("fifteen_juz_completed");
    store.sql.exec("UPDATE study_cards SET state = 2 WHERE id = '16:1'");
    await backfillAchievements(store.db, { notify: true });
    expect(heard.map((entry) => entry.achievementId)).toEqual(["juz_16_completed", "fifteen_juz_completed"]);
    expect(heard[1]?.publicPayload).toEqual({ completedJuz: 15 });
    const group = await ids();
    expect(group.length).toBeGreaterThan(15);
    await markAchievementsSeen(store.db, group);
    await backfillAchievements(store.db);
    expect(await ids()).toHaveLength(0);
    expect(store.sql.prepare("SELECT COUNT(*) AS n FROM achievement_unlocks").get()?.n).toBe(group.length);
  });

  it("counts wird days, not review days, and unlocks even without study_log rows", async () => {
    const start = addDays(HABIT_RULES_FROM, -60);
    putReviewDays(start, 10);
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

  it("counts only wird days after the rules date, and keeps old weights before it or when grandfathered", async () => {
    putDays(addDays(HABIT_RULES_FROM, 1), ["done", "grace", "done", "excused", "earned_back", "paused", "done"]);
    await backfillAchievements(store.db);
    expect(streakUnlocks()).toEqual(["streak_3"]);
    expect(streakProgress()).toBe(3);
  });

  it("keeps the deployed weights for a run that started before the rules date", async () => {
    putDays(addDays(HABIT_RULES_FROM, -5), ["done", "grace", "done", "excused", "earned_back", "paused", "done", "grace"]);
    await backfillAchievements(store.db);
    expect(streakUnlocks()).toEqual(["streak_3", "streak_7"]);
    expect(streakProgress()).toBe(7);
  });

  it("keeps the deployed weights for a grandfathered run", async () => {
    const start = addDays(HABIT_RULES_FROM, 2);
    putDays(start, ["done", "grace", "done", "excused", "earned_back", "done", "done"]);
    putSettingRow(store.sql, oldRulesMarkerKey(addDays(start, 6)), addDays(start, 6), AT);
    await backfillAchievements(store.db);
    expect(streakUnlocks()).toEqual(["streak_3", "streak_7"]);
  });

  it("keeps existing streak unlocks, ignores future excused days, and updates on review_logged", async () => {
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
    putDays(addDays(TODAY, -1), ["done", "done", "excused", "excused", "excused"]);
    putSettingRow(store.sql, oldRulesMarkerKey(TODAY), TODAY, AT);
    await backfillAchievements(store.db);
    expect(streakUnlocks()).toEqual([]);
    expect(streakProgress()).toBe(2);
  });

  it("updates after a graded review through the review_logged event", async () => {
    putDays(addDays(TODAY, -2), ["done", "done", "done"]);
    await recordAchievementEvent(store.db, { type: "review_logged", cardId: "1:1", rating: 3, reviewedAt: AT });
    expect(streakUnlocks()).toEqual(["streak_3"]);
    expect(heard.map((u) => u.achievementId)).toContain("streak_3");
  });

  it("records hidden streak badges as seen without announcing, and filters unseen streak badges", async () => {
    putSettingRow(store.sql, "habit_show_streak", "false", AT);
    putDays(addDays(TODAY, -2), ["done", "done", "done"]);
    await backfillAchievements(store.db, { notify: true });
    expect(streakUnlocks()).toEqual(["streak_3"]);
    expect(heard.filter((u) => u.achievementId.startsWith("streak_"))).toEqual([]);
    expect(store.sql.prepare("SELECT seen_at FROM achievement_unlocks WHERE achievement_id = 'streak_3'").get()).toEqual({
      seen_at: localNoon(TODAY).toISOString(),
    });
    expect((await getUnseenUnlocks(store.db)).map((u) => u.achievementId)).not.toContain("streak_3");
  });

  it("takes an unseen streak badge out of the notice queue while the streak is hidden", async () => {
    store.sql
      .prepare(
        `INSERT INTO achievement_unlocks (achievement_id, unlocked_at, seen_at, local_payload, public_payload, sync_status)
         VALUES ('streak_3', ?, NULL, '{}', '{}', 'pending'), ('first_review', ?, NULL, '{}', '{}', 'pending')`,
      )
      .run(AT, AT);
    expect((await getUnseenUnlocks(store.db)).map((u) => u.achievementId).sort()).toEqual(["first_review", "streak_3"]);
    putSettingRow(store.sql, "habit_show_streak", "false", AT);
    expect((await getUnseenUnlocks(store.db)).map((u) => u.achievementId)).toEqual(["first_review"]);
  });
});

describe("shared study metric definitions", () => {
  const db = {} as AppDatabase;

  it("computes memorized share, active-day average, habit consistency, and loadStudyMetrics", async () => {
    expect(memorizedSharePercent(4, 10)).toBe(40);
    expect(memorizedSharePercent(1, 3)).toBe(33);
    expect(memorizedSharePercent(0, 0)).toBe(0);
    expect(averageReviewsPerActiveDay(25, 4)).toBe(6);
    expect(averageReviewsPerActiveDay(0, 0)).toBe(0);

    jest.mocked(getTotalAyahCardCount).mockResolvedValue(10);
    jest.mocked(getMemorizedAyahCardCount).mockResolvedValue(4);
    jest.mocked(getReviewStats).mockResolvedValue({ activity: [{ date: "2026-11-14", count: 7 }], activeDays: 2, totalReviews: 7 });
    await expect(loadStudyMetrics(db)).resolves.toEqual({
      totalAyahCards: 10,
      memorizedAyahCards: 4,
      memorizedSharePercent: 40,
      totalReviews: 7,
      activeDays: 2,
      averageReviewsPerActiveDay: 4,
      activity: [{ date: "2026-11-14", count: 7 }],
    });
    jest.mocked(getReviewStats).mockRejectedValueOnce(new Error("synthetic failure"));
    await expect(loadStudyMetrics(db)).rejects.toThrow("synthetic failure");

    expect(consistencyFromHabit(null, 6)).toBeNull();
    const habit = { streak: { length: 5 }, longest: 12, days: [], today: "2026-11-14" } as unknown as HabitOverview;
    expect(consistencyFromHabit(habit, 6)).toEqual({ current: 5, longest: 12, fullWeeks: 0 });
  });
});

describe("surah progress repair after sync", () => {
  const db = { name: "synthetic" } as unknown as SQLiteDatabase;
  const progress = (surah: number, totalCards: number, memorized: number): ProfileSurahProgress =>
    ({ surah, totalCards, memorized }) as ProfileSurahProgress;
  let revision = 0;
  let userAId = "";
  let userBId = "";
  const signIn = (which: 1 | 2 | null) => {
    if (which === null) {
      useAuthStore.setState({ session: null, user: null, profile: null });
      return;
    }
    const session = makeSession(which, ++revision);
    useAuthStore.setState({ session, user: session.user, profile: null });
    if (which === 1) userAId = session.user.id;
    else userBId = session.user.id;
  };

  beforeEach(() => {
    mockOperations.length = 0;
    mockRemoteRows = [];
    mockConfigured = true;
    mockBeforeSelect = null;
    mockUpsertError = null;
    mockLocalProgress.mockReset().mockResolvedValue([]);
    mockRestored.mockReset().mockResolvedValue(true);
    mockPause.mockReset().mockResolvedValue(null);
    signIn(1);
  });
  afterEach(() => {
    signIn(null);
  });

  it("waits for account restore and skips while paused, signed out, or unconfigured", async () => {
    mockRestored.mockResolvedValueOnce(false);
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    await updateProfileStats(db);
    expect(mockOperations).toEqual([]);
    expect(mockLocalProgress).not.toHaveBeenCalled();
    warn.mockRestore();

    for (const pause of ["pending_consent", "cancelled"] as const) {
      mockPause.mockResolvedValueOnce(pause);
      await updateProfileStats(db);
      expect(mockPause).toHaveBeenCalledWith(db, userAId);
      expect(mockOperations).toEqual([]);
      expect(mockLocalProgress).not.toHaveBeenCalled();
    }

    signIn(null);
    await updateProfileStats(db);
    signIn(1);
    mockConfigured = false;
    await updateProfileStats(db);
    expect(mockOperations).toEqual([]);
  });

  it("keeps the larger count per surah, writes only this account, and clears when empty", async () => {
    mockRemoteRows = [
      { surah: 1, total_cards: 7, memorized_cards: 7 },
      { surah: 2, total_cards: 286, memorized_cards: 10 },
    ];
    mockLocalProgress.mockResolvedValue([progress(2, 286, 40), progress(112, 4, 4)]);
    await updateProfileStats(db);
    expect(mockOperations.map((op) => [op.table, op.kind])).toEqual([
      ["public_surah_progress", "select"],
      ["public_surah_progress", "upsert"],
    ]);
    expect(mockOperations[0].filters).toEqual([["user_id", userAId]]);
    const written = mockOperations[1].data as Array<Record<string, unknown>>;
    expect(written.map(({ updated_at: _ignored, ...row }) => row)).toEqual([
      { user_id: userAId, surah: 1, total_cards: 7, memorized_cards: 7 },
      { user_id: userAId, surah: 2, total_cards: 286, memorized_cards: 40 },
      { user_id: userAId, surah: 112, total_cards: 4, memorized_cards: 4 },
    ]);
  });

  it("clears the server copy when neither side has progress", async () => {
    await updateProfileStats(db);
    expect(mockOperations.map((op) => [op.table, op.kind])).toEqual([
      ["public_surah_progress", "select"],
      ["public_surah_progress", "delete"],
    ]);
    expect(mockOperations[1].filters).toEqual([["user_id", userAId]]);
  });

  it("drops the run when another account signs in mid-read", async () => {
    mockLocalProgress.mockResolvedValue([progress(1, 7, 7)]);
    mockBeforeSelect = () => signIn(2);
    await updateProfileStats(db);
    expect(mockOperations.filter((op) => op.kind !== "select")).toEqual([]);
  });

  it("deduplicates unchanged uploads per session, retries after errors, and resets on account/session change", async () => {
    mockLocalProgress.mockResolvedValue([progress(2, 286, 40)]);
    await updateProfileStats(db);
    await updateProfileStats(db);
    expect(mockOperations.map((op) => op.kind)).toEqual(["select", "upsert"]);

    mockLocalProgress.mockResolvedValue([progress(2, 286, 41)]);
    await updateProfileStats(db);
    expect(mockOperations.map((op) => op.kind)).toEqual(["select", "upsert", "select", "upsert"]);

    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    mockOperations.length = 0;
    mockLocalProgress.mockResolvedValue([progress(2, 286, 42)]);
    mockUpsertError = { message: "synthetic upload failure" };
    await updateProfileStats(db);
    mockUpsertError = null;
    await updateProfileStats(db);
    expect(mockOperations.map((op) => op.kind)).toEqual(["select", "upsert", "select", "upsert"]);
    warn.mockRestore();

    mockOperations.length = 0;
    mockLocalProgress.mockResolvedValue([progress(2, 286, 40)]);
    signIn(1);
    await updateProfileStats(db);
    signIn(2);
    await updateProfileStats(db);
    signIn(2);
    await updateProfileStats(db);
    expect(mockOperations.filter((op) => op.kind === "upsert")).toHaveLength(3);
    expect(mockOperations[1].data).toEqual([expect.objectContaining({ user_id: userAId })]);
    expect(mockOperations[3].data).toEqual([expect.objectContaining({ user_id: userBId })]);
  });
});

describe("public page content contracts and W14 decisions", () => {
  const pageKeys = Object.keys(PUBLIC_PAGE_CONTENT) as PublicPageKey[];
  const languages = Object.keys(PUBLIC_PAGE_LABELS) as PublicPageLanguage[];
  const minSections: Record<PublicPageKey, number> = { about: 3, privacy: 3, terms: 3, credits: 1 };
  const allText = (c: PublicPageContent) =>
    [
      c.tabLabel,
      c.eyebrow ?? "",
      c.title,
      c.description,
      c.lastUpdated ?? "",
      ...c.sections.flatMap((s) => [s.title, ...(s.body ?? []), ...(s.bullets ?? []), ...(s.links ?? []).flatMap((l) => [l.label, l.href])]),
    ].join("\n");

  it("keeps page inventory, bilingual parity, complete content, link classification, and shell labels", () => {
    expect([...pageKeys].sort()).toEqual(["about", "credits", "privacy", "terms"]);
    expect([...languages].sort()).toEqual(["ar", "en"]);

    for (const pageKey of pageKeys) {
      const en = PUBLIC_PAGE_CONTENT[pageKey].en;
      const ar = PUBLIC_PAGE_CONTENT[pageKey].ar;
      expect(ar.sections).toHaveLength(en.sections.length);
      expect(Boolean(ar.eyebrow)).toBe(Boolean(en.eyebrow));
      expect(Boolean(ar.lastUpdated)).toBe(Boolean(en.lastUpdated));
      for (let i = 0; i < en.sections.length; i += 1) {
        expect(ar.sections[i].body?.length ?? 0).toBe(en.sections[i].body?.length ?? 0);
        expect(ar.sections[i].bullets?.length ?? 0).toBe(en.sections[i].bullets?.length ?? 0);
        expect(ar.sections[i].links?.length ?? 0).toBe(en.sections[i].links?.length ?? 0);
        expect(ar.sections[i].id).toBe(en.sections[i].id);
        expect(ar.sections[i].links?.map((l) => l.href)).toEqual(en.sections[i].links?.map((l) => l.href));
      }
      for (const language of languages) {
        const content = PUBLIC_PAGE_CONTENT[pageKey][language];
        expect(content.tabLabel.trim()).toBeTruthy();
        expect(content.title.trim()).toBeTruthy();
        expect(content.description.trim()).toBeTruthy();
        expect(content.sections.length).toBeGreaterThanOrEqual(minSections[pageKey]);
        expect(new Set(content.sections.map((s) => s.id)).size).toBe(content.sections.length);
        expect("actions" in content).toBe(false);
        for (const section of content.sections) {
          expect(section.title.trim()).toBeTruthy();
          expect((section.body?.length ?? 0) + (section.bullets?.length ?? 0) + (section.links?.length ?? 0)).toBeGreaterThan(0);
          for (const link of section.links ?? []) {
            expect(link.label.trim()).toBeTruthy();
            expect(link.href).toMatch(/^(\/[a-z-]+|https:\/\/|mailto:)/);
            expect(link.external === true).toBe(link.href.startsWith("https://") || link.href.startsWith("mailto:"));
          }
        }
      }
    }

    for (const labels of Object.values(PUBLIC_PAGE_LABELS)) {
      expect(Object.keys(labels).sort()).toEqual([
        "back", "backToHafiz", "changeLanguage", "contents", "copied", "copyEmail",
        "copyFailed", "emailFailed", "external", "home", "language", "linkFailed",
      ]);
      for (const value of Object.values(labels)) expect(value.trim()).toBeTruthy();
    }
  });

  it("keeps privacy, terms, contact routes, W14 layout decisions, and NOTICE.md credits aligned", () => {
    const privEn = allText(PUBLIC_PAGE_CONTENT.privacy.en);
    const privAr = allText(PUBLIC_PAGE_CONTENT.privacy.ar);
    expect(privEn).toMatch(/Supabase/);
    expect(privEn).toMatch(/Quran Foundation/);
    expect(privEn).toMatch(/We do not sell your personal data/);
    expect(privAr).toMatch(/Supabase/);
    expect(privAr).toMatch(/Quran Foundation/);
    expect(privAr).toMatch(/لا نبيع بياناتك الشخصية/);
    expect(allText(PUBLIC_PAGE_CONTENT.terms.en)).toMatch(/third-party sources/);
    expect(allText(PUBLIC_PAGE_CONTENT.terms.ar)).toMatch(/مصادر خارجية/);
    for (const text of [allText(PUBLIC_PAGE_CONTENT.about.en), allText(PUBLIC_PAGE_CONTENT.about.ar)]) {
      expect(text).toMatch(/support@hafizquran\.app/);
      expect(text).toMatch(/privacy@hafizquran\.app/);
    }
    for (const language of languages) {
      expect(PUBLIC_PAGE_CONTENT.privacy[language].eyebrow).toBeUndefined();
      expect(PUBLIC_PAGE_CONTENT.terms[language].eyebrow).toBeUndefined();
      expect(PUBLIC_PAGE_CONTENT.about[language].sections.some((s) => s.id === "donor")).toBe(false);
    }
    expect(PUBLIC_PAGE_CONTENT.credits.en.tabLabel).toBe("Credits");
    expect(PUBLIC_PAGE_CONTENT.credits.ar.tabLabel).toBe("المصادر والاعتمادات");
    expect(PUBLIC_PAGE_CONTENT.credits.ar.title).toBe("المصادر والاعتمادات");
    expect(PUBLIC_PAGE_CONTENT.privacy.ar.lastUpdated).toBe("آخر تحديث: ١٦ مايو ٢٠٢٦");
    expect(PUBLIC_PAGE_CONTENT.terms.ar.lastUpdated).toBe("آخر تحديث: ١٦ مايو ٢٠٢٦");
    expect(PUBLIC_PAGE_CONTENT.privacy.en.sections.length).toBeGreaterThanOrEqual(TABLE_OF_CONTENTS_MIN_SECTIONS);
    expect(PUBLIC_PAGE_CONTENT.terms.en.sections.length).toBeGreaterThanOrEqual(TABLE_OF_CONTENTS_MIN_SECTIONS);

    const noticeLines = fs
      .readFileSync(path.join(process.cwd(), "NOTICE.md"), "utf8")
      .split("\n")
      .filter((line) => line.startsWith("- "))
      .map((line) => line.slice(2).replace(/`/g, ""));
    const creditsEn = allText(PUBLIC_PAGE_CONTENT.credits.en);
    const creditsAr = allText(PUBLIC_PAGE_CONTENT.credits.ar);
    expect(noticeLines.length).toBeGreaterThan(0);
    for (const line of noticeLines) expect(creditsEn).toContain(line);
    for (const license of ["MIT License", "CC BY 3.0", "CC BY 4.0"]) {
      expect(creditsEn).toContain(license);
      expect(creditsAr).toContain(license);
    }
  });
});
