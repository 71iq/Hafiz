import { enqueueSync } from "@/lib/database/sync-queue";
import {
  getDeckTodayStats,
  getRemainingReviewLimit,
  loadReviewQueue,
  readDeckReviewSettings,
  REVIEW_DECK_IDS,
  writeDeckReviewSettings,
} from "@/lib/fsrs/queries";
import { State } from "@/lib/fsrs/scheduler";
import {
  getDueCardsForReview,
  getSmartDeckCandidateCardIds,
  materializeSmartDeckCards,
  SMART_DECK_IDS,
} from "@/lib/fsrs/smart-decks";
import type { StudyCardRow } from "@/lib/fsrs/types";
import { insertRow, makeStudyCardRow, putSetting } from "@/tests/jest/fsrs";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

jest.mock("@/lib/database/sync-queue", () => ({ enqueueSync: jest.fn(async () => undefined) }));

const QIRAAT = SMART_DECK_IDS.qiraat;
let store: OutboxDatabase;

async function openAt(now: Date) {
  store = await openOutboxDatabase();
  jest.mocked(enqueueSync).mockClear();
  jest.useFakeTimers();
  jest.setSystemTime(now);
}

async function closeStore() {
  jest.useRealTimers();
  await store.close();
  jest.restoreAllMocks();
}

function insertCard(id: string, deckId: string, overrides: Record<string, string | number | null> = {}) {
  insertRow(store.sql, "study_cards", makeStudyCardRow(id, { deck_id: deckId, ...overrides }));
}

function insertLog(cardId: string, reviewedAt: string, state = 2) {
  store.sql
    .prepare(
      `INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at)
       VALUES (?, 3, ?, ?, 5, 4, 1, 1, ?)`,
    )
    .run(cardId, state, reviewedAt, reviewedAt);
}

function qiraatCandidate(ayah: number, text: string | null = "Synthetic reading", surah = 1) {
  store.sql.prepare("INSERT INTO qiraat_encyclopedia (surah, ayah, text) VALUES (?, ?, ?)").run(surah, ayah, text);
}

const ids = (rows: StudyCardRow[]) => rows.map((row) => row.id);

