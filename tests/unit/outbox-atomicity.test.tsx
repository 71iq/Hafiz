import React from "react";
import { act, renderHook } from "@testing-library/react-native";
import { OperationNoticeProvider } from "@/components/ui/OperationNoticeProvider";
import { backfillAchievements, recordAchievementEvent, subscribeAchievementUnlocks } from "@/lib/achievements/queries";
import type { AchievementUnlock } from "@/lib/achievements/types";
import { enqueueSync } from "@/lib/database/sync-queue";
import type { AppDatabase } from "@/lib/database/types";
import { deleteUserSetting, isSyncableUserSetting, writeUserSetting } from "@/lib/database/user-settings";
import {
  completeOnboarding,
  ENGAGEMENT_ONBOARDING_KEY,
  recordFirstVisit,
  recordFirstVisitEnd,
} from "@/lib/engagement/onboarding";
import { StudyCardDeletedError } from "@/lib/fsrs/card-errors";
import { persistReviewTransition } from "@/lib/fsrs/persist-review";
import {
  addMeaningCard,
  deleteStudyCard,
  resetStudyCardProgress,
  setStudyCardBuried,
  setStudyCardDueDate,
  setStudyCardMarked,
  setStudyCardSuspended,
} from "@/lib/fsrs/queries";
import { subscribeReviewActivity } from "@/lib/fsrs/review-events";
import { calculateReviewTransition } from "@/lib/fsrs/review-transition";
import { Rating } from "@/lib/fsrs/scheduler";
import {
  materializeSmartDeckCards,
  migrateLegacyRetentionDecks,
  SMART_DECK_IDS,
  writeAllDecksFilter,
} from "@/lib/fsrs/smart-decks";
import type { StudyCardRow } from "@/lib/fsrs/types";
import { keepProfileOnDevice, LEGACY_PROFILE_KEY, PROFILE_KEY, readHabitSettings } from "@/lib/habit/settings";
import { DEFAULT_HIFZ_PLAN, writeHifzPlan } from "@/lib/hifz/plan";
import {
  createPrivateNote,
  deletePrivateNote,
  isDuplicatePrivateNoteError,
  updatePrivateNote,
} from "@/lib/notes/queries";
import { completeReflectionJourneyLevel, saveReflectionJourneyDraft } from "@/lib/reflection-journey/queries";
import { REFLECTION_JOURNEY_MIN_RESPONSE_CHARS } from "@/lib/reflection-journey/schema";
import { SelectionProvider, useSelection } from "@/lib/selection/context";
import { emitSyncCompleted } from "@/lib/sync/events";
import {
  addBookmark,
  addHighlightsForSelectionRefs,
  removeBookmark,
  removeHighlightsByIds,
  removeHighlightsForAyah,
  replaceAyahHighlight,
} from "@/lib/selection/queries";
import { upsertUserWordMeaning } from "@/lib/word/queries";
import { insertRow, makeStudyCardRow, putSetting, SYNTHETIC_OLD_ISO as OLD } from "@/tests/jest/fsrs";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

jest.mock("@/lib/auth/store", () => ({ useAuthStore: { getState: () => ({ user: null, session: null }) } }));
jest.mock("@/lib/supabase", () => ({ isSupabaseConfigured: () => false, supabase: {} }));
let mockDatabase: AppDatabase;
jest.mock("@/lib/database/provider", () => ({ useDatabase: () => mockDatabase }));
jest.mock("@/lib/haptics", () => ({ hapticLight: jest.fn() }));

let store: OutboxDatabase;

