import React from "react";
import * as ReactNative from "react-native";
import { act, fireEvent, fireEventAsync, render, waitFor, within } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import FlashcardSessionScreenWrapper from "@/app/flashcards/session";
import { Card } from "@/components/ui/Card";
import { ResponsiveSheet } from "@/components/ui/ResponsiveOverlay";
import { recordAchievementEvent } from "@/lib/achievements/queries";
import { deleteUserSetting, writeUserSetting } from "@/lib/database/user-settings";
import { formatLocalDateInput, parseDueDateInput } from "@/lib/date";
import {
  isQuranPageFontLoaded,
  loadQuranPageFont,
  quranPageFontName,
  quranPageFontPaletteStyle,
  quranPageMarkerFontPaletteStyle,
} from "@/lib/fonts/loader";
import { StudyCardDeletedError } from "@/lib/fsrs/card-errors";
import {
  deleteStudyCard,
  getNextEligibleReviewDate,
  loadReviewQueue,
  publishReviewLogged,
  putCardRow,
  putStudyLogRow,
  resetStudyCardProgress,
  setStudyCardBuried,
  setStudyCardDueDate,
  setStudyCardMarked,
  setStudyCardSuspended,
} from "@/lib/fsrs/queries";
import { endReviewSession, recordSessionProgress, startReviewSession } from "@/lib/fsrs/review-sessions";
import { calculateReviewTransition } from "@/lib/fsrs/review-transition";
import { Rating, State } from "@/lib/fsrs/scheduler";
import { getSmartCardContent, type SmartCardContent, type SmartDeckRef } from "@/lib/fsrs/smart-decks";
import type { DeckReviewSettings, StudyCardRow } from "@/lib/fsrs/types";
import { addDays } from "@/lib/habit/dates";
import { loadHabitOverview, makeUpTarget, recordWirdProgress } from "@/lib/habit/queries";
import { hapticMedium } from "@/lib/haptics";
import { recordCleanRecitation } from "@/lib/hifz/errors";
import { readMemorizedAyahs } from "@/lib/hifz/memorized-ayahs";
import { strings, type UIStrings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";
import { readDhuhrResolver } from "@/lib/prayer/settings";
import { DAILY_SESSION_DECK_ID, loadDailyReviewQueue, readDailySessionDeckIds } from "@/lib/study/daily-queue";
import { DirectionProvider } from "@/lib/ui/direction";
import { deferred as createDeferred, type Deferred } from "@/tests/jest/async";
import { makeStudyCardRow } from "@/tests/jest/fsrs";
import { SE_TODAY, seOverview, seRun } from "@/tests/jest/session-end-fixture";
import { makeSettings } from "@/tests/jest/settings";
import { expectTextAlignStart, expectWritingDirection, flattenStyle } from "../rtl/rtl-test-utils";

const NativeModal = ReactNative.Modal;
const mockDatabase = Object.freeze({
  identity: "session-due-date-database",
  getFirstAsync: jest.fn(async (): Promise<unknown> => null),
  getAllAsync: async () => [],
  withTransactionAsync: async (task: (transaction: unknown) => Promise<void>) => task(mockDatabase),
});
const mockRouterReplace = jest.fn();

type RemoveAction = { type: string };
type PreventRemove = { prevent: boolean; callback: (options: { data: { action: RemoveAction } }) => void };
let mockPreventRemove: PreventRemove | null = null;
const mockNavigation = { getState: () => undefined, dispatch: jest.fn() };
const BACK: RemoveAction = { type: "GO_BACK" };
const EXIT: RemoveAction = { type: "REPLACE" };

function remove(action: RemoveAction): boolean {
  const guard = mockPreventRemove;
  if (!guard?.prevent) return false;
  const before = mockNavigation.dispatch.mock.calls.length;
  guard.callback({ data: { action } });
  return !mockNavigation.dispatch.mock.calls.slice(before).some(([dispatched]) => dispatched === action);
}
const back = () => remove(BACK);
const preventing = () => mockPreventRemove?.prevent ?? false;

const mockSettings = makeSettings({ uiLanguage: "ar", audioFollow: true });
const safeAreaMetrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } };
const originalWindowDimensions = ReactNative.Dimensions.get("window");
const originalScreenDimensions = ReactNative.Dimensions.get("screen");

let mockSessionParams: { deckId?: string; scope?: string } = { deckId: "fixture-session-deck" };
jest.mock("expo-router", () => ({
  router: { replace: (...args: unknown[]) => mockRouterReplace(...args), dismissTo: jest.fn() },
  useNavigation: () => mockNavigation,
  useLocalSearchParams: () => mockSessionParams,
}));
jest.mock("@/lib/study/daily-queue", () => ({
  ...jest.requireActual<typeof import("@/lib/study/daily-queue")>("@/lib/study/daily-queue"),
  loadDailyReviewQueue: jest.fn(),
  readDailySessionDeckIds: jest.fn(),
}));

const mockFocus = { focused: true, listeners: new Set<() => void>() };
jest.mock("@react-navigation/native", () => {
  const R = jest.requireActual<typeof import("react")>("react");
  return {
    ...jest.requireActual<typeof import("@react-navigation/native")>("@react-navigation/native"),
    usePreventRemove: (prevent: boolean, callback: PreventRemove["callback"]) => {
      mockPreventRemove = { prevent, callback };
    },
    useIsFocused: () =>
      R.useSyncExternalStore(
        (listener: () => void) => {
          mockFocus.listeners.add(listener);
          return () => mockFocus.listeners.delete(listener);
        },
        () => mockFocus.focused,
      ),
  };
});

jest.mock("@/lib/database/provider", () => ({
  useDatabase: () => mockDatabase,
  useDatabaseStatus: () => ({ isReady: true, progress: null, error: null }),
}));
jest.mock("@/lib/settings/context", () => {
  const actual = jest.requireActual<typeof import("@/lib/settings/context")>("@/lib/settings/context");
  return { ...actual, SettingsProvider: ({ children }: { children: React.ReactNode }) => children, useSettings: () => mockSettings, withThemeOpacity: actual.withThemeOpacity };
});
jest.mock("@/lib/fonts/loader", () => ({
  isQuranPageFontLoaded: jest.fn(() => false),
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
}));
jest.mock("@/lib/fsrs/smart-decks", () => ({
  getSmartCardContent: jest.fn(),
  SMART_DECK_IDS: jest.requireActual<typeof import("@/lib/fsrs/smart-decks")>("@/lib/fsrs/smart-decks").SMART_DECK_IDS,
}));
jest.mock("@/lib/hifz/memorized-ayahs", () => ({ ...jest.requireActual("@/lib/hifz/memorized-ayahs"), readMemorizedAyahs: jest.fn() }));
jest.mock("@/lib/habit/queries", () => ({ recordWirdProgress: jest.fn(), loadHabitOverview: jest.fn(), makeUpTarget: jest.fn() }));
jest.mock("@/lib/notifications/settings", () => ({
  ...jest.requireActual("@/lib/notifications/settings"),
  readReminderPrefs: async () => ({ anchor: { kind: "prayer", prayer: "fajr", offsetMinutes: 20 } }),
}));
jest.mock("@/lib/prayer/settings", () => ({ readDhuhrResolver: jest.fn(async () => () => null) }));
jest.mock("@/lib/hifz/errors", () => ({ insertRecitationErrors: jest.fn(), recordCleanRecitation: jest.fn() }));
jest.mock("@/lib/engagement/session-end-load", () => ({
  loadSessionEndContext: async () => null,
  rememberSessionSpeech: async () => undefined,
  rememberSessionPoolClip: async () => undefined,
  recordCelebrations: async () => undefined,
  rememberSessionNotes: async () => undefined,
  recordSessionOffer: async () => undefined,
  recordIntention: async () => undefined,
  postponeGoalOffer: async () => undefined,
  saveReason: async () => undefined,
}));
const fixtureSession = { id: "fixture-session", kind: "cards", deckId: "fixture-session-deck", startedAt: "2026-11-02T10:00:00.000Z", source: "app" } as const;
jest.mock("@/lib/fsrs/review-sessions", () => ({ startReviewSession: jest.fn(), recordSessionProgress: jest.fn(), endReviewSession: jest.fn() }));
jest.mock("@/lib/haptics", () => ({ hapticMedium: jest.fn(), hapticSuccess: jest.fn() }));
jest.mock("@/lib/achievements/queries", () => ({ recordAchievementEvent: jest.fn() }));
jest.mock("@/lib/database/user-settings", () => ({ deleteUserSetting: jest.fn(), writeUserSetting: jest.fn() }));
jest.mock("@/lib/word/queries", () => ({ fetchWordMeaningAr: jest.fn(), fetchWordText: jest.fn(), fetchWordTranslation: jest.fn() }));

const localDateWithOffset = (days: number) => {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + days);
  return d;
};

const makeStudyCard = (id: string, due: Date): StudyCardRow =>
  makeStudyCardRow(id, {
    deck_id: "fixture-session-deck", due: due.toISOString(), stability: 0, difficulty: 0, elapsed_days: 0,
    scheduled_days: 0, reps: 0, state: State.New, last_review: null, created_at: due.toISOString(), updated_at: due.toISOString(),
  }) as unknown as StudyCardRow;

const makeSmartRef = (groupId: string, surah: number, ayah: number): SmartDeckRef => ({
  groupId, sortOrder: 0, surah, ayah, surahNameAr: `Synthetic Surah ${surah}`, surahNameEn: `Synthetic Surah ${surah}`,
  tail5: null, textUthmani: `Synthetic text ${surah}:${ayah}`, textClean: `Synthetic clean ${surah}:${ayah}`,
  textQcf2: `synthetic-qcf2-${surah}-${ayah}`, v2Page: 7 + surah,
});

const firstCard = makeStudyCard("mutashabihat:fixture-one:0", localDateWithOffset(2));
const secondCard = makeStudyCard("mutashabihat:fixture-two:0", localDateWithOffset(5));
const firstCue = "First synthetic cue";
const secondCue = "Second synthetic cue";
const DIALOG_CLOSE_TIMEOUT_MS = 5000;
const firstRef = makeSmartRef("fixture-one", 2, 10);
const secondRef = makeSmartRef("fixture-two", 3, 20);
const firstSmartContent: SmartCardContent = { kind: "mutashabihat", cue: firstCue, targetRef: firstRef, refs: [firstRef, { ...makeSmartRef("fixture-one", 2, 12), sortOrder: 1 }] };
const secondSmartContent: SmartCardContent = { kind: "mutashabihat", cue: secondCue, targetRef: secondRef, refs: [secondRef, { ...makeSmartRef("fixture-two", 3, 22), sortOrder: 1 }] };
const firstDefaultAnswer = firstSmartContent.refs.map((r) => r.textUthmani).join("\n\n");
const smartContentById = new Map<string, SmartCardContent>([[firstCard.id, firstSmartContent], [secondCard.id, secondSmartContent]]);

const reviewSettings: DeckReviewSettings = {
  dailyReviewLimit: 2, newCardsLimit: 2, requestRetention: 0.95, maximumInterval: 365, enableFuzz: true, enableShortTerm: true,
  learningSteps: ["1m", "10m"], relearningSteps: ["10m"], newReviewOrder: "mixed", reviewSortOrder: "due",
  newCardSortOrder: "created", testModes: ["nextAyah", "translation", "surahName"], wordTestModes: ["wordMeaningArabic", "wordMeaningTranslation"],
};
const reviewQueue = (cards: StudyCardRow[], settings: DeckReviewSettings = reviewSettings) => cards.map((card) => ({ card, settings }));

type RenderedNode = ReturnType<ReturnType<typeof render>["getByText"]>;
type DirectCardAction = "suspend" | "bury" | "mark";
type ConfirmCardAction = "delete" | "reset";

function dialogButtons(modal: Parameters<typeof within>[0]) {
  const skip = new Set([strings.en.genericClose, strings.ar.genericClose, strings.en.cardAnswerUseDefault, strings.ar.cardAnswerUseDefault]);
  return within(modal).getAllByRole("button").filter((b) => !skip.has(b.props.accessibilityLabel));
}

function getTextButton(view: ReturnType<typeof render>, label: string): RenderedNode {
  let current: RenderedNode | null = view.getByText(label);
  while (current.parent) {
    current = current.parent;
    if (current.props.accessibilityState && typeof current.props.accessibilityState === "object") return current;
  }
  throw new Error(`No rendered button for ${label}`);
}

function configureSettings(language: "ar" | "en", isDark: boolean) {
  Object.assign(
    mockSettings,
    makeSettings({
      uiLanguage: language,
      effectiveTheme: isDark ? "dark" : "beige",
      theme: isDark ? "dark" : "beige",
      systemTheme: isDark ? "dark" : "white",
      audioFollow: true,
    }),
  );
}

const renderSession = () =>
  render(
    <SafeAreaProvider initialMetrics={safeAreaMetrics}>
      <DirectionProvider dir={mockSettings.isRTL ? "rtl" : "ltr"}>
        <FlashcardSessionScreenWrapper />
      </DirectionProvider>
    </SafeAreaProvider>,
    { concurrentRoot: false },
  );

function getVisibleModal(node: RenderedNode): RenderedNode {
  let modal: RenderedNode | null = node;
  while (modal && modal.type !== NativeModal) modal = modal.parent;
  if (!modal) throw new Error("The expected visible session modal was not rendered");
  expect(modal.props.visible).toBe(true);
  return modal;
}

function findVisibleModalByText(view: ReturnType<typeof render>, text: string): RenderedNode | null {
  for (const node of view.queryAllByText(text)) {
    let modal: RenderedNode | null = node;
    while (modal && modal.type !== NativeModal) modal = modal.parent;
    if (modal?.props.visible === true) return modal;
  }
  return null;
}