describe("daily review limit and shared review queue", () => {
  const NOW = new Date(2026, 10, 2, 12, 0, 0);
  const minutesFromNow = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString();

  beforeEach(() => openAt(NOW));
  afterEach(closeStore);

  const insertDue = (id: string, deckId: string, overrides: Record<string, string | number | null> = {}) =>
    insertCard(id, deckId, {
      due: minutesFromNow(-24 * 60),
      last_review: minutesFromNow(-2 * 24 * 60),
      created_at: minutesFromNow(-30 * 24 * 60),
      updated_at: minutesFromNow(-2 * 24 * 60),
      ...overrides,
    });

  it("counts duplicate Mutashabihat IDs and multi-step learning cards once per day, ignoring other days/decks", async () => {
    const deck = "default-mutashabihat";
    for (const id of ["mutashabihat:nq-sim-7547a708ee54b4:0", "mutashabihat:nq-sim-dc4a25143dc797:0"]) {
      insertDue(id, deck);
      insertLog(id, NOW.toISOString());
    }
    await expect(getRemainingReviewLimit(store.db, deck, 20)).resolves.toBe(19);
    await expect(getRemainingReviewLimit(store.db, undefined, 20)).resolves.toBe(19);

    insertDue("a", "retention");
    insertDue("b", "retention");
    for (const mins of [30, 29, 19]) insertLog("a", minutesFromNow(-mins));
    insertLog("b", minutesFromNow(-10));
    await expect(getRemainingReviewLimit(store.db, "retention", 20)).resolves.toBe(18);
    await expect(getRemainingReviewLimit(store.db, undefined, 20)).resolves.toBe(17);

    insertDue("old", "other");
    insertLog("old", minutesFromNow(-60 * 24));
    insertDue("other-deck", "mutashabihat");
    insertLog("other-deck", minutesFromNow(-5));
    await expect(getRemainingReviewLimit(store.db, "other", 20)).resolves.toBe(20);
  });

  it("treats a card due within learn-ahead as due on Home and in session, and one hours out as not due", async () => {
    for (const ayah of [1, 2, 3]) qiraatCandidate(ayah);
    insertDue("qiraat:1:1", QIRAAT);
    insertDue("qiraat:1:2", QIRAAT, { state: State.Learning, due: minutesFromNow(10) });
    insertDue("qiraat:1:3", QIRAAT, { state: State.Learning, due: minutesFromNow(6 * 60) });
    const settings = await readDeckReviewSettings(store.db, QIRAAT);
    const home = await getDeckTodayStats(store.db, QIRAAT, settings);
    const session = await getDueCardsForReview(store.db, QIRAAT, { limit: settings.dailyReviewLimit });
    expect(ids(session).sort()).toEqual(["qiraat:1:1", "qiraat:1:2"]);
    expect(home.dueCount + home.newCount).toBe(session.length);
  });

  it("pairs every Review all card with its own deck settings and matches deck-row totals including virtual smart cards", async () => {
    for (const ayah of [1, 2, 3]) qiraatCandidate(ayah);
    insertDue("qiraat:1:1", QIRAAT);
    insertDue("word:2:255:3", "meanings");
    await writeDeckReviewSettings(store.db, QIRAAT, { learningSteps: ["7m"], requestRetention: 0.85 });
    await writeDeckReviewSettings(store.db, "meanings", { learningSteps: ["2h"], requestRetention: 0.9 });

    let offered = 0;
    for (const deckId of REVIEW_DECK_IDS) {
      const stats = await getDeckTodayStats(store.db, deckId, await readDeckReviewSettings(store.db, deckId));
      offered += stats.dueCount + stats.newCount;
    }
    const queue = await loadReviewQueue(store.db);
    const byId = Object.fromEntries(queue.map((item) => [item.card.id, item.settings]));
    expect(Object.keys(byId).sort()).toEqual(["qiraat:1:1", "qiraat:1:2", "qiraat:1:3", "word:2:255:3"]);
    expect(queue).toHaveLength(offered);
    expect(byId["qiraat:1:1"]).toMatchObject({ learningSteps: ["7m"], requestRetention: 0.85 });
    expect(byId["word:2:255:3"]).toMatchObject({ learningSteps: ["2h"], requestRetention: 0.9 });
  });

  it("splits today's queue into new/learning/review, tracks heldBack, and enforces daily review and new-card limits", async () => {
    for (let ayah = 1; ayah <= 20; ayah++) qiraatCandidate(ayah);
    insertDue("qiraat:1:1", QIRAAT, { state: State.Learning, due: minutesFromNow(-48 * 60) });
    insertDue("qiraat:1:2", QIRAAT, { state: State.Learning, due: minutesFromNow(-48 * 60) });
    insertDue("qiraat:1:3", QIRAAT, { state: State.Relearning, due: minutesFromNow(-48 * 60) });
    for (let ayah = 4; ayah <= 15; ayah++) insertDue(`qiraat:1:${ayah}`, QIRAAT);
    for (let word = 1; word <= 12; word++) insertDue(`word:2:255:${word}`, "meanings");
    await writeDeckReviewSettings(store.db, QIRAAT, {
      dailyReviewLimit: 10, newCardsLimit: 5, newReviewOrder: "reviewsFirst", reviewSortOrder: "due",
    });
    await writeDeckReviewSettings(store.db, "meanings", { dailyReviewLimit: 10 });
    const stats = async (deckId: string) => getDeckTodayStats(store.db, deckId, await readDeckReviewSettings(store.db, deckId));

    const qiraat = await stats(QIRAAT);
    const qiraatQueue = (await loadReviewQueue(store.db, QIRAAT)).map((item) => item.card.state);
    expect(qiraat).toMatchObject({ newCount: 0, learningCount: 3, reviewCount: 7, dueCount: 10, heldBack: 5, total: 20 });
    expect(qiraatQueue.filter((s) => s === State.Learning || s === State.Relearning)).toHaveLength(3);
    expect(qiraatQueue.filter((s) => s === State.Review)).toHaveLength(7);
    expect(qiraatQueue).toHaveLength(qiraat.newCount + qiraat.dueCount);

    expect(await stats("meanings")).toMatchObject({ newCount: 0, learningCount: 0, reviewCount: 10, heldBack: 2 });
    let offered = 0;
    for (const deckId of REVIEW_DECK_IDS) {
      const row = await stats(deckId);
      offered += row.newCount + row.learningCount + row.reviewCount;
    }
    expect(await loadReviewQueue(store.db)).toHaveLength(offered);

    for (let word = 1; word <= 10; word++) insertLog(`word:2:255:${word}`, minutesFromNow(-5), 2);
    expect(await stats("meanings")).toMatchObject({ newCount: 0, reviewCount: 0, dueCount: 0, heldBack: 12 });
    expect(await loadReviewQueue(store.db, "meanings")).toHaveLength(0);
  });

  it("counts new cards introduced earlier today against the deck's daily new-card limit", async () => {
    for (const ayah of [1, 2, 3, 4, 5]) qiraatCandidate(ayah);
    await writeDeckReviewSettings(store.db, QIRAAT, { newCardsLimit: 3 });
    for (const id of ["qiraat:1:1", "qiraat:1:2"]) {
      insertDue(id, QIRAAT, { state: State.Learning, reps: 1, due: minutesFromNow(24 * 60) });
      insertLog(id, minutesFromNow(-30), 0);
    }
    const settings = await readDeckReviewSettings(store.db, QIRAAT);
    expect((await getDeckTodayStats(store.db, QIRAAT, settings)).newCount).toBe(1);
    expect((await loadReviewQueue(store.db, QIRAAT)).filter((item) => item.card.state === State.New)).toHaveLength(1);
  });
});

