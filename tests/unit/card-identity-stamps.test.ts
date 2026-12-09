import {
  addMeaningCard,
  deleteStudyCard,
  deleteStudyCardRow,
  insertNewStudyCard,
  putCardRow,
  setStudyCardMarked,
  setStudyCardSuspended,
} from "@/lib/fsrs/queries";
import {
  getSmartDeckStats,
  getSmartDeckTodayStats,
  materializeSmartDeckCards,
  SMART_DECK_IDS,
} from "@/lib/fsrs/smart-decks";
import type { StudyCardRow } from "@/lib/fsrs/types";
import { insertRow, makeStudyCardRow, SYNTHETIC_OLD_ISO as OLD } from "@/tests/jest/fsrs";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

let store: OutboxDatabase;

beforeEach(async () => {
  store = await openOutboxDatabase();
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(async () => {
  await store.db.getFirstAsync("SELECT 1");
  await store.close();
  jest.restoreAllMocks();
});

const seedQiraat = () => {
  for (const ayah of [1, 2, 3]) {
    store.sql.prepare("INSERT INTO qiraat_encyclopedia (surah, ayah, text) VALUES (2, ?, 'synthetic qiraat')").run(ayah);
  }
};

const uploads = (id: string) =>
  (
    store.sql
      .prepare("SELECT operation, data FROM sync_queue WHERE table_name = 'study_cards' AND row_id = ? ORDER BY id")
      .all(id) as { operation: string; data: string }[]
  ).map((row) => ({ operation: row.operation, data: JSON.parse(row.data) as Record<string, unknown> }));

describe("RF-179/RF-182 card identity and smart-deck stats", () => {
  const seedLiveCard = (id: string, deckId: string) =>
    insertRow(
      store.sql,
      "study_cards",
      makeStudyCardRow(id, {
        deck_id: deckId,
        stability: 12.5,
        difficulty: 4.2,
        elapsed_days: 3,
        scheduled_days: 9,
        reps: 5,
        lapses: 1,
        updated_at: OLD,
      }),
    );
  const card = (id: string) =>
    store.sql.prepare("SELECT deck_id, reps, stability, marked_at FROM study_cards WHERE id = ?").get(id);
  const queued = (id: string) =>
    store.sql
      .prepare("SELECT operation FROM sync_queue WHERE table_name = 'study_cards' AND row_id = ? ORDER BY id")
      .all(id)
      .map((r) => String(r.operation));

  it("does not create or upload an empty card for an id that is live in another deck", async () => {
    seedQiraat();
    seedLiveCard("qiraat:2:1", "synthetic-other-deck");
    await expect(materializeSmartDeckCards(store.db, SMART_DECK_IDS.qiraat, 3, 3)).resolves.toBe(2);
    expect(card("qiraat:2:1")).toEqual({ deck_id: "synthetic-other-deck", reps: 5, stability: 12.5, marked_at: null });
    expect(queued("qiraat:2:1")).toEqual([]);
    expect(queued("qiraat:2:2")).toEqual(["INSERT"]);
    expect(queued("qiraat:2:3")).toEqual(["INSERT"]);
  });

  it("queues each new card once when two materializations of a deck overlap", async () => {
    seedQiraat();
    const created = await Promise.all([
      materializeSmartDeckCards(store.db, SMART_DECK_IDS.qiraat, 3, 3),
      materializeSmartDeckCards(store.db, SMART_DECK_IDS.qiraat, 3, 3),
    ]);
    expect(created[0] + created[1]).toBe(3);
    for (const ayah of [1, 2, 3]) expect(queued(`qiraat:2:${ayah}`)).toEqual(["INSERT"]);
  });

  it("keeps a card's progress when an action targets it from another deck", async () => {
    seedLiveCard("2:255", "synthetic-other-deck");
    const marked = await setStudyCardMarked(store.db, SMART_DECK_IDS.retention, "2:255", true);
    expect(card("2:255")).toEqual({
      deck_id: "synthetic-other-deck",
      reps: 5,
      stability: 12.5,
      marked_at: marked.marked_at,
    });
    expect(marked.reps).toBe(5);
    expect(queued("2:255")).toEqual(["UPDATE"]);
  });

  it("excludes candidates live in another deck from smart-deck total and today stats", async () => {
    seedQiraat();
    seedLiveCard("qiraat:2:1", "synthetic-other-deck");
    await expect(getSmartDeckStats(store.db, SMART_DECK_IDS.qiraat)).resolves.toEqual({
      total: 3,
      due: 2,
      newCount: 2,
    });
    await expect(
      getSmartDeckTodayStats(store.db, SMART_DECK_IDS.qiraat, { limit: 10, newCardsLimit: 10 }),
    ).resolves.toEqual({ total: 3, due: 0, newCount: 2, learningCount: 0, reviewCount: 0, heldBack: 0 });
    await expect(materializeSmartDeckCards(store.db, SMART_DECK_IDS.qiraat, 10, 10)).resolves.toBe(2);
  });
});

describe("card recreation over future-clock deletion", () => {
  const AHEAD = "2099-01-15T10:00:00.000Z";

  it.each([
    ["marked", (id: string) => setStudyCardMarked(store.db, "smart-qiraat", id, true)],
    ["suspended", (id: string) => setStudyCardSuspended(store.db, "smart-qiraat", id, true)],
  ])("stamps a virtual card action (%s) after the deletion, locally and in every upload", async (_label, actFn) => {
    insertRow(
      store.sql,
      "study_cards",
      makeStudyCardRow("qiraat:2:1", { deck_id: "smart-qiraat", updated_at: AHEAD, deleted_at: AHEAD }),
    );
    await actFn("qiraat:2:1");
    const row = store.sql.prepare("SELECT updated_at, deleted_at FROM study_cards WHERE id = 'qiraat:2:1'").get() as {
      updated_at: string;
      deleted_at: string | null;
    };
    expect(row.deleted_at).toBeNull();
    expect(Date.parse(row.updated_at)).toBeGreaterThan(Date.parse(AHEAD));
    const queued = uploads("qiraat:2:1");
    expect(queued.length).toBeGreaterThanOrEqual(2);
    for (const upload of queued) expect(Date.parse(String(upload.data.updated_at))).toBeGreaterThan(Date.parse(AHEAD));
    expect(queued.at(-1)!.data.updated_at).toBe(row.updated_at);
  });

  it("does not stamp a brand-new virtual card into the future", async () => {
    const before = Date.now();
    await setStudyCardMarked(store.db, "smart-qiraat", "qiraat:2:2", true);
    const row = store.sql.prepare("SELECT updated_at FROM study_cards WHERE id = 'qiraat:2:2'").get() as {
      updated_at: string;
    };
    expect(Date.parse(row.updated_at)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(row.updated_at)).toBeLessThan(Date.parse(AHEAD));
  });

  it("re-adds a deleted meaning card with no suspension, burial or mark, matching its queued upload", async () => {
    await addMeaningCard(store.db, 2, 255, 3);
    const { id } = store.sql.prepare("SELECT id FROM study_cards").get() as { id: string };
    await setStudyCardSuspended(store.db, "meanings", id, true, { requireLive: true });
    store.sql
      .prepare("UPDATE study_cards SET buried_until = ?, marked_at = ? WHERE id = ?")
      .run("2099-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z", id);
    const { deck_id } = store.sql.prepare("SELECT deck_id FROM study_cards WHERE id = ?").get(id) as { deck_id: string };
    await deleteStudyCard(store.db, deck_id, id);

    await expect(addMeaningCard(store.db, 2, 255, 3)).resolves.toEqual({ created: true });
    expect(
      store.sql.prepare("SELECT suspended_at, buried_until, marked_at, deleted_at FROM study_cards WHERE id = ?").get(id),
    ).toEqual({ suspended_at: null, buried_until: null, marked_at: null, deleted_at: null });
    const last = uploads(id).at(-1)!;
    expect(last.operation).toBe("INSERT");
    expect(last.data).toMatchObject({ suspended_at: null, buried_until: null, marked_at: null, deleted_at: null });
  });
});

describe("card version stamps", () => {
  const AHEAD = "2027-01-15T10:00:00.000Z";
  const NOW = new Date("2026-11-14T10:00:00.000Z");
  const ID = "cloze:2:255:4";
  const row = () => store.sql.prepare("SELECT * FROM study_cards WHERE id = ?").get(ID) as unknown as StudyCardRow;
  const lastUpload = () => uploads(ID).at(-1)!.data as { updated_at: string; reps: number; last_review: string | null };

  beforeEach(async () => {
    await store.db.withTransactionAsync(async (tx) => {
      await insertNewStudyCard(tx, { id: ID, deckId: "hifz-pages", due: NOW, now: NOW.toISOString() });
    });
    store.sql.prepare("UPDATE study_cards SET updated_at = ? WHERE id = ?").run(AHEAD, ID);
  });

  it("stamps a grade after a version from a clock running ahead, keeping the real review time", async () => {
    await store.db.withTransactionAsync(async (tx) => {
      await putCardRow(tx, { ...row(), reps: 1, last_review: NOW.toISOString(), updated_at: NOW.toISOString() });
    });
    expect(Date.parse(row().updated_at)).toBeGreaterThan(Date.parse(AHEAD));
    expect(row().last_review).toBe(NOW.toISOString());
    expect(lastUpload()).toMatchObject({ updated_at: row().updated_at, reps: 1, last_review: NOW.toISOString() });
  });

  it("keeps the grade's own time when nothing stored is newer", async () => {
    store.sql.prepare("UPDATE study_cards SET updated_at = ? WHERE id = ?").run("2026-11-14T09:00:00.000Z", ID);
    await store.db.withTransactionAsync(async (tx) => {
      await putCardRow(tx, { ...row(), reps: 1, updated_at: NOW.toISOString() });
    });
    expect(row().updated_at).toBe(NOW.toISOString());
  });

  it("stamps a card created again over a deletion from a clock running ahead after that deletion", async () => {
    store.sql.prepare("UPDATE study_cards SET deleted_at = ? WHERE id = ?").run(AHEAD, ID);
    let created = false;
    await store.db.withTransactionAsync(async (tx) => {
      created = await insertNewStudyCard(tx, { id: ID, deckId: "hifz-pages", due: NOW, now: NOW.toISOString() });
    });
    expect(created).toBe(true);
    expect(row().deleted_at).toBeNull();
    expect(Date.parse(row().updated_at)).toBeGreaterThan(Date.parse(AHEAD));
    expect(lastUpload().updated_at).toBe(row().updated_at);
  });

  it("stamps a deletion after the version it replaces", async () => {
    await store.db.withTransactionAsync(async (tx) => {
      await deleteStudyCardRow(tx, "hifz-pages", ID);
    });
    expect(Date.parse(row().deleted_at ?? "")).toBeGreaterThan(Date.parse(AHEAD));
    expect(lastUpload().updated_at).toBe(row().updated_at);
  });
});
