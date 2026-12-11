import path from "node:path";
import { backfillAchievements } from "@/lib/achievements/queries";
import { matchingRecallId, recallTaskId } from "@/lib/fsrs/matching-recalls";
import {
  addMeaningCard,
  deleteStudyCard,
  MEANINGS_DECK_ID,
  readDeckReviewSettings,
  writeDeckReviewSettings,
} from "@/lib/fsrs/queries";
import { isExcludedSimilarCard } from "@/lib/fsrs/similar-card-exclusions";
import { similarCardId } from "@/lib/fsrs/similar-card-id";
import * as smartDecks from "@/lib/fsrs/smart-decks";
import {
  getSmartCardContent,
  getSmartDeckCandidateCardIds,
  getSmartDeckStats,
  getSmartDeckTodayRows,
  materializeSmartCardIds,
  readSmartDeckFilter,
  SMART_DECK_IDS,
} from "@/lib/fsrs/smart-decks";
import { DEFAULT_DECK_NEW_CARD_LIMIT } from "@/lib/fsrs/types";
import { computeUniqueFront } from "@/lib/fsrs/uniqueness";
import { localDateOf } from "@/lib/habit/dates";
import { readHabitSettings } from "@/lib/habit/settings";
import { applyPreset, DEFAULT_HIFZ_PLAN, writeHifzPlan } from "@/lib/hifz/plan";
import { bringSimilarCardsForward } from "@/lib/hifz/similar";
import { getDefaultDeckProgress, type DefaultDeckProgressItem } from "@/lib/profile/progress";
import {
  DECLARED_WHOLE_QURAN_KEY,
  readDailyDeckIds,
  settleAutomaticDecks,
  STUDY_DECK_SETTING_KEYS,
  writeDeckSwitch,
  writeMeaningsInDailyStudy,
} from "@/lib/study/daily-decks";
import {
  addStudyMore,
  buildDailyQueue,
  countAyahReviewsDue,
  DAILY_SESSION_DECK_ID,
  DAILY_STUDY_EXTRA_KEY,
  loadDailyReviewQueue,
} from "@/lib/study/daily-queue";
import { insertRow, makeStudyCardRow, putSetting, SYNTHETIC_OLD_ISO } from "@/tests/jest/fsrs";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

const BUNDLED_QURAN_DB = path.resolve(__dirname, "../../assets/data/quran.db");
const MUT = SMART_DECK_IDS.mutashabihat;
const TAILS = SMART_DECK_IDS.similarTails;

function copyBundled(store: OutboxDatabase, tables: readonly string[]) {
  store.sql.prepare("ATTACH DATABASE ? AS bundled").run(BUNDLED_QURAN_DB);
  for (const table of tables) {
    store.sql.exec(`DELETE FROM main.${table}; INSERT INTO main.${table} SELECT * FROM bundled.${table}`);
  }
}

