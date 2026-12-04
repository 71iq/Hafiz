/**
 * GR1-05 (the LR-3 fallback): the surah a session's own page grades lifted from weak to steady,
 * read only from study_log, page cards and the page mapping.
 */
import { readSurahNowSteady } from "@/lib/engagement/surah-result";
import { pageCardId } from "@/lib/hifz/units";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

/** Synthetic mapping: surah 1 on page 1, surah 2 on pages 2 and 3, surah 3 on pages 3 and 4. */
function seed(store: OutboxDatabase) {
  const text = store.sql.prepare(
    "INSERT INTO quran_text (surah, ayah, text_uthmani, text_clean, v2_page) VALUES (?, ?, 'x', 'x', ?)",
  );
  const rows: [number, number, number][] = [
    [1, 1, 1],
    [2, 1, 2],
    [2, 2, 3],
    [3, 1, 3],
    [3, 2, 4],
  ];
  for (const row of rows) text.run(...row);
  const card = store.sql.prepare(
    `INSERT INTO study_cards (id, deck_id, due, stability, difficulty, elapsed_days, scheduled_days, learning_steps, reps, lapses, state, created_at, updated_at)
     VALUES (?, 'hifz-pages', '2026-11-30T00:00:00.000Z', 1, 5, 0, 0, 0, 1, 0, 2, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')`,
  );
  for (const page of [1, 2, 3, 4]) card.run(pageCardId(page));
}

function grade(store: OutboxDatabase, page: number, rating: number, at: string, session: string | null) {
  store.sql
    .prepare(
      `INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at, session_id)
       VALUES (?, ?, 2, '2026-12-01T00:00:00.000Z', 1, 5, 0, 1, ?, ?)`,
    )
    .run(pageCardId(page), rating, at, session);
}

describe("surah now steady (GR1-05, LR-3 fallback)", () => {
  let store: OutboxDatabase;
  beforeEach(async () => {
    store = await openOutboxDatabase();
    seed(store);
  });
  afterEach(async () => {
    await store.close();
  });

  it("names a surah whose weak page this session graded Good, once every page of it is steady", async () => {
    grade(store, 2, 3, "2026-11-10T08:00:00.000Z", "old");
    grade(store, 3, 1, "2026-11-10T08:05:00.000Z", "old");
    grade(store, 3, 3, "2026-11-20T08:00:00.000Z", "s1");
    expect(await readSurahNowSteady(store.db, "s1")).toBe(2);
  });

  it("names nothing while another page of the surah is weak, never graded or without a card", async () => {
    grade(store, 3, 1, "2026-11-10T08:05:00.000Z", "old");
    grade(store, 3, 4, "2026-11-20T08:00:00.000Z", "s1");
    // Page 2 has never been graded, and page 4 (surah 3) neither.
    expect(await readSurahNowSteady(store.db, "s1")).toBeNull();
    grade(store, 2, 2, "2026-11-11T08:00:00.000Z", "old");
    expect(await readSurahNowSteady(store.db, "s1")).toBeNull();
    store.sql.prepare("UPDATE study_cards SET deleted_at = '2026-11-12T00:00:00.000Z' WHERE id = ?").run(pageCardId(2));
    grade(store, 2, 3, "2026-11-20T08:01:00.000Z", "s1");
    expect(await readSurahNowSteady(store.db, "s1")).toBeNull();
  });

  it("names nothing when the surah was already steady, or the session graded no page of it", async () => {
    grade(store, 1, 3, "2026-11-10T08:00:00.000Z", "old");
    grade(store, 1, 4, "2026-11-20T08:00:00.000Z", "s1");
    expect(await readSurahNowSteady(store.db, "s1")).toBeNull();
    grade(store, 2, 1, "2026-11-10T08:00:00.000Z", "old");
    expect(await readSurahNowSteady(store.db, "s1")).toBeNull();
    expect(await readSurahNowSteady(store.db, null)).toBeNull();
    expect(await readSurahNowSteady(store.db, "nothing")).toBeNull();
  });

  it("counts a page graded Again then Good within the session as lifted only if it was weak before", async () => {
    grade(store, 1, 3, "2026-11-10T08:00:00.000Z", "old");
    grade(store, 1, 1, "2026-11-20T08:00:00.000Z", "s1");
    grade(store, 1, 3, "2026-11-20T08:10:00.000Z", "s1");
    // Steady before the session: a stumble inside it is not a lift.
    expect(await readSurahNowSteady(store.db, "s1")).toBeNull();
  });
});
