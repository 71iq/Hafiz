import { matchingRecallId } from "./matching-recalls";
import { StudyCardDeletedError } from "@/lib/fsrs/card-errors";
import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { createEmptyCard, State, type Card } from "./scheduler";
import type { StoredTier, StudyCardRow } from "./types";
import { enqueueSync, enqueueSyncBatch } from "@/lib/database/sync-queue";
import { laterThanAll, stampsOverDeletedCards } from "./card-stamps";
import { putUserSetting } from "@/lib/database/user-settings";
import { dayDiffLocal, localStartOfTomorrow } from "@/lib/date";
import type { WirdProgressEvent } from "@/lib/habit/queries";
import { emitReviewActivity } from "./review-events";
import { recordAchievementEvent } from "@/lib/achievements/queries";
import {
  buildEmptyStudyCardRow,
  SMART_DECK_IDS,
  STUDY_CARD_COLUMNS,
  STUDY_CARD_CONFLICT_REVIVE_SQL,
  studyCardRowParams,
  studyCardToSyncData,
} from "./smart-decks";
import { deviceTimeZone, localDateOf } from "@/lib/habit/dates";
import type { Grader } from "@/lib/hifz/grading";

export const MEANINGS_DECK_ID = "meanings";

export function rowWithDefaultStatus(row: StudyCardRow): StudyCardRow {
  return {
    ...row,
    suspended_at: row.suspended_at ?? null,
    buried_until: row.buried_until ?? null,
    marked_at: row.marked_at ?? null,
    deleted_at: row.deleted_at ?? null,
  };
}

function meaningCardId(surah: number, ayah: number, wordPos: number): string {
  return `word:${surah}:${ayah}:${wordPos}`;
}

export async function isMeaningCardSaved(
  db: DatabaseExecutor,
  surah: number,
  ayah: number,
  wordPos: number,
): Promise<boolean> {
  const row = await db.getFirstAsync<{ c: number }>(
    "SELECT COUNT(*) as c FROM study_cards WHERE id = ? AND deck_id = ? AND deleted_at IS NULL",
    [meaningCardId(surah, ayah, wordPos), MEANINGS_DECK_ID],
  );
  return (row?.c ?? 0) > 0;
}

/** The saved meaning card's due time, or null when the word is not in word review. Read only. */
export async function fetchMeaningCardDue(
  db: DatabaseExecutor,
  surah: number,
  ayah: number,
  wordPos: number,
): Promise<string | null> {
  const row = await db.getFirstAsync<{ due: string }>(
    "SELECT due FROM study_cards WHERE id = ? AND deck_id = ? AND deleted_at IS NULL",
    [meaningCardId(surah, ayah, wordPos), MEANINGS_DECK_ID],
  );
  return row?.due ?? null;
}

export async function addMeaningCard(
  db: AppDatabase,
  surah: number,
  ayah: number,
  wordPos: number,
): Promise<{ created: boolean }> {
  const now = new Date().toISOString();
  const emptyCard = createEmptyCard();
  const cardId = meaningCardId(surah, ayah, wordPos);

  let created = false;
  // The deck setting, the card and their queued uploads commit together or not at all.
  await db.withTransactionAsync(async (tx) => {
    created = await insertMeaningCardRows(tx, cardId, now, emptyCard);
  });

  if (created) {
    // The badge is a side effect of a saved card; its failure must not fail the save.
    recordAchievementEvent(db, {
      type: "vocab_saved",
      cardId,
      surah,
      ayah,
      wordPos,
      createdAt: now,
    }).catch(console.warn);
  }

  return { created };
}

