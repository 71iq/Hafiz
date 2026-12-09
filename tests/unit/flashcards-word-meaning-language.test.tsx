import React from "react";
import { Dimensions } from "react-native";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import FlashcardSessionScreenWrapper from "@/app/flashcards/session";
import { isQuranPageFontLoaded, loadQuranPageFont, quranPageFontName } from "@/lib/fonts/loader";
import { loadReviewQueue } from "@/lib/fsrs/queries";
import { endReviewSession, startReviewSession } from "@/lib/fsrs/review-sessions";
import { State } from "@/lib/fsrs/scheduler";
import type { DeckReviewSettings, StudyCardRow } from "@/lib/fsrs/types";
import { strings } from "@/lib/i18n/strings";
import { readMeaningsSettings } from "@/lib/meanings/settings";
import { DirectionProvider } from "@/lib/ui/direction";
import { fetchWordMeaningAr, fetchWordText, fetchWordTranslation } from "@/lib/word/queries";
import { makeStudyCardRow } from "@/tests/jest/fsrs";
import { makeSettings } from "@/tests/jest/settings";

const mockDatabase = Object.freeze({
  identity: "word-lang-db",
  getFirstAsync: jest.fn(async (): Promise<unknown> => null),
  getAllAsync: async () => [],
  withTransactionAsync: async (task: (tx: unknown) => Promise<void>) => task(mockDatabase),
});
const mockSettings = makeSettings({ uiLanguage: "ar", audioFollow: true });
const mockNavigation = { getState: () => undefined, dispatch: jest.fn() };
const originalWindow = Dimensions.get("window");
const originalScreen = Dimensions.get("screen");

jest.mock("expo-router", () => ({
  router: { replace: jest.fn(), dismissTo: jest.fn() },
  useNavigation: () => mockNavigation,
  useLocalSearchParams: () => ({ deckId: "meanings-fixture" }),
}));
jest.mock("@react-navigation/native", () => ({
  ...jest.requireActual("@react-navigation/native"),
  usePreventRemove: () => undefined,
  useIsFocused: () => true,
}));
jest.mock("@/lib/database/provider", () => ({
  useDatabase: () => mockDatabase,
  useDatabaseStatus: () => ({ isReady: true, progress: null, error: null }),
}));
jest.mock("@/lib/settings/context", () => ({
  ...jest.requireActual("@/lib/settings/context"),
  SettingsProvider: ({ children }: { children: React.ReactNode }) => children,
  useSettings: () => mockSettings,
}));
jest.mock("@/lib/fonts/loader", () => ({
  isQuranPageFontLoaded: jest.fn(() => true),
  loadQuranPageFont: jest.fn(() => Promise.resolve()),
  quranPageFontName: jest.fn(() => "QCF2_fixture"),
  quranPageFontPaletteStyle: jest.fn(() => ({})),
  quranPageMarkerFontPaletteStyle: jest.fn(() => ({})),
}));
jest.mock("@/lib/fsrs/queries", () => ({
  deleteStudyCard: jest.fn(),
  getNextEligibleReviewDate: jest.fn(),
  publishReviewLogged: jest.fn(),
  putStudyLogRow: jest.fn(),
  loadReviewQueue: jest.fn(),
  resetStudyCardProgress: jest.fn(),
  setStudyCardBuried: jest.fn(),
  setStudyCardDueDate: jest.fn(),
  setStudyCardMarked: jest.fn(),
  setStudyCardSuspended: jest.fn(),
  putCardRow: jest.fn(),
  MUTASHABIHAT_DECK_ID: "mutashabihat",
  MEANINGS_DECK_ID: "meanings",
}));
jest.mock("@/lib/fsrs/review-sessions", () => ({
  startReviewSession: jest.fn(),
  recordSessionProgress: jest.fn(),
  endReviewSession: jest.fn(),
}));
jest.mock("@/lib/haptics", () => ({ hapticMedium: jest.fn(), hapticSuccess: jest.fn() }));
jest.mock("@/lib/achievements/queries", () => ({ recordAchievementEvent: jest.fn() }));
jest.mock("@/lib/word/queries", () => ({
  fetchWordMeaningAr: jest.fn(),
  fetchWordText: jest.fn(),
  fetchWordTranslation: jest.fn(),
}));
jest.mock("@/lib/meanings/settings", () => ({ readMeaningsSettings: jest.fn() }));