function getVisibleModalByText(view: ReturnType<typeof render>, text: string): RenderedNode {
  const modal = findVisibleModalByText(view, text);
  if (!modal) throw new Error(`No visible modal contains ${text}`);
  return modal;
}

async function openActionSheet(view: ReturnType<typeof render>, s: UIStrings, phase: "front" | "revealed", reveal = phase === "revealed", revealedAnswer: "default" | string = "default") {
  await waitFor(() => {
    expect(view.getByText(firstCue)).toBeTruthy();
    expect(view.getByRole("button", { name: s.cardActionsTitle })).toBeTruthy();
  });
  if (phase === "revealed" && reveal) {
    expect(view.getByText(s.flashcardsReveal)).toBeTruthy();
    fireEvent.press(getTextButton(view, s.flashcardsReveal));
    await waitFor(() => expect(view.getAllByText(s.smartDeckTargetAyah).length).toBeGreaterThan(0));
    expect(view.getByText(`${s.smartDeckComparisonCue}: ${firstCue}`)).toBeTruthy();
    expect(view.queryByText(s.flashcardsReveal)).toBeNull();
  } else if (phase === "front") {
    expect(view.getByText(s.flashcardsReveal)).toBeTruthy();
  } else {
    expect(view.getByText(revealedAnswer === "default" ? `${s.smartDeckComparisonCue}: ${firstCue}` : revealedAnswer)).toBeTruthy();
    expect(view.queryByText(s.flashcardsReveal)).toBeNull();
  }
  fireEvent.press(view.getByRole("button", { name: s.cardActionsTitle }));
  await waitFor(() => expect(view.getByText(s.cardActionsTitle)).toBeTruthy());
}

async function openDueDateEditor(view: ReturnType<typeof render>, s: UIStrings, phase: "front" | "revealed") {
  expect(view.queryByPlaceholderText(s.cardDueDatePlaceholder)).toBeNull();
  await openActionSheet(view, s, phase);
  fireEvent.press(view.getByRole("button", { name: s.cardSetDueDate }));
  await waitFor(() => expect(view.getByPlaceholderText(s.cardDueDatePlaceholder)).toBeTruthy());
  expect(view.queryByText(s.cardActionsTitle)).toBeNull();
  return view.getByPlaceholderText(s.cardDueDatePlaceholder);
}

async function openAnswerEditor(view: ReturnType<typeof render>, s: UIStrings, phase: "front" | "revealed", reveal = phase === "revealed", revealedAnswer: "default" | string = "default") {
  await openActionSheet(view, s, phase, reveal, revealedAnswer);
  fireEvent.press(view.getByRole("button", { name: s.cardEditAnswer }));
  await waitFor(() => expect(view.getByPlaceholderText(s.cardEditAnswerPlaceholder)).toBeTruthy());
  return view.getByPlaceholderText(s.cardEditAnswerPlaceholder);
}

const directLabel = (s: UIStrings, action: DirectCardAction) =>
  action === "suspend" ? s.cardSuspend : action === "bury" ? s.cardBury : s.cardMark;

async function openDirectCardAction(view: ReturnType<typeof render>, s: UIStrings, phase: "front" | "revealed", action: DirectCardAction) {
  await openActionSheet(view, s, phase);
  fireEvent.press(view.getByRole("button", { name: directLabel(s, action) }));
}

async function openConfirmCardAction(view: ReturnType<typeof render>, s: UIStrings, phase: "front" | "revealed", action: ConfirmCardAction) {
  await openActionSheet(view, s, phase);
  fireEvent.press(view.getByRole("button", { name: action === "delete" ? s.cardDelete : s.cardResetProgress }));
  return getVisibleModalByText(view, action === "delete" ? s.cardDeleteConfirm : s.cardResetConfirm);
}

async function withExpectedWarn<T>(failure: Error, d: Deferred<T>, run: () => Promise<void>) {
  const expected: [string, Error] = ["[FlashcardSession] Card action failed:", failure];
  const origWarn = console.warn;
  const spy = jest.spyOn(console, "warn").mockImplementation((...args) => {
    if (!(args.length === 2 && args[0] === expected[0] && args[1] === expected[1])) origWarn(...args);
  });
  try {
    try {
      await run();
    } finally {
      d.reject(failure);
      await act(async () => { await d.promise.catch(() => undefined); });
    }
    expect(spy.mock.calls).toEqual([expected]);
  } finally {
    spy.mockRestore();
  }
}

const rejectDeferred = async <T,>(d: Deferred<T>, failure: Error) => {
  d.reject(failure);
  await act(async () => { await d.promise.catch(() => undefined); });
};

const expectTwoDisabledDialogButtons = (modal: RenderedNode) =>
  expect(dialogButtons(modal).filter((b) => b.props.accessibilityState?.disabled === true)).toHaveLength(2);

const expectTwoEnabledDialogButtons = (modal: RenderedNode) => {
  const buttons = dialogButtons(modal);
  expect(buttons).toHaveLength(2);
  for (const b of buttons) expect(b.props.accessibilityState?.disabled).toBe(false);
};

function expectNoUnrelatedCardActionServiceCalls() {
  for (const fn of [
    setStudyCardSuspended, setStudyCardBuried, setStudyCardMarked, setStudyCardDueDate,
    recordSessionProgress, putStudyLogRow, putCardRow, recordAchievementEvent,
    endReviewSession, mockRouterReplace, getNextEligibleReviewDate, loadHabitOverview,
  ]) expect(fn).not.toHaveBeenCalled();
}
function expectNoUnrelatedCardActionCalls() {
  expectNoUnrelatedCardActionServiceCalls();
  expect(writeUserSetting).not.toHaveBeenCalled();
  expect(deleteUserSetting).not.toHaveBeenCalled();
}

function expectPhaseVisible(view: ReturnType<typeof render>, s: UIStrings, phase: "front" | "revealed") {
  if (phase === "front") {
    expect(view.getByText(s.flashcardsReveal)).toBeTruthy();
  } else {
    expect(view.getAllByText(s.smartDeckTargetAyah).length).toBeGreaterThan(0);
    expect(view.getByText(`${s.smartDeckComparisonCue}: ${firstCue}`)).toBeTruthy();
    expect(view.queryByText(s.flashcardsReveal)).toBeNull();
  }
}