async function insertMeaningCardRows(
  db: DatabaseExecutor,
  cardId: string,
  now: string,
  emptyCard: Card,
): Promise<boolean> {
  const existingDeck = await db.getFirstAsync<{ value: string }>("SELECT value FROM user_settings WHERE key = ?", [
    `deck_${MEANINGS_DECK_ID}`,
  ]);
  if (!existingDeck) {
    await putUserSetting(
      db,
      `deck_${MEANINGS_DECK_ID}`,
      JSON.stringify({
        id: MEANINGS_DECK_ID,
        scope: { type: "custom", surahStart: 1, ayahStart: 1, surahEnd: 1, ayahEnd: 1 },
        createdAt: now,
      }),
    );
  }

  // Created again over a deletion, the card is stamped later than that deletion.
  const updatedAt = (await stampsOverDeletedCards(db, [cardId], new Date(now))).get(cardId) ?? now;
  const row = buildEmptyStudyCardRow(cardId, MEANINGS_DECK_ID, now, emptyCard, emptyCard.due.toISOString(), updatedAt);
  const result = await db.runAsync(
    `INSERT INTO study_cards (${STUDY_CARD_COLUMNS})
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ${STUDY_CARD_CONFLICT_REVIVE_SQL}`,
    studyCardRowParams(row),
  );

  const created = (result.changes ?? 0) > 0;
  if (created) await enqueueSync(db, "study_cards", "INSERT", cardId, studyCardToSyncData(row));
  return created;
}

/**
 * requireLive: the caller acted on a card it loaded as a live row, such as a session card. If that
 * row is gone or deleted the action fails instead of creating or reviving the card. Without it, an
 * action on a virtual smart-deck card creates the row and may revive an earlier deletion.
 */
type CardActionOptions = { requireLive?: boolean };

async function ensureStudyCardRow(
  db: DatabaseExecutor,
  deckId: string,
  cardId: string,
  requireLive: boolean,
): Promise<StudyCardRow> {
  // A card id is global, so a live card in another deck is the same card: keep its progress
  // instead of creating an empty card that would overwrite it locally and on the server.
  const existing = await db.getFirstAsync<StudyCardRow>(
    "SELECT * FROM study_cards WHERE id = ? AND deleted_at IS NULL",
    [cardId],
  );
  if (existing) return rowWithDefaultStatus(existing);
  if (requireLive) throw new StudyCardDeletedError();

  const now = new Date();
  const nowIso = now.toISOString();
  // Created again over a deletion, the card is stamped later than that deletion, so the action that
  // follows is not older than a tombstone stamped by a clock running ahead and does not lose to it.
  const updatedAt = (await stampsOverDeletedCards(db, [cardId], now)).get(cardId) ?? nowIso;
  const emptyCard = createEmptyCard(now);
  const row = buildEmptyStudyCardRow(cardId, deckId, nowIso, emptyCard, emptyCard.due.toISOString(), updatedAt);

  await db.runAsync(
    `INSERT INTO study_cards (${STUDY_CARD_COLUMNS})
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ${STUDY_CARD_CONFLICT_REVIVE_SQL}`,
    studyCardRowParams(row),
  );
  await enqueueSync(db, "study_cards", "INSERT", cardId, studyCardToSyncData(row));
  return row;
}

/** Delete a card. The tombstone and its queued upload commit together or not at all. */
export async function deleteStudyCard(database: AppDatabase, deckId: string, cardId: string): Promise<void> {
  await database.withTransactionAsync(async (db) => {
    await deleteStudyCardRow(db, deckId, cardId);
    const other = deckId === SMART_DECK_IDS.mutashabihat ? matchingRecallId(cardId) : undefined;
    if (other) await deleteStudyCardRow(db, deckId, other);
  });
}

/** Soft-delete a card with its upload queued, using the caller's executor (inside its transaction). */
export async function deleteStudyCardRow(db: DatabaseExecutor, deckId: string, cardId: string): Promise<void> {
  const row = await db.getFirstAsync<StudyCardRow>(
    "SELECT * FROM study_cards WHERE id = ? AND deck_id = ? AND deleted_at IS NULL",
    [cardId, deckId],
  );
  const deletedAt = laterThanAll(new Date(), [row?.updated_at]);
  const result = await db.runAsync(
    "UPDATE study_cards SET updated_at = ?, deleted_at = ? WHERE id = ? AND deck_id = ? AND deleted_at IS NULL",
    [deletedAt, deletedAt, cardId, deckId],
  );
  if ((result.changes ?? 0) > 0) {
    await enqueueSync(
      db,
      "study_cards",
      "DELETE",
      cardId,
      row
        ? {
            ...studyCardToSyncData(rowWithDefaultStatus(row)),
            updated_at: deletedAt,
            deleted_at: deletedAt,
          }
        : { id: cardId, updated_at: deletedAt, deleted_at: deletedAt },
    );
  }
}