const count = (table: string, where = "1 = 1") =>
  Number(store.sql.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE ${where}`).get()?.count);
const setting = (key: string) => store.sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(key)?.value;
const settle = () => store.db.getFirstAsync("SELECT 1");

beforeEach(async () => {
  store = await openOutboxDatabase();
  mockDatabase = store.db;
  jest.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  await settle();
  await store.close();
  jest.restoreAllMocks();
});

describe("RF-173 achievement unlocks and their upload queue", () => {
  let heard: AchievementUnlock[];
  let unsubscribe: () => void;

  const unlockIds = () =>
    store.sql
      .prepare("SELECT achievement_id FROM achievement_unlocks ORDER BY achievement_id")
      .all()
      .map((r) => String(r.achievement_id));
  const queuedIds = () =>
    store.sql
      .prepare("SELECT row_id FROM sync_queue WHERE table_name = 'achievement_unlocks' ORDER BY row_id")
      .all()
      .map((r) => String(r.row_id));
  const seedDeckAndNote = () => {
    putSetting(store.sql, "deck_synthetic", JSON.stringify({ id: "synthetic", createdAt: OLD }));
    insertRow(store.sql, "private_notes", {
      id: "note-1",
      surah: 2,
      ayah_start: 255,
      ayah_end: 255,
      content: "synthetic note",
      created_at: OLD,
      updated_at: OLD,
    });
  };

  beforeEach(() => {
    heard = [];
    unsubscribe = subscribeAchievementUnlocks((unlock) => heard.push(unlock));
  });
  afterEach(() => unsubscribe());

  it("commits no unlock and notifies nobody when a later unlock's queue write fails, then backfills once", async () => {
    seedDeckAndNote();
    store.failQueueInsert(2);
    await expect(backfillAchievements(store.db, { notify: true })).rejects.toThrow("Synthetic sync_queue write failure");
    expect(unlockIds()).toEqual([]);
    expect(queuedIds()).toEqual([]);
    expect(heard).toEqual([]);

    await backfillAchievements(store.db, { notify: true });
    expect(unlockIds()).toEqual(["first_deck_created", "first_private_note"]);
    expect(queuedIds()).toEqual(["first_deck_created", "first_private_note"]);
    expect(heard.map((u) => u.achievementId).sort()).toEqual(["first_deck_created", "first_private_note"]);

    await backfillAchievements(store.db, { notify: true });
    expect(queuedIds()).toEqual(["first_deck_created", "first_private_note"]);
    expect(heard).toHaveLength(2);
  });

  it("rolls back an event unlock whose queue write fails and records it on the next event", async () => {
    const event = { type: "mutashabih_pair_reviewed" as const, pairId: "mutashabihat:2:255", reviewedAt: OLD };
    store.failQueueInsert(1);
    await expect(recordAchievementEvent(store.db, event)).rejects.toThrow("Synthetic sync_queue write failure");
    expect(unlockIds()).toEqual([]);
    expect(heard).toEqual([]);

    await recordAchievementEvent(store.db, event);
    expect(unlockIds()).toEqual(["first_mutashabih_pair"]);
    expect(queuedIds()).toEqual(["first_mutashabih_pair"]);
    expect(heard.map((u) => u.achievementId)).toEqual(["first_mutashabih_pair"]);
  });

  it("writes nothing when a repeated backfill finds every achievement unchanged, then only what changed", async () => {
    seedDeckAndNote();
    const word = store.sql.prepare(
      "INSERT INTO word_roots (surah, ayah, word_pos, word_text) VALUES (?, ?, ?, 'synthetic')",
    );
    for (const [surah, ayah, words] of [[2, 282, 3], [1, 1, 2]]) {
      for (let pos = 1; pos <= words; pos++) word.run(surah, ayah, pos);
    }
    await backfillAchievements(store.db, { notify: false });
    expect(
      store.sql.prepare("SELECT payload FROM achievement_progress WHERE achievement_id = 'longest_ayah_reviewed'").get()
        ?.payload,
    ).toBe(JSON.stringify({ surah: 2, ayah: 282, word_count: 3 }));
    const progress = () =>
      store.sql.prepare("SELECT achievement_id, current_value, updated_at FROM achievement_progress").all();
    const first = progress();
    expect(first.length).toBeGreaterThan(15);

    store.statements.length = 0;
    await backfillAchievements(store.db, { notify: false });
    expect(store.statements.filter((s) => /^\s*(INSERT|UPDATE|DELETE)/i.test(s))).toEqual([]);
    expect(progress()).toEqual(first);
    expect(store.statements.filter((s) => s.includes("FROM word_roots"))).toEqual([]);

    insertRow(store.sql, "private_notes", {
      id: "note-2",
      surah: 2,
      ayah_start: 256,
      ayah_end: 256,
      content: "second synthetic note",
      created_at: OLD,
      updated_at: OLD,
    });
    store.statements.length = 0;
    await backfillAchievements(store.db, { notify: false });
    expect(store.statements.filter((s) => /^\s*INSERT OR REPLACE INTO achievement_progress/.test(s))).toHaveLength(1);
    expect(
      store.sql.prepare("SELECT current_value FROM achievement_progress WHERE achievement_id = 'private_notes_10'").get()
        ?.current_value,
    ).toBe(2);
  });

  it("recomputes from the stored rows after a rolled-back backfill", async () => {
    seedDeckAndNote();
    store.failQueueInsert(1);
    await expect(backfillAchievements(store.db, { notify: false })).rejects.toThrow("Synthetic sync_queue write failure");
    expect(count("achievement_progress")).toBe(0);

    await backfillAchievements(store.db, { notify: false });
    expect(unlockIds()).toEqual(["first_deck_created", "first_private_note"]);
    expect(
      store.sql.prepare("SELECT current_value FROM achievement_progress WHERE achievement_id = 'first_deck_created'").get()
        ?.current_value,
    ).toBe(1);
  });

  it("does not notify during a silent backfill", async () => {
    seedDeckAndNote();
    await backfillAchievements(store.db, { notify: false });
    expect(unlockIds()).toEqual(["first_deck_created", "first_private_note"]);
    expect(heard).toEqual([]);
  });
});

describe("RF-176 word meanings, journey entries and their upload queue", () => {
  const MEANING = { surah: 2, ayah: 255, wordPos: 1, word: "ٱللَّهُ", meaning: "synthetic meaning" };
  const RESPONSE = "x".repeat(REFLECTION_JOURNEY_MIN_RESPONSE_CHARS);
  const meaning = () =>
    store.sql.prepare("SELECT meaning FROM user_word_meanings WHERE surah = 2 AND ayah = 255 AND word_pos = 1").get()
      ?.meaning;
  const entry = () =>
    store.sql.prepare("SELECT status, response_text FROM reflection_journey_entries WHERE level_id = 'level-1'").get();

  beforeEach(() => {
    store.sql
      .prepare(
        `INSERT INTO reflection_journey_levels
          (id, slug, order_index, title_en, title_ar, response_prompt_en, response_prompt_ar, content_json)
         VALUES ('level-1', 'level-1', 1, 'Level 1', 'المستوى ١', 'Prompt', 'السؤال', '[]')`,
      )
      .run();
  });

  it("keeps the previous word meaning when its queue write fails, then saves and queues it", async () => {
    await upsertUserWordMeaning(store.db, MEANING);
    store.failQueueInsert(1);
    await expect(upsertUserWordMeaning(store.db, { ...MEANING, meaning: "edited meaning" })).rejects.toThrow(
      "Synthetic sync_queue write failure",
    );
    expect(meaning()).toBe("synthetic meaning");
    expect(count("sync_queue", "table_name = 'user_word_meanings'")).toBe(1);

    await upsertUserWordMeaning(store.db, { ...MEANING, meaning: "edited meaning" });
    expect(meaning()).toBe("edited meaning");
    expect(count("sync_queue", "table_name = 'user_word_meanings'")).toBe(2);
  });

  it("saves no journey draft when its queue write fails, then saves and queues it", async () => {
    store.failQueueInsert(1);
    await expect(saveReflectionJourneyDraft(store.db, "level-1", "draft text")).rejects.toThrow(
      "Synthetic sync_queue write failure",
    );
    expect(entry()).toBeUndefined();
    expect(count("sync_queue")).toBe(0);

    await expect(saveReflectionJourneyDraft(store.db, "level-1", "draft text")).resolves.toMatchObject({ status: "draft" });
    expect(entry()).toEqual({ status: "draft", response_text: "draft text" });
    expect(count("sync_queue", "table_name = 'reflection_journey_entries'")).toBe(1);
  });

  it("keeps a journey draft when completing it cannot be queued", async () => {
    await saveReflectionJourneyDraft(store.db, "level-1", "draft text");
    store.failQueueInsert(1);
    await expect(completeReflectionJourneyLevel(store.db, "level-1", RESPONSE)).rejects.toThrow(
      "Synthetic sync_queue write failure",
    );
    expect(entry()).toEqual({ status: "draft", response_text: "draft text" });

    await completeReflectionJourneyLevel(store.db, "level-1", RESPONSE);
    expect(entry()).toEqual({ status: "completed", response_text: RESPONSE });
    expect(count("sync_queue", "table_name = 'reflection_journey_entries'")).toBe(2);
  });
});

describe("RF-174 private notes and their upload queues", () => {
  const NOTE = { surah: 2, ayahStart: 255, ayahEnd: 255, content: "synthetic reflection" };
  const noteContent = (id: string) =>
    store.sql.prepare("SELECT content, deleted_at FROM private_notes WHERE id = ?").get(id);

  it.each(["sync_queue", "qf_sync_queue"] as const)(
    "saves no note when its %s write fails, then saves and queues it once on retry",
    async (table) => {
      store.failQueueInsert(1, table);
      await expect(createPrivateNote(store.db, NOTE)).rejects.toThrow(`Synthetic ${table} write failure`);
      expect([count("private_notes"), count("sync_queue", "table_name = 'private_notes'"), count("qf_sync_queue")]).toEqual([
        0, 0, 0,
      ]);

      const note = await createPrivateNote(store.db, NOTE);
      await settle();
      expect(noteContent(note.id)).toEqual({ content: NOTE.content, deleted_at: null });
      expect(count("sync_queue", "table_name = 'private_notes'")).toBe(1);
      expect(count("qf_sync_queue")).toBe(1);
    },
  );

  it.each(["sync_queue", "qf_sync_queue"] as const)(
    "keeps the previous content when an edit's %s write fails",
    async (table) => {
      const note = await createPrivateNote(store.db, NOTE);
      await settle();
      store.failQueueInsert(1, table);
      await expect(updatePrivateNote(store.db, note.id, "edited reflection")).rejects.toThrow(
        `Synthetic ${table} write failure`,
      );
      expect(noteContent(note.id)).toEqual({ content: NOTE.content, deleted_at: null });
      expect(count("sync_queue", "table_name = 'private_notes' AND operation = 'UPDATE'")).toBe(0);
      expect(count("qf_sync_queue")).toBe(1);

      await updatePrivateNote(store.db, note.id, "edited reflection");
      expect(noteContent(note.id)).toEqual({ content: "edited reflection", deleted_at: null });
      expect(count("sync_queue", "table_name = 'private_notes' AND operation = 'UPDATE'")).toBe(1);
      expect(count("qf_sync_queue")).toBe(2);
    },
  );

  it.each(["sync_queue", "qf_sync_queue"] as const)(
    "keeps a note visible when its delete %s write fails, then deletes and queues it",
    async (table) => {
      const note = await createPrivateNote(store.db, NOTE);
      await settle();
      store.failQueueInsert(1, table);
      await expect(deletePrivateNote(store.db, note.id)).rejects.toThrow(`Synthetic ${table} write failure`);
      expect(noteContent(note.id)).toEqual({ content: NOTE.content, deleted_at: null });
      expect(count("sync_queue", "table_name = 'private_notes' AND operation = 'UPDATE'")).toBe(0);
      expect(count("qf_sync_queue", "operation = 'DELETE'")).toBe(0);

      await deletePrivateNote(store.db, note.id);
      expect(noteContent(note.id)?.deleted_at).toEqual(expect.any(String));
      expect(count("sync_queue", "table_name = 'private_notes' AND operation = 'UPDATE'")).toBe(1);
      expect(count("qf_sync_queue", "operation = 'DELETE'")).toBe(1);
    },
  );

  it("still rejects an exact duplicate note without writing anything", async () => {
    await createPrivateNote(store.db, NOTE);
    await settle();
    const duplicate = await createPrivateNote(store.db, { ...NOTE, content: ` ${NOTE.content} ` }).catch(
      (error: unknown) => error,
    );
    expect(isDuplicatePrivateNoteError(duplicate)).toBe(true);
    expect(count("private_notes")).toBe(1);
    expect(count("sync_queue", "table_name = 'private_notes'")).toBe(1);
    expect(count("qf_sync_queue")).toBe(1);
  });
});

describe("RF-177 reviews, card actions and their upload queue", () => {
  const DECK = "synthetic-deck";
  const CARD = "2:255";
  const card = () => store.sql.prepare("SELECT * FROM study_cards WHERE id = ?").get(CARD) as StudyCardRow | undefined;

  it("saves neither the card nor its review log when the log's queue write fails, and notifies nobody", async () => {
    const original = await setStudyCardMarked(store.db, DECK, CARD, false);
    const queuedBefore = count("sync_queue");
    const heard = jest.fn();
    const unsubscribe = subscribeReviewActivity(heard);
    const transition = calculateReviewTransition({ card: original, rating: Rating.Good, reviewedAt: new Date() });
    store.failQueueInsert(2);

    await expect(persistReviewTransition({ db: store.db, cardId: CARD, transition })).rejects.toThrow(
      "Synthetic sync_queue write failure",
    );
    expect(card()?.reps).toBe(original.reps);
    expect(count("study_log")).toBe(0);
    expect(count("sync_queue")).toBe(queuedBefore);
    expect(heard).not.toHaveBeenCalled();

    await persistReviewTransition({ db: store.db, cardId: CARD, transition });
    expect(card()?.reps).toBe(transition.updatedCard.reps);
    expect(count("study_log")).toBe(1);
    expect(count("sync_queue", "table_name = 'study_log'")).toBe(1);
    expect(heard).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("does not revive a card deleted while being graded and reports StudyCardDeletedError (RF-181, RF-183)", async () => {
    const loaded = await setStudyCardMarked(store.db, DECK, CARD, false);
    await deleteStudyCard(store.db, DECK, CARD);
    const queuedBefore = count("sync_queue");
    const transition = calculateReviewTransition({ card: loaded, rating: Rating.Good, reviewedAt: new Date() });

    const caught = await persistReviewTransition({ db: store.db, cardId: CARD, transition }).catch((e: unknown) => e);
    expect(caught).toBeInstanceOf(StudyCardDeletedError);
    expect((caught as Error).message).toContain("This card was deleted");
    expect(card()?.deleted_at).toEqual(expect.any(String));
    expect(count("study_log")).toBe(0);
    expect(count("sync_queue")).toBe(queuedBefore);
  });

  it.each([
    ["suspend", () => setStudyCardSuspended(store.db, DECK, CARD, true, { requireLive: true })],
    ["bury", () => setStudyCardBuried(store.db, DECK, CARD, true, { requireLive: true })],
    ["mark", () => setStudyCardMarked(store.db, DECK, CARD, true, { requireLive: true })],
    ["reset", () => resetStudyCardProgress(store.db, DECK, CARD, { requireLive: true })],
    ["due date", () => setStudyCardDueDate(store.db, DECK, CARD, new Date("2030-01-01T00:00:00.000Z"), { requireLive: true })],
  ])("does not revive a card deleted during the session on %s (RF-183)", async (_label, actFn) => {
    await setStudyCardMarked(store.db, DECK, CARD, false);
    await deleteStudyCard(store.db, DECK, CARD);
    const queuedBefore = count("sync_queue");
    await expect(actFn()).rejects.toBeInstanceOf(StudyCardDeletedError);
    expect(card()?.deleted_at).toEqual(expect.any(String));
    expect(count("sync_queue")).toBe(queuedBefore);
  });

  it("still lets an action on a virtual smart-deck card restore an earlier deletion", async () => {
    await setStudyCardMarked(store.db, DECK, CARD, false);
    await deleteStudyCard(store.db, DECK, CARD);
    const marked = await setStudyCardMarked(store.db, DECK, CARD, true);
    expect(card()).toMatchObject({ deleted_at: null, marked_at: marked.marked_at });
  });

  it("creates no card when a first card action cannot be queued", async () => {
    store.failQueueInsert(2);
    await expect(setStudyCardSuspended(store.db, DECK, CARD, true)).rejects.toThrow("Synthetic sync_queue write failure");
    expect(card()).toBeUndefined();
    expect(count("sync_queue")).toBe(0);

    const suspended = await setStudyCardSuspended(store.db, DECK, CARD, true);
    expect(card()?.suspended_at).toBe(suspended.suspended_at);
    expect(count("sync_queue", "table_name = 'study_cards'")).toBe(2);
  });

  it("keeps a card when its deletion cannot be queued", async () => {
    await setStudyCardMarked(store.db, DECK, CARD, true);
    store.failQueueInsert(1);
    await expect(deleteStudyCard(store.db, DECK, CARD)).rejects.toThrow("Synthetic sync_queue write failure");
    expect(card()?.deleted_at).toBeNull();

    await deleteStudyCard(store.db, DECK, CARD);
    expect(card()?.deleted_at).toEqual(expect.any(String));
    expect(count("sync_queue", "operation = 'DELETE'")).toBe(1);
  });

  it("saves neither the meanings deck nor its card when the card cannot be queued", async () => {
    store.failQueueInsert(2);
    await expect(addMeaningCard(store.db, 2, 255, 1)).rejects.toThrow("Synthetic sync_queue write failure");
    expect([count("study_cards"), count("user_settings", "key = 'deck_meanings'"), count("sync_queue")]).toEqual([0, 0, 0]);

    await expect(addMeaningCard(store.db, 2, 255, 1)).resolves.toEqual({ created: true });
    await settle();
    expect(count("study_cards")).toBe(1);
    expect(count("user_settings", "key = 'deck_meanings'")).toBe(1);
    expect(count("sync_queue", "table_name IN ('study_cards', 'user_settings')")).toBe(2);
  });
});

describe("RF-178 smart decks and their upload queue", () => {
  const seedLegacyRetentionCard = () => {
    insertRow(
      store.sql,
      "study_cards",
      makeStudyCardRow("2:255", {
        deck_id: "legacy-deck",
        stability: 0,
        difficulty: 0,
        elapsed_days: 0,
        scheduled_days: 0,
        reps: 0,
        state: 0,
        last_review: null,
        updated_at: OLD,
      }),
    );
    putSetting(store.sql, "deck_legacy-deck", JSON.stringify({ id: "legacy-deck", createdAt: OLD }));
  };

  it("keeps the legacy deck when a migrated card cannot be queued, then migrates and queues it once", async () => {
    seedLegacyRetentionCard();
    store.failQueueInsert(1);
    await expect(migrateLegacyRetentionDecks(store.db)).rejects.toThrow("Synthetic sync_queue write failure");
    expect(count("study_cards", "id = '2:255' AND deck_id = 'legacy-deck'")).toBe(1);
    expect(count("user_settings", "key = 'deck_legacy-deck'")).toBe(1);
    expect(count("sync_queue")).toBe(0);

    await expect(migrateLegacyRetentionDecks(store.db)).resolves.toBe(1);
    expect(count("study_cards", `id = '2:255' AND deck_id = '${SMART_DECK_IDS.retention}'`)).toBe(1);
    expect(count("user_settings", "key = 'deck_legacy-deck'")).toBe(0);
    expect(count("sync_queue", "table_name = 'study_cards' AND operation = 'UPDATE'")).toBe(1);
    expect(count("sync_queue", "table_name = 'user_settings' AND row_id = 'deck_legacy-deck'")).toBe(1);
  });

  it("keeps the legacy deck setting when its tombstone cannot be queued", async () => {
    seedLegacyRetentionCard();
    store.failQueueInsert(2);
    await expect(migrateLegacyRetentionDecks(store.db)).rejects.toThrow("Synthetic sync_queue write failure");
    expect(count("study_cards", "deck_id = 'legacy-deck'")).toBe(1);
    expect(count("user_settings", "key = 'deck_legacy-deck'")).toBe(1);
    expect(count("sync_queue")).toBe(0);
  });

  it("creates no smart-deck cards when one cannot be queued, then creates and queues each once", async () => {
    for (const ayah of [1, 2, 3]) {
      store.sql.prepare("INSERT INTO qiraat_encyclopedia (surah, ayah, text) VALUES (2, ?, 'synthetic qiraat')").run(ayah);
    }
    store.failQueueInsert(2);
    await expect(materializeSmartDeckCards(store.db, SMART_DECK_IDS.qiraat, 3, 3)).rejects.toThrow(
      "Synthetic sync_queue write failure",
    );
    expect(count("study_cards")).toBe(0);
    expect(count("sync_queue")).toBe(0);

    await expect(materializeSmartDeckCards(store.db, SMART_DECK_IDS.qiraat, 3, 3)).resolves.toBe(3);
    expect(count("study_cards", `deck_id = '${SMART_DECK_IDS.qiraat}'`)).toBe(3);
    expect(count("sync_queue", "table_name = 'study_cards' AND operation = 'INSERT'")).toBe(3);
  });

  it("stamps a smart-deck card created again over a deletion from a clock running ahead after that deletion", async () => {
    const ahead = "2099-01-15T10:00:00.000Z";
    store.sql.prepare("INSERT INTO qiraat_encyclopedia (surah, ayah, text) VALUES (2, 1, 'synthetic qiraat')").run();
    await expect(materializeSmartDeckCards(store.db, SMART_DECK_IDS.qiraat, 1, 1)).resolves.toBe(1);
    const { id } = store.sql.prepare("SELECT id FROM study_cards").get() as { id: string };
    store.sql.prepare("UPDATE study_cards SET deleted_at = ?, updated_at = ? WHERE id = ?").run(ahead, ahead, id);

    await expect(materializeSmartDeckCards(store.db, SMART_DECK_IDS.qiraat, 1, 1)).resolves.toBe(1);
    const row = store.sql.prepare("SELECT updated_at, deleted_at FROM study_cards WHERE id = ?").get(id) as {
      updated_at: string;
      deleted_at: string | null;
    };
    expect(row.deleted_at).toBeNull();
    expect(Date.parse(row.updated_at)).toBeGreaterThan(Date.parse(ahead));
    const upload = store.sql
      .prepare("SELECT data FROM sync_queue WHERE table_name = 'study_cards' AND row_id = ? ORDER BY id DESC LIMIT 1")
      .get(id) as { data: string };
    expect(JSON.parse(upload.data).updated_at).toBe(row.updated_at);
  });
});

describe("RF-172 user setting writes and their upload queue", () => {
  const queued = () =>
    store.sql
      .prepare("SELECT operation, row_id FROM sync_queue ORDER BY id")
      .all()
      .map((r) => `${r.operation}:${r.row_id}`);
  const deckFilterKeys = () =>
    store.sql
      .prepare("SELECT key FROM user_settings WHERE key LIKE 'smart_deck_filter_%' ORDER BY key")
      .all()
      .map((r) => String(r.key));

  beforeEach(() => putSetting(store.sql, "daily_review_limit", "20"));

  it("keeps the first launch and earliest visit end locally across remounts, background and restart", async () => {
    const launch = new Date(OLD);
    const background = new Date(launch.getTime() + 90_000);
    const nextLaunch = new Date(launch.getTime() + 3_600_000);
    await recordFirstVisit(store.db, launch);
    await recordFirstVisit(store.db, launch);
    await recordFirstVisitEnd(store.db, background);
    await recordFirstVisit(store.db, nextLaunch);
    expect(store.sql.prepare("SELECT key, at FROM engagement_log ORDER BY at").all()).toEqual([
      { key: "first_launch", at: launch.toISOString() },
      { key: "first_run_end", at: background.toISOString() },
    ]);
    expect(queued()).toEqual([]);
    store.sql.exec("DELETE FROM engagement_log");
    await recordFirstVisit(store.db, nextLaunch);
    expect(count("engagement_log")).toBe(0);
  });

  it("closes an interrupted first visit at the next startup and excludes an existing completion", async () => {
    await writeUserSetting(store.db, "onboarding_completed", "true");
    await recordFirstVisit(store.db, new Date(OLD));
    expect(count("engagement_log")).toBe(0);
    store.sql.exec("DELETE FROM user_settings WHERE key = 'onboarding_completed'");
    await recordFirstVisit(store.db, new Date(OLD));
    const restart = new Date("2026-01-02T00:00:00Z");
    await recordFirstVisit(store.db, restart);
    expect(store.sql.prepare("SELECT at FROM engagement_log WHERE key = 'first_run_end'").get()?.at).toBe(
      restart.toISOString(),
    );
  });

  it("derives the revision profile only from a review-only plan and known full coverage", async () => {
    await writeHifzPlan(store.db, { ...DEFAULT_HIFZ_PLAN, method: "review_only" });
    expect((await readHabitSettings(store.db)).hafiz).toBe(false);
    await writeUserSetting(store.db, "habit_declared_whole_quran", "true");
    expect((await readHabitSettings(store.db)).hafiz).toBe(true);
    await writeHifzPlan(store.db, { ...DEFAULT_HIFZ_PLAN, method: "standard" });
    expect((await readHabitSettings(store.db)).hafiz).toBe(false);
    expect(queued()).not.toContain("UPDATE:hafiz");
  });

  it("commits the child's profile and completion together, keeping the profile and Arabic address on this device", async () => {
    store.failQueueInsert(2);
    await expect(completeOnboarding(store.db, "child", "f")).rejects.toThrow();
    expect(setting(PROFILE_KEY)).toBeUndefined();
    expect(setting("device_engagement_address")).toBeUndefined();
    expect(queued()).toEqual([]);

    await completeOnboarding(store.db, "child", "f");
    expect(setting("device_engagement_address")).toBe("f");
    expect(setting(PROFILE_KEY)).toBe("child");
    expect((await readHabitSettings(store.db)).profile).toBe("child");
    expect(setting("onboarding_completed")).toBe("true");
    expect(isSyncableUserSetting(PROFILE_KEY)).toBe(false);
    expect(queued()).toEqual([`UPDATE:${ENGAGEMENT_ONBOARDING_KEY}`, "UPDATE:onboarding_completed"]);

    await completeOnboarding(store.db, null, null);
    expect(setting("device_engagement_address")).toBe("f");
    expect(setting(PROFILE_KEY)).toBe("child");
    expect(queued().some((entry) => entry.includes("profile"))).toBe(false);
  });

  it("moves an earlier synced profile to this device, drops its upload and deletes the server copy", async () => {
    putSetting(store.sql, LEGACY_PROFILE_KEY, "child");
    await enqueueSync(store.db, "user_settings", "UPDATE", LEGACY_PROFILE_KEY, {
      key: LEGACY_PROFILE_KEY,
      value: "child",
      updated_at: OLD,
      deleted_at: null,
    });
    expect(queued()).toEqual([`UPDATE:${LEGACY_PROFILE_KEY}`]);

    await keepProfileOnDevice(store.db);
    expect(setting(PROFILE_KEY)).toBe("child");
    expect(setting(LEGACY_PROFILE_KEY)).toBeUndefined();
    expect(queued()).toEqual([`DELETE:${LEGACY_PROFILE_KEY}`]);
    expect((await readHabitSettings(store.db)).profile).toBe("child");

    await keepProfileOnDevice(store.db);
    expect(queued()).toEqual([`DELETE:${LEGACY_PROFILE_KEY}`]);

    await writeUserSetting(store.db, PROFILE_KEY, "self");
    putSetting(store.sql, LEGACY_PROFILE_KEY, "child");
    await keepProfileOnDevice(store.db);
    expect(setting(PROFILE_KEY)).toBe("self");
    expect(setting(LEGACY_PROFILE_KEY)).toBeUndefined();
    expect(queued()).toEqual([`DELETE:${LEGACY_PROFILE_KEY}`]);
  });

  it("rolls back a syncable setting write or tombstone when its queue write fails, then succeeds on retry", async () => {
    store.failQueueInsert(1);
    await expect(writeUserSetting(store.db, "daily_review_limit", "30")).rejects.toThrow(
      "Synthetic sync_queue write failure",
    );
    expect(setting("daily_review_limit")).toBe("20");
    expect(queued()).toEqual([]);

    await writeUserSetting(store.db, "daily_review_limit", "30");
    expect(setting("daily_review_limit")).toBe("30");
    expect(queued()).toEqual(["UPDATE:daily_review_limit"]);

    store.failQueueInsert(1);
    await expect(deleteUserSetting(store.db, "daily_review_limit")).rejects.toThrow("Synthetic sync_queue write failure");
    expect(setting("daily_review_limit")).toBe("30");
    expect(queued()).toEqual(["UPDATE:daily_review_limit"]);

    await deleteUserSetting(store.db, "daily_review_limit");
    expect(setting("daily_review_limit")).toBeUndefined();
    expect(queued()).toEqual(["UPDATE:daily_review_limit", "DELETE:daily_review_limit"]);
  });

  it("saves local-only settings without queueing and queues plan, habit and onboarding settings (spec 7.6, ONB-05)", async () => {
    await writeUserSetting(store.db, "device_habit_grace_note_seen", "2026-11-12");
    await deleteUserSetting(store.db, "device_habit_grace_note_seen");
    await writeUserSetting(store.db, "notif_prayer_location", "{}");
    await writeUserSetting(store.db, "theme", "dark");
    expect(setting("theme")).toBe("dark");
    expect(queued()).toEqual([]);

    await writeUserSetting(store.db, "onboarding_completed", "true");
    await writeUserSetting(store.db, "hifz_minimum_wird", JSON.stringify({ pages: 1, minutes: 5 }));
    await writeUserSetting(store.db, "habit_week_start", "6");
    expect(queued()).toEqual(["UPDATE:onboarding_completed", "UPDATE:hifz_minimum_wird", "UPDATE:habit_week_start"]);
  });

  it("writes every deck filter or none when a later queue write fails", async () => {
    store.failQueueInsert(3);
    await expect(writeAllDecksFilter(store.db, { type: "all" })).rejects.toThrow("Synthetic sync_queue write failure");
    expect(deckFilterKeys()).toEqual([]);
    expect(queued()).toEqual([]);

    await writeAllDecksFilter(store.db, { type: "all" });
    const keys = deckFilterKeys();
    expect(keys.length).toBeGreaterThan(2);
    expect([...queued()].sort()).toEqual(keys.map((k) => `UPDATE:${k}`).sort());
    expect(new Set(keys.map(setting))).toEqual(new Set([JSON.stringify({ type: "all" })]));
  });
});

describe("RF-175 bookmarks, highlights and their upload queues", () => {
  const highlightColors = (surah: number, ayah: number) =>
    store.sql
      .prepare("SELECT color FROM highlights WHERE surah = ? AND ayah = ? AND deleted_at IS NULL ORDER BY id")
      .all(surah, ayah)
      .map((r) => String(r.color));
  const activeBookmarks = () => count("bookmarks", "deleted_at IS NULL");

  it.each(["sync_queue", "qf_sync_queue"] as const)(
    "adds no bookmark when its %s write fails, then bookmarks and queues once on retry",
    async (table) => {
      store.failQueueInsert(1, table);
      await expect(addBookmark(store.db, 2, 255)).rejects.toThrow(`Synthetic ${table} write failure`);
      expect([count("bookmarks"), count("sync_queue"), count("qf_sync_queue")]).toEqual([0, 0, 0]);

      await addBookmark(store.db, 2, 255);
      expect(activeBookmarks()).toBe(1);
      expect(count("sync_queue", "table_name = 'bookmarks'")).toBe(1);
      expect(count("qf_sync_queue")).toBe(1);
    },
  );

  it("keeps a bookmark when its removal cannot be queued", async () => {
    await addBookmark(store.db, 2, 255);
    store.failQueueInsert(1, "qf_sync_queue");
    await expect(removeBookmark(store.db, 2, 255)).rejects.toThrow("Synthetic qf_sync_queue write failure");
    expect(activeBookmarks()).toBe(1);
    expect(count("sync_queue", "table_name = 'bookmarks'")).toBe(1);

    await removeBookmark(store.db, 2, 255);
    expect(activeBookmarks()).toBe(0);
    expect(count("sync_queue", "table_name = 'bookmarks'")).toBe(2);
    expect(count("qf_sync_queue", "operation = 'DELETE'")).toBe(1);
  });

  it("highlights every range of a text selection or none of them", async () => {
    const refs = [
      { surah: 2, ayah: 255, wordPos: 1 },
      { surah: 2, ayah: 255, wordPos: 2 },
      { surah: 2, ayah: 256, wordPos: 1 },
    ];
    store.failQueueInsert(2);
    await expect(addHighlightsForSelectionRefs(store.db, refs, "yellow")).rejects.toThrow(
      "Synthetic sync_queue write failure",
    );
    expect(count("highlights")).toBe(0);
    expect(count("sync_queue")).toBe(0);

    await addHighlightsForSelectionRefs(store.db, refs, "yellow");
    expect(count("highlights")).toBe(2);
    expect(count("sync_queue", "table_name = 'highlights' AND operation = 'INSERT'")).toBe(2);
  });

  it("keeps an ayah's highlights when their deletion cannot be queued", async () => {
    await replaceAyahHighlight(store.db, 2, 255, "yellow");
    store.failQueueInsert(1);
    await expect(removeHighlightsForAyah(store.db, 2, 255)).rejects.toThrow("Synthetic sync_queue write failure");
    expect(highlightColors(2, 255)).toEqual(["yellow"]);
    expect(count("sync_queue", "operation = 'DELETE'")).toBe(0);

    await removeHighlightsForAyah(store.db, 2, 255);
    expect(highlightColors(2, 255)).toEqual([]);
    expect(count("sync_queue", "operation = 'DELETE'")).toBe(1);
  });

  it("changes or removes only the whole-ayah highlight and keeps word-range highlights", async () => {
    await addHighlightsForSelectionRefs(
      store.db,
      [{ surah: 2, ayah: 255, wordPos: 3 }, { surah: 2, ayah: 255, wordPos: 4 }],
      "blue",
    );
    await replaceAyahHighlight(store.db, 2, 255, "yellow");
    await replaceAyahHighlight(store.db, 2, 255, "green");
    expect(highlightColors(2, 255)).toEqual(["blue", "green"]);

    await removeHighlightsForAyah(store.db, 2, 255);
    expect(highlightColors(2, 255)).toEqual(["blue"]);
    expect(count("highlights", "word_start = 3 AND word_end = 4")).toBe(1);
  });

  it("erases exactly the chosen highlight rows with a queued tombstone each", async () => {
    await addHighlightsForSelectionRefs(store.db, [{ surah: 2, ayah: 255, wordPos: 1 }], "blue");
    await addHighlightsForSelectionRefs(store.db, [{ surah: 2, ayah: 256, wordPos: 2 }], "pink");
    const [first] = store.sql.prepare("SELECT id FROM highlights WHERE ayah = 255").all() as { id: number }[];
    await removeHighlightsByIds(store.db, [first.id]);
    expect(highlightColors(2, 255)).toEqual([]);
    expect(highlightColors(2, 256)).toEqual(["pink"]);
    expect(count("sync_queue", "table_name = 'highlights' AND operation = 'DELETE'")).toBe(1);
  });

  it("keeps the previous highlight when a color change cannot be queued", async () => {
    await replaceAyahHighlight(store.db, 2, 255, "yellow");
    store.failQueueInsert(2);
    await expect(replaceAyahHighlight(store.db, 2, 255, "green")).rejects.toThrow("Synthetic sync_queue write failure");
    expect(highlightColors(2, 255)).toEqual(["yellow"]);
    expect(count("sync_queue")).toBe(1);

    await replaceAyahHighlight(store.db, 2, 255, "green");
    expect(highlightColors(2, 255)).toEqual(["green"]);
  });

  it("reports a failed bookmark to the action bar instead of returning silently", async () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <OperationNoticeProvider ready>
        <SelectionProvider>{children}</SelectionProvider>
      </OperationNoticeProvider>
    );
    const { result } = renderHook(() => useSelection(), { wrapper });
    await act(async () => {
      await settle();
    });
    act(() => result.current.selectAyah(2, 255));
    store.failQueueInsert(1);

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.toggleBookmarkForSelection().catch((error: unknown) => error);
    });
    expect(outcome).toEqual(expect.objectContaining({ message: "Synthetic sync_queue write failure" }));
    expect(result.current.isBookmarked(2, 255)).toBe(false);
    expect(activeBookmarks()).toBe(0);
  });

  it("updates bookmarks optimistically, serializes rapid double-taps, and refreshes on 0-row account restore", async () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <OperationNoticeProvider ready>
        <SelectionProvider>{children}</SelectionProvider>
      </OperationNoticeProvider>
    );
    const { result } = renderHook(() => useSelection(), { wrapper });
    await act(async () => {
      await settle();
    });
    act(() => result.current.selectAyah(2, 255));

    // Rapid double-tap toggles add -> remove in serialized order, ending unbookmarked.
    await act(async () => {
      const first = result.current.toggleBookmark!(2, 255);
      const second = result.current.toggleBookmark!(2, 255);
      expect(await Promise.all([first, second])).toEqual(["added", "removed"]);
    });
    expect(result.current.isBookmarked(2, 255)).toBe(false);
    expect(activeBookmarks()).toBe(0);

    // An account restore with pulled=0 (e.g., local data replaced) refreshes bookmarks from SQLite.
    await addBookmark(store.db, 1, 1);
    expect(result.current.isBookmarked(1, 1)).toBe(false);
    await act(async () => {
      emitSyncCompleted({ pushed: 0, pulled: 0, restoreCompleted: true });
      await settle();
    });
    expect(result.current.isBookmarked(1, 1)).toBe(true);
  });
});