describe("Flashcard session due-date editor characterization", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    mockSessionParams = { deckId: "fixture-session-deck" };
    mockPreventRemove = null;
    mockDatabase.getFirstAsync.mockResolvedValue(null);
    jest.mocked(startReviewSession).mockReturnValue(fixtureSession);
    jest.mocked(recordSessionProgress).mockResolvedValue({} as never);
    jest.mocked(endReviewSession).mockResolvedValue(null);
    jest.mocked(loadHabitOverview).mockResolvedValue(null as never);
    jest.mocked(recordWirdProgress).mockResolvedValue({ kind: "none" });
    jest.mocked(makeUpTarget).mockResolvedValue(null);
    jest.mocked(readDhuhrResolver).mockResolvedValue(() => null);
    jest.mocked(recordCleanRecitation).mockResolvedValue(0);
    jest.mocked(performance.now).mockImplementation(Date.now);
    configureSettings("ar", false);
    ReactNative.Dimensions.set({ window: { width: 390, height: 844, scale: 1, fontScale: 1 }, screen: { width: 390, height: 844, scale: 1, fontScale: 1 } });
    jest.mocked(loadReviewQueue).mockResolvedValue(reviewQueue([firstCard, secondCard]));
    jest.mocked(getSmartCardContent).mockImplementation(async (_db, cardId) => smartContentById.get(cardId) ?? null);
    jest.mocked(readMemorizedAyahs).mockResolvedValue(null);
    jest.mocked(setStudyCardDueDate).mockResolvedValue(firstCard);
    jest.mocked(loadQuranPageFont).mockResolvedValue();
    jest.mocked(isQuranPageFontLoaded).mockReturnValue(true);
    jest.mocked(quranPageFontName).mockReturnValue("QCF2_fixture");
    jest.mocked(quranPageFontPaletteStyle).mockReturnValue({});
    jest.mocked(quranPageMarkerFontPaletteStyle).mockReturnValue({});
  });

  afterEach(() => {
    act(() => { ReactNative.Dimensions.set({ window: originalWindowDimensions, screen: originalScreenDimensions }); });
    jest.restoreAllMocks();
  });

  it("keeps a finite React Native clock after fixture mock reset", () => {
    expect(Number.isFinite(performance.now())).toBe(true);
  });

  it.each([["scope=daily", { scope: "daily" }], ["the bare route", {}]] as const)(
    "opens today's daily session for %s under the daily deck id",
    async (_label, params) => {
      mockSessionParams = params;
      jest.mocked(loadDailyReviewQueue).mockResolvedValue(reviewQueue([firstCard, secondCard]));
      jest.mocked(readDailySessionDeckIds).mockResolvedValue([]);
      const view = renderSession();
      await waitFor(() => expect(view.getByText(firstCue)).toBeTruthy());
      expect(loadDailyReviewQueue).toHaveBeenCalledTimes(1);
      expect(loadReviewQueue).not.toHaveBeenCalled();
      expect(startReviewSession).toHaveBeenCalledWith("cards", { deckId: DAILY_SESSION_DECK_ID });
    },
  );

  it("opens one deck alone, never under the daily deck id", async () => {
    const view = renderSession();
    await waitFor(() => expect(view.getByText(firstCue)).toBeTruthy());
    expect(loadDailyReviewQueue).not.toHaveBeenCalled();
    expect(startReviewSession).toHaveBeenCalledWith("cards", { deckId: "fixture-session-deck" });
  });

  it("reveals next ayah first, filters comparisons by memorized ayahs, and handles surahEnd & account switch", async () => {
    configureSettings("en", true);
    const s = strings.en;
    const nextAyah = { ...makeSmartRef("fixture-one", 2, 11), v2Page: firstRef.v2Page + 1 };
    const related = [2, 3, 4].map((surah, i) => ({ ...makeSmartRef("fixture-one", surah, 15), sortOrder: i + 1, textQcf2: "" }));
    jest.mocked(readMemorizedAyahs).mockResolvedValue(new Set(["2:10", "3:15"]));
    jest.mocked(getSmartCardContent).mockResolvedValueOnce({
      ...firstSmartContent, refs: [firstRef, ...related], answerKind: "nextAyah", nextAyah,
      promptContextQcf2: "previous-glyph previous-marker", promptContextUthmani: "Previous ayah", promptContextV2Page: 8,
    });
    const view = renderSession();
    expect(await view.findByText(s.smartDeckNextAyahPrompt)).toBeTruthy();
    expect(view.getByLabelText("Previous ayah")).toBeTruthy();
    expect(view.queryByLabelText(nextAyah.textUthmani)).toBeNull();
    expect(readMemorizedAyahs).toHaveBeenCalledTimes(1);
    fireEvent.press(getTextButton(view, s.flashcardsReveal));
    expect(await view.findByLabelText(nextAyah.textUthmani)).toBeTruthy();
    expect(quranPageFontName).toHaveBeenCalledWith(mockSettings.quranRenderFontStyle, nextAyah.v2Page);
    expect(view.getByText("2:11")).toBeTruthy();
    expect(view.getAllByRole("header").map((h) => h.props.children)).toEqual([s.nextAyah, s.smartDeckTargetAyah, s.smartDeckRelatedAyahs]);
    expect(view.queryByText(related[0].textUthmani)).toBeNull();
    expect(view.getByText(related[1].textUthmani)).toBeTruthy();
    expect(view.queryByText(related[2].textUthmani)).toBeNull();
    const editor = await openAnswerEditor(view, s, "revealed", false);
    expect(editor.props.value).toBe([nextAyah, firstRef, related[1]].map((r) => r.textUthmani).join("\n\n"));
    view.unmount();

    // Account switch reloads memorized ayahs
    const { useAuthStore } = jest.requireActual<typeof import("@/lib/auth/store")>("@/lib/auth/store");
    const { emitSyncCompleted } = jest.requireActual<typeof import("@/lib/sync/events")>("@/lib/sync/events");
    const rel2 = [3, 4].map((surah, i) => ({ ...makeSmartRef("fixture-one", surah, 15), sortOrder: i + 1, textQcf2: "" }));
    jest.mocked(readMemorizedAyahs).mockResolvedValue(new Set(["2:10", "3:15"]));
    jest.mocked(getSmartCardContent).mockResolvedValue({ ...firstSmartContent, refs: [firstRef, ...rel2] });
    const before = useAuthStore.getState().user;
    act(() => useAuthStore.setState({ user: { id: "fixture-a" } as never }));
    try {
      const v2 = renderSession();
      await v2.findByText(firstCue);
      await act(async () => {
        jest.mocked(readMemorizedAyahs).mockResolvedValue(new Set(["2:10", "4:15"]));
        useAuthStore.setState({ user: { id: "fixture-b" } as never });
        emitSyncCompleted({ pushed: 0, pulled: 2, accountRestored: true, localDataReplaced: true, restoreCompleted: true });
      });
      await v2.findByText(firstCue);
      fireEvent.press(getTextButton(v2, s.flashcardsReveal));
      expect(await v2.findByText(rel2[1].textUthmani)).toBeTruthy();
      expect(v2.queryByText(rel2[0].textUthmani)).toBeNull();
      v2.unmount();
    } finally {
      act(() => useAuthStore.setState({ user: before }));
    }

    // surahEnd in Arabic with Unicode context
    configureSettings("ar", false);
    const ar = strings.ar;
    const target = { ...makeSmartRef("end", 1, 7), surahNameAr: "الفاتحة" };
    jest.mocked(readMemorizedAyahs).mockResolvedValue(null);
    jest.mocked(getSmartCardContent).mockResolvedValue({
      ...firstSmartContent, targetRef: target, refs: [target, { ...firstRef, sortOrder: 1 }], answerKind: "surahEnd",
      promptContextUthmani: "Previous ayah", promptUthmani: target.textUthmani, promptQcf2: "front-glyph",
    });
    const v3 = renderSession();
    expect(await v3.findByText(ar.smartDeckNextAyahPrompt)).toBeTruthy();
    expect(v3.getByText("Previous ayah")).toBeTruthy();
    expect(v3.getByLabelText(target.textUthmani)).toBeTruthy();
    fireEvent.press(getTextButton(v3, ar.flashcardsReveal));
    expect(await v3.findByRole("header", { name: "نهاية سورة الفاتحة" })).toBeTruthy();
    expect(v3.queryByRole("header", { name: ar.nextAyah })).toBeNull();
    expect(v3.getByRole("header", { name: ar.smartDeckRelatedAyahs })).toBeTruthy();
  });

  it("characterizes Arabic light due-date validation, input options, sheet sizing, cancel and reopen", async () => {
    const s = strings.ar;
    const view = renderSession();
    const input = await openDueDateEditor(view, s, "front");
    expect(input.props).toMatchObject({
      value: formatLocalDateInput(new Date(firstCard.due)), keyboardType: "numbers-and-punctuation",
      autoCapitalize: "none", autoCorrect: false, placeholder: s.cardDueDatePlaceholder, placeholderTextColor: "#b9a085",
    });
    expect(input.props.className).toContain("min-h-12 rounded-2xl bg-surface-low dark:bg-surface-dark-low");
    expect(flattenStyle(input.props.style)).toMatchObject({ fontFamily: "Manrope_500Medium", fontSize: 16 });
    expectTextAlignStart(input, "rtl");
    expectWritingDirection(input, "ltr");
    expect(loadQuranPageFont).not.toHaveBeenCalled();

    const editorSheet = view.UNSAFE_getAllByType(ResponsiveSheet).find((n) => n.props.maxWidth === 420 && n.props.maxHeight === 400);
    expect(editorSheet?.props).toMatchObject({ maxWidth: 420, maxHeight: 400, avoidKeyboard: true });
    const renderedSheet = view.UNSAFE_getAllByType(ReactNative.Animated.View).find((n) => flattenStyle(n.props.style).maxHeight === 400);
    expect(flattenStyle(renderedSheet?.props.style)).toMatchObject({ width: 390, maxHeight: 400 });
    expect(view.UNSAFE_getAllByType(ReactNative.KeyboardAvoidingView)).not.toHaveLength(0);

    fireEvent.changeText(input, "not-a-date");
    fireEvent.press(getTextButton(view, s.cardSaveDueDate));
    await waitFor(() => expect(view.getByText(s.cardDueDateInvalid)).toBeTruthy());
    expect(setStudyCardDueDate).not.toHaveBeenCalled();
    expect(hapticMedium).not.toHaveBeenCalled();

    fireEvent.changeText(input, formatLocalDateInput(localDateWithOffset(-2)));
    expect(view.getByText(s.cardDueDateInvalid)).toBeTruthy();
    fireEvent.press(getTextButton(view, s.cardSaveDueDate));
    await waitFor(() => expect(view.getByText(s.cardDueDatePast)).toBeTruthy());
    expect(view.queryByText(s.cardDueDateInvalid)).toBeNull();
    expect(setStudyCardDueDate).not.toHaveBeenCalled();
    expect(hapticMedium).not.toHaveBeenCalled();

    fireEvent.press(getTextButton(view, s.flashcardsCancel));
    await waitFor(() => expect(view.queryByPlaceholderText(s.cardDueDatePlaceholder)).toBeNull());
    expect(view.getByText(firstCue)).toBeTruthy();
    expect(mockRouterReplace).not.toHaveBeenCalled();

    const reopened = await openDueDateEditor(view, s, "front");
    expect(reopened.props.value).toBe(formatLocalDateInput(new Date(firstCard.due)));
    expect(view.queryByText(s.cardDueDatePast)).toBeNull();
    expect(loadQuranPageFont).not.toHaveBeenCalled();
  });

  it("characterizes English dark busy guards, haptics, due-date persistence and real advance", async () => {
    configureSettings("en", true);
    const s = strings.en;
    const view = renderSession();
    const input = await openDueDateEditor(view, s, "front");
    expect(input.props.placeholderTextColor).toBe("#737373");
    expect(input.props.className).toContain("text-charcoal dark:text-neutral-100");
    expect(flattenStyle(input.props.style)).toMatchObject({ fontFamily: "Manrope_500Medium", fontSize: 16 });
    expectTextAlignStart(input, "ltr");
    expectWritingDirection(input, "ltr");

    const saveDateKey = formatLocalDateInput(localDateWithOffset(9));
    const parsed = parseDueDateInput(saveDateKey);
    if (!parsed.ok) throw new Error("Valid future date required");
    const d = createDeferred<StudyCardRow>();
    jest.mocked(setStudyCardDueDate).mockReturnValueOnce(d.promise);
    try {
      fireEvent.changeText(input, saveDateKey);
      fireEvent.press(getTextButton(view, s.cardSaveDueDate));
      await waitFor(() => expect(getTextButton(view, s.cardSaveDueDate).props.accessibilityState.disabled).toBe(true));
      expect(getTextButton(view, s.flashcardsCancel).props.accessibilityState.disabled).toBe(true);
      expect(hapticMedium).toHaveBeenCalledTimes(1);
      fireEvent(getVisibleModal(input), "requestClose");
      expect(view.getByPlaceholderText(s.cardDueDatePlaceholder)).toBeTruthy();

      d.resolve(firstCard);
      await act(async () => { await d.promise; });
      await waitFor(() => expect(view.getByText(secondCue)).toBeTruthy());
      expect(view.queryByText(firstCue)).toBeNull();
      expect(view.queryByPlaceholderText(s.cardDueDatePlaceholder)).toBeNull();
      expect(setStudyCardDueDate).toHaveBeenCalledWith(mockDatabase, firstCard.deck_id, firstCard.id, parsed.date, { requireLive: true });
      for (const fn of [mockRouterReplace, putStudyLogRow, putCardRow, recordAchievementEvent, endReviewSession, getNextEligibleReviewDate, loadHabitOverview, loadQuranPageFont]) {
        expect(fn).not.toHaveBeenCalled();
      }
    } finally {
      d.resolve(firstCard);
      await act(async () => { await d.promise; });
    }
  });

  it.each([
    ["English dark revealed", "en", true, "revealed", 9],
    ["Arabic light front", "ar", false, "front", 11],
    ["English dark front", "en", true, "front", 11],
  ] as const)("keeps the due-date editor open after rejected persistence for %s", async (_label, language, isDark, phase, offset) => {
    configureSettings(language, isDark);
    const s = strings[language];
    const view = renderSession();
    const input = await openDueDateEditor(view, s, phase);
    const failure = new Error(`${phase} session date write failed`);
    const dateKey = formatLocalDateInput(localDateWithOffset(offset));
    const parsed = parseDueDateInput(dateKey);
    if (!parsed.ok) throw new Error("Valid future date required");
    const d = createDeferred<StudyCardRow>();
    jest.mocked(setStudyCardDueDate).mockReturnValueOnce(d.promise);

    await withExpectedWarn(failure, d, async () => {
      fireEvent.changeText(input, dateKey);
      fireEvent.press(getTextButton(view, s.cardSaveDueDate));
      await waitFor(() => expect(getTextButton(view, s.cardSaveDueDate).props.accessibilityState.disabled).toBe(true));
      await rejectDeferred(d, failure);
      await waitFor(() => expect(within(getVisibleModal(input)).getByText(s.cardActionFailed)).toBeTruthy());
      expect(input.props.value).toBe(dateKey);
      expect(getTextButton(view, s.cardSaveDueDate).props.accessibilityState.disabled).toBe(false);
      expect(getTextButton(view, s.flashcardsCancel).props.accessibilityState.disabled).toBe(false);
      expect(view.getByText(firstCue)).toBeTruthy();
      expect(view.queryByText(secondCue)).toBeNull();
      expectPhaseVisible(view, s, phase);
      expect(setStudyCardDueDate).toHaveBeenCalledWith(mockDatabase, firstCard.deck_id, firstCard.id, parsed.date, { requireLive: true });
      expect(hapticMedium).toHaveBeenCalledTimes(1);
      expect(loadReviewQueue).toHaveBeenCalledTimes(1);
      for (const fn of [mockRouterReplace, putStudyLogRow, putCardRow, recordAchievementEvent, endReviewSession, getNextEligibleReviewDate, loadHabitOverview]) {
        expect(fn).not.toHaveBeenCalled();
      }
      if (phase === "front") {
        fireEvent.press(getTextButton(view, s.flashcardsCancel));
        await waitFor(() => expect(view.queryByPlaceholderText(s.cardDueDatePlaceholder)).toBeNull());
        const reopened = await openDueDateEditor(view, s, "front");
        expect(reopened.props.value).toBe(formatLocalDateInput(new Date(firstCard.due)));
        expect(within(getVisibleModal(reopened)).queryByText(s.cardActionFailed)).toBeNull();
      }
    });
  });

  it.each([
    ["Arabic light invalid-format", "ar", false, "not-a-date", "invalid"],
    ["English dark past-date", "en", true, formatLocalDateInput(localDateWithOffset(-2)), "past"],
  ] as const)("clears stale validation before a rejected valid save for %s", async (_label, language, isDark, invalidInput, kind) => {
    configureSettings(language, isDark);
    const s = strings[language];
    const view = renderSession();
    const input = await openDueDateEditor(view, s, "front");
    const editorModal = getVisibleModal(input);
    const msg = kind === "past" ? s.cardDueDatePast : s.cardDueDateInvalid;
    const otherMsg = kind === "past" ? s.cardDueDateInvalid : s.cardDueDatePast;

    fireEvent.changeText(input, invalidInput);
    fireEvent.press(within(editorModal).getByRole("button", { name: s.cardSaveDueDate }));
    await waitFor(() => expect(within(editorModal).getByText(msg)).toBeTruthy());
    expect(within(editorModal).queryByText(otherMsg)).toBeNull();
    expect(setStudyCardDueDate).not.toHaveBeenCalled();

    const validKey = formatLocalDateInput(localDateWithOffset(9));
    const parsed = parseDueDateInput(validKey);
    if (!parsed.ok) throw new Error("Valid future date required");
    const d = createDeferred<StudyCardRow>();
    const failure = new Error("session validation retry write failed");
    jest.mocked(setStudyCardDueDate).mockReturnValueOnce(d.promise);

    await withExpectedWarn(failure, d, async () => {
      fireEvent.changeText(input, validKey);
      fireEvent.press(within(editorModal).getByRole("button", { name: s.cardSaveDueDate }));
      await waitFor(() => {
        expect(within(editorModal).queryByText(msg)).toBeNull();
        expect(within(editorModal).queryByText(otherMsg)).toBeNull();
        expect(within(editorModal).queryByText(s.cardActionFailed)).toBeNull();
        expect(input.props.value).toBe(validKey);
        expect(getTextButton(view, s.cardSaveDueDate).props.accessibilityState.disabled).toBe(true);
        expect(getTextButton(view, s.flashcardsCancel).props.accessibilityState.disabled).toBe(true);
      });
      expect(hapticMedium).toHaveBeenCalledTimes(1);
      expect(setStudyCardDueDate).toHaveBeenCalledWith(mockDatabase, firstCard.deck_id, firstCard.id, parsed.date, { requireLive: true });
      fireEvent(editorModal, "requestClose");
      expect(view.getByPlaceholderText(s.cardDueDatePlaceholder)).toBeTruthy();
      fireEvent.press(within(editorModal).getByRole("button", { name: s.cardSaveDueDate }));
      expect(setStudyCardDueDate).toHaveBeenCalledTimes(1);

      await rejectDeferred(d, failure);
      const failedModal = getVisibleModal(input);
      const error = within(failedModal).getByText(s.cardActionFailed);
      expectWritingDirection(error, language === "ar" ? "rtl" : "ltr");
      expect(within(failedModal).queryByText(s.cardDueDateInvalid)).toBeNull();
      expect(within(failedModal).queryByText(s.cardDueDatePast)).toBeNull();
      expect(input.props.value).toBe(validKey);
      expect(getTextButton(view, s.cardSaveDueDate).props.accessibilityState.disabled).toBe(false);
      expect(getTextButton(view, s.flashcardsCancel).props.accessibilityState.disabled).toBe(false);
      expect(view.getByText(firstCue)).toBeTruthy();
      expect(view.getByText(s.flashcardsReveal)).toBeTruthy();
      expect(view.queryByText(secondCue)).toBeNull();

      fireEvent.press(getTextButton(view, s.flashcardsCancel));
      await waitFor(() => expect(view.queryByPlaceholderText(s.cardDueDatePlaceholder)).toBeNull());
      const reopened = await openDueDateEditor(view, s, "front");
      const reopenedModal = getVisibleModal(reopened);
      expect(reopened.props.value).toBe(formatLocalDateInput(new Date(firstCard.due)));
      for (const m of [s.cardActionFailed, s.cardDueDateInvalid, s.cardDueDatePast]) expect(within(reopenedModal).queryByText(m)).toBeNull();
      expect(setStudyCardDueDate).toHaveBeenCalledTimes(1);
      expect(loadReviewQueue).toHaveBeenCalledTimes(1);
    });
  });

  it.each([
    ["Delete Arabic light front", "ar", false, "front", "delete"],
    ["Delete English dark revealed", "en", true, "revealed", "delete"],
    ["Reset Arabic light front", "ar", false, "front", "reset"],
    ["Reset English dark revealed", "en", true, "revealed", "reset"],
  ] as const)("keeps %s confirmation open on rejected write and retries through the real route", async (_label, language, isDark, phase, action) => {
    configureSettings(language, isDark);
    const s = strings[language];
    const view = renderSession();
    const failure = new Error(`${action} card action failed`);
    const confirmMsg = action === "delete" ? s.cardDeleteConfirm : s.cardResetConfirm;
    const confirmBtn = action === "delete" ? s.flashcardsDelete : s.cardResetProgress;
    const d = createDeferred<any>();
    const targetFn = action === "delete" ? deleteStudyCard : resetStudyCardProgress;
    const otherFn = action === "delete" ? resetStudyCardProgress : deleteStudyCard;
    jest.mocked(targetFn).mockReturnValueOnce(d.promise).mockResolvedValueOnce((action === "delete" ? undefined : firstCard) as never);

    await withExpectedWarn(failure, d, async () => {
      const modal = await openConfirmCardAction(view, s, phase, action);
      expect(within(modal).getByText(confirmMsg)).toBeTruthy();
      fireEvent.press(within(modal).getByRole("button", { name: confirmBtn }));
      await waitFor(() => expectTwoDisabledDialogButtons(getVisibleModalByText(view, confirmMsg)));
      fireEvent(getVisibleModalByText(view, confirmMsg), "requestClose");
      expect(within(getVisibleModalByText(view, confirmMsg)).getByText(confirmMsg)).toBeTruthy();

      await rejectDeferred(d, failure);
      const failedModal = getVisibleModalByText(view, confirmMsg);
      expect(within(failedModal).getByText(s.cardActionFailed)).toBeTruthy();
      expectTwoEnabledDialogButtons(failedModal);
      expect(view.getByText(firstCue)).toBeTruthy();
      expect(view.queryByText(secondCue)).toBeNull();
      expectPhaseVisible(view, s, phase);
      expect(view.getByRole("button", { name: s.cardActionsTitle }).props.accessibilityState.disabled).toBe(false);
      expect(targetFn).toHaveBeenCalledTimes(1);
      expect(otherFn).not.toHaveBeenCalled();
      expect(hapticMedium).toHaveBeenCalledTimes(1);

      fireEvent.press(within(failedModal).getByRole("button", { name: s.sharedTryAgain }));
      await waitFor(() => expect(view.UNSAFE_getAllByType(NativeModal).filter((n) => n.props.visible)).toHaveLength(0), { timeout: DIALOG_CLOSE_TIMEOUT_MS });
      if (action === "delete") {
        await waitFor(() => expect(view.getByText(secondCue)).toBeTruthy());
        expect(view.queryByText(firstCue)).toBeNull();
      } else {
        await waitFor(() => expect(view.getByText(s.flashcardsReveal)).toBeTruthy());
        expect(view.getByText(firstCue)).toBeTruthy();
        expect(view.queryByText(secondCue)).toBeNull();
      }
      expect(targetFn).toHaveBeenCalledTimes(2);
      const expectedArgs = action === "delete" ? [mockDatabase, firstCard.deck_id, firstCard.id] : [mockDatabase, firstCard.deck_id, firstCard.id, { requireLive: true }];
      expect(targetFn).toHaveBeenNthCalledWith(1, ...expectedArgs);
      expect(targetFn).toHaveBeenNthCalledWith(2, ...expectedArgs);
      expect(otherFn).not.toHaveBeenCalled();
      expect(hapticMedium).toHaveBeenCalledTimes(2);
      expect(view.getByRole("button", { name: s.cardActionsTitle }).props.accessibilityState.disabled).toBe(false);
      expectNoUnrelatedCardActionCalls();
    });
  });

  it.each(["delete", "reset"] as const)("clears a failed %s confirmation error when canceled and reopened", async (action) => {
    const s = strings.ar;
    const view = renderSession();
    const failure = new Error(`${action} card action failed`);
    const confirmMsg = action === "delete" ? s.cardDeleteConfirm : s.cardResetConfirm;
    const confirmBtn = action === "delete" ? s.flashcardsDelete : s.cardResetProgress;
    const targetFn = action === "delete" ? deleteStudyCard : resetStudyCardProgress;
    const otherFn = action === "delete" ? resetStudyCardProgress : deleteStudyCard;
    const d = createDeferred<any>();
    jest.mocked(targetFn).mockReturnValueOnce(d.promise);

    await withExpectedWarn(failure, d, async () => {
      const modal = await openConfirmCardAction(view, s, "front", action);
      fireEvent.press(within(modal).getByRole("button", { name: confirmBtn }));
      await waitFor(() => expectTwoDisabledDialogButtons(getVisibleModalByText(view, confirmMsg)));
      await rejectDeferred(d, failure);
      const failedModal = getVisibleModalByText(view, confirmMsg);
      expect(within(failedModal).getByText(s.cardActionFailed)).toBeTruthy();
      expectTwoEnabledDialogButtons(failedModal);
      fireEvent.press(within(failedModal).getByRole("button", { name: s.flashcardsCancel }));
      await waitFor(() => expect(findVisibleModalByText(view, confirmMsg) === null).toBe(true));

      const reopened = await openConfirmCardAction(view, s, "front", action);
      expect(within(reopened).queryByText(s.cardActionFailed)).toBeNull();
      expect(targetFn).toHaveBeenCalledTimes(1);
      expect(otherFn).not.toHaveBeenCalled();
      fireEvent.press(within(reopened).getByRole("button", { name: s.flashcardsCancel }));
      await waitFor(() => expect(findVisibleModalByText(view, confirmMsg) === null).toBe(true));
      expectNoUnrelatedCardActionCalls();
    });
  });

  it.each([
    ["Arabic light front write", "ar", false, "front", "write"],
    ["English dark revealed write", "en", true, "revealed", "write"],
    ["Arabic light front delete", "ar", false, "front", "delete"],
    ["English dark revealed delete", "en", true, "revealed", "delete"],
  ] as const)("shows and retries a rejected answer for %s", async (_label, language, isDark, phase, op) => {
    configureSettings(language, isDark);
    const s = strings[language];
    const view = renderSession();
    const answerKey = `card_answer_${firstCard.id}:smartRefs`;
    const seededAnswer = "Seeded custom answer";
    const padded = op === "write" ? "  Retried custom answer  " : "   ";
    const trimmed = padded.trim();
    let input = await openAnswerEditor(view, s, phase);
    expect(input.props.value).toBe(firstDefaultAnswer);

    if (op === "delete") {
      jest.mocked(writeUserSetting).mockResolvedValueOnce(undefined);
      fireEvent.changeText(input, ` ${seededAnswer} `);
      fireEvent.press(within(getVisibleModal(input)).getByRole("button", { name: s.cardSaveAnswer }));
      await waitFor(() => expect(findVisibleModalByText(view, s.cardEditAnswerTitle) === null).toBe(true));
      expect(writeUserSetting).toHaveBeenNthCalledWith(1, mockDatabase, answerKey, seededAnswer);
      if (phase === "revealed") expect(view.getByText(seededAnswer)).toBeTruthy();
      input = await openAnswerEditor(view, s, phase, false, seededAnswer);
      expect(input.props.value).toBe(seededAnswer);
    }

    const failure = new Error(`${op} answer action failed`);
    const d = createDeferred<void>();
    const targetFn = op === "write" ? writeUserSetting : deleteUserSetting;
    jest.mocked(targetFn).mockReturnValueOnce(d.promise).mockResolvedValueOnce(undefined);

    await withExpectedWarn(failure, d, async () => {
      fireEvent.changeText(input, padded);
      fireEvent.press(getTextButton(view, s.cardSaveAnswer));
      await waitFor(() => expect(getTextButton(view, s.cardSaveAnswer).props.accessibilityState.disabled).toBe(true));
      const busyModal = getVisibleModal(input);
      expect(getTextButton(view, s.flashcardsCancel).props.accessibilityState.disabled).toBe(true);
      fireEvent(busyModal, "requestClose");
      expect(view.getByPlaceholderText(s.cardEditAnswerPlaceholder)).toBeTruthy();

      await rejectDeferred(d, failure);
      const failedModal = getVisibleModal(input);
      const error = within(failedModal).getByRole("alert");
      expect(error).toHaveTextContent(s.cardActionFailed);
      expectWritingDirection(error, language === "ar" ? "rtl" : "ltr");
      expect(error.props.accessibilityLiveRegion).toBe("polite");
      expect(input.props.value).toBe(padded);
      expectTwoEnabledDialogButtons(failedModal);
      expect(view.getByText(firstCue)).toBeTruthy();
      expect(view.queryByText(secondCue)).toBeNull();
      if (phase === "front") expect(view.getByText(s.flashcardsReveal)).toBeTruthy();
      else if (op === "delete") { expect(view.getByText(seededAnswer)).toBeTruthy(); expect(view.queryByText(s.flashcardsReveal)).toBeNull(); }
      else { expect(view.getByText(`${s.smartDeckComparisonCue}: ${firstCue}`)).toBeTruthy(); expect(view.queryByText(s.flashcardsReveal)).toBeNull(); }
      expect(hapticMedium).not.toHaveBeenCalled();
      expect(deleteStudyCard).not.toHaveBeenCalled();
      expect(resetStudyCardProgress).not.toHaveBeenCalled();
      expectNoUnrelatedCardActionServiceCalls();
      if (op === "write") {
        expect(writeUserSetting).toHaveBeenNthCalledWith(1, mockDatabase, answerKey, trimmed);
        expect(deleteUserSetting).not.toHaveBeenCalled();
      } else {
        expect(deleteUserSetting).toHaveBeenNthCalledWith(1, mockDatabase, answerKey);
      }

      fireEvent.press(within(getVisibleModal(input)).getByRole("button", { name: s.cardSaveAnswer }));
      await waitFor(() => expect(targetFn).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(findVisibleModalByText(view, s.cardEditAnswerTitle) === null).toBe(true));
      if (op === "write") {
        expect(writeUserSetting).toHaveBeenNthCalledWith(2, mockDatabase, answerKey, trimmed);
        if (phase === "revealed") expect(view.getByText(trimmed)).toBeTruthy();
      } else {
        expect(deleteUserSetting).toHaveBeenNthCalledWith(2, mockDatabase, answerKey);
        expect(view.queryByText(seededAnswer)).toBeNull();
      }

      input = await openAnswerEditor(view, s, phase, false, op === "write" ? trimmed : "default");
      expect(input.props.value).toBe(op === "write" ? trimmed : firstDefaultAnswer);
      expect(within(getVisibleModal(input)).queryByText(s.cardActionFailed)).toBeNull();
      fireEvent.press(within(getVisibleModal(input)).getByRole("button", { name: s.flashcardsCancel }));
      await waitFor(() => expect(findVisibleModalByText(view, s.cardEditAnswerTitle) === null).toBe(true));
      expectNoUnrelatedCardActionServiceCalls();
    });
  });

  it.each([
    ["write", "ar", false, "  Canceled answer  "],
    ["delete", "en", true, "   "],
  ] as const)("cancels and reopens a rejected front answer %s without another persistence call", async (op, language, isDark, draftText) => {
    configureSettings(language, isDark);
    const s = strings[language];
    const view = renderSession();
    const answerKey = `card_answer_${firstCard.id}:smartRefs`;
    const seededAnswer = "Seeded front answer";
    let input = await openAnswerEditor(view, s, "front");
    if (op === "delete") {
      jest.mocked(writeUserSetting).mockResolvedValueOnce(undefined);
      fireEvent.changeText(input, ` ${seededAnswer} `);
      fireEvent.press(within(getVisibleModal(input)).getByRole("button", { name: s.cardSaveAnswer }));
      await waitFor(() => expect(findVisibleModalByText(view, s.cardEditAnswerTitle) === null).toBe(true));
      input = await openAnswerEditor(view, s, "front", false, seededAnswer);
      expect(input.props.value).toBe(seededAnswer);
    }

    const failure = new Error(`front answer ${op} failed`);
    const d = createDeferred<void>();
    jest.mocked(op === "write" ? writeUserSetting : deleteUserSetting).mockReturnValueOnce(d.promise);

    await withExpectedWarn(failure, d, async () => {
      fireEvent.changeText(input, draftText);
      fireEvent.press(getTextButton(view, s.cardSaveAnswer));
      await waitFor(() => expect(getTextButton(view, s.cardSaveAnswer).props.accessibilityState.disabled).toBe(true));
      await rejectDeferred(d, failure);
      const failedModal = getVisibleModal(input);
      expect(within(failedModal).getByRole("alert")).toHaveTextContent(s.cardActionFailed);
      expect(input.props.value).toBe(draftText);
      expectTwoEnabledDialogButtons(failedModal);
      fireEvent.press(within(failedModal).getByRole("button", { name: s.flashcardsCancel }));
      fireEvent.press(await waitFor(() => view.getByRole("button", { name: s.discardChangesConfirm })));
      await waitFor(() => expect(findVisibleModalByText(view, s.cardEditAnswerTitle) === null).toBe(true));
      expect(view.getByText(s.flashcardsReveal)).toBeTruthy();

      input = await openAnswerEditor(view, s, "front");
      expect(input.props.value).toBe(op === "write" ? firstDefaultAnswer : seededAnswer);
      expect(within(getVisibleModal(input)).queryByText(s.cardActionFailed)).toBeNull();
      expect(writeUserSetting).toHaveBeenCalledTimes(1);
      if (op === "write") {
        expect(writeUserSetting).toHaveBeenNthCalledWith(1, mockDatabase, answerKey, "Canceled answer");
        expect(deleteUserSetting).not.toHaveBeenCalled();
      } else {
        expect(deleteUserSetting).toHaveBeenCalledTimes(1);
        expect(deleteUserSetting).toHaveBeenNthCalledWith(1, mockDatabase, answerKey);
      }
      expect(hapticMedium).not.toHaveBeenCalled();
      expect(deleteStudyCard).not.toHaveBeenCalled();
      expect(resetStudyCardProgress).not.toHaveBeenCalled();
      expectNoUnrelatedCardActionServiceCalls();
      fireEvent.press(within(getVisibleModal(input)).getByRole("button", { name: s.flashcardsCancel }));
      await waitFor(() => expect(findVisibleModalByText(view, s.cardEditAnswerTitle) === null).toBe(true));
    });
  });

  it.each([
    ["Arabic light front Suspend", "ar", false, "front", "suspend"],
    ["English dark revealed Suspend", "en", true, "revealed", "suspend"],
    ["Arabic light front Bury", "ar", false, "front", "bury"],
    ["English dark revealed Bury", "en", true, "revealed", "bury"],
    ["Arabic light front Mark", "ar", false, "front", "mark"],
    ["English dark revealed Mark", "en", true, "revealed", "mark"],
  ] as const)(
    "rejects and retries direct card actions through the real route for %s",
    async (_label, language, isDark, phase, action) => {
      configureSettings(language, isDark);
      const s = strings[language];
      const view = renderSession();
      const failure = new Error(`${action} card action failed`);
      const d = createDeferred<StudyCardRow>();
      const retryResult = action === "mark" ? { ...firstCard, marked_at: new Date().toISOString() } : firstCard;
      const fns = { suspend: setStudyCardSuspended, bury: setStudyCardBuried, mark: setStudyCardMarked } as const;
      jest.mocked(fns[action]).mockReturnValueOnce(d.promise).mockResolvedValueOnce(retryResult);

      await withExpectedWarn(failure, d, async () => {
        await openDirectCardAction(view, s, phase, action);
        await waitFor(() => expect(view.getByRole("button", { name: s.cardActionsTitle }).props.accessibilityState.disabled).toBe(true));
        fireEvent.press(view.getByRole("button", { name: s.cardActionsTitle }));
        for (const [k, fn] of Object.entries(fns)) expect(fn).toHaveBeenCalledTimes(k === action ? 1 : 0);

        await rejectDeferred(d, failure);
        expect(within(getVisibleModalByText(view, s.cardActionsTitle)).getByText(s.cardActionFailed)).toBeTruthy();
        expect(view.getByText(firstCue)).toBeTruthy();
        expect(view.queryByText(secondCue)).toBeNull();
        expectPhaseVisible(view, s, phase);
        expect(view.getByRole("button", { name: s.cardActionsTitle }).props.accessibilityState.disabled).toBe(false);
        expect(hapticMedium).toHaveBeenCalledTimes(1);

        await fireEventAsync.press(view.getByRole("button", { name: directLabel(s, action) }));
        expect(view.queryByText(s.cardActionsTitle)).toBeNull();
        for (const [k, fn] of Object.entries(fns)) {
          if (k === action) {
            expect(fn).toHaveBeenCalledTimes(2);
            expect(fn).toHaveBeenNthCalledWith(1, mockDatabase, firstCard.deck_id, firstCard.id, true, { requireLive: true });
            expect(fn).toHaveBeenNthCalledWith(2, mockDatabase, firstCard.deck_id, firstCard.id, true, { requireLive: true });
          } else {
            expect(fn).not.toHaveBeenCalled();
          }
        }
        expect(hapticMedium).toHaveBeenCalledTimes(2);
        for (const fn of [
          setStudyCardDueDate, deleteStudyCard, resetStudyCardProgress, writeUserSetting, deleteUserSetting,
          recordSessionProgress, putStudyLogRow, putCardRow, recordAchievementEvent, endReviewSession,
          mockRouterReplace, getNextEligibleReviewDate, loadHabitOverview,
        ]) expect(fn).not.toHaveBeenCalled();
        expect(view.queryByText(s.cardActionFailed)).toBeNull();

        if (action === "mark") {
          expect(view.getByText(firstCue)).toBeTruthy();
          fireEvent.press(view.getByRole("button", { name: s.cardActionsTitle }));
          await waitFor(() => expect(view.getByRole("button", { name: s.cardUnmark })).toBeTruthy());
        } else {
          await waitFor(() => expect(view.getByText(secondCue)).toBeTruthy());
          expect(view.queryByText(firstCue)).toBeNull();
        }
      });
    },
    15000,
  );

  describe("review-session persistence orchestration", () => {
    const s = strings.en;

    beforeEach(() => {
      configureSettings("en", false);
      jest.useFakeTimers();
      jest.setSystemTime(new Date(2026, 10, 2, 12, 0, 0));
      jest.mocked(putCardRow).mockResolvedValue(undefined);
      jest.mocked(putStudyLogRow).mockResolvedValue(undefined);
      jest.mocked(recordAchievementEvent).mockResolvedValue(undefined);
      jest.mocked(getNextEligibleReviewDate).mockResolvedValue(null);
      jest.mocked(loadHabitOverview).mockResolvedValue(null as never);
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    async function reveal(view: ReturnType<typeof render>, cue = firstCue) {
      await waitFor(() => expect(view.getByText(cue)).toBeTruthy());
      fireEvent.press(getTextButton(view, s.flashcardsReveal));
      await waitFor(() => expect(view.getByText(s.flashcardsEasy)).toBeTruthy());
    }

    const closeBtn = (view: ReturnType<typeof render>) => view.getByRole("button", { name: s.sessionEndReview });
    const menuBtn = (view: ReturnType<typeof render>) => view.getByRole("button", { name: s.cardActionsTitle });

    it("previews and grades each card with its own deck's settings, as in Review all", async () => {
      const card = { ...firstCard, state: State.New, reps: 0, stability: 0, difficulty: 0, last_review: null };
      const deckSettings: DeckReviewSettings = { ...reviewSettings, enableFuzz: false, learningSteps: ["7m", "3h"] };
      jest.mocked(loadReviewQueue).mockResolvedValue([...reviewQueue([card], deckSettings), ...reviewQueue([secondCard])]);
      const view = renderSession();
      await reveal(view);
      expect(view.getByText("1/2 · 7m")).toBeTruthy();
      fireEvent.press(getTextButton(view, s.flashcardsAgain));
      await waitFor(() => expect(putStudyLogRow).toHaveBeenCalledTimes(1));
      const reviewedAt = jest.mocked(putStudyLogRow).mock.calls[0][1].reviewedAt;
      const t = calculateReviewTransition({ card, rating: Rating.Again, reviewedAt: new Date(reviewedAt), reviewPolicy: deckSettings });
      expect(putCardRow).toHaveBeenCalledWith(mockDatabase, t.updatedCard);
      expect(new Date(t.updatedCard.due).getTime() - new Date(reviewedAt).getTime()).toBe(7 * 60_000);
    });

    it("awaits card then log persistence, rejects duplicate grades, and records session progress once", async () => {
      const card = { ...firstCard, state: State.Review, reps: 5, stability: 12, difficulty: 6 };
      jest.mocked(loadReviewQueue).mockResolvedValue(reviewQueue([card, secondCard]));
      const cardWrite = createDeferred<void>();
      const logWrite = createDeferred<void>();
      jest.mocked(putCardRow).mockReturnValueOnce(cardWrite.promise);
      jest.mocked(putStudyLogRow).mockReturnValueOnce(logWrite.promise);
      const view = renderSession();
      await reveal(view);
      const gradeBtn = getTextButton(view, s.flashcardsEasy);
      act(() => { fireEvent.press(gradeBtn); fireEvent.press(gradeBtn); });
      await waitFor(() => expect(putCardRow).toHaveBeenCalledTimes(1));
      expect(mockDatabase.getFirstAsync).toHaveBeenCalledTimes(1);
      expect(putStudyLogRow).not.toHaveBeenCalled();
      expect(recordSessionProgress).not.toHaveBeenCalled();
      expect(view.queryByText(secondCue)).toBeNull();

      await act(async () => cardWrite.resolve());
      expect(putStudyLogRow).toHaveBeenCalledTimes(1);
      expect(recordSessionProgress).not.toHaveBeenCalled();
      const reviewedAt = jest.mocked(putStudyLogRow).mock.calls[0][1].reviewedAt;
      const t = calculateReviewTransition({ card, rating: Rating.Easy, reviewedAt: new Date(reviewedAt), reviewPolicy: reviewSettings });
      expect(putCardRow).toHaveBeenCalledWith(mockDatabase, t.updatedCard);
      expect(putStudyLogRow).toHaveBeenCalledWith(mockDatabase, {
        cardId: card.id, rating: Rating.Easy, state: t.reviewRecord.state, due: t.reviewRecord.due,
        stability: t.reviewRecord.stability, difficulty: t.reviewRecord.difficulty, elapsedDays: t.reviewRecord.elapsedDays,
        scheduledDays: t.reviewRecord.scheduledDays, reviewedAt: t.reviewRecord.reviewedAt, sessionId: "fixture-session",
        durationMs: expect.any(Number), supportLevel: null, proposedRating: null, grader: "self", errorCount: 0, makeupFor: null,
      });

      await act(async () => logWrite.resolve());
      await waitFor(() => expect(view.getByText(secondCue)).toBeTruthy());
      expect(recordSessionProgress).toHaveBeenCalledTimes(1);
      expect(recordAchievementEvent).toHaveBeenCalledWith(mockDatabase, { type: "mutashabih_pair_reviewed", pairId: card.id, reviewedAt });
      expect(endReviewSession).not.toHaveBeenCalled();
      expect(putCardRow).toHaveBeenCalledTimes(1);
    });

    it("requeues a same-day card with its updated row then finishes and closes once", async () => {
      jest.mocked(loadReviewQueue).mockResolvedValue(reviewQueue([firstCard]));
      const view = renderSession();
      await reveal(view);
      fireEvent.press(getTextButton(view, s.flashcardsAgain));
      await waitFor(() => expect(view.getByText(s.flashcardsReveal)).toBeTruthy());
      expect(view.getByText(firstCue)).toBeTruthy();
      expect(endReviewSession).not.toHaveBeenCalled();
      const updated = jest.mocked(putCardRow).mock.calls[0][1];
      expect(updated).toMatchObject({ reps: firstCard.reps + 1, state: State.Learning });

      await reveal(view);
      fireEvent.press(getTextButton(view, s.flashcardsEasy));
      await waitFor(() => expect(view.getByText(s.flashcardsSummaryTitle)).toBeTruthy());
      const row = view.UNSAFE_getAllByType(Card).find((c) => within(c).queryByText(s.flashcardsSummaryReviewed));
      expect(within(row!).getByText("1")).toBeTruthy();
      expect(jest.mocked(putCardRow).mock.calls[1][1].reps).toBe(updated.reps + 1);
      expect(jest.mocked(putStudyLogRow).mock.calls[1][1].state).toBe(State.Learning);
      expect(recordSessionProgress).toHaveBeenCalledTimes(2);
      expect(endReviewSession).toHaveBeenCalledTimes(1);
      fireEvent.press(getTextButton(view, s.flashcardsSummaryDone));
      expect(mockRouterReplace).toHaveBeenCalledWith("/(tabs)/home");
    });

    it("grades the card as sync left it after the queue loaded and requeues the saved row", async () => {
      jest.mocked(loadReviewQueue).mockResolvedValue(reviewQueue([firstCard]));
      const synced = calculateReviewTransition({ card: firstCard, rating: Rating.Good, reviewedAt: new Date(2026, 10, 2, 11, 0, 0), reviewPolicy: reviewSettings }).updatedCard;
      mockDatabase.getFirstAsync.mockResolvedValueOnce(synced);
      const view = renderSession();
      await reveal(view);
      fireEvent.press(getTextButton(view, s.flashcardsAgain));
      await waitFor(() => expect(putStudyLogRow).toHaveBeenCalledTimes(1));
      const reviewedAt = jest.mocked(putStudyLogRow).mock.calls[0][1].reviewedAt;
      const saved = calculateReviewTransition({ card: synced, rating: Rating.Again, reviewedAt: new Date(reviewedAt), reviewPolicy: reviewSettings });
      expect(putCardRow).toHaveBeenCalledWith(mockDatabase, saved.updatedCard);
      expect(saved.updatedCard.reps).toBe(synced.reps + 1);
      await waitFor(() => expect(view.getByText(s.flashcardsReveal)).toBeTruthy());
      await reveal(view);
      fireEvent.press(getTextButton(view, s.flashcardsEasy));
      await waitFor(() => expect(putCardRow).toHaveBeenCalledTimes(2));
      expect(jest.mocked(putCardRow).mock.calls[1][1].reps).toBe(saved.updatedCard.reps + 1);
    });

    it.each(["card", "log"] as const)("keeps the current card and allows retry after a rejected %s write", async (stage) => {
      const failure = new Error(`synthetic ${stage} failure`);
      const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
      jest.mocked(stage === "card" ? putCardRow : putStudyLogRow).mockRejectedValueOnce(failure);
      const view = renderSession();
      await reveal(view);
      fireEvent.press(getTextButton(view, s.flashcardsEasy));
      await waitFor(() => expect(view.getByText(s.flashcardsReviewSaveFailed)).toBeTruthy());
      expect(view.queryByText(secondCue)).toBeNull();
      expect(recordSessionProgress).not.toHaveBeenCalled();
      expect(recordAchievementEvent).not.toHaveBeenCalled();
      expect(putStudyLogRow).toHaveBeenCalledTimes(stage === "card" ? 0 : 1);
      expect(warn).toHaveBeenCalledWith("[FlashcardSession] Failed to grade card:", failure);
      fireEvent.press(getTextButton(view, s.flashcardsEasy));
      await waitFor(() => expect(view.getByText(secondCue)).toBeTruthy());
      expect(view.queryByText(s.flashcardsReviewSaveFailed)).toBeNull();
      expect(putCardRow).toHaveBeenCalledTimes(2);
      expect(recordSessionProgress).toHaveBeenCalledTimes(1);
    });

    it("retries a failed grade with Try again using the same rating and logs once", async () => {
      const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
      jest.mocked(putStudyLogRow).mockRejectedValueOnce(new Error("synthetic grade failure"));
      const view = renderSession();
      await reveal(view);
      fireEvent.press(getTextButton(view, s.flashcardsGood));
      await waitFor(() => expect(view.getByText(s.flashcardsReviewSaveFailed)).toBeTruthy());
      expect(view.getByText(firstCue)).toBeTruthy();
      expect(view.queryByText(s.flashcardsSummaryTitle)).toBeNull();
      expect(recordSessionProgress).not.toHaveBeenCalled();
      fireEvent.press(getTextButton(view, s.decksTryAgain));
      await waitFor(() => expect(view.getByText(secondCue)).toBeTruthy());
      expect(jest.mocked(putStudyLogRow).mock.calls.map((c) => c[1].rating)).toEqual([Rating.Good, Rating.Good]);
      expect(recordSessionProgress).toHaveBeenCalledTimes(1);
      expect(publishReviewLogged).toHaveBeenCalledTimes(1);
      warn.mockRestore();
    });

    it("skips deleted cards on grade, on last card, and on card action (RF-183), and finishes when last card is suspended", async () => {
      jest.spyOn(console, "warn").mockImplementation(() => undefined);
      jest.mocked(putCardRow).mockRejectedValueOnce(new StudyCardDeletedError());
      const v1 = renderSession();
      await reveal(v1);
      fireEvent.press(getTextButton(v1, s.flashcardsEasy));
      await waitFor(() => expect(v1.getByText(secondCue)).toBeTruthy());
      expect(v1.getByText(s.cardDeletedSkipped)).toBeTruthy();
      expect(v1.queryByText(s.flashcardsReviewSaveFailed)).toBeNull();
      expect(recordSessionProgress).not.toHaveBeenCalled();
      v1.unmount();

      jest.mocked(loadReviewQueue).mockResolvedValueOnce(reviewQueue([firstCard]));
      jest.mocked(putCardRow).mockRejectedValueOnce(new StudyCardDeletedError());
      const v2 = renderSession();
      await reveal(v2);
      fireEvent.press(getTextButton(v2, s.flashcardsEasy));
      await waitFor(() => expect(v2.getByText(s.flashcardsSummaryTitle)).toBeTruthy());
      expect(v2.getByText(s.cardDeletedSkipped)).toBeTruthy();
      v2.unmount();

      jest.mocked(setStudyCardMarked).mockRejectedValueOnce(new StudyCardDeletedError());
      const v3 = renderSession();
      await openDirectCardAction(v3, s, "front", "mark");
      await waitFor(() => expect(v3.getByText(secondCue)).toBeTruthy());
      expect(v3.getByText(s.cardDeletedSkipped)).toBeTruthy();
      expect(v3.queryByText(s.cardActionFailed)).toBeNull();
      expect(setStudyCardMarked).toHaveBeenCalledWith(mockDatabase, firstCard.deck_id, firstCard.id, true, { requireLive: true });
      v3.unmount();

      jest.mocked(putCardRow).mockClear();
      jest.mocked(setStudyCardSuspended).mockResolvedValueOnce({ ...secondCard, suspended: 1 } as StudyCardRow);
      const v4 = renderSession();
      await reveal(v4);
      fireEvent.press(getTextButton(v4, s.flashcardsEasy));
      await waitFor(() => expect(v4.getByText(secondCue)).toBeTruthy());
      fireEvent.press(menuBtn(v4));
      await waitFor(() => expect(v4.getByText(s.cardActionsTitle)).toBeTruthy());
      fireEvent.press(v4.getByRole("button", { name: s.cardSuspend }));
      await waitFor(() => expect(v4.getByText(s.flashcardsSummaryTitle)).toBeTruthy());
      expect(v4.queryByText(firstCue)).toBeNull();
      expect(putCardRow).toHaveBeenCalledTimes(1);
    });

    it("advances past optional achievement failure, confirms exit on X / Android Back, and handles empty/error/unmount queues", async () => {
      const failure = new Error("synthetic optional failure");
      const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
      jest.mocked(recordAchievementEvent).mockRejectedValueOnce(failure);
      const v1 = renderSession();
      await reveal(v1);
      fireEvent.press(getTextButton(v1, s.flashcardsEasy));
      await waitFor(() => expect(v1.getByText(secondCue)).toBeTruthy());
      expect(warn).toHaveBeenCalledWith(failure);
      expect(v1.queryByText(s.flashcardsReviewSaveFailed)).toBeNull();
      // Exit confirmation: Stay then Leave
      fireEvent.press(v1.getByLabelText(s.sessionEndReview));
      await waitFor(() => expect(v1.getByText(s.habitExitTitle)).toBeTruthy());
      fireEvent.press(getTextButton(v1, s.habitExitStay));
      await waitFor(() => expect(v1.queryByText(s.habitExitTitle)).toBeNull());
      expect(mockRouterReplace).not.toHaveBeenCalled();
      fireEvent.press(v1.getByLabelText(s.sessionEndReview));
      await waitFor(() => expect(v1.getByText(s.habitExitLeave)).toBeTruthy());
      fireEvent.press(getTextButton(v1, s.habitExitLeave));
      expect(endReviewSession).toHaveBeenCalledWith(mockDatabase, { session: fixtureSession });
      expect(mockRouterReplace).toHaveBeenCalledWith("/(tabs)/home");
      v1.unmount();

      // Leave at once before any grade
      mockRouterReplace.mockClear();
      const v2 = renderSession();
      await reveal(v2);
      fireEvent.press(v2.getByLabelText(s.sessionEndReview));
      expect(mockRouterReplace).toHaveBeenCalledWith("/(tabs)/home");
      v2.unmount();

      // Android Back follows the same path as X
      mockRouterReplace.mockClear();
      jest.mocked(endReviewSession).mockClear();
      const androidPlatform = jest.replaceProperty(ReactNative.Platform, "OS", "android");
      let onBack: (() => boolean | null | undefined) | null = null;
      const backSub = jest.spyOn(ReactNative.BackHandler, "addEventListener").mockImplementation((_e, handler) => {
        onBack = handler;
        return { remove: () => undefined };
      });
      const invokeBack = () => onBack?.();
      const v3 = renderSession();
      await reveal(v3);
      fireEvent.press(getTextButton(v3, s.flashcardsEasy));
      await waitFor(() => expect(v3.getByText(secondCue)).toBeTruthy());
      let handled: boolean | null | undefined;
      act(() => { handled = invokeBack(); });
      expect(handled).toBe(true);
      await waitFor(() => expect(v3.getByText(s.habitExitTitle)).toBeTruthy());
      expect(invokeBack()).toBe(false);
      fireEvent.press(getTextButton(v3, s.habitExitLeave));
      expect(endReviewSession).toHaveBeenCalledWith(mockDatabase, { session: fixtureSession });
      expect(mockRouterReplace).toHaveBeenCalledWith("/(tabs)/home");
      v3.unmount();
      backSub.mockRestore();
      androidPlatform.restore();

      // Empty queue shows next due date instead of zero summary
      jest.mocked(loadReviewQueue).mockResolvedValueOnce([]);
      jest.mocked(getNextEligibleReviewDate).mockResolvedValueOnce(new Date(2026, 10, 19, 9, 0, 0).toISOString());
      const v4 = renderSession();
      await waitFor(() => expect(v4.getByText(s.sessionNothingWasDue)).toBeTruthy());
      expect(v4.getByText(interpolate(s.sessionNextDue, { when: "Thursday, 19 November" }))).toBeTruthy();
      expect(v4.queryByText(s.flashcardsSummaryReviewed)).toBeNull();
      v4.unmount();

      // Unmount cancels pending queue load before fetching card content
      const pendingQ = createDeferred<ReturnType<typeof reviewQueue>>();
      jest.mocked(loadReviewQueue).mockReturnValueOnce(pendingQ.promise);
      jest.mocked(getSmartCardContent).mockClear();
      jest.mocked(putCardRow).mockClear();
      mockRouterReplace.mockClear();
      const v5 = renderSession();
      await waitFor(() => expect(loadReviewQueue).toHaveBeenCalled());
      v5.unmount();
      await act(async () => pendingQ.resolve(reviewQueue([firstCard])));
      expect(getSmartCardContent).not.toHaveBeenCalled();
      expect(putCardRow).not.toHaveBeenCalled();
      expect(mockRouterReplace).not.toHaveBeenCalled();

      // Failed queue load shows retryable error
      const qErr = new Error("synthetic queue failure");
      jest.mocked(loadReviewQueue).mockRejectedValue(qErr);
      jest.mocked(endReviewSession).mockClear();
      jest.mocked(putCardRow).mockClear();
      jest.mocked(putStudyLogRow).mockClear();
      const v6 = renderSession();
      await waitFor(() => expect(v6.getByText(s.sessionLoadFailed)).toBeTruthy());
      const failedLoads = jest.mocked(loadReviewQueue).mock.calls.length;
      jest.mocked(loadReviewQueue).mockResolvedValue(reviewQueue([firstCard]));
      expect(v6.queryByText(s.flashcardsSummaryTitle)).toBeNull();
      expect(v6.queryByText(s.sessionNothingToReview)).toBeNull();
      expect(warn).toHaveBeenCalledWith("[FlashcardSession] Failed to load session:", qErr);
      expect(putCardRow).not.toHaveBeenCalled();
      expect(putStudyLogRow).not.toHaveBeenCalled();
      fireEvent.press(getTextButton(v6, s.decksTryAgain));
      await waitFor(() => expect(v6.getByText(firstCue)).toBeTruthy());
      expect(loadReviewQueue).toHaveBeenCalledTimes(failedLoads + 1);
      expect(endReviewSession).not.toHaveBeenCalled();
    });

    describe("keyboard on web", () => {
      let onKeyDown: ((event: Partial<KeyboardEvent>) => void) | null = null;
      let platform: { replaceValue: (value: typeof ReactNative.Platform.OS) => unknown } | null = null;
      const origDoc = (globalThis as { document?: unknown }).document;
      const win = globalThis as unknown as { addEventListener?: unknown; removeEventListener?: unknown };
      const origWin = { add: win.addEventListener, remove: win.removeEventListener };

      beforeEach(() => {
        onKeyDown = null;
        win.addEventListener = () => undefined;
        win.removeEventListener = () => undefined;
        platform = jest.replaceProperty(ReactNative.Platform, "OS", "web");
        (globalThis as { document?: unknown }).document = {
          addEventListener: (_t: string, h: (e: Partial<KeyboardEvent>) => void) => { onKeyDown = h; },
          removeEventListener: () => undefined,
          body: { style: {} },
          documentElement: { style: {}, clientWidth: 390 },
        };
      });
      afterEach(() => {
        (globalThis as { document?: unknown }).document = origDoc;
        win.addEventListener = origWin.add;
        win.removeEventListener = origWin.remove;
      });

      const press = (key: string, extra: Partial<KeyboardEvent> = {}) => {
        const preventDefault = jest.fn();
        act(() => onKeyDown?.({ key, repeat: false, isComposing: false, keyCode: 0, target: null, preventDefault, ...extra }));
        return preventDefault;
      };
      const arabicText = (view: ReturnType<typeof render>) =>
        view.root.findAllByType("span").filter((n) => n.props.lang === "ar").map((n) => n.props.children);

      it("exposes Unicode ayahs and tail prefix/answer on Space, grades RTL digits, and yields to open sheets", async () => {
        const card = makeStudyCard("78:2", localDateWithOffset(0));
        jest.mocked(loadReviewQueue).mockResolvedValueOnce(reviewQueue([card], { ...reviewSettings, testModes: ["nextAyah", "previousAyah"] }));
        const ayahs = ["عَمَّ يَتَسَآءَلُونَ", "عَنِ ٱلنَّبَإِ ٱلْعَظِيمِ", "ٱلَّذِى هُمْ فِيهِ مُخْتَلِفُونَ"];
        mockDatabase.getFirstAsync.mockImplementation(async (sql?: string, params?: number[]) => {
          if (!sql?.includes("FROM quran_text WHERE surah = ? AND ayah = ?") || !params) return null;
          const ayah = params[1];
          return { text_uthmani: ayahs[ayah - 1], text_clean: ayahs[ayah - 1], text_qcf2: `G${ayah} E${ayah}`, v2_page: 582 };
        });
        const v1 = renderSession();
        await waitFor(() => expect(arabicText(v1)).toEqual([ayahs[1]]));
        expect(v1.queryByText("G2")).toBeNull();
        expect(v1.getByText("G2", { includeHiddenElements: true })).toBeTruthy();
        press(" ");
        await waitFor(() => expect(arabicText(v1)).toEqual([ayahs[1], ayahs[2]]));
        press(" ");
        await waitFor(() => expect(arabicText(v1)).toEqual([ayahs[1], ayahs[0]]));
        v1.unmount();
        mockDatabase.getFirstAsync.mockResolvedValue(null);

        const tailCard = makeStudyCard("similar-tail:fixture:0", localDateWithOffset(0));
        const ref = { ...firstRef, textUthmani: "عَنِ ٱلنَّبَإِ ٱلْعَظِيمِ", textQcf2: "G1 G2 G3 E" };
        jest.mocked(loadReviewQueue).mockResolvedValueOnce(reviewQueue([tailCard]));
        jest.mocked(getSmartCardContent).mockResolvedValueOnce({
          kind: "similarTail", cue: "", targetRef: ref, refs: [ref],
          promptQcf2: "G1 G2", promptUthmani: "عَنِ ٱلنَّبَإِ", hiddenAnswerQcf2: "G3 E", hiddenAnswerUthmani: "ٱلْعَظِيمِ",
        });
        const v2 = renderSession();
        await waitFor(() => expect(arabicText(v2)).toEqual(["عَنِ ٱلنَّبَإِ"]));
        expect(v2.getByText("G2", { includeHiddenElements: true })).toBeTruthy();
        expect(v2.queryByText("G3", { includeHiddenElements: true })).toBeNull();
        press(" ");
        await waitFor(() => expect(arabicText(v2)).toEqual(["عَنِ ٱلنَّبَإِ", "ٱلْعَظِيمِ"]));
        expect(v2.queryByText("G3")).toBeNull();
        expect(v2.getByText("G3", { includeHiddenElements: true })).toBeTruthy();
        v2.unmount();

        // RTL digit grading & repeat/typing/composing guards
        configureSettings("ar", false);
        const v3 = renderSession();
        await waitFor(() => expect(v3.getByText(firstCue)).toBeTruthy());
        press("4");
        expect(putStudyLogRow).not.toHaveBeenCalled();
        expect(press(" ", { repeat: true })).not.toHaveBeenCalled();
        expect(press(" ", { target: { closest: (sel: string) => (sel.includes("input") ? {} : null) } as never })).not.toHaveBeenCalled();
        expect(press(" ")).toHaveBeenCalled();
        await waitFor(() => expect(v3.getByText(strings.ar.flashcardsEasy)).toBeTruthy());
        press("1", { isComposing: true });
        expect(putStudyLogRow).not.toHaveBeenCalled();
        press("٢");
        await waitFor(() => expect(putStudyLogRow).toHaveBeenCalledTimes(1));
        expect(jest.mocked(putStudyLogRow).mock.calls[0][1].rating).toBe(Rating.Hard);
        await waitFor(() => expect(v3.getByText(secondCue)).toBeTruthy());
        v3.unmount();

        // Leaves keys to open sheet
        configureSettings("en", false);
        const v4 = renderSession();
        await waitFor(() => expect(v4.getByText(firstCue)).toBeTruthy());
        platform?.replaceValue("ios");
        fireEvent.press(menuBtn(v4));
        await waitFor(() => expect(v4.getByText(s.cardActionsTitle)).toBeTruthy());
        expect(press(" ")).not.toHaveBeenCalled();
        expect(v4.getByText(s.flashcardsReveal)).toBeTruthy();
      });
    });

    describe("leaving while a grade is unresolved", () => {
      let exits: ("left" | "held")[] = [];
      const failure = new Error("synthetic card failure");

      beforeEach(() => {
        exits = [];
        mockRouterReplace.mockImplementation(() => { exits.push(remove(EXIT) ? "held" : "left"); });
      });

      async function startFirstGrade(write: Deferred<void>) {
        jest.mocked(putCardRow).mockReturnValueOnce(write.promise);
        const view = renderSession();
        await reveal(view);
        fireEvent.press(getTextButton(view, s.flashcardsEasy));
        await waitFor(() => expect(putCardRow).toHaveBeenCalledTimes(1));
        return view;
      }

      it("waits for unresolved grade on Close/Back, leaves on resolve, and stays on reject without carrying leave over", async () => {
        // Close + resolve
        const w1 = createDeferred<void>();
        const v1 = await startFirstGrade(w1);
        fireEvent.press(closeBtn(v1));
        expect(mockRouterReplace).not.toHaveBeenCalled();
        expect(v1.queryByText(s.habitExitTitle)).toBeNull();
        expect(closeBtn(v1).props.accessibilityState).toMatchObject({ disabled: true });
        expect(closeBtn(v1).props.className).toContain("opacity-50");
        await act(async () => w1.resolve());
        await waitFor(() => expect(mockRouterReplace).toHaveBeenCalledWith("/(tabs)/home"));
        expect(putStudyLogRow).toHaveBeenCalledTimes(1);
        expect(recordSessionProgress).toHaveBeenCalledTimes(1);
        expect(exits).toEqual(["left"]);
        expect(endReviewSession).toHaveBeenCalledWith(mockDatabase, { session: fixtureSession });
        v1.unmount();

        // Close + reject stays and retries without leaving
        const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
        mockRouterReplace.mockClear();
        jest.mocked(endReviewSession).mockClear();
        jest.mocked(putCardRow).mockClear();
        const w2 = createDeferred<void>();
        const v2 = await startFirstGrade(w2);
        fireEvent.press(closeBtn(v2));
        await act(async () => w2.reject(failure));
        await waitFor(() => expect(v2.getByText(s.flashcardsReviewSaveFailed)).toBeTruthy());
        expect(warn).toHaveBeenCalledWith("[FlashcardSession] Failed to grade card:", failure);
        expect(mockRouterReplace).not.toHaveBeenCalled();
        expect(endReviewSession).not.toHaveBeenCalled();
        expect(closeBtn(v2).props.accessibilityState).toMatchObject({ disabled: false });
        fireEvent.press(getTextButton(v2, s.flashcardsEasy));
        await waitFor(() => expect(v2.getByText(secondCue)).toBeTruthy());
        expect(putCardRow).toHaveBeenCalledTimes(2);
        expect(mockRouterReplace).not.toHaveBeenCalled();
        v2.unmount();

        // Back + resolve dispatches BACK instead of replacing tabs
        mockNavigation.dispatch.mockClear();
        jest.mocked(putCardRow).mockClear();
        jest.mocked(putStudyLogRow).mockClear();
        jest.mocked(endReviewSession).mockClear();
        const w3 = createDeferred<void>();
        const v3 = await startFirstGrade(w3);
        let held = false;
        act(() => { held = back(); });
        expect(held).toBe(true);
        expect(closeBtn(v3).props.accessibilityState).toMatchObject({ disabled: true });
        await act(async () => w3.resolve());
        await waitFor(() => expect(mockNavigation.dispatch).toHaveBeenCalledWith(BACK));
        expect(mockRouterReplace).not.toHaveBeenCalled();
        expect(putStudyLogRow).toHaveBeenCalledTimes(1);
        expect(endReviewSession).toHaveBeenCalledWith(mockDatabase, { session: fixtureSession });
        v3.unmount();

        // Back + reject stays and does not carry back over
        mockNavigation.dispatch.mockClear();
        jest.mocked(putCardRow).mockClear();
        const w4 = createDeferred<void>();
        const v4 = await startFirstGrade(w4);
        act(() => { held = back(); });
        expect(held).toBe(true);
        await act(async () => w4.reject(failure));
        await waitFor(() => expect(v4.getByText(s.flashcardsReviewSaveFailed)).toBeTruthy());
        expect(mockNavigation.dispatch).not.toHaveBeenCalled();
        expect(closeBtn(v4).props.accessibilityState).toMatchObject({ disabled: false });
        fireEvent.press(getTextButton(v4, s.flashcardsEasy));
        await waitFor(() => expect(v4.getByText(secondCue)).toBeTruthy());
        expect(mockNavigation.dispatch).not.toHaveBeenCalled();
        expect(mockRouterReplace).not.toHaveBeenCalled();
        v4.unmount();
      });

      it("tracks usePreventRemove across unresolved/saved grades, handles Back Stay/Leave, late-grade Close, and unmount", async () => {
        jest.spyOn(console, "warn").mockImplementation(() => undefined);
        const d1 = createDeferred<void>();
        const d2 = createDeferred<void>();
        jest.mocked(putCardRow).mockReturnValueOnce(d1.promise).mockReturnValueOnce(d2.promise);
        const v1 = renderSession();
        await reveal(v1);
        expect(preventing()).toBe(false);
        fireEvent.press(getTextButton(v1, s.flashcardsEasy));
        await waitFor(() => expect(putCardRow).toHaveBeenCalledTimes(1));
        expect(preventing()).toBe(true);
        await act(async () => d1.reject(failure));
        await waitFor(() => expect(v1.getByText(s.flashcardsReviewSaveFailed)).toBeTruthy());
        expect(preventing()).toBe(false);
        fireEvent.press(getTextButton(v1, s.flashcardsEasy));
        await waitFor(() => expect(putCardRow).toHaveBeenCalledTimes(2));
        expect(preventing()).toBe(true);
        await act(async () => d2.resolve());
        await waitFor(() => expect(v1.getByText(secondCue)).toBeTruthy());
        expect(preventing()).toBe(true);
        await reveal(v1, secondCue);
        fireEvent.press(getTextButton(v1, s.flashcardsEasy));
        await waitFor(() => expect(v1.getByText(s.flashcardsSummaryTitle)).toBeTruthy());
        expect(preventing()).toBe(false);
        v1.unmount();

        // Back asks after saved grade -> Stay drops held Back -> Close returns to tabs
        mockNavigation.dispatch.mockClear();
        mockRouterReplace.mockClear();
        jest.mocked(endReviewSession).mockClear();
        exits = [];
        const v2 = renderSession();
        await reveal(v2);
        fireEvent.press(getTextButton(v2, s.flashcardsEasy));
        await waitFor(() => expect(v2.getByText(secondCue)).toBeTruthy());
        let held = false;
        act(() => { held = back(); });
        expect(held).toBe(true);
        await waitFor(() => expect(v2.getByText(s.habitExitStay)).toBeTruthy());
        fireEvent.press(getTextButton(v2, s.habitExitStay));
        await waitFor(() => expect(v2.queryByText(s.habitExitTitle)).toBeNull());
        expect(endReviewSession).not.toHaveBeenCalled();
        fireEvent.press(closeBtn(v2));
        await waitFor(() => expect(v2.getByText(s.habitExitLeave)).toBeTruthy());
        fireEvent.press(getTextButton(v2, s.habitExitLeave));
        expect(mockRouterReplace).toHaveBeenCalledWith("/(tabs)/home");
        expect(mockNavigation.dispatch).not.toHaveBeenCalledWith(BACK);
        expect(exits).toEqual(["left"]);
        v2.unmount();

        // Back confirmed after saved grade dispatches BACK
        mockNavigation.dispatch.mockClear();
        mockRouterReplace.mockClear();
        jest.mocked(endReviewSession).mockClear();
        const v3 = renderSession();
        await reveal(v3);
        fireEvent.press(getTextButton(v3, s.flashcardsEasy));
        await waitFor(() => expect(v3.getByText(secondCue)).toBeTruthy());
        act(() => { held = back(); });
        expect(held).toBe(true);
        await waitFor(() => expect(v3.getByText(s.habitExitLeave)).toBeTruthy());
        fireEvent.press(getTextButton(v3, s.habitExitLeave));
        expect(mockNavigation.dispatch).toHaveBeenCalledWith(BACK);
        expect(mockRouterReplace).not.toHaveBeenCalled();
        expect(endReviewSession).toHaveBeenCalledWith(mockDatabase, { session: fixtureSession });
        v3.unmount();

        // Close with saved grade + unresolved second grade asks, then waits for second grade
        mockRouterReplace.mockClear();
        jest.mocked(putCardRow).mockClear();
        jest.mocked(putStudyLogRow).mockClear();
        jest.mocked(endReviewSession).mockClear();
        exits = [];
        const d3 = createDeferred<void>();
        jest.mocked(putCardRow).mockResolvedValueOnce(undefined).mockReturnValueOnce(d3.promise);
        const v4 = renderSession();
        await reveal(v4);
        fireEvent.press(getTextButton(v4, s.flashcardsEasy));
        await waitFor(() => expect(v4.getByText(secondCue)).toBeTruthy());
        await reveal(v4, secondCue);
        fireEvent.press(getTextButton(v4, s.flashcardsEasy));
        await waitFor(() => expect(putCardRow).toHaveBeenCalledTimes(2));
        fireEvent.press(closeBtn(v4));
        await waitFor(() => expect(v4.getByText(s.habitExitLeave)).toBeTruthy());
        fireEvent.press(getTextButton(v4, s.habitExitLeave));
        expect(mockRouterReplace).not.toHaveBeenCalled();
        expect(closeBtn(v4).props.accessibilityState).toMatchObject({ disabled: true });
        await act(async () => d3.resolve());
        await waitFor(() => expect(mockRouterReplace).toHaveBeenCalledWith("/(tabs)/home"));
        expect(putStudyLogRow).toHaveBeenCalledTimes(2);
        expect(exits).toEqual(["left"]);
        expect(endReviewSession).toHaveBeenCalledWith(mockDatabase, { session: fixtureSession });
        v4.unmount();

        // Unmount without Close ends session
        jest.mocked(endReviewSession).mockClear();
        const v5 = renderSession();
        await reveal(v5);
        fireEvent.press(getTextButton(v5, s.flashcardsEasy));
        await waitFor(() => expect(v5.getByText(secondCue)).toBeTruthy());
        expect(endReviewSession).not.toHaveBeenCalled();
        v5.unmount();
        expect(endReviewSession).toHaveBeenCalledWith(mockDatabase, { session: fixtureSession });
      });
    });

    describe("grades and card actions share one lock", () => {
      const failure = new Error("synthetic card action failure");

      it.each(["suspend", "bury"] as const)("refuses a grade during a pending %s, then finishes on remaining card", async (action) => {
        const write = createDeferred<StudyCardRow>();
        const save = action === "suspend" ? setStudyCardSuspended : setStudyCardBuried;
        jest.mocked(save).mockReturnValueOnce(write.promise);
        const view = renderSession();
        await reveal(view);
        const grade = getTextButton(view, s.flashcardsEasy);
        fireEvent.press(menuBtn(view));
        await waitFor(() => expect(view.getByText(s.cardActionsTitle)).toBeTruthy());
        const row = view.getByRole("button", { name: directLabel(s, action) });
        act(() => { fireEvent.press(row); fireEvent.press(grade); });
        expect(save).toHaveBeenCalledTimes(1);
        expect(getTextButton(view, s.flashcardsEasy).props.accessibilityState).toMatchObject({ disabled: true });
        expect(menuBtn(view).props.accessibilityState).toMatchObject({ disabled: true });
        await act(async () => write.resolve(firstCard));
        await waitFor(() => expect(view.getByText(secondCue)).toBeTruthy());
        expect(putCardRow).not.toHaveBeenCalled();
        await reveal(view, secondCue);
        fireEvent.press(getTextButton(view, s.flashcardsEasy));
        await waitFor(() => expect(view.getByText(s.flashcardsSummaryTitle)).toBeTruthy());
        expect(putStudyLogRow).toHaveBeenCalledTimes(1);
        expect(jest.mocked(putStudyLogRow).mock.calls[0][1].cardId).toBe(secondCard.id);
      });

      it("resets timer after burying unrevealed card, disables menu during grade, and holds Close/Back during pending card action", async () => {
        jest.mocked(setStudyCardBuried).mockResolvedValueOnce(firstCard);
        const v1 = renderSession();
        await waitFor(() => expect(v1.getByText(firstCue)).toBeTruthy());
        act(() => { jest.setSystemTime(new Date(2026, 10, 2, 12, 3, 0)); });
        fireEvent.press(menuBtn(v1));
        await waitFor(() => expect(v1.getByText(s.cardActionsTitle)).toBeTruthy());
        fireEvent.press(v1.getByRole("button", { name: directLabel(s, "bury") }));
        await waitFor(() => expect(v1.getByText(secondCue)).toBeTruthy());
        act(() => { jest.setSystemTime(new Date(2026, 10, 2, 12, 5, 0)); });
        await reveal(v1, secondCue);
        fireEvent.press(getTextButton(v1, s.flashcardsEasy));
        await waitFor(() => expect(putStudyLogRow).toHaveBeenCalledTimes(1));
        const dur = jest.mocked(putStudyLogRow).mock.calls[0][1].durationMs ?? 0;
        expect(dur).toBeGreaterThan(110_000);
        expect(dur).toBeLessThanOrEqual(120_000);
        v1.unmount();

        // Menu disabled during pending grade
        const gWrite = createDeferred<void>();
        jest.mocked(putCardRow).mockReturnValueOnce(gWrite.promise);
        const v2 = renderSession();
        await reveal(v2);
        expect(menuBtn(v2).props.accessibilityState).toMatchObject({ disabled: false });
        fireEvent.press(getTextButton(v2, s.flashcardsEasy));
        await waitFor(() => expect(putCardRow).toHaveBeenCalledTimes(2));
        expect(menuBtn(v2).props.accessibilityState).toMatchObject({ disabled: true });
        await act(async () => gWrite.resolve());
        await waitFor(() => expect(v2.getByText(secondCue)).toBeTruthy());
        expect(menuBtn(v2).props.accessibilityState).toMatchObject({ disabled: false });
        v2.unmount();

        // Close waits for pending card action and stays on failure
        const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
        jest.mocked(endReviewSession).mockClear();
        const aWrite = createDeferred<StudyCardRow>();
        jest.mocked(setStudyCardSuspended).mockReturnValueOnce(aWrite.promise).mockResolvedValueOnce(firstCard);
        const v3 = renderSession();
        await openDirectCardAction(v3, s, "front", "suspend");
        await waitFor(() => expect(setStudyCardSuspended).toHaveBeenCalledTimes(1));
        expect(preventing()).toBe(true);
        fireEvent.press(closeBtn(v3));
        expect(mockRouterReplace).not.toHaveBeenCalled();
        expect(closeBtn(v3).props.accessibilityState).toMatchObject({ disabled: true });
        await act(async () => aWrite.reject(failure));
        await waitFor(() => expect(v3.getByText(s.cardActionFailed)).toBeTruthy());
        expect(warn).toHaveBeenCalledWith("[FlashcardSession] Card action failed:", failure);
        expect(endReviewSession).not.toHaveBeenCalled();
        expect(preventing()).toBe(false);
        fireEvent.press(menuBtn(v3));
        await waitFor(() => expect(v3.getByText(s.cardActionsTitle)).toBeTruthy());
        fireEvent.press(v3.getByRole("button", { name: s.cardSuspend }));
        await waitFor(() => expect(v3.getByText(secondCue)).toBeTruthy());
        expect(setStudyCardSuspended).toHaveBeenCalledTimes(2);
        expect(mockRouterReplace).not.toHaveBeenCalled();
        v3.unmount();

        // Back waits for pending card action then dispatches BACK
        mockNavigation.dispatch.mockClear();
        jest.mocked(endReviewSession).mockClear();
        const bWrite = createDeferred<StudyCardRow>();
        jest.mocked(setStudyCardBuried).mockReturnValueOnce(bWrite.promise);
        const v4 = renderSession();
        await openDirectCardAction(v4, s, "front", "bury");
        await waitFor(() => expect(setStudyCardBuried).toHaveBeenCalledTimes(2));
        let held = false;
        act(() => { held = back(); });
        expect(held).toBe(true);
        expect(closeBtn(v4).props.accessibilityState).toMatchObject({ disabled: true });
        await act(async () => bWrite.resolve(firstCard));
        await waitFor(() => expect(mockNavigation.dispatch).toHaveBeenCalledWith(BACK));
        expect(mockRouterReplace).not.toHaveBeenCalled();
        expect(endReviewSession).toHaveBeenCalledWith(mockDatabase, { session: fixtureSession });
      });
    });

    it("handles partial summary failure, first-week minimum announcement, and quiet streak milestone (STR-20, STR-23)", async () => {
      const failure = new Error("synthetic next review date failure");
      const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
      jest.mocked(loadReviewQueue).mockResolvedValue(reviewQueue([firstCard]));
      jest.mocked(getNextEligibleReviewDate).mockRejectedValueOnce(failure);
      const v1 = renderSession();
      await reveal(v1);
      fireEvent.press(getTextButton(v1, s.flashcardsEasy));
      await waitFor(() => expect(v1.getByText(s.flashcardsSummaryTitle)).toBeTruthy());
      expect(v1.queryByText(s.flashcardsReviewSaveFailed)).toBeNull();
      expect(v1.queryByText(s.flashcardsEasy)).toBeNull();
      const row = v1.UNSAFE_getAllByType(Card).find((c) => within(c).queryByText(s.flashcardsSummaryReviewed));
      expect(within(row!).getByText("1")).toBeTruthy();
      expect(v1.queryByText(s.flashcardsSummaryNextReview)).toBeNull();
      expect(warn).toHaveBeenCalledWith("[FlashcardSession] Next review date failed:", failure);
      expect(endReviewSession).toHaveBeenCalledTimes(1);
      v1.unmount();

      // Leave while summary next-date is unresolved and fails
      const nextDate = createDeferred<string | null>();
      jest.mocked(getNextEligibleReviewDate).mockReturnValueOnce(nextDate.promise);
      mockRouterReplace.mockClear();
      const v2 = renderSession();
      await reveal(v2);
      fireEvent.press(getTextButton(v2, s.flashcardsEasy));
      await waitFor(() => expect(getNextEligibleReviewDate).toHaveBeenCalledTimes(2));
      fireEvent.press(closeBtn(v2));
      await waitFor(() => expect(v2.getByText(s.habitExitLeave)).toBeTruthy());
      fireEvent.press(getTextButton(v2, s.habitExitLeave));
      expect(mockRouterReplace).not.toHaveBeenCalled();
      await act(async () => nextDate.reject(failure));
      await waitFor(() => expect(mockRouterReplace).toHaveBeenCalledWith("/(tabs)/home"));
      expect(v2.queryByText(s.flashcardsReviewSaveFailed)).toBeNull();
      v2.unmount();

      // First-week minimum announcement
      jest.mocked(getNextEligibleReviewDate).mockResolvedValue(null);
      jest.mocked(recordWirdProgress).mockResolvedValueOnce({ kind: "minimum_met", length: 2 });
      jest.mocked(loadHabitOverview).mockResolvedValueOnce(seOverview(seRun(SE_TODAY, 2)));
      const v3 = renderSession();
      await reveal(v3);
      fireEvent.press(getTextButton(v3, s.flashcardsEasy));
      await waitFor(() => expect(v3.getByText("Day 2! Two in a row.")).toBeTruthy());
      expect(v3.getByText("2 wird days")).toBeTruthy();
      expect(v3.getByText("Tomorrow")).toBeTruthy();
      expect(v3.getByText(s.flashcardsSummaryDone)).toBeTruthy();
      v3.unmount();

      // Quiet streak milestone (STR-23, GR2-02)
      jest.mocked(recordWirdProgress).mockResolvedValueOnce({ kind: "made_up", madeUpDay: addDays(SE_TODAY, -1), length: 7 });
      jest.mocked(loadHabitOverview).mockResolvedValueOnce(
        seOverview([...seRun(addDays(SE_TODAY, -2), 6), { localDate: addDays(SE_TODAY, -1), status: "made_up", fullMet: false }]),
      );
      const v4 = renderSession();
      await reveal(v4);
      fireEvent.press(getTextButton(v4, s.flashcardsEasy));
      await waitFor(() => expect(v4.getByText("Your streak reached 7 days!")).toBeTruthy());
      expect(v4.queryByText("7 wird days")).toBeNull();
      expect(v4.queryByText(/points?/i)).toBeNull();
    });

    describe("time away from the screen", () => {
      const MINUTE = 60_000;
      const appStateListeners = new Set<(state: ReactNative.AppStateStatus) => void>();
      const appState = ReactNative.AppState as { currentState: unknown };
      const mockedCurrentState = appState.currentState;
      const addAppStateListener = jest.mocked(ReactNative.AppState.addEventListener);
      const mockedAddAppStateListener = addAppStateListener.getMockImplementation();
      type Away = "background" | "blur";

      const setAppState = (state: ReactNative.AppStateStatus) => {
        appState.currentState = state;
        for (const l of [...appStateListeners]) l(state);
      };
      const setFocused = (focused: boolean) => {
        mockFocus.focused = focused;
        for (const l of [...mockFocus.listeners]) l();
      };
      const wait = (ms: number) => act(() => { jest.setSystemTime(Date.now() + ms); });
      const stayAway = (how: Away, ms: number) => {
        act(() => (how === "background" ? setAppState("background") : setFocused(false)));
        wait(ms);
        act(() => (how === "background" ? setAppState("active") : setFocused(true)));
      };

      beforeEach(() => {
        mockFocus.focused = true;
        appStateListeners.clear();
        appState.currentState = "active";
        addAppStateListener.mockImplementation((_type, listener) => {
          appStateListeners.add(listener as (state: ReactNative.AppStateStatus) => void);
          return { remove: () => appStateListeners.delete(listener as (state: ReactNative.AppStateStatus) => void) } as ReturnType<typeof ReactNative.AppState.addEventListener>;
        });
      });
      afterEach(() => {
        if (mockedAddAppStateListener) addAppStateListener.mockImplementation(mockedAddAppStateListener);
        appState.currentState = mockedCurrentState;
        mockFocus.focused = true;
      });

      it.each<[string, Away]>([["background", "background"], ["blur", "blur"]])(
        "counts only on-screen time toward card and summary when away via %s",
        async (_label, how) => {
          jest.mocked(loadReviewQueue).mockResolvedValue(reviewQueue([firstCard]));
          const view = renderSession();
          await waitFor(() => expect(view.getByText(firstCue)).toBeTruthy());
          wait(MINUTE);
          stayAway(how, 6 * MINUTE);
          wait(2 * MINUTE);
          await reveal(view);
          fireEvent.press(getTextButton(view, s.flashcardsEasy));
          await waitFor(() => expect(view.getByText(s.flashcardsSummaryTitle)).toBeTruthy());
          const duration = jest.mocked(putStudyLogRow).mock.calls[0][1].durationMs ?? 0;
          expect(duration).toBeGreaterThanOrEqual(3 * MINUTE);
          expect(duration).toBeLessThan(3 * MINUTE + 10_000);
          expect(view.getByText(s.flashcardsSummaryMinutes.replace("{{n}}", "3"))).toBeTruthy();
        },
      );

      it("starts a requeued card's time when shown again while session counts both", async () => {
        jest.mocked(loadReviewQueue).mockResolvedValue(reviewQueue([firstCard]));
        const view = renderSession();
        await waitFor(() => expect(view.getByText(firstCue)).toBeTruthy());
        wait(MINUTE);
        await reveal(view);
        fireEvent.press(getTextButton(view, s.flashcardsAgain));
        await waitFor(() => expect(view.getByText(s.flashcardsReveal)).toBeTruthy());
        stayAway("background", 6 * MINUTE);
        wait(2 * MINUTE);
        await reveal(view);
        fireEvent.press(getTextButton(view, s.flashcardsEasy));
        await waitFor(() => expect(view.getByText(s.flashcardsSummaryTitle)).toBeTruthy());
        const [first, second] = jest.mocked(putStudyLogRow).mock.calls.map(([, log]) => log.durationMs ?? 0);
        expect(first).toBeGreaterThanOrEqual(MINUTE);
        expect(first).toBeLessThan(MINUTE + 10_000);
        expect(second).toBeGreaterThanOrEqual(2 * MINUTE);
        expect(second).toBeLessThan(2 * MINUTE + 10_000);
        expect(view.getByText(s.flashcardsSummaryMinutes.replace("{{n}}", "3"))).toBeTruthy();
      });
    });
  });
});