export async function setStudyCardSuspended(
  db: AppDatabase,
  deckId: string,
  cardId: string,
  suspended: boolean,
  options: CardActionOptions = {},
): Promise<StudyCardRow> {
  return updateStudyCardInTransaction(db, deckId, cardId, options, (row) => {
    const now = new Date().toISOString();
    return {
      ...row,
      suspended_at: suspended ? now : null,
      buried_until: suspended ? null : row.buried_until,
      updated_at: now,
    };
  });
}

export async function setStudyCardBuried(
  db: AppDatabase,
  deckId: string,
  cardId: string,
  buried: boolean,
  options: CardActionOptions = {},
): Promise<StudyCardRow> {
  return updateStudyCardInTransaction(db, deckId, cardId, options, (row) => {
    const now = new Date().toISOString();
    return {
      ...row,
      buried_until: buried ? localStartOfTomorrow().toISOString() : null,
      updated_at: now,
    };
  });
}

export async function setStudyCardMarked(
  db: AppDatabase,
  deckId: string,
  cardId: string,
  marked: boolean,
  options: CardActionOptions = {},
): Promise<StudyCardRow> {
  return updateStudyCardInTransaction(db, deckId, cardId, options, (row) => {
    const now = new Date().toISOString();
    return {
      ...row,
      marked_at: marked ? now : null,
      updated_at: now,
    };
  });
}

export async function resetStudyCardProgress(
  db: AppDatabase,
  deckId: string,
  cardId: string,
  options: CardActionOptions = {},
): Promise<StudyCardRow> {
  return updateStudyCardInTransaction(db, deckId, cardId, options, (row) => {
    const now = new Date();
    const reset = buildEmptyStudyCardRow(row.id, row.deck_id, row.created_at, createEmptyCard(now), undefined, now.toISOString());
    return { ...reset, suspended_at: row.suspended_at, buried_until: row.buried_until, marked_at: row.marked_at };
  });
}

export async function setStudyCardDueDate(
  db: AppDatabase,
  deckId: string,
  cardId: string,
  dueDate: Date,
  options: CardActionOptions = {},
): Promise<StudyCardRow> {
  return updateStudyCardInTransaction(db, deckId, cardId, options, (row) => {
    const now = new Date();
    const today = new Date(now);
    today.setHours(0, 0, 0, 0);
    const target = new Date(dueDate);
    target.setHours(0, 0, 0, 0);
    const scheduledDays = dayDiffLocal(today, target);
    const due = scheduledDays === 0 ? now : target;
    return {
      ...row,
      due: due.toISOString(),
      scheduled_days: scheduledDays,
      suspended_at: null,
      buried_until: null,
      updated_at: now.toISOString(),
    };
  });
}

/**
 * Create the card row if needed, apply a change and queue both uploads in one transaction, so a
 * queue failure leaves the card as it was.
 */
async function updateStudyCardInTransaction(
  database: AppDatabase,
  deckId: string,
  cardId: string,
  options: CardActionOptions,
  change: (row: StudyCardRow) => StudyCardRow,
): Promise<StudyCardRow> {
  let updated: StudyCardRow | null = null;
  await database.withTransactionAsync(async (db) => {
    const next = change(await ensureStudyCardRow(db, deckId, cardId, options.requireLive ?? false));
    await putCardRow(db, next);
    updated = next;
  });
  if (!updated) throw new Error("Study card was not saved.");
  return updated;
}

/**
 * Write a card's scheduling state and queue its upload with the given executor. A card deleted
 * meanwhile, for example by a sync pull, is not revived: the write fails and nothing is queued.
 */