describe("daily decks, single-statement reads, progress flags and vocab badge", () => {
  let store: OutboxDatabase;
  beforeEach(async () => { store = await openOutboxDatabase(); });
  afterEach(async () => { await store.close(); });

  const setting = (key: string, value: unknown) =>
    putSetting(store.sql, key, typeof value === "string" ? value : JSON.stringify(value), "2026-11-25T00:00:00.000Z");

  it("manages daily decks, full-hafiz detection, switches and automatic settling (SPEC 3.6 to 3.8)", async () => {
    expect(await readDailyDeckIds(store.db)).toEqual([MUT, TAILS, MEANINGS_DECK_ID]);

    await writeMeaningsInDailyStudy(store.db, false);
    expect(await readDailyDeckIds(store.db)).toEqual([MUT, TAILS]);
    expect(
      store.sql
        .prepare("SELECT data FROM sync_queue WHERE table_name = 'user_settings' AND row_id = ?")
        .all(STUDY_DECK_SETTING_KEYS.meanings),
    ).toHaveLength(1);

    await writeDeckSwitch(store.db, "qiraat", "on");
    expect(await readDailyDeckIds(store.db)).toContain(SMART_DECK_IDS.qiraat);
    expect(await readDailyDeckIds(store.db)).not.toContain(SMART_DECK_IDS.reasonsOfRevelation);

    setting(DECLARED_WHOLE_QURAN_KEY, "true");
    expect(await readDailyDeckIds(store.db)).toContain(SMART_DECK_IDS.reasonsOfRevelation);

    await writeDeckSwitch(store.db, "reasons", "off");
    expect(await readDailyDeckIds(store.db)).not.toContain(SMART_DECK_IDS.reasonsOfRevelation);
  });

  it("counts every memorized page as a full hafiz", async () => {
    const stmt = store.sql.prepare(
      `INSERT INTO study_cards (id, deck_id, due, stability, difficulty, elapsed_days, scheduled_days, learning_steps,
        reps, lapses, state, created_at, updated_at) VALUES (?, 'hifz-pages', '2026-12-01T00:00:00.000Z', 1, 1, 0, 0, 0, 1, 0, 2,
        '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')`,
    );
    for (let page = 1; page <= 603; page += 1) stmt.run(`page:madani15:${page}`);
    expect(await readDailyDeckIds(store.db)).not.toContain(SMART_DECK_IDS.qiraat);
    stmt.run("page:madani15:604");
    expect(await readDailyDeckIds(store.db)).toContain(SMART_DECK_IDS.qiraat);
  });

  it("raises a zero new-card limit on switch-on, preserves user limits, and settles automatic decks for a full hafiz", async () => {
    await writeDeckReviewSettings(store.db, SMART_DECK_IDS.qiraat, { newCardsLimit: 0, dailyReviewLimit: 20 });
    await writeDeckSwitch(store.db, "qiraat", "on");
    expect((await readDeckReviewSettings(store.db, SMART_DECK_IDS.qiraat)).newCardsLimit).toBe(DEFAULT_DECK_NEW_CARD_LIMIT);

    await writeDeckReviewSettings(store.db, SMART_DECK_IDS.qiraat, { newCardsLimit: 5, dailyReviewLimit: 20 });
    await writeDeckSwitch(store.db, "qiraat", "on");
    expect((await readDeckReviewSettings(store.db, SMART_DECK_IDS.qiraat)).newCardsLimit).toBe(5);

    await writeDeckReviewSettings(store.db, SMART_DECK_IDS.reasonsOfRevelation, { newCardsLimit: 0, dailyReviewLimit: 20 });
    await writeDeckSwitch(store.db, "reasons", "off");
    expect((await readDeckReviewSettings(store.db, SMART_DECK_IDS.reasonsOfRevelation)).newCardsLimit).toBe(0);

    // Clear explicit switches to verify automatic settling
    store.sql.prepare("DELETE FROM user_settings WHERE key IN (?, ?)").run(STUDY_DECK_SETTING_KEYS.qiraat, STUDY_DECK_SETTING_KEYS.reasons);
    await settleAutomaticDecks(store.db);
    expect(store.sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(STUDY_DECK_SETTING_KEYS.qiraat)).toBeUndefined();

    setting(DECLARED_WHOLE_QURAN_KEY, "true");
    await writeDeckSwitch(store.db, "qiraat", "off");
    await settleAutomaticDecks(store.db);
    expect(store.sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(STUDY_DECK_SETTING_KEYS.qiraat)).toEqual({ value: "off" });
    expect(store.sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(STUDY_DECK_SETTING_KEYS.reasons)).toEqual({ value: "on" });
    expect((await readDeckReviewSettings(store.db, SMART_DECK_IDS.reasonsOfRevelation)).newCardsLimit).toBe(DEFAULT_DECK_NEW_CARD_LIMIT);
  });

  it("sets retentionCounts and default deck progress daily flags from the saved plan (SPEC 3.3, 3.4)", async () => {
    const dailyFlags = (items: DefaultDeckProgressItem[]) => Object.fromEntries(items.map((item) => [item.key, item.daily]));
    expect((await readHabitSettings(store.db)).retentionCounts).toBe(false);
    expect(dailyFlags(await getDefaultDeckProgress(store.db))).toEqual({
      retention: false, mutashabihat: true, similarTails: true, qiraat: false, reasonsOfRevelation: false, vocabulary: true,
    });

    await writeHifzPlan(store.db, applyPreset(DEFAULT_HIFZ_PLAN, "part_time_adult"));
    expect((await readHabitSettings(store.db)).retentionCounts).toBe(false);

    await writeMeaningsInDailyStudy(store.db, false);
    await writeHifzPlan(store.db, applyPreset(DEFAULT_HIFZ_PLAN, "short_surahs"));
    expect((await readHabitSettings(store.db)).retentionCounts).toBe(true);
    expect(dailyFlags(await getDefaultDeckProgress(store.db))).toMatchObject({ retention: true, vocabulary: false });

    setting("hifz_plan", "{not json");
    expect((await readHabitSettings(store.db)).retentionCounts).toBe(false);
  });

  it("reads deck settings, filters and large smart-deck stats in single statements", async () => {
    setting("daily_review_limit", "37");
    setting("flashcard_test_modes", ["translation"]);
    store.statements.length = 0;
    const shared = await readDeckReviewSettings(store.db, "synthetic-deck");
    expect(store.statements).toHaveLength(1);
    expect(shared).toMatchObject({ dailyReviewLimit: 37, testModes: ["translation"] });

    setting("review_settings_synthetic-deck", { dailyReviewLimit: 12 });
    store.statements.length = 0;
    const own = await readDeckReviewSettings(store.db, "synthetic-deck");
    expect(store.statements).toHaveLength(1);
    expect(own).toMatchObject({ dailyReviewLimit: 12, testModes: ["translation"] });

    setting("review_settings_synthetic-deck", "{not json");
    expect((await readDeckReviewSettings(store.db, "synthetic-deck")).dailyReviewLimit).toBe(37);
    expect((await readDeckReviewSettings(store.db, null)).dailyReviewLimit).toBe(37);

    const readFilter = async () => {
      store.statements.length = 0;
      const filter = await readSmartDeckFilter(store.db, SMART_DECK_IDS.qiraat);
      expect(store.statements).toHaveLength(1);
      return filter;
    };
    expect(await readFilter()).toEqual({ type: "all" });
    setting(`smart_deck_filter_${SMART_DECK_IDS.retention}`, { type: "juz", juzNumbers: [30] });
    expect(await readFilter()).toEqual({ type: "juz", juzNumbers: [30] });
    setting("smart_deck_filter_all_decks", { type: "juz", juzNumbers: [29] });
    expect(await readFilter()).toEqual({ type: "juz", juzNumbers: [29] });
    setting(`smart_deck_filter_${SMART_DECK_IDS.qiraat}`, { type: "juz", juzNumbers: [1] });
    expect(await readFilter()).toEqual({ type: "juz", juzNumbers: [1] });
    setting(`smart_deck_filter_${SMART_DECK_IDS.qiraat}`, "{not json");
    expect(await readFilter()).toEqual({ type: "juz", juzNumbers: [29] });

    const ayah = store.sql.prepare("INSERT INTO quran_text (surah, ayah, text_uthmani, text_clean) VALUES (2, ?, 'synthetic', 'synthetic')");
    for (let n = 1; n <= 900; n++) ayah.run(n);
    insertRow(store.sql, "study_cards", makeStudyCardRow("2:1", { deck_id: SMART_DECK_IDS.retention, due: SYNTHETIC_OLD_ISO }));
    insertRow(store.sql, "study_cards", makeStudyCardRow("2:3", { deck_id: SMART_DECK_IDS.retention, due: SYNTHETIC_OLD_ISO, deleted_at: SYNTHETIC_OLD_ISO }));
    store.statements.length = 0;
    expect(await getSmartDeckStats(store.db, SMART_DECK_IDS.retention, { type: "all" })).toEqual({ total: 900, due: 900, newCount: 899 });
    expect(store.statements.filter((s) => s.startsWith("SELECT id FROM study_cards"))).toEqual([
      "SELECT id FROM study_cards WHERE deleted_at IS NULL",
    ]);
  });

  it("unlocks first_vocab_saved only from user-saved words, never generated cards or restore leftovers (SPEC 3.6)", async () => {
    const unlocked = () =>
      store.sql.prepare("SELECT COUNT(*) AS n FROM achievement_unlocks WHERE achievement_id = 'first_vocab_saved'").get();
    const flush = () => new Promise((resolve) => setTimeout(resolve, 20));
    const now = new Date().toISOString();
    insertRow(store.sql, "study_cards", makeStudyCardRow("word:2:255:10", { deck_id: MEANINGS_DECK_ID, due: now, state: 0, reps: 0 }));
    await backfillAchievements(store.db);
    expect(unlocked()).toEqual({ n: 0 });

    store.sql.exec("DELETE FROM study_cards");
    await addMeaningCard(store.db, 2, 255, 10);
    await flush();
    expect(unlocked()).toEqual({ n: 1 });
    await backfillAchievements(store.db);
    expect(unlocked()).toEqual({ n: 1 });

    // Restore clears unlocks while leaving progress behind
    store.sql.exec("DELETE FROM achievement_unlocks; DELETE FROM sync_queue;");
    await backfillAchievements(store.db);
    expect(unlocked()).toEqual({ n: 0 });
    expect(store.sql.prepare("SELECT COUNT(*) AS n FROM sync_queue WHERE table_name = 'achievement_unlocks'").get()).toEqual({ n: 0 });
    expect(
      store.sql.prepare("SELECT current_value FROM achievement_progress WHERE achievement_id = 'first_vocab_saved'").get(),
    ).toEqual({ current_value: 0 });
  });
});

