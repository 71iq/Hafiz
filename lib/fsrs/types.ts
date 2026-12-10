import type { StepUnit } from "ts-fsrs";

/**
 * Persisted values of study_cards.tier (local SQLite and server CHECK constraint).
 * Domain code maps to plain tier names via storedTier / tierFromStored in lib/hifz/tiers.ts.
 */
export const STORED_TIERS = ["sabaq", "sabqi", "manzil", "manzil.needs_work", "manzil.unverified"] as const;
export type StoredTier = (typeof STORED_TIERS)[number];

export type SurahAyahRange = { surah: number; ayahStart: number; ayahEnd: number };

export interface StudyCardRow {
  id: string; // ayah "2:255", word "word:2:255:4", or built-in smart deck id
  deck_id: string;
  due: string;
  stability: number;
  difficulty: number;
  elapsed_days: number;
  scheduled_days: number;
  learning_steps: number;
  reps: number;
  lapses: number;
  state: number; // State enum: 0=New, 1=Learning, 2=Review, 3=Relearning
  last_review: string | null;
  suspended_at: string | null;
  buried_until: string | null;
  marked_at: string | null;
  created_at: string;
  updated_at: string;
  deleted_at?: string | null;
  /** Cached hifz tier of a page card (TIER-01), as saved (see storedTier). Derived from history, never the source of truth. */
  tier?: StoredTier | null;
  tier_changed_at?: string | null;
}

export type DeckCardListItem = StudyCardRow & {
  reference: string;
  title: string;
  subtitle: string;
  /** The Arabic interface's title and subtitle: Arabic surah names and Arabic-Indic references. */
  titleAr: string;
  subtitleAr: string;
  preview: string;
  searchText: string;
  kind: "ayah" | "word" | "smart";
  isVirtual: boolean;
};

/** Test modes available in flashcard review */
export type TestMode =
  | "nextAyah"
  | "previousAyah"
  | "translation"
  | "tafseer"
  | "surahName";

export const ALL_TEST_MODES: TestMode[] = [
  "nextAyah",
  "previousAyah",
  "translation",
  "tafseer",
  "surahName",
];

export const DEFAULT_ENABLED_MODES: TestMode[] = [
  "nextAyah",
  "translation",
  "surahName",
];

export type WordTestMode = "wordMeaningArabic" | "wordMeaningTranslation";

export const ALL_WORD_TEST_MODES: WordTestMode[] = [
  "wordMeaningArabic",
  "wordMeaningTranslation",
];

export const DEFAULT_WORD_TEST_MODES: WordTestMode[] = [
  "wordMeaningArabic",
  "wordMeaningTranslation",
];

export const DEFAULT_DECK_DAILY_REVIEW_LIMIT = 20;
export const MIN_DECK_DAILY_REVIEW_LIMIT = 10;
export const DECK_DAILY_REVIEW_LIMIT_STEP = 10;
export const DEFAULT_DECK_NEW_CARD_LIMIT = 20;
export const MIN_DECK_NEW_CARD_LIMIT = 0;
export const DECK_NEW_CARD_LIMIT_STEP = 5;
export const DEFAULT_DECK_REQUEST_RETENTION = 0.95;
export const MIN_DECK_REQUEST_RETENTION = 0.8;
export const MAX_DECK_REQUEST_RETENTION = 0.99;
export const DECK_REQUEST_RETENTION_STEP = 0.01;
export const DEFAULT_DECK_MAXIMUM_INTERVAL = 365;
export const MIN_DECK_MAXIMUM_INTERVAL = 30;
export const MAX_DECK_MAXIMUM_INTERVAL = 3650;
export const DECK_MAXIMUM_INTERVAL_STEP = 30;
export const DEFAULT_DECK_ENABLE_FUZZ = true;
export const DEFAULT_DECK_ENABLE_SHORT_TERM = true;
export type SchedulerStep = StepUnit;

export const DEFAULT_DECK_LEARNING_STEPS: SchedulerStep[] = ["1m", "10m"];
export const DEFAULT_DECK_RELEARNING_STEPS: SchedulerStep[] = ["10m"];

export type NewReviewOrder = "reviewsFirst" | "newFirst" | "mixed";
export type ReviewSortOrder = "due" | "oldest" | "newest" | "random";
export type NewCardSortOrder = "created" | "random";

export const ALL_NEW_REVIEW_ORDERS: NewReviewOrder[] = ["reviewsFirst", "newFirst", "mixed"];
export const ALL_REVIEW_SORT_ORDERS: ReviewSortOrder[] = ["due", "oldest", "newest", "random"];
export const ALL_NEW_CARD_SORT_ORDERS: NewCardSortOrder[] = ["created", "random"];
export const DEFAULT_NEW_REVIEW_ORDER: NewReviewOrder = "mixed";
export const DEFAULT_REVIEW_SORT_ORDER: ReviewSortOrder = "random";
export const DEFAULT_NEW_CARD_SORT_ORDER: NewCardSortOrder = "random";

export type DeckReviewSettings = {
  dailyReviewLimit: number;
  newCardsLimit: number;
  requestRetention: number;
  maximumInterval: number;
  enableFuzz: boolean;
  enableShortTerm: boolean;
  learningSteps: SchedulerStep[];
  relearningSteps: SchedulerStep[];
  newReviewOrder: NewReviewOrder;
  reviewSortOrder: ReviewSortOrder;
  newCardSortOrder: NewCardSortOrder;
  testModes: TestMode[];
  wordTestModes: WordTestMode[];
};