export async function putCardRow(db: DatabaseExecutor, card: StudyCardRow): Promise<void> {
  // A row that carries a tier (page cards) writes it; other callers leave the cached tier alone.
  const writesTier = card.tier !== undefined;
  const stored = await db.getFirstAsync<{ updated_at: string | null }>(
    "SELECT updated_at FROM study_cards WHERE id = ? AND deleted_at IS NULL",
    [card.id],
  );
  const written = Date.parse(card.updated_at);
  const updatedAt = laterThanAll(Number.isFinite(written) ? new Date(written) : new Date(), [stored?.updated_at]);
  const result = await db.runAsync(
    `UPDATE study_cards SET
      due = ?, stability = ?, difficulty = ?, elapsed_days = ?, scheduled_days = ?,
      learning_steps = ?, reps = ?, lapses = ?, state = ?, last_review = ?,
      suspended_at = ?, buried_until = ?, marked_at = ?, updated_at = ?${writesTier ? ", tier = ?, tier_changed_at = ?" : ""}
     WHERE id = ? AND deleted_at IS NULL`,
    [
      card.due,
      card.stability,
      card.difficulty,
      card.elapsed_days,
      card.scheduled_days,
      card.learning_steps,
      card.reps,
      card.lapses,
      card.state,
      card.last_review,
      card.suspended_at,
      card.buried_until,
      card.marked_at,
      updatedAt,
      ...(writesTier ? [card.tier ?? null, card.tier_changed_at ?? null] : []),
      card.id,
    ],
  );
  if ((result.changes ?? 0) === 0) throw new StudyCardDeletedError();

  await enqueueSync(db, "study_cards", "UPDATE", card.id, studyCardToSyncData({ ...card, updated_at: updatedAt }));
}

/**
 * Undoes a card's deletion: it comes back with its schedule and history as they were, so its training
 * is kept. Its updated_at is later than both now and the version it replaces, so a deletion stamped by
 * a clock running ahead of this one does not win over the restore when it uploads. Queues the upload.
 * Returns false when there is no deleted card with this id.
 */
export async function restoreDeletedStudyCard(db: DatabaseExecutor, id: string, now: Date): Promise<boolean> {
  const row = await db.getFirstAsync<StudyCardRow>(
    "SELECT * FROM study_cards WHERE id = ? AND deleted_at IS NOT NULL",
    [id],
  );
  if (!row) return false;
  const at = laterThanAll(now, [row.updated_at, row.deleted_at]);
  const result = await db.runAsync(
    "UPDATE study_cards SET deleted_at = NULL, updated_at = ? WHERE id = ? AND deleted_at IS NOT NULL",
    [at, id],
  );
  if ((result.changes ?? 0) === 0) return false;
  await enqueueSync(
    db,
    "study_cards",
    "UPDATE",
    id,
    studyCardToSyncData(rowWithDefaultStatus({ ...row, deleted_at: null, updated_at: at })),
  );
  return true;
}

/**
 * A memory state a new card starts from instead of an empty card: a review card last reviewed at
 * `lastReview` with this stability and difficulty, next due on the card's `due`. SBQ-02 starts a page
 * memorized as new lines from its chunks' ratings this way.
 */
export type StartingSchedule = Readonly<{
  stability: number;
  difficulty: number;
  lastReview: string;
  scheduledDays: number;
}>;

export function newStudyCardRow({
  id,
  deckId,
  due,
  tier = null,
  now,
  start = null,
}: {
  id: string;
  deckId: string;
  due: Date;
  tier?: StoredTier | null;
  now: string;
  start?: StartingSchedule | null;
}): StudyCardRow {
  const base = buildEmptyStudyCardRow(id, deckId, now, createEmptyCard(due));
  return {
    ...base,
    ...(start
      ? {
          stability: start.stability,
          difficulty: start.difficulty,
          scheduled_days: start.scheduledDays,
          reps: 1,
          state: State.Review,
          last_review: start.lastReview,
        }
      : {}),
    tier,
    tier_changed_at: tier ? now : null,
  };
}

/**
 * Create a new card, or revive a deleted one, with its upload queued, using the caller's executor.
 * Returns false when a live card with this id already exists.
 */