describe("daily queue and matching recall over bundled Quran data (SPEC 3.2)", () => {
  let store: OutboxDatabase;
  const now = new Date();
  const today = localDateOf(now);
  const iso = (msAgo: number) => new Date(now.getTime() - msAgo).toISOString();
  const ids = (items: readonly { card: { id: string } }[]) => items.map((item) => item.card.id);

  beforeAll(async () => {
    store = await openOutboxDatabase();
    copyBundled(store, ["quran_text", "surahs", "mutashabihat_groups", "mutashabihat_refs"]);
  });
  beforeEach(() => {
    store.sql.exec("DELETE FROM study_cards; DELETE FROM study_log; DELETE FROM review_sessions; DELETE FROM user_settings; DELETE FROM habit_days; DELETE FROM sync_queue;");
    store.statements.length = 0;
  });
  afterAll(async () => { await store.close(); });

  const declarePortion = () =>
    putSetting(store.sql, "habit_declared_memorized_portion", JSON.stringify({ surahs: [1, 6, 18, 34, 35], juz: [] }), now.toISOString());

  function insertCard(id: string, deckId: string, state: number, due: string, extra: Record<string, string | number | null> = {}) {
    insertRow(
      store.sql,
      "study_cards",
      makeStudyCardRow(id, {
        deck_id: deckId, due, state, stability: 2, difficulty: 5,
        last_review: iso(86_400_000), created_at: iso(86_400_000 * 5), updated_at: iso(86_400_000 * 5), ...extra,
      }),
    );
  }

  function logReview(cardId: string, sessionDeck: string | null, makeupFor: string | null = null) {
    const sessionId = `s-${sessionDeck ?? "none"}`;
    store.sql
      .prepare(
        `INSERT OR IGNORE INTO review_sessions (id, kind, deck_id, started_at, local_date, tz, created_at, updated_at)
         VALUES (?, 'cards', ?, ?, ?, 'UTC', ?, ?)`,
      )
      .run(sessionId, sessionDeck, iso(60_000), today, iso(60_000), iso(60_000));
    store.sql
      .prepare(
        `INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at,
          local_date, session_id, makeup_for) VALUES (?, 3, 2, ?, 2, 5, 1, 1, ?, ?, ?, ?)`,
      )
      .run(cardId, iso(0), iso(30_000), today, sessionId, makeupFor);
  }

  it("builds a read-only interleaved daily queue, scales with minimum wird, and expands with Study more", async () => {
    declarePortion();
    const queue = await buildDailyQueue(store.db, now);
    expect(queue).toMatchObject({ streakCards: 10, baseBudget: 20, budget: 20, studiedToday: 0, heldBack: 20, leftAtBase: 20, planCards: [] });
    expect(queue.cards).toHaveLength(20);
    expect(queue.cards.slice(0, 4).map((i) => i.card.deck_id)).toEqual([MUT, TAILS, MUT, TAILS]);
    expect(queue.perDeck).toEqual({ [MUT]: 10, [TAILS]: 10 });
    expect(store.sql.prepare("SELECT COUNT(*) AS n FROM study_cards").get()).toEqual({ n: 0 });
    expect(store.sql.prepare("SELECT COUNT(*) AS n FROM sync_queue").get()).toEqual({ n: 0 });

    await addStudyMore(store.db, now);
    const expanded = await buildDailyQueue(store.db, now);
    expect(expanded).toMatchObject({ budget: 40, baseBudget: 20, leftAtBase: 20 });
    expect(expanded.cards).toHaveLength(40);

    store.sql.prepare("DELETE FROM user_settings WHERE key = ?").run(DAILY_STUDY_EXTRA_KEY);
    putSetting(store.sql, "hifz_minimum_wird", JSON.stringify({ pages: 0.5, minutes: 5 }), iso(0));
    expect(await buildDailyQueue(store.db, now)).toMatchObject({ streakCards: 5, budget: 10 });
  });

  it("orders learning > overdue review > virtual new, spends budget only on daily sessions, and keeps returning learning cards", async () => {
    declarePortion();
    insertCard("mutashabihat:nq-sim-8b30dec1a07d6e:0", MUT, 2, iso(86_400_000 * 2));
    insertCard("mutashabihat:nq-sim-8b30dec1a07d6e:1", MUT, 2, iso(86_400_000 * 9));
    insertCard("mutashabihat:nq-sim-8b30dec1a07d6e:2", MUT, 1, iso(60_000));
    const ordered = await buildDailyQueue(store.db, now);
    expect(ids(ordered.cards).slice(0, 3)).toEqual([
      "mutashabihat:nq-sim-8b30dec1a07d6e:2",
      "mutashabihat:nq-sim-8b30dec1a07d6e:1",
      "mutashabihat:nq-sim-8b30dec1a07d6e:0",
    ]);
    expect(ordered.cards[3].virtual).toBe(true);

    store.sql.exec("DELETE FROM study_cards");
    for (let i = 0; i < 3; i++) insertCard(`mutashabihat:nq-sim-8b30dec1a07d6e:${i}`, MUT, 2, iso(-86_400_000));
    logReview("mutashabihat:nq-sim-8b30dec1a07d6e:0", DAILY_SESSION_DECK_ID);
    logReview("mutashabihat:nq-sim-8b30dec1a07d6e:1", MUT);
    logReview("mutashabihat:nq-sim-8b30dec1a07d6e:2", DAILY_SESSION_DECK_ID, "2026-01-01");
    const spent = await buildDailyQueue(store.db, now);
    expect(spent.studiedToday).toBe(1);
    expect(spent.cards).toHaveLength(19);

    store.sql.exec("DELETE FROM study_cards; DELETE FROM study_log; DELETE FROM review_sessions;");
    for (let n = 0; n < 20; n++) {
      const id = `mutashabihat:nq-sim-8b30dec1a07d6e:${n}`;
      insertCard(id, MUT, n === 0 ? 3 : 2, n === 0 ? iso(1_000) : iso(-86_400_000));
      logReview(id, DAILY_SESSION_DECK_ID);
    }
    const returning = await buildDailyQueue(store.db, now);
    expect(returning.studiedToday).toBe(20);
    expect(ids(returning.cards)).toEqual(["mutashabihat:nq-sim-8b30dec1a07d6e:0"]);
    expect(returning.leftAtBase).toBe(1);
    expect(returning.heldBack).toBeGreaterThan(0);
  });

  it("handles Retention in page vs ayah plans, materialization on load, and learning cards past the daily limit", async () => {
    declarePortion();
    const items = await loadDailyReviewQueue(store.db, now);
    expect(items).toHaveLength(20);
    const rows = store.sql.prepare("SELECT id FROM study_cards ORDER BY id").all() as { id: string }[];
    expect(rows.map((r) => r.id).sort()).toEqual(ids(items).sort());
    expect(store.sql.prepare("SELECT COUNT(*) AS n FROM sync_queue WHERE table_name = 'study_cards'").get()).toEqual({ n: 20 });
    const again = await buildDailyQueue(store.db, now);
    expect(again.cards.every((i) => !i.virtual)).toBe(true);
    expect(ids(again.cards).sort()).toEqual(ids(items).sort());

    store.sql.exec("DELETE FROM study_cards; DELETE FROM sync_queue;");
    for (let ayah = 1; ayah <= 25; ayah++) insertCard(`2:${ayah}`, SMART_DECK_IDS.retention, 2, iso(86_400_000));
    await writeDeckReviewSettings(store.db, SMART_DECK_IDS.retention, { newCardsLimit: 0, dailyReviewLimit: 30 });
    await writeHifzPlan(store.db, applyPreset(DEFAULT_HIFZ_PLAN, "part_time_adult"));
    let queue = await buildDailyQueue(store.db, now);
    expect(queue.planCards).toEqual([]);
    expect(ids(queue.cards).some((id) => /^\d+:\d+$/.test(id))).toBe(false);

    await writeHifzPlan(store.db, applyPreset(DEFAULT_HIFZ_PLAN, "short_surahs"));
    queue = await buildDailyQueue(store.db, now);
    expect(queue.planCards).toHaveLength(25);
    expect(queue.cards).toHaveLength(20);

    store.sql.exec("DELETE FROM study_cards");
    await writeDeckReviewSettings(store.db, SMART_DECK_IDS.retention, { newCardsLimit: 0, dailyReviewLimit: 20 });
    insertCard("2:255", SMART_DECK_IDS.retention, 2, iso(86_400_000));
    const loaded = await loadDailyReviewQueue(store.db, now);
    expect(loaded[0].card.id).toBe("2:255");
    expect(loaded.slice(1).every((item) => item.card.deck_id !== SMART_DECK_IDS.retention)).toBe(true);

    store.sql.exec("DELETE FROM study_cards; DELETE FROM study_log; DELETE FROM review_sessions;");
    await writeDeckReviewSettings(store.db, SMART_DECK_IDS.retention, { newCardsLimit: 0, dailyReviewLimit: 10 });
    for (let ayah = 10; ayah < 20; ayah++) {
      insertCard(`2:${ayah}`, SMART_DECK_IDS.retention, 2, iso(-86_400_000));
      logReview(`2:${ayah}`, SMART_DECK_IDS.retention);
    }
    insertCard("2:3", SMART_DECK_IDS.retention, 3, iso(60_000));
    insertCard("2:4", SMART_DECK_IDS.retention, 2, iso(86_400_000));
    expect(await countAyahReviewsDue(store.db)).toBe(1);
    expect(ids((await buildDailyQueue(store.db, now)).planCards)).toEqual(["2:3"]);
  });

  it("maps matching recalls across the shipped corpus, unlocks via either group, and preserves FSRS rows", async () => {
    const wider = "mutashabihat:nq-sim-0f0d0181f3e483:0";
    const narrower = "mutashabihat:nq-sim-f3bf9fc5f39d2a:0";
    const key = (ref: { surah: number; ayah: number }) => `${ref.surah}:${ref.ayah}`;
    const refs = store.sql
      .prepare(`SELECT r.group_id, r.sort_order FROM mutashabihat_refs r JOIN mutashabihat_groups g ON g.id = r.group_id WHERE g.kind = 'similar'`)
      .all() as { group_id: string; sort_order: number }[];
    const stmtCache = new Map<string, ReturnType<typeof store.sql.prepare>>();
    const cached = (source: string) => {
      let s = stmtCache.get(source);
      if (!s) {
        s = store.sql.prepare(source);
        stmtCache.set(source, s);
      }
      return s;
    };
    const fastReadDb = {
      getAllAsync: async <T>(source: string, params: unknown[] = []) => cached(source).all(...(params as never[])) as T[],
      getFirstAsync: async <T>(source: string, params: unknown[] = []) => (cached(source).get(...(params as never[])) as T | undefined) ?? null,
    } as unknown as typeof store.db;
    const byRecall = new Map<string, string>();
    const byId = new Map<string, string>();
    const ayahs = new Set<string>();
    const mismatches: string[] = [];
    for (const ref of refs) {
      const id = similarCardId("similar", ref.group_id, ref.sort_order);
      if (isExcludedSimilarCard(id)) continue;
      const c = (await getSmartCardContent(fastReadDb, id))!;
      const ayah = key(c.targetRef);
      const recall = JSON.stringify([ayah, c.needsExplicitRefLabel, c.promptContextUthmani, c.promptUthmani, c.answerKind, c.nextAyah?.textUthmani, c.hiddenAnswerUthmani]);
      const task = recallTaskId(id);
      if (byRecall.has(recall) && byRecall.get(recall) !== task) mismatches.push(`recall ${id}: ${byRecall.get(recall)} !== ${task}`);
      if (byId.has(task) && byId.get(task) !== recall) mismatches.push(`task ${id}`);
      byRecall.set(recall, task);
      byId.set(task, recall);
      ayahs.add(ayah);
    }
    expect(mismatches).toEqual([]);
    expect(byRecall.size).toBe(1709);
    expect(byId.size).toBe(1709);
    expect(ayahs.size).toBe(1578);

    const reviewed = (id: string, deckId: string, at: string) =>
      insertCard(id, deckId, 2, at, { stability: 4, difficulty: 2, elapsed_days: 0, reps: 4, last_review: at, created_at: at, updated_at: at });
    const target = { type: "surah" as const, surahs: [6], ranges: [{ surah: 6, ayahStart: 8, ayahEnd: 8 }] };
    const candidates = () => getSmartDeckCandidateCardIds(store.db, MUT, target);
    const stamp = "2026-01-04T08:00:00.000Z";
    reviewed("6:8", SMART_DECK_IDS.retention, stamp);
    expect(await candidates()).toEqual([]);
    reviewed("11:12", SMART_DECK_IDS.retention, stamp);
    expect(await candidates()).toEqual([wider]);
    reviewed("6:37", SMART_DECK_IDS.retention, stamp);
    expect(await candidates()).toEqual([wider]);
    expect(matchingRecallId(wider)).toBe(narrower);
    const comparisons = (await getSmartCardContent(store.db, wider))!.refs.map(key);
    expect(new Set(comparisons).size).toBe(comparisons.length);
    expect(comparisons).toEqual(expect.arrayContaining(["6:8", "11:12", "6:37", "25:7"]));

    reviewed(narrower, MUT, stamp);
    expect(await candidates()).toEqual([narrower]);
    await expect(materializeSmartCardIds(store.db, MUT, [wider])).resolves.toBe(0);
    expect((await getSmartDeckTodayRows(store.db, MUT, 20)).dueRows).toContainEqual(
      expect.objectContaining({ id: narrower, reps: 4, stability: 4 }),
    );
    reviewed(wider, MUT, "2025-01-04T08:00:00.000Z");
    expect(await candidates()).toEqual([narrower]);
    store.sql.prepare("UPDATE study_cards SET due = '2030-01-01T00:00:00.000Z' WHERE deck_id = ?").run(MUT);
    await store.db.withTransactionAsync((tx) => bringSimilarCardsForward(tx, { surah: 6, ayah: 37, now: new Date(stamp) }).then(() => {}));
    const saved = store.sql.prepare("SELECT due, reps FROM study_cards WHERE id = ?");
    expect(saved.get(narrower)).toMatchObject({ reps: 4, due: "2026-01-05T08:00:00.000Z" });
    expect(saved.get(wider)).toMatchObject({ reps: 4, due: "2030-01-01T00:00:00.000Z" });

    store.sql.prepare("UPDATE study_cards SET deleted_at = ?, updated_at = ? WHERE id = ?").run("2028-01-02T00:00:00.000Z", "2028-01-02T00:00:00.000Z", narrower);
    expect(await candidates()).toEqual([wider]);
    await expect(materializeSmartCardIds(store.db, MUT, [narrower])).resolves.toBe(0);
    expect(saved.get(wider)).toMatchObject({ reps: 4 });
    store.sql.prepare("UPDATE study_cards SET deleted_at = NULL WHERE id = ?").run(narrower);
    await deleteStudyCard(store.db, MUT, narrower);
    expect(store.sql.prepare("SELECT COUNT(*) AS n FROM study_cards WHERE deck_id = ? AND deleted_at IS NULL").get(MUT)).toEqual({ n: 0 });
  });

  it.each([true, false])("rechecks a matching card received while opening daily study (due: %s)", async (due) => {
    const wider = "mutashabihat:nq-sim-0f0d0181f3e483:0";
    const narrower = "mutashabihat:nq-sim-f3bf9fc5f39d2a:0";
    const at = "2026-01-03T08:00:00.000Z";
    const reviewed = (id: string, deckId: string) =>
      insertCard(id, deckId, 2, at, { stability: 4, difficulty: 2, elapsed_days: 0, reps: 4, last_review: at, created_at: at, updated_at: at });
    reviewed("6:8", SMART_DECK_IDS.retention);
    reviewed("11:12", SMART_DECK_IDS.retention);
    const materialize = smartDecks.materializeSmartCardIds;
    let supplied = false;
    const spy = jest.spyOn(smartDecks, "materializeSmartCardIds").mockImplementation(async (db, deckId, cardIds) => {
      if (deckId === MUT && cardIds.includes(wider) && !supplied) {
        supplied = true;
        reviewed(narrower, MUT);
        if (!due) store.sql.prepare("UPDATE study_cards SET due = ? WHERE id = ?").run("2099-01-01T00:00:00.000Z", narrower);
      }
      return materialize(db, deckId, cardIds);
    });
    try {
      const queue = await loadDailyReviewQueue(store.db);
      expect(supplied).toBe(true);
      expect(queue.filter((item) => recallTaskId(item.card.id) === wider).map((item) => item.card.id)).toEqual(due ? [narrower] : []);
      expect(store.sql.prepare("SELECT id FROM study_cards WHERE id = ?").get(wider)).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  it("computes unique fronts with ordered context rows, glyphs and pages", async () => {
    const ayahRow = (surah: number, ayah: number) =>
      store.sql
        .prepare("SELECT text_uthmani, text_qcf2, v2_page FROM quran_text WHERE surah = ? AND ayah = ?")
        .get(surah, ayah) as { text_uthmani: string; text_qcf2: string; v2_page: number };
    expect(await computeUniqueFront(store.db, 2, 255)).toMatchObject({ contextCount: 0, context: [], needsExplicitLabel: false });

    const front = await computeUniqueFront(store.db, 55, 13);
    const prev = ayahRow(55, 12);
    expect(front.contextCount).toBe(1);
    expect(front.context).toEqual([{ surah: 55, ayah: 12, textUthmani: prev.text_uthmani, textQcf2: prev.text_qcf2, v2Page: prev.v2_page }]);
    expect(front.text.startsWith(prev.text_uthmani)).toBe(true);

    for (const ayah of [16, 18, 21, 23, 25, 28, 30]) {
      const rep = await computeUniqueFront(store.db, 55, ayah);
      expect(rep.context).toHaveLength(rep.contextCount);
      rep.context.forEach((row, index) => {
        expect(row.ayah).toBe(ayah - rep.contextCount + index);
        expect(row.textQcf2).toBe(ayahRow(55, row.ayah).text_qcf2);
      });
    }
  });
});