describe("smart-deck and review queue SQLite contracts", () => {
  const NOW = "2026-11-02T12:00:00.000Z";
  const OLD = "2026-10-01T12:00:00.000Z";
  const FUTURE = "2026-11-03T12:00:00.000Z";

  beforeEach(() => openAt(new Date(NOW)));
  afterEach(closeStore);

  const customCard = (id: string, overrides: Record<string, string | number | null> = {}) =>
    makeStudyCardRow(id, {
      deck_id: "custom", due: OLD, last_review: OLD, created_at: OLD, updated_at: OLD, ...overrides,
    });
  const seed = (id: string, overrides: Record<string, string | number | null> = {}) =>
    insertRow(store.sql, "study_cards", customCard(id, overrides));

  it("applies due, active, burial and deck eligibility using bound SQL values", async () => {
    seed("eligible");
    seed("deleted", { deleted_at: NOW });
    seed("suspended", { suspended_at: OLD });
    seed("buried", { buried_until: FUTURE });
    seed("unburied-now", { buried_until: NOW });
    seed("due-now", { due: NOW });
    seed("future", { due: FUTURE });
    seed("other-deck", { deck_id: "other" });
    expect(ids(await getDueCardsForReview(store.db, "custom", { reviewSortOrder: "due" }))).toEqual([
      "eligible", "unburied-now", "due-now",
    ]);
    expect(ids(await getDueCardsForReview(store.db, "custom", { dueUntil: FUTURE, reviewSortOrder: "due" }))).toEqual([
      "eligible", "unburied-now", "due-now", "future",
    ]);
    expect(await getDueCardsForReview(store.db, "custom' OR 1=1 --")).toEqual([]);
  });

  it.each([
    ["reviewsFirst", ["review-early", "review-late", "new-old"]],
    ["newFirst", ["new-old", "review-early", "review-late"]],
    ["mixed", ["review-early", "new-old", "review-late"]],
  ] as const)("keeps %s ordering with independent new-card and total limits", async (order, expected) => {
    seed("review-late", { due: NOW });
    seed("new-new", { state: 0, created_at: NOW });
    seed("review-early");
    seed("new-old", { state: 0 });
    expect(
      ids(
        await getDueCardsForReview(store.db, "custom", {
          limit: 3, newCardsLimit: 1, newReviewOrder: order, reviewSortOrder: "due", newCardSortOrder: "created",
        }),
      ),
    ).toEqual(expected);
    expect(ids(await getDueCardsForReview(store.db, "custom", { newCardsLimit: 0, reviewSortOrder: "due" }))).toEqual([
      "review-early", "review-late",
    ]);
    expect(await getDueCardsForReview(store.db, "custom", 1)).toHaveLength(1);
  });

  it.each([
    ["oldest", ["fallback", "older", "newer"]],
    ["newest", ["newer", "older", "fallback"]],
  ] as const)("sorts %s reviews with created_at fallback", async (order, expected) => {
    seed("newer", { last_review: NOW });
    seed("older", { last_review: "2026-10-15T12:00:00.000Z" });
    seed("fallback", { last_review: null });
    expect(ids(await getDueCardsForReview(store.db, "custom", { reviewSortOrder: order }))).toEqual(expected);
  });

  it("returns empty custom and smart decks without creating cards", async () => {
    expect(await getDueCardsForReview(store.db, "empty")).toEqual([]);
    expect(await getDueCardsForReview(store.db, QIRAAT)).toEqual([]);
    expect(await materializeSmartDeckCards(store.db, QIRAAT)).toBe(0);
    expect(enqueueSync).not.toHaveBeenCalled();
  });

  it("uses actual smart membership and configured ranges, excluding blank source rows, and keeps saved meanings unfiltered", async () => {
    qiraatCandidate(3);
    qiraatCandidate(1);
    qiraatCandidate(2, "   ");
    qiraatCandidate(4, null);
    qiraatCandidate(1, "Synthetic other", 2);
    expect(await getSmartDeckCandidateCardIds(store.db, QIRAAT)).toEqual(["qiraat:1:1", "qiraat:1:3", "qiraat:2:1"]);
    putSetting(
      store.sql,
      "smart_deck_filter_default-qiraat",
      JSON.stringify({ type: "surah", surahs: [1], ranges: [{ surah: 1, ayahStart: 2, ayahEnd: 3 }] }),
    );
    for (const id of ["qiraat:1:1", "qiraat:1:2", "qiraat:1:3", "qiraat:2:1", "qiraat:9:9"]) seed(id, { deck_id: QIRAAT });
    expect(ids(await getDueCardsForReview(store.db, QIRAAT))).toEqual(["qiraat:1:3"]);

    putSetting(store.sql, "smart_deck_filter_all_decks", JSON.stringify({ type: "surah", surahs: [1] }));
    seed("word:1:2:1", { deck_id: "meanings" });
    seed("word:2:255:3", { deck_id: "meanings" });
    seed("1:2");
    seed("2:255");
    expect(ids(await getDueCardsForReview(store.db, "meanings", { reviewSortOrder: "due" })).sort()).toEqual([
      "word:1:2:1", "word:2:255:3",
    ]);
    expect(ids(await getDueCardsForReview(store.db, "custom", { reviewSortOrder: "due" }))).toEqual(["1:2"]);
  });

  it("materializes only new-card capacity, preserves active rows on repeat, and revives deleted candidates once", async () => {
    for (const n of [1, 2, 3, 4]) qiraatCandidate(n);
    seed("qiraat:1:1", { deck_id: QIRAAT });
    seed("qiraat:1:2", { deck_id: QIRAAT, state: 0 });
    expect(await materializeSmartDeckCards(store.db, QIRAAT, 2, 2)).toBe(0);
    expect(await materializeSmartDeckCards(store.db, QIRAAT, 3, 2)).toBe(1);
    const before = store.sql.prepare("SELECT * FROM study_cards ORDER BY id").all();
    expect(before).toHaveLength(3);
    expect(store.sql.prepare("SELECT created_at, updated_at FROM study_cards WHERE id = ?").get("qiraat:1:3")).toEqual({
      created_at: NOW, updated_at: NOW,
    });
    jest.setSystemTime(new Date("2026-11-02T13:00:00.000Z"));
    expect(await materializeSmartDeckCards(store.db, QIRAAT, 3, 2)).toBe(0);
    expect(store.sql.prepare("SELECT * FROM study_cards ORDER BY id").all()).toEqual(before);
    expect(enqueueSync).toHaveBeenCalledTimes(1);
    expect(jest.mocked(enqueueSync).mock.calls[0].slice(1, 4)).toEqual(["study_cards", "INSERT", "qiraat:1:3"]);
  });

  it("revives a deleted candidate once without overwriting a live future card", async () => {
    qiraatCandidate(1);
    qiraatCandidate(2);
    seed("qiraat:1:1", { deck_id: QIRAAT, deleted_at: OLD });
    const future = customCard("qiraat:1:2", { deck_id: QIRAAT, due: FUTURE });
    insertRow(store.sql, "study_cards", future);
    expect(await materializeSmartDeckCards(store.db, QIRAAT, 1, 1)).toBe(1);
    expect(store.sql.prepare("SELECT COUNT(*) AS n FROM study_cards").get()).toEqual({ n: 2 });
    expect(store.sql.prepare("SELECT * FROM study_cards WHERE id = ?").get(future.id)).toMatchObject(future);
    expect(
      store.sql.prepare("SELECT deleted_at, created_at, updated_at FROM study_cards WHERE id = ?").get("qiraat:1:1"),
    ).toEqual({ deleted_at: null, created_at: NOW, updated_at: NOW });
    expect(await materializeSmartDeckCards(store.db, QIRAAT, 1, 1)).toBe(0);
    expect(enqueueSync).toHaveBeenCalledTimes(1);
  });

  it("handles large batches, controlled random permutation, and atomic rollback on trigger failure", async () => {
    const entropy = jest.spyOn(Math, "random").mockReturnValue(0);
    for (const id of ["a", "b", "c"]) seed(id);
    seed("new-a", { state: 0 });
    seed("new-b", { state: 0 });
    const permuted = await getDueCardsForReview(store.db, "custom", {
      reviewSortOrder: "random", newCardSortOrder: "random", newReviewOrder: "mixed", newCardsLimit: 2,
    });
    expect(ids(permuted)).toEqual(["b", "new-b", "c", "new-a", "a"]);
    expect(entropy).toHaveBeenCalledTimes(3);
    expect(new Set(ids(permuted)).size).toBe(5);
    entropy.mockRestore();

    for (let n = 1; n <= 1201; n++) qiraatCandidate(n);
    expect(await materializeSmartDeckCards(store.db, QIRAAT, 1201, 1201)).toBe(1201);
    const rows = await getDueCardsForReview(store.db, QIRAAT, { newCardsLimit: 1201 });
    expect(rows).toHaveLength(1201);
    expect(new Set(ids(rows)).size).toBe(1201);
    expect(await materializeSmartDeckCards(store.db, QIRAAT, 1201, 1201)).toBe(0);
    expect(enqueueSync).toHaveBeenCalledTimes(1201);

    // Rollback check on a clean card table
    store.sql.exec("DELETE FROM study_cards");
    jest.mocked(enqueueSync).mockClear();
    store.sql.exec(`CREATE TRIGGER reject_last BEFORE INSERT ON study_cards
      WHEN NEW.id = 'qiraat:1:501'
      BEGIN SELECT RAISE(ABORT, 'synthetic rejected insert'); END;`);
    await expect(materializeSmartDeckCards(store.db, QIRAAT, 501, 501)).rejects.toThrow("synthetic rejected insert");
    expect(store.sql.prepare("SELECT COUNT(*) AS n FROM study_cards").get()).toEqual({ n: 0 });
    expect(enqueueSync).not.toHaveBeenCalled();
  });
});