export async function insertNewStudyCard(
  db: DatabaseExecutor,
  {
    id,
    deckId,
    due,
    tier = null,
    now,
    start = null,
  }: { id: string; deckId: string; due: Date; tier?: StoredTier | null; now: string; start?: StartingSchedule | null },
): Promise<boolean> {
  const row = newStudyCardRow({ id, deckId, due, tier, now, start });
  // Created again over a deletion, the card is stamped later than that deletion.
  const updatedAt = (await stampsOverDeletedCards(db, [id], new Date(now))).get(id) ?? now;
  const result = await db.runAsync(
    `INSERT INTO study_cards
      (id, deck_id, due, stability, difficulty, elapsed_days, scheduled_days, learning_steps, reps, lapses, state, last_review,
       created_at, updated_at, deleted_at, tier, tier_changed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
      deck_id = excluded.deck_id, due = excluded.due, stability = excluded.stability, difficulty = excluded.difficulty,
      elapsed_days = excluded.elapsed_days, scheduled_days = excluded.scheduled_days, learning_steps = excluded.learning_steps,
      reps = excluded.reps, lapses = excluded.lapses, state = excluded.state, last_review = excluded.last_review,
      suspended_at = NULL, buried_until = NULL, marked_at = NULL,
      created_at = excluded.created_at, updated_at = excluded.updated_at, deleted_at = NULL,
      tier = excluded.tier, tier_changed_at = excluded.tier_changed_at
     WHERE study_cards.deleted_at IS NOT NULL`,
    [
      id,
      deckId,
      row.due,
      row.stability,
      row.difficulty,
      row.elapsed_days,
      row.scheduled_days,
      row.learning_steps,
      row.reps,
      row.lapses,
      row.state,
      row.last_review,
      now,
      updatedAt,
      tier,
      tier ? now : null,
    ],
  );
  if ((result.changes ?? 0) === 0) return false;
  await enqueueSync(db, "study_cards", "INSERT", id, studyCardToSyncData({ ...row, updated_at: updatedAt }));
  return true;
}

type NewStudyCardInput = {
  id: string;
  deckId: string;
  due: Date;
  tier?: StoredTier | null;
  now: string;
  start?: StartingSchedule | null;
};

/**
 * Batched equivalent of insertNewStudyCard for bulk card creation (e.g. declaring memorized pages).
 * Creates missing cards or revives deleted ones, queues their uploads in the same transaction,
 * and returns the number of inserted/revived cards.
 */
export async function insertNewStudyCardsBatch(
  db: DatabaseExecutor,
  inputs: readonly NewStudyCardInput[],
): Promise<number> {
  if (inputs.length === 0) return 0;
  if (inputs.length === 1) return (await insertNewStudyCard(db, inputs[0])) ? 1 : 0;

  // Deduplicate by id (first wins, matching sequential insertNewStudyCard).
  const deduped: NewStudyCardInput[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < inputs.length; i++) {
    const item = inputs[i];
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    deduped.push(item);
  }

  const allIds = deduped.map((item) => item.id);
  const liveIds = new Set<string>();
  const ID_CHUNK = 500;
  for (let i = 0; i < allIds.length; i += ID_CHUNK) {
    const chunk = allIds.slice(i, i + ID_CHUNK);
    const placeholders = chunk.map(() => "?").join(", ");
    const rows = await db.getAllAsync<{ id: string }>(
      `SELECT id FROM study_cards WHERE id IN (${placeholders}) AND deleted_at IS NULL`,
      chunk,
    );
    for (let j = 0; j < rows.length; j++) liveIds.add(rows[j].id);
  }

  const fresh = deduped.filter((item) => !liveIds.has(item.id));
  if (fresh.length === 0) return 0;

  // Group by `now` (normally all identical) when computing stamps over deleted rows.
  const stamps = await stampsOverDeletedCards(
    db,
    fresh.map((item) => item.id),
    new Date(fresh[0].now),
  );

  const prepared = fresh.map((item) => {
    const row = newStudyCardRow(item);
    const updatedAt = stamps.get(item.id) ?? item.now;
    return { item, row: { ...row, updated_at: updatedAt } };
  });

  // 16 bound params per row -> 50 rows = 800 params (< 999 SQLite limit).
  const BATCH_SIZE = 50;
  for (let i = 0; i < prepared.length; i += BATCH_SIZE) {
    const batch = prepared.slice(i, i + BATCH_SIZE);
    const placeholders = batch
      .map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)")
      .join(", ");
    const params: (string | number | null)[] = [];
    for (let j = 0; j < batch.length; j++) {
      const { item, row } = batch[j];
      const tier = item.tier ?? null;
      params.push(
        item.id,
        item.deckId,
        row.due,
        row.stability,
        row.difficulty,
        row.elapsed_days,
        row.scheduled_days,
        row.learning_steps,
        row.reps,
        row.lapses,
        row.state,
        row.last_review,
        item.now,
        row.updated_at,
        tier,
        tier ? item.now : null,
      );
    }
    await db.runAsync(
      `INSERT INTO study_cards
        (id, deck_id, due, stability, difficulty, elapsed_days, scheduled_days, learning_steps, reps, lapses, state, last_review,
         created_at, updated_at, deleted_at, tier, tier_changed_at)
       VALUES ${placeholders}
       ON CONFLICT(id) DO UPDATE SET
        deck_id = excluded.deck_id, due = excluded.due, stability = excluded.stability, difficulty = excluded.difficulty,
        elapsed_days = excluded.elapsed_days, scheduled_days = excluded.scheduled_days, learning_steps = excluded.learning_steps,
        reps = excluded.reps, lapses = excluded.lapses, state = excluded.state, last_review = excluded.last_review,
        suspended_at = NULL, buried_until = NULL, marked_at = NULL,
        created_at = excluded.created_at, updated_at = excluded.updated_at, deleted_at = NULL,
        tier = excluded.tier, tier_changed_at = excluded.tier_changed_at
       WHERE study_cards.deleted_at IS NOT NULL`,
      params,
    );
  }

  if (typeof enqueueSyncBatch === "function") {
    await enqueueSyncBatch(
      db,
      prepared.map(({ item, row }) => ({
        tableName: "study_cards",
        operation: "INSERT" as const,
        rowId: item.id,
        data: studyCardToSyncData(row),
      })),
    );
  } else {
    for (const { item, row } of prepared) {
      await enqueueSync(db, "study_cards", "INSERT", item.id, studyCardToSyncData(row));
    }
  }
  return prepared.length;
}