const deckSettings: DeckReviewSettings = {
  dailyReviewLimit: 20,
  newCardsLimit: 5,
  requestRetention: 0.95,
  maximumInterval: 365,
  enableFuzz: true,
  enableShortTerm: true,
  learningSteps: ["1m", "10m"],
  relearningSteps: ["10m"],
  newReviewOrder: "mixed",
  reviewSortOrder: "due",
  newCardSortOrder: "created",
  testModes: ["nextAyah", "translation", "surahName"],
  wordTestModes: ["wordMeaningArabic", "wordMeaningTranslation"],
};
const s = strings.ar;
const NO_ARABIC = { surah: 2, ayah: 4, word_pos: 2, word: null, meaning: null, source: null, custom_created_at: null };
const WITH_ARABIC = { ...NO_ARABIC, word: "يُؤْمِنُونَ", meaning: "يصدّقون", source: "bundled" };

beforeEach(() => {
  jest.resetAllMocks();
  const now = new Date().toISOString();
  mockDatabase.getFirstAsync.mockResolvedValue(null);
  jest.mocked(performance.now).mockImplementation(Date.now);
  jest.mocked(startReviewSession).mockReturnValue({ id: "s", kind: "cards", deckId: "meanings-fixture", startedAt: now, source: "app" } as never);
  jest.mocked(endReviewSession).mockResolvedValue(null);
  jest.mocked(isQuranPageFontLoaded).mockReturnValue(true);
  jest.mocked(loadQuranPageFont).mockResolvedValue();
  jest.mocked(quranPageFontName).mockReturnValue("QCF2_fixture");
  const dim = { width: 390, height: 844, scale: 1, fontScale: 1 };
  act(() => {
    Dimensions.set({ window: dim, screen: dim });
  });
  const card = makeStudyCardRow("word:2:4:2", {
    deck_id: "meanings-fixture",
    due: now,
    stability: 0,
    difficulty: 0,
    elapsed_days: 0,
    scheduled_days: 0,
    reps: 0,
    state: State.New,
    last_review: null,
    created_at: now,
    updated_at: now,
  }) as unknown as StudyCardRow;
  jest.mocked(loadReviewQueue).mockResolvedValue([{ card, settings: deckSettings }]);
  jest.mocked(fetchWordText).mockResolvedValue("يُؤْمِنُونَ");
  jest.mocked(fetchWordTranslation).mockResolvedValue({ word_arabic: null, translation_en: "believe", transliteration: "yu'minūna" } as never);
});

afterEach(() => {
  act(() => {
    Dimensions.set({ window: originalWindow, screen: originalScreen });
  });
});

it.each([
  ["Arabic only when the word has an Arabic meaning", "ar", WITH_ARABIC, { english: false, arabic: true, fallback: false }],
  ["English gloss when the word has no Arabic meaning", "ar", NO_ARABIC, { english: true, arabic: false, fallback: false }],
  ["English only for English meanings", "en", WITH_ARABIC, { english: true, arabic: false, fallback: false }],
] as const)("answers with %s", async (_label, language, arabic, expected) => {
  jest.mocked(readMeaningsSettings).mockResolvedValue({ language, level: 3, stored: { language: true, level: true } });
  jest.mocked(fetchWordMeaningAr).mockResolvedValue(arabic as never);
  const view = render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
      <DirectionProvider dir="rtl">
        <FlashcardSessionScreenWrapper />
      </DirectionProvider>
    </SafeAreaProvider>,
    { concurrentRoot: false },
  );
  await waitFor(() => expect(view.getByText(s.flashcardsReveal)).toBeTruthy(), { timeout: 15000 });
  fireEvent.press(view.getByText(s.flashcardsReveal));
  await waitFor(() => expect(view.queryByText(s.flashcardsReveal)).toBeNull());
  expect({
    english: view.queryAllByText("believe").length > 0,
    arabic: view.queryAllByText("يصدّقون").length > 0,
    fallback: view.queryAllByText(s.noWordMeaningFallback).length > 0,
  }).toEqual(expected);
});
