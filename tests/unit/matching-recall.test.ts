import path from "node:path";
import * as smartDecks from "@/lib/fsrs/smart-decks";
import { loadDailyReviewQueue } from "@/lib/study/daily-queue";
import { isExcludedSimilarCard } from "@/lib/fsrs/similar-card-exclusions";
import { similarCardId } from "@/lib/fsrs/similar-card-id";
import { matchingRecallId, recallTaskId } from "@/lib/fsrs/matching-recalls";
import {
  getSmartCardContent, getSmartDeckCandidateCardIds, getSmartDeckTodayRows, materializeSmartCardIds, SMART_DECK_IDS,
} from "@/lib/fsrs/smart-decks";
import { deleteStudyCard } from "@/lib/fsrs/queries";
import { bringSimilarCardsForward } from "@/lib/hifz/similar";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

const deck = SMART_DECK_IDS.mutashabihat;
const wider = "mutashabihat:nq-sim-0f0d0181f3e483:0";
const narrower = "mutashabihat:nq-sim-f3bf9fc5f39d2a:0";
const key = (ref: { surah: number; ayah: number }) => ref.surah + ":" + ref.ayah;
let store: OutboxDatabase;

beforeEach(async () => {
  store = await openOutboxDatabase();
  store.sql.prepare("ATTACH DATABASE ? AS bundled").run(path.resolve(__dirname, "../../assets/data/quran.db"));
  for (const table of ["quran_text", "surahs", "mutashabihat_groups", "mutashabihat_refs"]) {
    store.sql.exec(`DELETE FROM main.${table}; INSERT INTO main.${table} SELECT * FROM bundled.${table}`);
  }
});
afterEach(async () => { await store.close(); });

function reviewed(id: string, deckId: string, at: string) {
  store.sql.prepare(`INSERT INTO study_cards (id, deck_id, due, stability, difficulty, elapsed_days, scheduled_days,
    learning_steps, reps, state, last_review, created_at, updated_at)
    VALUES (?, ?, ?, 4, 2, 0, 1, 0, 4, 2, ?, ?, ?)`).run(id, deckId, at, at, at, at);
}

it("represents exactly the repeated recall tasks in the shipped corpus", async () => {
  const refs = store.sql.prepare(`SELECT r.group_id, r.sort_order FROM mutashabihat_refs r
    JOIN mutashabihat_groups g ON g.id = r.group_id WHERE g.kind = 'similar'`).all() as { group_id: string; sort_order: number }[];
  const byRecall = new Map<string, string>();
  const byId = new Map<string, string>();
  const ayahs = new Set<string>();
  for (const ref of refs) {
    const id = similarCardId("similar", ref.group_id, ref.sort_order);
    if (isExcludedSimilarCard(id)) continue;
    const c = (await getSmartCardContent(store.db, id))!;
    const ayah = key(c.targetRef);
    const recall = JSON.stringify([ayah, c.needsExplicitRefLabel, c.promptContextUthmani, c.promptUthmani,
      c.answerKind, c.nextAyah?.textUthmani, c.hiddenAnswerUthmani]);
    const task = recallTaskId(id);
    if (byRecall.has(recall)) expect(byRecall.get(recall)).toBe(task);
    if (byId.has(task)) expect(byId.get(task)).toBe(recall);
    byRecall.set(recall, task);
    byId.set(task, recall);
    ayahs.add(ayah);
  }
  expect(byRecall.size).toBe(1709);
  expect(byId.size).toBe(1709);
  expect(ayahs.size).toBe(1578);
});