export type StudyLogInput = {
  cardId: string;
  rating: number;
  state: number;
  due: string;
  stability: number;
  difficulty: number;
  elapsedDays: number;
  scheduledDays: number;
  reviewedAt: string;
  /** The review session, when the review came from one. */
  sessionId?: string | null;
  /** Time from showing the card to grading it. */
  durationMs?: number | null;
  /** 4.5.1 support level the card was recited at; null for cards without a ladder. */
  supportLevel?: number | null;
  /** GRD-02: the rubric's proposal, logged beside the final rating. */
  proposedRating?: number | null;
  grader?: Grader;
  errorCount?: number;
  /** STR-08: the missed day this review was graded toward, or null when it counts for its own day. */
  makeupFor?: string | null;
};

/**
 * Record one review and queue its upload with the given executor. Its local date and zone are fixed
 * when it happens (DAY-01), so travel never moves a past review to another day.
 */
export async function putStudyLogRow(db: DatabaseExecutor, log: StudyLogInput): Promise<void> {
  const reviewedAtDate = new Date(log.reviewedAt);
  const record = {
    card_id: log.cardId,
    rating: log.rating,
    state: log.state,
    due: log.due,
    stability: log.stability,
    difficulty: log.difficulty,
    elapsed_days: log.elapsedDays,
    scheduled_days: log.scheduledDays,
    reviewed_at: log.reviewedAt,
    session_id: log.sessionId ?? null,
    duration_ms: log.durationMs == null ? null : Math.max(0, Math.round(log.durationMs)),
    support_level: log.supportLevel ?? null,
    proposed_rating: log.proposedRating ?? null,
    grader: log.grader ?? "self",
    local_date: localDateOf(reviewedAtDate),
    tz: deviceTimeZone(reviewedAtDate),
    error_count: log.errorCount ?? 0,
    makeup_for: log.makeupFor ?? null,
  };
  await db.runAsync(
    `INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at,
       session_id, duration_ms, support_level, proposed_rating, grader, local_date, tz, error_count, makeup_for, sync_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
    Object.values(record),
  );
  await enqueueSync(db, "study_log", "INSERT", `${log.cardId}:${log.reviewedAt}`, record);
}

/** Publish a committed review: achievements are a logged side effect, then listeners refresh. */
export function publishReviewLogged(db: AppDatabase, log: StudyLogInput, wird?: WirdProgressEvent): void {
  recordAchievementEvent(db, {
    type: "review_logged",
    cardId: log.cardId,
    rating: log.rating,
    reviewedAt: log.reviewedAt,
  }).catch(console.warn);
  emitReviewActivity(wird);
}