it("either source group's memorized partner unlocks the same card and preserves existing FSRS rows", async () => {
  const target = { type: "surah" as const, surahs: [6], ranges: [{ surah: 6, ayahStart: 8, ayahEnd: 8 }] };
  const candidates = () => getSmartDeckCandidateCardIds(store.db, deck, target);
  const stamp = "2026-01-04T08:00:00.000Z";
  reviewed("6:8", SMART_DECK_IDS.retention, stamp);
  expect(await candidates()).toEqual([]);
  reviewed("11:12", SMART_DECK_IDS.retention, stamp); // A partner only in the narrower group.
  expect(await candidates()).toEqual([wider]);
  reviewed("6:37", SMART_DECK_IDS.retention, stamp); // A partner only in the wider group.
  expect(await candidates()).toEqual([wider]);
  expect(matchingRecallId(wider)).toBe(narrower);
  const content = (await getSmartCardContent(store.db, wider))!;
  const comparisons = content.refs.map(key);
  expect(new Set(comparisons).size).toBe(comparisons.length);
  expect(comparisons).toEqual(expect.arrayContaining(["6:8", "11:12", "6:37", "25:7"]));

  reviewed(narrower, deck, stamp);
  expect(await candidates()).toEqual([narrower]);
  await expect(materializeSmartCardIds(store.db, deck, [wider])).resolves.toBe(0);
  const today = await getSmartDeckTodayRows(store.db, deck, 20);
  expect(today.dueRows).toContainEqual(expect.objectContaining({ id: narrower, reps: 4, stability: 4 }));
  reviewed(wider, deck, "2025-01-04T08:00:00.000Z");
  expect(await candidates()).toEqual([narrower]);
  store.sql.prepare("UPDATE study_cards SET due = '2030-01-01T00:00:00.000Z' WHERE deck_id = ?").run(deck);
  await store.db.withTransactionAsync(tx => bringSimilarCardsForward(tx, { surah: 6, ayah: 37, now: new Date(stamp) }).then(() => {}));
  const saved = store.sql.prepare("SELECT due, reps FROM study_cards WHERE id = ?");
  expect(saved.get(narrower)).toMatchObject({ reps: 4, due: "2026-01-05T08:00:00.000Z" });
  expect(saved.get(wider)).toMatchObject({ reps: 4, due: "2030-01-01T00:00:00.000Z" });

  // An independently deleted old copy must not shadow the remaining live review schedule.
  store.sql.prepare("UPDATE study_cards SET deleted_at = ?, updated_at = ? WHERE id = ?")
    .run("2028-01-02T00:00:00.000Z", "2028-01-02T00:00:00.000Z", narrower);
  expect(await candidates()).toEqual([wider]);
  await expect(materializeSmartCardIds(store.db, deck, [narrower])).resolves.toBe(0);
  expect(saved.get(wider)).toMatchObject({ reps: 4 });
  store.sql.prepare("UPDATE study_cards SET deleted_at = NULL WHERE id = ?").run(narrower);
  await deleteStudyCard(store.db, deck, narrower);
  expect(store.sql.prepare("SELECT COUNT(*) AS n FROM study_cards WHERE deck_id = ? AND deleted_at IS NULL").get(deck)).toEqual({ n: 0 });
});


it.each([true, false])("rechecks a matching card received while opening daily study (due: %s)", async (due) => {
  const at = "2026-01-03T08:00:00.000Z";
  reviewed("6:8", SMART_DECK_IDS.retention, at);
  reviewed("11:12", SMART_DECK_IDS.retention, at);
  const materialize = smartDecks.materializeSmartCardIds;
  let supplied = false;
  const spy = jest.spyOn(smartDecks, "materializeSmartCardIds").mockImplementation(async (db, deckId, ids) => {
    if (deckId === deck && ids.includes(wider) && !supplied) {
      supplied = true;
      reviewed(narrower, deck, at);
      if (!due) store.sql.prepare("UPDATE study_cards SET due = ? WHERE id = ?").run("2099-01-01T00:00:00.000Z", narrower);
    }
    return materialize(db, deckId, ids);
  });
  try {
    const queue = await loadDailyReviewQueue(store.db);
    expect(supplied).toBe(true);
    expect(queue.filter(item => recallTaskId(item.card.id) === wider).map(item => item.card.id))
      .toEqual(due ? [narrower] : []);
    expect(store.sql.prepare("SELECT id FROM study_cards WHERE id = ?").get(wider)).toBeUndefined();
  } finally {
    spy.mockRestore();
  }
});
