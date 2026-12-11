import React from "react";
import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import MemorizeRoute from "@/app/hifz/memorize";
import HifzReviewRoute from "@/app/hifz/review";
import type { GradingButtons } from "@/components/flashcards/GradingButtons";
import { Qcf2AyahText } from "@/components/flashcards/Qcf2AyahText";
import type { SessionHabitInput } from "@/components/habit/SessionHabitCards";
import type { RecitationPage as RecitationPageView } from "@/components/hifz/RecitationPage";
import { MirroredRow } from "@/components/ui/MirroredRow";
import { StudyCardDeletedError } from "@/lib/fsrs/card-errors";
import { readDeckReviewSettings } from "@/lib/fsrs/queries";
import { endReviewSession, startReviewSession } from "@/lib/fsrs/review-sessions";
import type { StudyCardRow } from "@/lib/fsrs/types";
import { loadHabitOverview } from "@/lib/habit/queries";
import { readHabitSettings } from "@/lib/habit/settings";
import { emitHabitChanged } from "@/lib/habit/use-habit-overview";
import { dismissInboxItem, loadDriftDrills, readMistakeInbox, recordDrillResult, type DriftDrill, type InboxItem } from "@/lib/hifz/errors";
import { INTERLEAVE_PROMPTS_PER_SESSION } from "@/lib/hifz/interleave";
import {
  addCoveredMemorizedPages,
  completeMemorizeChunk,
  loadSecondLooks,
  nextMemorizeTarget,
  saveMemorizeCleanRun,
  saveSecondLook,
  type MemorizeTarget,
  type SecondLook,
} from "@/lib/hifz/memorize";
import { loadRecitationPage, type PageToken, type PageWordsLines, type RecitationPage } from "@/lib/hifz/page-data";
import { loadPageCards, loadTodayWird, readMemorizedPageNumbers, toPlanPage, type PageCard } from "@/lib/hifz/pages";
import { DEFAULT_HIFZ_PLAN, type HifzPlan } from "@/lib/hifz/plan";
import { loadDueRemediation } from "@/lib/hifz/remediation";
import { recordReviewPace, savePageGrade } from "@/lib/hifz/review";
import { similarGroupsForAyahs, similarGroupsOnPages, similarPair, withMemorizedSiblings, type SimilarGroup, type SimilarRef } from "@/lib/hifz/similar";
import { pagesOfJuz } from "@/lib/hifz/units";
import { refreshWeakSpots } from "@/lib/hifz/use-weak-spots";
import { formatNumber } from "@/lib/i18n/count";
import { strings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";
import { returnToTabs } from "@/lib/navigation/return-to-tabs";
import { deferred } from "@/tests/jest/async";
import { openOutboxDatabase } from "@/tests/jest/outbox-sqlite";

type GradingProps = React.ComponentProps<typeof GradingButtons>;
type RecitationProps = React.ComponentProps<typeof RecitationPageView>;
type RemoveAction = { type: string };
type PreventRemove = { prevent: boolean; callback: (options: { data: { action: RemoveAction } }) => void };
type ChunkSave = Awaited<ReturnType<typeof completeMemorizeChunk>>;
type CleanRunSave = Awaited<ReturnType<typeof saveMemorizeCleanRun>>;
type LookSave = Awaited<ReturnType<typeof saveSecondLook>>;

const s = strings.en;
const MINUTE = 60_000;
const MEANINGS = [
  {
    surah: 2,
    ayah: 5,
    en: "Those are upon [right] guidance from their Lord, and it is those who are the successful",
    ar: "أصحاب هذه الصفات يسيرون على نور من ربهم وبتوفيق مِن خالقهم وهاديهم، وهم الفائزون الذين أدركوا ما طلبوا، ونَجَوا من شرِّ ما منه هربوا.",
  },
  {
    surah: 31,
    ayah: 5,
    en: "Those are on [right] guidance from their Lord, and it is those who are the successful",
    ar: "أولئك المتصفون بالصفات السابقة على بيان مِن ربهم ونور، وأولئك هم الفائزون في الدنيا والآخرة.",
  },
];

const mockDatabase = {
  getAllAsync: jest.fn(async (_source?: unknown): Promise<unknown[]> => []),
  getFirstAsync: jest.fn(async (): Promise<unknown> => null),
  runAsync: jest.fn(),
  execAsync: jest.fn(),
  withTransactionAsync: jest.fn(),
};
const mockAudio = { playRange: jest.fn(async () => undefined), rangeState: { active: false, paused: false }, stop: jest.fn(), togglePause: jest.fn() };
const mockNavigation = { getState: () => undefined, dispatch: jest.fn() };
const mockFocus = { focused: true, listeners: new Set<() => void>() };
let mockParams: Record<string, string> = {};
let mockGrading: GradingProps | null = null;
let mockRecitation: RecitationProps | null = null;
let mockHabitInput: SessionHabitInput | null = null;
let mockPreventRemove: PreventRemove | null = null;
let mockUiLanguage: "en" | "ar" = "en";
let mockShowsCommitment = false;
let mockRenderRealRecitation = false;

const BACK: RemoveAction = { type: "GO_BACK" };
const EXIT: RemoveAction = { type: "POP_TO" };
let exits: ("left" | "held")[] = [];

function remove(action: RemoveAction): boolean {
  const guard = mockPreventRemove;
  if (!guard?.prevent) return false;
  const before = mockNavigation.dispatch.mock.calls.length;
  guard.callback({ data: { action } });
  return !mockNavigation.dispatch.mock.calls.slice(before).some(([dispatched]) => dispatched === action);
}
const back = () => remove(BACK);
const preventing = () => mockPreventRemove?.prevent ?? false;

jest.mock("expo-router", () => ({ useLocalSearchParams: () => mockParams, useNavigation: () => mockNavigation }));
jest.mock("@react-navigation/native", () => {
  const ReactMod = jest.requireActual<typeof import("react")>("react");
  return {
    ...jest.requireActual<typeof import("@react-navigation/native")>("@react-navigation/native"),
    usePreventRemove: (prevent: boolean, callback: PreventRemove["callback"]) => {
      mockPreventRemove = { prevent, callback };
    },
    useIsFocused: () =>
      ReactMod.useSyncExternalStore(
        (listener: () => void) => {
          mockFocus.listeners.add(listener);
          return () => mockFocus.listeners.delete(listener);
        },
        () => mockFocus.focused,
      ),
  };
});
jest.mock("@/lib/navigation/return-to-tabs", () => ({ returnToTabs: jest.fn() }));
jest.mock("@/lib/database/provider", () => ({ useDatabase: () => mockDatabase, useDatabaseStatus: () => ({ isReady: true, progress: null, error: null }) }));
jest.mock("@/lib/settings/context", () => {
  const actual = jest.requireActual<typeof import("@/lib/settings/context")>("@/lib/settings/context");
  return {
    ...actual,
    useSettings: () => ({ ...actual.useSettings(), isDark: false, isRTL: mockUiLanguage === "ar", uiLanguage: mockUiLanguage, fontSize: 20, lineHeight: 40 }),
  };
});
jest.mock("@/lib/haptics", () => ({ hapticMedium: jest.fn(), hapticSuccess: jest.fn() }));
jest.mock("@/lib/audio/ayah-audio", () => ({ useAyahAudio: () => mockAudio }));
jest.mock("@/components/mushaf/MushafPage", () => ({ loadPageWordsData: jest.fn(async () => null) }));
jest.mock("@/lib/fonts/use-quran-page-font", () => ({ useQuranPageFontReady: () => true }));
jest.mock("@/components/hifz/RecitationPage", () => {
  const ReactMod = jest.requireActual<typeof import("react")>("react");
  const actual = jest.requireActual<typeof import("@/components/hifz/RecitationPage")>("@/components/hifz/RecitationPage");
  return {
    ...actual,
    RecitationPage: (props: RecitationProps) => {
      mockRecitation = props;
      return mockRenderRealRecitation ? ReactMod.createElement(actual.RecitationPage, props) : null;
    },
  };
});
jest.mock("@/components/flashcards/GradingButtons", () => ({
  GradingButtons: (props: GradingProps) => {
    mockGrading = props;
    return null;
  },
  getGradeSchedulePreviews: () => ({}),
}));
jest.mock("@/components/flashcards/Qcf2AyahText", () => ({ Qcf2AyahText: jest.fn(() => null) }));
jest.mock("@/components/hifz/MistakeTypeSheet", () => ({ MistakeTypeSheet: () => null, errorTypeLabel: () => "Wrong word" }));
jest.mock("@/components/habit/SessionHabitCards", () => ({
  SessionHabitCards: ({ input }: { input: SessionHabitInput }) => {
    mockHabitInput = input;
    return null;
  },
  showsCommitment: () => mockShowsCommitment,
  useCommitmentLabel: (_db: unknown, str: { habitCommitTomorrow: string }) => str.habitCommitTomorrow,
  strongerWirdEvent: (current: unknown, next: { kind: string }) => (next.kind === "none" ? current : next),
}));
jest.mock("@/components/habit/ZaytAnimation", () => ({ ZaytAnimation: () => null, ZaytStill: () => null }));
jest.mock("@/components/ui/Toast", () => {
  const { Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return { Toast: ({ message }: { message: string }) => <Text>{message}</Text> };
});
jest.mock("@/lib/fsrs/review-sessions", () => ({ startReviewSession: jest.fn(), endReviewSession: jest.fn() }));
jest.mock("@/lib/fsrs/queries", () => ({ ...jest.requireActual<typeof import("@/lib/fsrs/queries")>("@/lib/fsrs/queries"), readDeckReviewSettings: jest.fn() }));
jest.mock("@/lib/habit/queries", () => ({ ...jest.requireActual<typeof import("@/lib/habit/queries")>("@/lib/habit/queries"), loadHabitOverview: jest.fn() }));
jest.mock("@/lib/habit/settings", () => ({ ...jest.requireActual<typeof import("@/lib/habit/settings")>("@/lib/habit/settings"), readHabitSettings: jest.fn() }));
jest.mock("@/lib/habit/use-habit-overview", () => ({ emitHabitChanged: jest.fn() }));
jest.mock("@/lib/hifz/pages", () => ({
  ...jest.requireActual<typeof import("@/lib/hifz/pages")>("@/lib/hifz/pages"),
  loadTodayWird: jest.fn(),
  loadPageCards: jest.fn(),
  toPlanPage: jest.fn(),
  readMemorizedPageNumbers: jest.fn(),
}));
jest.mock("@/lib/hifz/page-data", () => ({ loadRecitationPage: jest.fn() }));
jest.mock("@/lib/hifz/errors", () => ({
  ...jest.requireActual<typeof import("@/lib/hifz/errors")>("@/lib/hifz/errors"),
  readMistakeInbox: jest.fn(),
  loadDriftDrills: jest.fn(),
  dismissInboxItem: jest.fn(),
  recordDrillResult: jest.fn(),
}));
jest.mock("@/lib/hifz/remediation", () => ({ ...jest.requireActual<typeof import("@/lib/hifz/remediation")>("@/lib/hifz/remediation"), loadDueRemediation: jest.fn() }));
jest.mock("@/lib/hifz/review", () => ({
  ...jest.requireActual<typeof import("@/lib/hifz/review")>("@/lib/hifz/review"),
  savePageGrade: jest.fn(),
  saveRemediationGrade: jest.fn(),
  recordReviewPace: jest.fn(),
}));
jest.mock("@/lib/hifz/memorize", () => ({
  addCoveredMemorizedPages: jest.fn(),
  completeMemorizeChunk: jest.fn(),
  nextMemorizeTarget: jest.fn(),
  saveMemorizeCleanRun: jest.fn(),
  loadSecondLooks: jest.fn(),
  saveSecondLook: jest.fn(),
}));
jest.mock("@/lib/hifz/similar", () => {
  const actual = jest.requireActual<typeof import("@/lib/hifz/similar")>("@/lib/hifz/similar");
  return {
    ...actual,
    similarGroupsForAyahs: jest.fn(),
    withMemorizedSiblings: jest.fn((...args: Parameters<typeof actual.withMemorizedSiblings>) => actual.withMemorizedSiblings(...args)),
    similarGroupsOnPages: jest.fn(),
    similarPair: jest.fn(),
  };
});
jest.mock("@/lib/hifz/use-weak-spots", () => ({ refreshWeakSpots: jest.fn() }));

const makeToken = (ayah: number, wordPos = 1): PageToken => ({ glyph: `g${ayah}-${wordPos}`, surah: 2, ayah, wordPos, isMarker: false, firstLetter: "ب" });
const pageData: RecitationPage = {
  page: 5,
  lines: [
    { lineNumber: 1, kind: "ayah", centered: false, surahNumber: null, tokens: [makeToken(1, 1), makeToken(1, 2)] },
    { lineNumber: 2, kind: "ayah", centered: false, surahNumber: null, tokens: [makeToken(2, 1)] },
  ],
  ayahs: [{ surah: 2, ayah: 1 }, { surah: 2, ayah: 2 }],
};
const row = { id: "page:madani15:5", deck_id: "hifz-pages", tier: "manzil" } as StudyCardRow;
const siblingRow = { id: "page:madani15:411", deck_id: "hifz-pages", tier: "manzil" } as StudyCardRow;
const siblingCard: PageCard = { row: siblingRow, page: 411, tier: "long_term", history: { declared: true, firstFluentDate: null, grades: [] } };
const saved = {
  wird: { kind: "none" },
  tier: "long_term",
  remediation: { half: null, seam: null },
  transition: { updatedCard: row, shouldRequeueInSession: false, reviewRecord: { rating: 3 } },
} as unknown as Awaited<ReturnType<typeof savePageGrade>>;
const inboxItem: InboxItem = {
  id: "err-1",
  cardId: "page:madani15:5",
  surah: 2,
  ayah: 1,
  word: 1,
  type: "wrong_word",
  corrected: "none",
  siblingRef: null,
  localDate: "2026-11-12",
  cleanCount: 0,
};
const mkTarget = (line = 1): MemorizeTarget => ({
  page: 5,
  pageData,
  fromLine: line,
  toLine: line,
  lineNumbers: new Set([line]),
  ayahs: [{ surah: 2, ayah: line }],
  linkPages: [],
  completesPage: false,
});
const target1 = mkTarget(1);
const target2 = mkTarget(2);
const mkLook = (fromLine: number): SecondLook => ({
  cardId: `chunk:madani15:5:${fromLine}-${fromLine}`,
  page: 5,
  fromLine,
  toLine: fromLine,
  pageData,
  lineNumbers: new Set([fromLine]),
});
const chunkSaved = { wird: { kind: "none" }, pageAdded: false } as unknown as ChunkSave;
const cleanRunSaved = { wird: { kind: "none" }, pageAdded: false } as unknown as CleanRunSave;
const lookSaved = { wird: { kind: "none" } } as unknown as LookSave;

function Wrapper({ children }: React.PropsWithChildren) {
  return (
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>
      {children}
    </SafeAreaProvider>
  );
}
const flush = async () => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
};
const press = (name: string) => fireEvent.press(screen.getByRole("button", { name }));
const grading = (): GradingProps => {
  if (!mockGrading) throw new Error("Grading buttons are not shown");
  return mockGrading;
};

let deviceTime = 0;
const appStateListeners = new Set<(state: AppStateStatus) => void>();
const appState = AppState as { currentState: unknown };
const origAppState = appState.currentState;
const addAppStateListener = jest.mocked(AppState.addEventListener);
const origAddAppStateListener = addAppStateListener.getMockImplementation();

function stayAway(how: "background" | "blur", ms: number) {
  const set = (active: boolean) => {
    if (how === "background") {
      appState.currentState = active ? "active" : "background";
      for (const l of [...appStateListeners]) l(active ? "active" : "background");
    } else {
      mockFocus.focused = active;
      for (const l of [...mockFocus.listeners]) l();
    }
  };
  act(() => set(false));
  deviceTime += ms;
  act(() => set(true));
}

function controlDeviceLifecycle() {
  let nowSpy: jest.SpyInstance;
  beforeEach(() => {
    deviceTime = new Date(2026, 10, 14, 9, 0).getTime();
    nowSpy = jest.spyOn(Date, "now").mockImplementation(() => deviceTime);
    mockFocus.focused = true;
    appStateListeners.clear();
    appState.currentState = "active";
    addAppStateListener.mockImplementation((_type, listener) => {
      appStateListeners.add(listener as (st: AppStateStatus) => void);
      return { remove: () => appStateListeners.delete(listener as (st: AppStateStatus) => void) } as ReturnType<typeof AppState.addEventListener>;
    });
  });
  afterEach(() => {
    nowSpy.mockRestore();
    if (origAddAppStateListener) addAppStateListener.mockImplementation(origAddAppStateListener);
    appState.currentState = origAppState;
    mockFocus.focused = true;
  });
}

function planOf(pages: readonly number[], unit: "page" | "half" = "page", extraCards: PageCard[] = []) {
  const cards: PageCard[] = pages.map((page) => ({
    row: { id: `page:madani15:${page}`, deck_id: "hifz-pages", tier: "manzil" } as StudyCardRow,
    page,
    tier: "long_term",
    history: { declared: true, firstFluentDate: null, grades: [] },
  }));
  jest.mocked(loadTodayWird).mockResolvedValue({
    plan: { ...DEFAULT_HIFZ_PLAN, unit },
    minutesPerReviewPage: 3,
    done: [],
    todo: cards.map((c) => ({ cardId: c.row.id, page: c.page, tier: "long_term", lastReviewDate: null, reviewedToday: false, dueDate: "2026-11-13", retrievability: 0.95 })),
    total: cards.length,
  } as never);
  jest.mocked(loadPageCards).mockResolvedValue([...cards, ...extraCards]);
}

let warnings: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  mockPreventRemove = null;
  mockUiLanguage = "en";
  mockParams = {};
  mockGrading = null;
  mockRecitation = null;
  mockHabitInput = null;
  mockShowsCommitment = false;
  mockRenderRealRecitation = false;
  exits = [];
  warnings = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  jest.mocked(returnToTabs).mockImplementation(() => {
    exits.push(remove(EXIT) ? "held" : "left");
  });
  mockDatabase.getAllAsync.mockImplementation(async () => []);
  mockDatabase.getFirstAsync.mockImplementation(async () => null);
  jest.mocked(startReviewSession).mockReturnValue({ id: "session-1" } as never);
  jest.mocked(endReviewSession).mockResolvedValue(null as never);
  jest.mocked(loadHabitOverview).mockResolvedValue(null as never);
  jest.mocked(readDeckReviewSettings).mockResolvedValue({} as never);
  jest.mocked(readHabitSettings).mockResolvedValue({ showZayt: false } as never);
  jest.mocked(recordReviewPace).mockResolvedValue(undefined);
  jest.mocked(refreshWeakSpots).mockResolvedValue(undefined);
  jest.mocked(readMistakeInbox).mockResolvedValue([]);
  jest.mocked(loadDriftDrills).mockResolvedValue([]);
  jest.mocked(dismissInboxItem).mockResolvedValue(undefined);
  jest.mocked(loadDueRemediation).mockResolvedValue([]);
  jest.mocked(loadRecitationPage).mockResolvedValue(pageData);
  jest.mocked(readMemorizedPageNumbers).mockResolvedValue(new Set());
  jest.mocked(similarGroupsOnPages).mockResolvedValue([]);
  jest.mocked(similarGroupsForAyahs).mockResolvedValue([]);
  const actualSimilar = jest.requireActual<typeof import("@/lib/hifz/similar")>("@/lib/hifz/similar");
  jest.mocked(withMemorizedSiblings).mockImplementation(actualSimilar.withMemorizedSiblings);
  jest.mocked(toPlanPage).mockReturnValue({ retrievability: 0.95 } as never);
  jest.mocked(addCoveredMemorizedPages).mockResolvedValue(0);
  jest.mocked(nextMemorizeTarget).mockResolvedValue(target1);
  jest.mocked(loadSecondLooks).mockResolvedValue({ due: [], nextAt: null });
  jest.mocked(saveSecondLook).mockResolvedValue(lookSaved);
  jest.mocked(saveMemorizeCleanRun).mockResolvedValue(cleanRunSaved);
  jest.mocked(completeMemorizeChunk).mockResolvedValue(chunkSaved);
});
afterEach(() => warnings.mockRestore());

describe("hifz review screen: core, half-pages, exit guards, mistakes, drift and interleave", () => {
  beforeEach(() => planOf([5]));

  async function openCheck() {
    render(<HifzReviewRoute />, { wrapper: Wrapper });
    await flush();
    press(s.hifzDone);
    await flush();
    return grading();
  }
  async function gradeCurrentPage(language: "en" | "ar" = "en", rating: 1 | 2 | 3 | 4 = 3) {
    press(strings[language].hifzDone);
    await act(async () => {
      await mockGrading?.onGrade(rating);
    });
    await flush();
  }

  it("requeues Again pages after drills, counts once, and finalizes pace/summary (PLN-05)", async () => {
    const relearning = { ...row, state: 3, due: "2026-11-14T10:10:00.000Z" } as StudyCardRow;
    jest
      .mocked(savePageGrade)
      .mockResolvedValueOnce({ ...saved, tier: "long_term.needs_work", transition: { updatedCard: relearning, shouldRequeueInSession: true, reviewRecord: { rating: 1 } } } as never)
      .mockResolvedValueOnce(saved);
    jest.mocked(readMistakeInbox).mockResolvedValue([inboxItem]);
    mockDatabase.getFirstAsync.mockResolvedValue({ text_qcf2: "a b", v2_page: 5 });

    const buttons = await openCheck();
    expect(screen.getByText("1 / 2")).toBeTruthy();
    await act(async () => void buttons.onGrade(1));
    await flush();
    expect(screen.getByText("2 / 2")).toBeTruthy();
    expect(screen.getByText(s.hifzPageComesBack)).toBeTruthy();

    press(s.hifzDrillShow);
    await act(async () => press(s.hifzDrillClean));
    await flush();
    expect(screen.getByText("2 / 2")).toBeTruthy();
    expect(screen.getByText(s.hifzOnceMore)).toBeTruthy();
    await gradeCurrentPage();

    expect(savePageGrade).toHaveBeenCalledTimes(2);
    expect(jest.mocked(savePageGrade).mock.calls[0][1]).toMatchObject({ card: row, firstGradeInSession: true });
    expect(jest.mocked(savePageGrade).mock.calls[1][1]).toMatchObject({ card: relearning, firstGradeInSession: false });
    expect(screen.getByText(s.hifzSummaryTitle)).toBeTruthy();
    expect(screen.getByText("Wird 1 of 1 pages")).toBeTruthy();
    expect(jest.mocked(recordReviewPace).mock.calls[0][1]).toMatchObject({ pages: 1, current: 3 });
    expect(mockHabitInput).toMatchObject({ total: 1 });
  });

  it("recites a page in two halves and grades it once with the lower half's proposal (UNIT-02)", async () => {
    planOf([5], "half");
    const fourLines: RecitationPage = {
      page: 5,
      lines: [1, 2, 3, 4].map((n) => ({ lineNumber: n, kind: "ayah" as const, centered: false, surahNumber: null, tokens: [makeToken(n, 1), makeToken(n, 2)] })),
      ayahs: [1, 2, 3, 4].map((ayah) => ({ surah: 2, ayah })),
    };
    jest.mocked(loadRecitationPage).mockResolvedValue(fourLines);
    jest.mocked(savePageGrade).mockResolvedValue(saved);
    render(<HifzReviewRoute />, { wrapper: Wrapper });
    await flush();

    expect(screen.getByText("1 / 1")).toBeTruthy();
    expect(screen.getByText(`Page 5 · ${s.hifzHalfA}`)).toBeTruthy();
    expect([...mockRecitation!.lineNumbers!]).toEqual([1, 2]);
    expect(screen.getByText(s.hifzRecitePromptHalf)).toBeTruthy();
    expect(screen.getByText(s.hifzReciteInSalah)).toBeTruthy();
    fireEvent.press(screen.getByText(s.hifzPeek));
    press(s.hifzDone);
    await flush();
    expect(screen.getByText(s.hifzMarkMistakesHalf)).toBeTruthy();
    expect(mockGrading).toBeNull();

    press(s.hifzNextHalf);
    await flush();
    expect(screen.getByText(`Page 5 · ${s.hifzHalfB}`)).toBeTruthy();
    expect([...mockRecitation!.lineNumbers!]).toEqual([3, 4]);
    expect(screen.queryByText(s.hifzReciteInSalah)).toBeNull();
    press(s.hifzDone);
    await flush();
    expect(grading().proposed).toBe(2);
    await act(async () => void grading().onGrade(3));
    await flush();

    expect(savePageGrade).toHaveBeenCalledTimes(1);
    const input = jest.mocked(savePageGrade).mock.calls[0][1];
    expect(input.attempt).toBeUndefined();
    expect(input).toMatchObject({ card: row, rating: 3, page: fourLines, firstToken: fourLines.lines[0].tokens[0] });
    expect(input.halves?.a.peeked).toEqual([fourLines.lines[0].tokens[0]]);
    expect(input.halves?.b).toMatchObject({ level: 4, peeked: [], shown: [] });
    expect(screen.getByText(s.hifzSummaryTitle)).toBeTruthy();
    expect(screen.getByText("Wird 1 of 1 pages")).toBeTruthy();
  });

  it("guards double-taps, summary loading, failed saves, removal prevention, Close/Back holds and partial exit (PLAN-12)", async () => {
    const first = deferred<typeof saved>();
    const second = deferred<typeof saved>();
    const overview = deferred<null>();
    jest.mocked(savePageGrade).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    jest.mocked(loadHabitOverview).mockReturnValueOnce(overview.promise as never);

    const buttons = await openCheck();
    expect([preventing(), back()]).toEqual([false, false]);
    await act(async () => {
      void buttons.onGrade(3);
      void buttons.onGrade(3);
    });
    expect(savePageGrade).toHaveBeenCalledTimes(1);
    expect(preventing()).toBe(true);
    await act(async () => first.reject(new Error("disk full")));
    await flush();
    expect(preventing()).toBe(false);
    expect(screen.getByText(s.hifzSaveFailed)).toBeTruthy();
    expect(warnings).toHaveBeenCalled();

    await act(async () => void grading().onGrade(3));
    expect(preventing()).toBe(true);
    await act(async () => second.resolve(saved));
    await flush();
    await act(async () => void grading().onGrade(3));
    expect(savePageGrade).toHaveBeenCalledTimes(2);
    await act(async () => overview.resolve(null));
    await flush();
    expect(screen.getByText(s.hifzSummaryTitle)).toBeTruthy();
    expect(preventing()).toBe(false);
    screen.unmount();

    // Close & Back held during unresolved save (resolve leaves; reject stays without carrying leave over).
    for (const trigger of ["close", "back"] as const) {
      jest.clearAllMocks();
      exits = [];
      const okSave = deferred<typeof saved>();
      jest.mocked(savePageGrade).mockReturnValueOnce(okSave.promise);
      await openCheck();
      await act(async () => void grading().onGrade(3));
      if (trigger === "close") {
        press(s.genericClose);
        expect(returnToTabs).not.toHaveBeenCalled();
      } else {
        let held = false;
        act(() => { held = back(); });
        expect(held).toBe(true);
        expect(screen.getByRole("button", { name: s.genericClose }).props.accessibilityState).toMatchObject({ disabled: true });
      }
      await act(async () => okSave.resolve(saved));
      await flush();
      if (trigger === "close") expect(exits).toEqual(["left"]);
      else {
        expect(mockNavigation.dispatch).toHaveBeenCalledWith(BACK);
        expect(returnToTabs).not.toHaveBeenCalled();
      }
      expect(endReviewSession).toHaveBeenCalled();
      screen.unmount();

      jest.clearAllMocks();
      const failSave = deferred<typeof saved>();
      jest.mocked(savePageGrade).mockReturnValueOnce(failSave.promise).mockResolvedValueOnce(saved);
      await openCheck();
      await act(async () => void grading().onGrade(3));
      if (trigger === "close") press(s.genericClose);
      else expect(back()).toBe(true);
      await act(async () => failSave.reject(new Error("disk full")));
      await flush();
      expect(returnToTabs).not.toHaveBeenCalled();
      expect(screen.getByText(s.hifzSaveFailed)).toBeTruthy();
      await act(async () => void grading().onGrade(3));
      await flush();
      expect(savePageGrade).toHaveBeenCalledTimes(2);
      expect(screen.getByText(s.hifzSummaryTitle)).toBeTruthy();
      expect(returnToTabs).not.toHaveBeenCalled();
      screen.unmount();
    }

    // Partial review exit via Close (Stay/Leave), Back confirm, and in-flight 2nd grade.
    jest.clearAllMocks();
    planOf([5, 6]);
    jest.mocked(savePageGrade).mockResolvedValue(saved);
    await openCheck();
    await act(async () => void grading().onGrade(3));
    await flush();
    press(s.genericClose);
    fireEvent.press(screen.getByText(s.habitExitStay));
    expect(screen.queryByText(s.hifzSummaryTitle)).toBeNull();
    expect(endReviewSession).not.toHaveBeenCalled();
    press(s.genericClose);
    fireEvent.press(screen.getByText(s.habitExitLeave));
    await flush();
    expect(screen.getByText("Wird 1 of 2 pages")).toBeTruthy();
    expect(mockHabitInput).toMatchObject({ total: 1 });
    expect([savePageGrade, recordReviewPace, endReviewSession].map((f) => jest.mocked(f).mock.calls.length)).toEqual([1, 1, 1]);
    expect(returnToTabs).not.toHaveBeenCalled();
    press(s.flashcardsSummaryDone);
    expect(returnToTabs).toHaveBeenCalledTimes(1);
    screen.unmount();

    jest.clearAllMocks();
    planOf([5, 6]);
    jest.mocked(savePageGrade).mockResolvedValue(saved);
    await openCheck();
    await act(async () => void grading().onGrade(3));
    await flush();
    let held = false;
    act(() => { held = back(); });
    expect(held).toBe(true);
    expect(screen.getByText(s.habitExitTitle)).toBeTruthy();
    fireEvent.press(screen.getByText(s.habitExitLeave));
    await flush();
    expect(mockNavigation.dispatch).toHaveBeenCalledWith(BACK);
    expect(endReviewSession).toHaveBeenCalled();
    screen.unmount();

    jest.clearAllMocks();
    planOf([5, 6, 7]);
    const save2 = deferred<typeof saved>();
    jest.mocked(savePageGrade).mockResolvedValueOnce(saved).mockReturnValueOnce(save2.promise);
    await openCheck();
    await act(async () => void grading().onGrade(3));
    await flush();
    press(s.hifzDone);
    await act(async () => void grading().onGrade(3));
    press(s.genericClose);
    fireEvent.press(screen.getByText(s.habitExitLeave));
    expect(endReviewSession).not.toHaveBeenCalled();
    await act(async () => save2.resolve(saved));
    await flush();
    expect(screen.getByText("Wird 2 of 3 pages")).toBeTruthy();
    expect(mockHabitInput).toMatchObject({ total: 2 });
    expect([jest.mocked(savePageGrade).mock.calls.length, jest.mocked(recordReviewPace).mock.calls.length]).toEqual([2, 1]);
    expect(returnToTabs).not.toHaveBeenCalled();
  });

  it("summarizes mistakes mode drills including double-tap dismiss protection (PLAN-07)", async () => {
    mockParams = { mode: "mistakes" };
    jest.mocked(readMistakeInbox).mockResolvedValue([inboxItem, { ...inboxItem, id: "second" }, { ...inboxItem, id: "third" }]);
    const verse = "عَمَّ يَتَسَآءَلُونَ";
    mockDatabase.getFirstAsync.mockResolvedValue({ text_qcf2: "a b e", text_uthmani: verse, v2_page: 5 });
    const dismissal = deferred<void>();
    jest.mocked(dismissInboxItem).mockReturnValue(dismissal.promise);
    render(<HifzReviewRoute />, { wrapper: Wrapper });
    await flush();
    expect(Qcf2AyahText).not.toHaveBeenCalled();
    press(s.hifzDrillShow);
    expect(jest.mocked(Qcf2AyahText).mock.lastCall?.[0]).toMatchObject({ textUthmani: verse, textQcf2: "a b e" });
    const dismiss = screen.getByRole("button", { name: s.hifzDrillDismiss });
    await act(async () => {
      fireEvent.press(dismiss);
      fireEvent.press(dismiss);
    });
    expect(dismissInboxItem).toHaveBeenCalledTimes(1);
    expect(recordDrillResult).not.toHaveBeenCalled();
    await act(async () => dismissal.resolve());
    await flush();
    expect(refreshWeakSpots).toHaveBeenCalledWith(mockDatabase);
    for (const action of [s.hifzDrillClean, s.hifzDrillAgain]) {
      press(s.hifzDrillShow);
      await act(async () => press(action));
    }
    expect(screen.getByText(s.hifzDrillSummaryTitle)).toBeTruthy();
    for (const label of [s.hifzDrillClean, s.hifzDrillAgain, s.hifzSummaryDismissed]) {
      const r = screen.UNSAFE_getAllByType(MirroredRow).find((item) => within(item).queryByText(label));
      expect(within(r!).getByText("1")).toBeTruthy();
    }
    expect(screen.queryByText(s.hifzSummaryPages)).toBeNull();
    expect(screen.queryByText(s.hifzSummaryMarked)).toBeNull();
  });

  describe("time away from review screen", () => {
    controlDeviceLifecycle();

    it.each(["background", "blur"] as const)("excludes %s time from page duration, pace and summary", async (how) => {
      jest.mocked(savePageGrade).mockResolvedValue(saved);
      await openCheck();
      deviceTime += MINUTE;
      stayAway(how, 6 * MINUTE);
      deviceTime += 2 * MINUTE;
      await act(async () => void grading().onGrade(3));
      await flush();
      expect(jest.mocked(savePageGrade).mock.calls[0][1].durationMs).toBe(3 * MINUTE);
      expect(jest.mocked(recordReviewPace).mock.calls[0][1].minutes).toBe(3);
      expect(mockHabitInput?.durationMs).toBe(3 * MINUTE);
    });

    it("times each page independently while the session sums them", async () => {
      planOf([5, 6]);
      jest.mocked(savePageGrade).mockResolvedValue(saved);
      await openCheck();
      deviceTime += MINUTE;
      stayAway("background", 6 * MINUTE);
      deviceTime += MINUTE;
      await act(async () => void grading().onGrade(3));
      await flush();
      deviceTime += MINUTE;
      press(s.hifzDone);
      await flush();
      deviceTime += MINUTE;
      await act(async () => void grading().onGrade(3));
      await flush();
      expect(jest.mocked(savePageGrade).mock.calls.map(([, i]) => i.durationMs)).toEqual([2 * MINUTE, 2 * MINUTE]);
      expect(jest.mocked(recordReviewPace).mock.calls[0][1]).toMatchObject({ minutes: 4, pages: 2 });
      expect(mockHabitInput?.durationMs).toBe(4 * MINUTE);
    });
  });

  describe("drift follow-ups and interleaved prompts (SCH-07, MUT-03 to MUT-05)", () => {
    const refLabel = (name: string, ref: string) => `\u200E${name}\u200E ${ref}`;
    const optionLabel = (name: string, ref: string, page: number) => `${refLabel(name, ref)} · Page ${page}`;
    const mkRef = (surah: number, ayah: number, surahName: string, page: number): SimilarRef => ({
      surah,
      ayah,
      surahName,
      pre: "أُو۟لَٰٓئِكَ",
      similar: "عَلَىٰ هُدًى",
      post: surah === 2 ? "مِّن رَّبِّهِمْ" : "مِّن رَّبِّهِمْ ۖ",
      page,
    });
    const pair = { groupId: "g1", self: mkRef(2, 5, "البقرة", 2), sibling: mkRef(31, 5, "لقمان", 411) };
    const mkGroup = (self: SimilarRef, siblings: SimilarRef[], groupId = "g1"): SimilarGroup => ({ groupId, kind: "similar", self, siblings });
    const drift = (sessionsSince: number): DriftDrill => ({ errorId: "err-drift", errorIds: ["err-drift"], pair, siblingPage: sessionsSince === 0 ? 411 : null, sessionsSince });
    const driftInbox = (id: string): InboxItem => ({
      id,
      cardId: "page:madani15:2",
      surah: 2,
      ayah: 5,
      word: 3,
      type: "mutashabih_drift",
      corrected: "none",
      siblingRef: "31:5",
      localDate: "2026-11-12",
      cleanCount: 0,
    });
    const dismissDrill = async () => {
      press(s.hifzDrillShow);
      await act(async () => press(s.hifzDrillDismiss));
      await flush();
    };

    beforeEach(() => {
      planOf([], "page", [siblingCard]);
      mockDatabase.getAllAsync.mockImplementation(async (source?: unknown) => {
        if (/FROM translations/.test(String(source))) return MEANINGS.map(({ surah, ayah, en }) => ({ surah, ayah, text: en }));
        if (/FROM tafseer/.test(String(source))) return MEANINGS.map(({ surah, ayah, ar }) => ({ surah, ayah, text: ar }));
        return [];
      });
      jest.mocked(loadRecitationPage).mockResolvedValue({
        page: 411,
        lines: [{ lineNumber: 1, kind: "ayah", centered: false, surahNumber: null, tokens: [{ glyph: "g", surah: 31, ayah: 5, wordPos: 1, isMarker: false, firstLetter: "أ" }] }],
        ayahs: [{ surah: 31, ayah: 5 }],
      });
      jest.mocked(savePageGrade).mockResolvedValue({ ...saved, transition: { updatedCard: siblingRow, shouldRequeueInSession: false, reviewRecord: { rating: 3 } } } as never);
    });

    it("drills sibling page + EN pair prompt (session 0), AR sibling prompt (session 1), and dismissed drift rules", async () => {
      jest.mocked(loadDriftDrills).mockResolvedValue([drift(0)]);
      const v1 = render(<HifzReviewRoute />, { wrapper: Wrapper });
      await flush();
      expect(screen.getByText("1 / 1")).toBeTruthy();
      expect(screen.getByText(s.hifzSimilarTitle)).toBeTruthy();
      expect(screen.getByText(interpolate(s.hifzDriftPage, { sibling: "31:5", ref: "2:5" }))).toBeTruthy();
      await gradeCurrentPage();
      expect(jest.mocked(savePageGrade).mock.calls[0][1].card).toBe(siblingRow);

      expect(screen.getByText(s.hifzPairTitle)).toBeTruthy();
      expect(screen.getByText(s.hifzPairPrompt)).toBeTruthy();
      expect(screen.getByText(refLabel("البقرة", "2:5"))).toBeTruthy();
      expect(screen.queryByText(optionLabel("لقمان", "31:5", 411))).toBeNull();
      const opts = screen.getAllByRole("radio");
      expect(opts).toHaveLength(2);
      expect(screen.getByRole("button", { name: s.hifzMemorizeNext })).toBeDisabled();
      fireEvent.press(opts[1]);
      expect(screen.getByText(s.hifzPairOther)).toBeTruthy();
      expect(screen.getByText(optionLabel("لقمان", "31:5", 411))).toBeTruthy();
      expect(screen.getByText(optionLabel("البقرة", "2:5", 2))).toBeTruthy();
      expect(within(opts[1]).getByText(s.hifzPairYourChoice)).toBeTruthy();
      expect(within(opts[0]).getByLabelText(s.hifzPairAnswer)).toBeTruthy();
      expect(screen.getByRole("button", { name: s.hifzMemorizeNext })).toBeEnabled();
      press(s.hifzMemorizeNext);
      await flush();
      expect(screen.getByText(s.hifzSummaryTitle)).toBeTruthy();
      v1.unmount();

      // Session 1 in Arabic.
      mockUiLanguage = "ar";
      const ar = strings.ar;
      jest.mocked(loadDriftDrills).mockResolvedValue([drift(1)]);
      const v2 = render(<HifzReviewRoute />, { wrapper: Wrapper });
      await flush();
      expect(screen.getByText("١ / ١")).toBeTruthy();
      expect(screen.getByText(ar.hifzPairTitle)).toBeTruthy();
      expect(screen.getByText("لقمان ٣١:٥")).toBeTruthy();
      fireEvent.press(screen.getAllByRole("radio")[1]);
      expect(screen.getByText(ar.hifzPairRight)).toBeTruthy();
      expect(screen.getByText("البقرة ٢:٥، صفحة ٢")).toBeTruthy();
      expect(screen.getByRole("button", { name: ar.hifzMemorizeNext })).toBeTruthy();
      v2.unmount();

      // Dismissed drift: sole drops all, older keeps pair, another shared-page drift keeps page with updated reason.
      mockUiLanguage = "en";
      jest.mocked(savePageGrade).mockClear();
      jest.mocked(readMistakeInbox).mockResolvedValue([driftInbox("err-drift")]);
      jest.mocked(loadDriftDrills).mockResolvedValue([drift(0)]);
      const v3 = render(<HifzReviewRoute />, { wrapper: Wrapper });
      await flush();
      expect(screen.getByText("1 / 2")).toBeTruthy();
      await dismissDrill();
      expect(dismissInboxItem).toHaveBeenCalledWith(mockDatabase, { id: "err-drift" });
      expect(screen.getByText(s.hifzSummaryTitle)).toBeTruthy();
      expect(screen.queryByText(s.hifzPairTitle)).toBeNull();
      expect(savePageGrade).not.toHaveBeenCalled();
      v3.unmount();

      jest.mocked(loadDriftDrills).mockResolvedValue([{ ...drift(0), errorIds: ["err-older", "err-drift"] }]);
      const v4 = render(<HifzReviewRoute />, { wrapper: Wrapper });
      await flush();
      await dismissDrill();
      expect(screen.queryByText(s.hifzSummaryTitle)).toBeNull();
      expect(screen.getByText("2 / 2")).toBeTruthy();
      v4.unmount();

      const other = { groupId: "g2", self: mkRef(7, 52, "الأعراف", 157), sibling: mkRef(31, 3, "لقمان", 411) };
      jest.mocked(loadDriftDrills).mockResolvedValue([drift(0), { errorId: "err-other", errorIds: ["err-other"], pair: other, siblingPage: 411, sessionsSince: 0 }]);
      render(<HifzReviewRoute />, { wrapper: Wrapper });
      await flush();
      await dismissDrill();
      expect(screen.getByText("2 / 2")).toBeTruthy();
      expect(screen.getByText(interpolate(s.hifzDriftPage, { sibling: "31:3", ref: "7:52" }))).toBeTruthy();
      await gradeCurrentPage();
      expect(jest.mocked(savePageGrade).mock.calls[0][1].card).toBe(siblingRow);
      expect(screen.getByText(refLabel("الأعراف", "7:52"))).toBeTruthy();
      fireEvent.press(screen.getAllByRole("radio")[0]);
      press(s.hifzMemorizeNext);
      await flush();
      expect(screen.getByText(s.hifzSummaryTitle)).toBeTruthy();
    });

    it.each(["en", "ar"] as const)("interleaves a similar-verse prompt two pages later with meanings (%s)", async (language) => {
      mockUiLanguage = language;
      const t = strings[language];
      const n = (v: number) => formatNumber(v, language);
      planOf([2, 3, 4, 5], "page", [siblingCard]);
      jest.mocked(readMemorizedPageNumbers).mockResolvedValue(new Set([2, 3, 4, 5, 411]));
      jest.mocked(similarGroupsOnPages).mockResolvedValue([
        mkGroup(pair.self, [pair.sibling]),
        mkGroup(mkRef(2, 25, "البقرة", 3), [pair.sibling]),
        mkGroup(mkRef(2, 40, "البقرة", 4), [mkRef(40, 9, "غافر", 468)], "g3"),
      ]);
      jest.mocked(similarPair).mockResolvedValue(pair);

      render(<HifzReviewRoute />, { wrapper: Wrapper });
      await flush();
      expect(screen.getByText(`${n(1)} / ${n(4)}`)).toBeTruthy();
      await gradeCurrentPage(language);
      expect(screen.getByText(`${n(2)} / ${n(4)}`)).toBeTruthy();
      expect(similarPair).toHaveBeenCalledWith(mockDatabase, pair.self, pair.sibling);
      await gradeCurrentPage(language);
      expect(screen.getByText(`${n(3)} / ${n(4)}`)).toBeTruthy();
      await gradeCurrentPage(language);

      expect(screen.getByText(`${n(3)} / ${n(4)}`)).toBeTruthy();
      expect(screen.getByText(t.hifzPairTitle)).toBeTruthy();
      expect(screen.getByText(language === "ar" ? "البقرة ٢:٥" : "\u200Eالبقرة\u200E 2:5")).toBeTruthy();
      expect(screen.queryByText(MEANINGS[0][language])).toBeNull();
      fireEvent.press(screen.getAllByRole("radio")[0]);
      expect(screen.getByText(t.hifzPairRight)).toBeTruthy();
      expect(screen.getByText(MEANINGS[0][language])).toBeTruthy();
      expect(screen.getByText(MEANINGS[1][language])).toBeTruthy();
      press(t.hifzMemorizeNext);
      await flush();
      expect(screen.getByText(`${n(4)} / ${n(4)}`)).toBeTruthy();
      await gradeCurrentPage(language);
      expect(screen.getByText(t.hifzSummaryTitle)).toBeTruthy();
      expect(savePageGrade).toHaveBeenCalledTimes(4);
      expect(screen.getByText(interpolate(t.hifzSummaryPlan, { done: n(4), total: n(4) }))).toBeTruthy();
      expect(jest.mocked(recordReviewPace).mock.calls[0][1]).toMatchObject({ pages: 4 });
      expect(similarPair).toHaveBeenCalledTimes(1);
    });

    it("places interleave at end for short sessions, skips drift-covered pairs, and caps per-session prompts", async () => {
      planOf([2, 3], "page", [siblingCard]);
      jest.mocked(readMemorizedPageNumbers).mockResolvedValue(new Set([2, 3, 411]));
      jest.mocked(similarGroupsOnPages).mockResolvedValue([mkGroup(pair.self, [pair.sibling])]);
      jest.mocked(similarPair).mockResolvedValue(pair);
      const v1 = render(<HifzReviewRoute />, { wrapper: Wrapper });
      await flush();
      await gradeCurrentPage();
      expect(screen.getByText("2 / 2")).toBeTruthy();
      expect(screen.getByText(s.hifzPageN.replace("{{n}}", "3"), { exact: false })).toBeTruthy();
      await gradeCurrentPage();
      expect(screen.getByText(s.hifzPairTitle)).toBeTruthy();
      v1.unmount();

      jest.mocked(similarPair).mockClear();
      planOf([2, 3, 4], "page", [siblingCard]);
      jest.mocked(readMemorizedPageNumbers).mockResolvedValue(new Set([2, 3, 4, 411]));
      jest.mocked(loadDriftDrills).mockResolvedValue([drift(1)]);
      const v2 = render(<HifzReviewRoute />, { wrapper: Wrapper });
      await flush();
      await gradeCurrentPage();
      expect(screen.getByText("2 / 3")).toBeTruthy();
      expect(similarPair).not.toHaveBeenCalled();
      v2.unmount();

      jest.mocked(loadDriftDrills).mockResolvedValue([]);
      jest.mocked(savePageGrade).mockClear();
      jest.mocked(similarPair).mockClear();
      const pages = [2, 3, 4, 5, 6, 7];
      planOf(pages, "page", [siblingCard]);
      jest.mocked(readMemorizedPageNumbers).mockResolvedValue(new Set([...pages, 411]));
      jest.mocked(similarGroupsOnPages).mockResolvedValue(pages.map((p) => mkGroup(mkRef(2, p * 10, "البقرة", p), [mkRef(31, p, "لقمان", 411)], `g-${p}`)));
      jest.mocked(similarPair).mockImplementation(async (_db, self, sibling) => ({
        groupId: `g-${self.ayah / 10}`,
        self: mkRef(self.surah, self.ayah, "البقرة", self.ayah / 10),
        sibling: mkRef(sibling.surah, sibling.ayah, "لقمان", 411),
      }));
      render(<HifzReviewRoute />, { wrapper: Wrapper });
      await flush();
      for (let i = 0; i < pages.length; i += 1) {
        while (screen.queryByText(s.hifzPairTitle)) {
          fireEvent.press(screen.getAllByRole("radio")[0]);
          press(s.hifzMemorizeNext);
          await flush();
        }
        await gradeCurrentPage();
      }
      expect(similarPair).toHaveBeenCalledTimes(INTERLEAVE_PROMPTS_PER_SESSION);
      expect(savePageGrade).toHaveBeenCalledTimes(pages.length);
    });
  });
});

describe("new memorization screen: repetitions, saves, guards, second looks and time tracking", () => {
  beforeEach(() => {
    jest.mocked(loadTodayWird).mockResolvedValue({ plan: DEFAULT_HIFZ_PLAN, newLines: 3, memorizeLinesToday: 0, daily: { backlog: false } } as never);
  });

  async function openMemorize(planOverrides?: Partial<HifzPlan>) {
    if (planOverrides) {
      jest.mocked(loadTodayWird).mockResolvedValue({ plan: { ...DEFAULT_HIFZ_PLAN, ...planOverrides }, newLines: 3, memorizeLinesToday: 0, daily: { backlog: false } } as never);
    }
    const view = render(<MemorizeRoute />, { wrapper: Wrapper });
    await flush();
    return view;
  }

  async function openMemorizeCleanRun() {
    const view = await openMemorize();
    for (let i = 0; i < 3; i += 1) press(s.hifzMemorizeNext);
    for (let i = 0; i < 10; i += 1) press(s.hifzMemorizeReadOnce);
    press(s.hifzMemorizeNext);
    for (let i = 0; i < 3; i += 1) {
      press(s.hifzDrillShow);
      press(s.hifzMemorizeClean);
    }
    press(s.hifzDrillShow);
    expect(screen.getByText("Clean in a row: 2 of 3")).toBeTruthy();
    return view;
  }

  async function openMemorizeCheck() {
    await openMemorizeCleanRun();
    press(s.hifzMemorizeClean);
    await flush();
    press(s.hifzDrillShow);
    press(s.hifzMemorizeClean);
    press(s.hifzDrillShow);
    return grading();
  }

  it("follows plan repetition counts (2/20/5 and 1/1/1) and checks real RecitationPage chain across pages 580-581 (SBQ-01, PLAN-08)", async () => {
    const v1 = await openMemorize({ memorizeRepetitions: { listen: 2, looking: 20, cleanInARow: 5 } });
    expect(screen.getByText(s.hifzMemorizeIntention)).toBeTruthy();
    expect(screen.getAllByText("Page 5 · Lines 1 to 1")).toHaveLength(1);
    press(s.hifzMemorizeNext);
    expect(screen.getByText("Listen while you follow the text. Repeats: 2.")).toBeTruthy();
    press(s.hifzMemorizePlay);
    expect(mockAudio.playRange).toHaveBeenCalledWith({ ayahs: target1.ayahs, repeatRange: 2 });
    press(s.hifzMemorizeNext);
    press(s.hifzMemorizeNext);
    expect(screen.getByText("0 of 20")).toBeTruthy();
    for (let i = 0; i < 19; i += 1) press(s.hifzMemorizeReadOnce);
    expect(screen.getByText("19 of 20")).toBeTruthy();
    expect(screen.queryByRole("button", { name: s.hifzMemorizeNext })).toBeNull();
    press(s.hifzMemorizeReadOnce);
    expect(screen.getByText("20 of 20")).toBeTruthy();
    press(s.hifzMemorizeNext);
    press(s.hifzDrillShow);
    press(s.hifzMemorizeClean);
    expect(screen.getByText(s.hifzMemorizeStepChunk)).toBeTruthy();
    expect(screen.getByText("Clean in a row: 0 of 5")).toBeTruthy();
    for (let i = 0; i < 4; i += 1) {
      press(s.hifzDrillShow);
      press(s.hifzMemorizeClean);
    }
    expect(screen.getByText("Clean in a row: 4 of 5")).toBeTruthy();
    expect(saveMemorizeCleanRun).not.toHaveBeenCalled();
    press(s.hifzDrillShow);
    press(s.hifzMemorizeClean);
    await flush();
    expect(saveMemorizeCleanRun).toHaveBeenCalledTimes(1);
    expect(screen.getByText(s.hifzMemorizeStepLink)).toBeTruthy();
    v1.unmount();

    // 1/1/1 with real RecitationPage over bundled Quran pages 580-581.
    mockRenderRealRecitation = true;
    jest.mocked(saveMemorizeCleanRun).mockClear();
    const store = await openOutboxDatabase();
    try {
      store.sql.exec(`
        ATTACH DATABASE 'file:assets/data/quran.db?mode=ro' AS bundled;
        CREATE TEMP VIEW quran_text AS SELECT * FROM bundled.quran_text;
        CREATE TEMP VIEW page_lines AS SELECT * FROM bundled.page_lines;
      `);
      const actualPages = jest.requireActual<typeof import("@/lib/hifz/pages")>("@/lib/hifz/pages");
      const actualPageData = jest.requireActual<typeof import("@/lib/hifz/page-data")>("@/lib/hifz/page-data");
      const memorize = jest.requireActual<typeof import("@/lib/hifz/memorize")>("@/lib/hifz/memorize");
      jest.mocked(loadPageCards).mockImplementation(actualPages.loadPageCards);
      jest.mocked(toPlanPage).mockImplementation(actualPages.toPlanPage);
      jest.mocked(loadRecitationPage).mockImplementation(actualPageData.loadRecitationPage);
      await actualPages.declareMemorizedPages(store.db, { pages: pagesOfJuz(30), cycleDays: 30 });
      const pageWords: PageWordsLines[] = JSON.parse(readFileSync("assets/data/layout/page-words.json", "utf8"));
      const lesson = await memorize.nextMemorizeTarget(store.db, { plan: DEFAULT_HIFZ_PLAN, wantLines: 3, pageWords: (p: number) => pageWords[p - 1] });
      expect(lesson).toMatchObject({ page: 581, fromLine: 1, toLine: 4 });
      jest.mocked(nextMemorizeTarget).mockResolvedValue(lesson);
      const ayahs = await store.db.getAllAsync<{ ayah: number; text: string }>(
        "SELECT ayah, text_uthmani AS text FROM quran_text WHERE surah = 77 AND ayah BETWEEN 18 AND 28 ORDER BY ayah",
      );
      const expected = (first: number, last: number) => ayahs.filter((r) => r.ayah >= first && r.ayah <= last).map((r) => r.text).join(" ");
      const recitation = () => screen.queryAllByLabelText(/[\u0621-\u064a]/).map((l) => l.props.accessibilityLabel).join(" ");

      await openMemorize({ memorizeRepetitions: { listen: 1, looking: 1, cleanInARow: 1 } });
      for (let i = 0; i < 3; i += 1) press(s.hifzMemorizeNext);
      expect(screen.getByText("0 of 1")).toBeTruthy();
      expect(recitation()).toBe(expected(20, 28));
      press(s.hifzMemorizeReadOnce);
      press(s.hifzMemorizeNext);
      for (let last = 20; last <= 28; last += 1) {
        expect(recitation()).toBe("");
        press(s.hifzDrillShow);
        expect(recitation()).toBe(expected(20, last));
        press(s.hifzMemorizeClean);
      }
      expect(recitation()).toBe("");
      press(s.hifzDrillShow);
      expect(recitation()).toBe(expected(20, 28));
      press(s.hifzMemorizeClean);
      await flush();
      expect(saveMemorizeCleanRun).toHaveBeenCalledTimes(1);
      expect(screen.getByText(s.hifzMemorizeStepLink)).toBeTruthy();
      expect(recitation()).toBe("");
      press(s.hifzDrillShow);
      expect(recitation()).toBe(expected(18, 28));
      press(s.hifzMemorizeNotYet);
      expect(recitation()).toBe("");
      press(s.hifzDrillShow);
      expect(recitation()).toBe(expected(18, 28));
      press(s.hifzMemorizeClean);
      expect(recitation()).toBe("");
      press(s.hifzDrillShow);
      expect(recitation()).toBe(expected(20, 28));
    } finally {
      await store.close();
    }
  });

  it.each(["en", "ar"] as const)("compares memorized similar verses with meanings before memorizing (%s)", async (language) => {
    mockUiLanguage = language;
    const t = strings[language];
    const verse = (surah: number, ayah: number, surahName: string, page: number) => ({ surah, ayah, surahName, pre: "أُو۟لَٰٓئِكَ", similar: "عَلَىٰ هُدًى", post: "مِّن رَّبِّهِمْ", page });
    jest.mocked(withMemorizedSiblings).mockReturnValue([{ groupId: "g1", kind: "similar", self: verse(2, 5, "البقرة", 2), siblings: [verse(31, 5, "لقمان", 411)] }]);
    mockDatabase.getAllAsync.mockImplementation(async (source?: unknown) =>
      String(source).includes(language === "ar" ? "FROM tafseer WHERE source = 'muyassar'" : "FROM translations")
        ? [{ surah: 2, ayah: 5, text: MEANINGS[0][language] }, { surah: 31, ayah: 5, text: MEANINGS[1][language] }]
        : [],
    );

    await openMemorize();
    for (let i = 0; i < 3; i += 1) press(t.hifzMemorizeNext);
    expect(screen.getByText(t.hifzSimilarTitle)).toBeTruthy();
    expect(await screen.findByText(MEANINGS[0][language])).toBeTruthy();
    expect(screen.queryByText(MEANINGS[1][language])).toBeNull();
    press(t.hifzSimilarShowMeaning);
    expect(screen.getByText(MEANINGS[1][language])).toBeTruthy();
    expect(screen.getByText(language === "ar" ? "لقمان ٣١:٥، صفحة ٤١١" : "\u200Eلقمان\u200E 31:5 · Page 411")).toBeTruthy();
  });

  it("handles unsaved exit confirmation, step 6 save/retry/Back holds, language switch, and fluent check guards", async () => {
    // Unsaved lesson confirms on Close (Stay) and Back (Leave).
    const v1 = await openMemorizeCleanRun();
    expect(preventing()).toBe(true);
    press(s.genericClose);
    expect(screen.getByText(s.hifzMemorizeExitTitle)).toBeTruthy();
    press(s.hifzMemorizeExitStay);
    await flush();
    expect(returnToTabs).not.toHaveBeenCalled();
    let held = false;
    act(() => { held = back(); });
    expect(held).toBe(true);
    press(s.hifzMemorizeExitLeave);
    await flush();
    expect(mockNavigation.dispatch).toHaveBeenCalledWith(BACK);
    expect(endReviewSession).toHaveBeenCalled();
    expect(saveMemorizeCleanRun).not.toHaveBeenCalled();
    v1.unmount();

    // Step 6 save, language switch keeps chunk/session, link Close exits cleanly.
    jest.clearAllMocks();
    jest.mocked(nextMemorizeTarget).mockResolvedValueOnce(target1).mockResolvedValue(target2);
    const v2 = await openMemorizeCleanRun();
    press(s.hifzMemorizeClean);
    await flush();
    expect(saveMemorizeCleanRun).toHaveBeenCalledTimes(1);
    expect(jest.mocked(saveMemorizeCleanRun).mock.calls[0][1]).toEqual({ target: target1, plan: DEFAULT_HIFZ_PLAN, session: { id: "session-1" }, durationMs: expect.any(Number) });
    expect(emitHabitChanged).toHaveBeenCalled();
    expect(completeMemorizeChunk).not.toHaveBeenCalled();
    expect(preventing()).toBe(false);
    mockUiLanguage = "ar";
    v2.rerender(<MemorizeRoute />);
    await flush();
    mockUiLanguage = "en";
    v2.rerender(<MemorizeRoute />);
    await flush();
    expect([jest.mocked(nextMemorizeTarget).mock.calls.length, jest.mocked(startReviewSession).mock.calls.length]).toEqual([1, 1]);
    expect(mockDatabase.getFirstAsync).toHaveBeenCalledWith(expect.stringContaining("FROM tafseer"), [2, 1]);
    press(s.hifzDrillShow);
    press(s.hifzMemorizeClean);
    press(s.hifzDrillShow);
    await act(async () => void grading().onGrade(3));
    await flush();
    expect(jest.mocked(completeMemorizeChunk).mock.calls[0][1]).toMatchObject({ target: target1, session: { id: "session-1" } });
    v2.unmount();

    // Close on link after step 6 exits immediately.
    jest.clearAllMocks();
    exits = [];
    jest.mocked(nextMemorizeTarget).mockResolvedValue(target1);
    await openMemorizeCleanRun();
    press(s.hifzMemorizeClean);
    await flush();
    press(s.genericClose);
    await flush();
    expect(screen.queryByText(s.hifzMemorizeExitTitle)).toBeNull();
    expect(exits).toEqual(["left"]);
    expect(endReviewSession).toHaveBeenCalled();
    screen.unmount();

    // Back held during step 6 save: resolves -> BACK; rejects -> stays with error & Not yet disabled, retry advances.
    jest.clearAllMocks();
    const s6Ok = deferred<CleanRunSave>();
    jest.mocked(saveMemorizeCleanRun).mockReturnValueOnce(s6Ok.promise);
    await openMemorizeCleanRun();
    press(s.hifzMemorizeClean);
    expect(preventing()).toBe(true);
    act(() => { held = back(); });
    expect(held).toBe(true);
    expect(screen.queryByText(s.hifzMemorizeExitTitle)).toBeNull();
    await act(async () => s6Ok.resolve(cleanRunSaved));
    await flush();
    expect(mockNavigation.dispatch).toHaveBeenCalledWith(BACK);
    expect(endReviewSession).toHaveBeenCalled();
    expect(emitHabitChanged).toHaveBeenCalled();
    screen.unmount();

    jest.clearAllMocks();
    const s6Fail = deferred<CleanRunSave>();
    jest.mocked(saveMemorizeCleanRun).mockReturnValueOnce(s6Fail.promise).mockResolvedValueOnce(cleanRunSaved);
    await openMemorizeCleanRun();
    press(s.hifzMemorizeClean);
    act(() => { held = back(); });
    expect(held).toBe(true);
    await act(async () => s6Fail.reject(new Error("disk full")));
    await flush();
    expect(mockNavigation.dispatch).not.toHaveBeenCalledWith(BACK);
    expect(screen.getByText(s.hifzMemorizeCleanRunSaveFailed)).toBeTruthy();
    expect(screen.getByRole("button", { name: s.hifzMemorizeNotYet })).toBeDisabled();
    expect(preventing()).toBe(true);
    press(s.hifzMemorizeClean);
    await flush();
    expect(saveMemorizeCleanRun).toHaveBeenCalledTimes(2);
    expect(screen.getByText(s.hifzMemorizeStepLink)).toBeTruthy();
    expect([preventing(), back()]).toEqual([false, false]);
    press(s.hifzDrillShow);
    expect(screen.getByRole("button", { name: s.hifzMemorizeNotYet })).toBeEnabled();
    screen.unmount();

    // Fluent check: double-tap guard, summary loading unblocks removal, Close waits, Close/Back on reject stay for retry.
    jest.clearAllMocks();
    const chkSave = deferred<ChunkSave>();
    const overview = deferred<null>();
    jest.mocked(completeMemorizeChunk).mockReturnValueOnce(chkSave.promise);
    jest.mocked(loadHabitOverview).mockReturnValueOnce(overview.promise as never);
    const b1 = await openMemorizeCheck();
    expect(preventing()).toBe(false);
    await act(async () => {
      void b1.onGrade(3);
      void b1.onGrade(3);
    });
    expect(completeMemorizeChunk).toHaveBeenCalledTimes(1);
    expect(preventing()).toBe(true);
    await act(async () => chkSave.resolve(chunkSaved));
    await flush();
    expect([preventing(), back()]).toEqual([false, false]);
    await act(async () => void b1.onGrade(3));
    expect(completeMemorizeChunk).toHaveBeenCalledTimes(1);
    await act(async () => overview.resolve(null));
    await flush();
    screen.unmount();

    jest.clearAllMocks();
    exits = [];
    const closeSave = deferred<ChunkSave>();
    jest.mocked(completeMemorizeChunk).mockReturnValueOnce(closeSave.promise);
    const b2 = await openMemorizeCheck();
    await act(async () => void b2.onGrade(3));
    press(s.genericClose);
    expect(returnToTabs).not.toHaveBeenCalled();
    await act(async () => closeSave.resolve(chunkSaved));
    await flush();
    expect(exits).toEqual(["left"]);
    expect(endReviewSession).toHaveBeenCalled();
    screen.unmount();

    for (const trigger of ["close", "back"] as const) {
      jest.clearAllMocks();
      const failSave = deferred<ChunkSave>();
      jest.mocked(completeMemorizeChunk).mockReturnValueOnce(failSave.promise).mockResolvedValueOnce(chunkSaved);
      const b = await openMemorizeCheck();
      await act(async () => void b.onGrade(3));
      if (trigger === "close") press(s.genericClose);
      else {
        act(() => { held = back(); });
        expect(held).toBe(true);
        expect(screen.queryByText(s.hifzMemorizeExitTitle)).toBeNull();
      }
      await act(async () => failSave.reject(new Error("disk full")));
      await flush();
      expect(returnToTabs).not.toHaveBeenCalled();
      expect(mockNavigation.dispatch).not.toHaveBeenCalledWith(BACK);
      expect(screen.getByText(s.hifzSaveFailed)).toBeTruthy();
      await act(async () => void grading().onGrade(3));
      await flush();
      expect(completeMemorizeChunk).toHaveBeenCalledTimes(2);
      expect(screen.getByText(s.hifzMemorizeDoneTitle)).toBeTruthy();
      expect(returnToTabs).not.toHaveBeenCalled();
      screen.unmount();
    }
  });

  describe("time away from memorize screen", () => {
    controlDeviceLifecycle();

    it.each(["background", "blur"] as const)("counts only on-screen time across step 6, check and summary (%s)", async (how) => {
      jest.mocked(saveMemorizeCleanRun).mockResolvedValue({ wird: { kind: "minimum_met" }, pageAdded: false } as unknown as CleanRunSave);
      await openMemorizeCleanRun();
      deviceTime += 2 * MINUTE;
      stayAway(how, 5 * MINUTE);
      deviceTime += 2 * MINUTE;
      press(s.hifzMemorizeClean);
      await flush();
      expect(jest.mocked(saveMemorizeCleanRun).mock.calls[0][1].durationMs).toBe(4 * MINUTE);
      press(s.hifzDrillShow);
      press(s.hifzMemorizeClean);
      press(s.hifzDrillShow);
      deviceTime += MINUTE;
      stayAway(how, 6 * MINUTE);
      deviceTime += 2 * MINUTE;
      await act(async () => void grading().onGrade(3));
      await flush();
      expect(jest.mocked(completeMemorizeChunk).mock.calls[0][1].durationMs).toBe(3 * MINUTE);
      expect(mockHabitInput?.durationMs).toBe(7 * MINUTE);
      expect(mockHabitInput?.event).toEqual({ kind: "minimum_met" });
    });
  });

  describe("second looks and post-check end states (SBQ-03, PLN-02, STR-20)", () => {
    beforeEach(() => {
      jest.mocked(loadTodayWird).mockResolvedValue({ plan: DEFAULT_HIFZ_PLAN, newLines: 3, memorizeLinesToday: 3, daily: { backlog: false } } as never);
      jest.mocked(nextMemorizeTarget).mockResolvedValue(target2);
      jest.mocked(loadSecondLooks).mockResolvedValue({ due: [mkLook(1)], nextAt: null });
    });
    const gradeLook = async (rating: 1 | 2 | 3 | 4 = 3) => {
      press(s.hifzDrillShow);
      await act(async () => void grading().onGrade(rating));
      await flush();
    };

    it("offers due looks, runs addCoveredMemorizedPages first, refreshes target, skips, counts multiple and handles errors", async () => {
      const order: string[] = [];
      jest.mocked(addCoveredMemorizedPages).mockImplementationOnce(async () => { order.push("pages"); return 1; });
      jest.mocked(nextMemorizeTarget).mockImplementationOnce(async () => { order.push("target"); return target2; });
      const v1 = await openMemorize();
      expect(order).toEqual(["pages", "target"]);
      expect(screen.getByText(s.hifzSecondLookTitle)).toBeTruthy();
      expect(screen.getByText("Page 5 · Lines 1 to 1")).toBeTruthy();
      expect(screen.queryByText(s.hifzMemorizeIntention)).toBeNull();
      expect(mockGrading).toBeNull();
      await gradeLook(3);
      expect(jest.mocked(saveSecondLook).mock.calls[0][1]).toMatchObject({ cardId: "chunk:madani15:5:1-1", pageData, plan: DEFAULT_HIFZ_PLAN, rating: 3, session: { id: "session-1" }, durationMs: expect.any(Number) });
      expect(emitHabitChanged).toHaveBeenCalled();
      expect(screen.getByText(s.hifzSecondLookSaved)).toBeTruthy();
      press(s.hifzMemorizeStart);
      expect(screen.getByText(s.hifzMemorizeIntention)).toBeTruthy();
      v1.unmount();

      // Failed look re-queries target; refresh/addCovered failures fall back gracefully; Done/memorizeDoneToday work.
      jest.mocked(nextMemorizeTarget).mockReset().mockResolvedValueOnce(target2).mockResolvedValueOnce(target1);
      const v2 = await openMemorize();
      await gradeLook(1);
      expect(nextMemorizeTarget).toHaveBeenCalledTimes(2);
      press(s.hifzMemorizeStart);
      expect(screen.getByText("Page 5 · Lines 1 to 1")).toBeTruthy();
      v2.unmount();

      jest.mocked(addCoveredMemorizedPages).mockRejectedValueOnce(new Error("read fail"));
      jest.mocked(nextMemorizeTarget).mockReset().mockResolvedValueOnce(target2).mockRejectedValueOnce(new Error("read fail"));
      const v3 = await openMemorize();
      await gradeLook(3);
      press(s.hifzMemorizeStart);
      expect(screen.getByText("Page 5 · Lines 2 to 2")).toBeTruthy();
      v3.unmount();

      jest.mocked(nextMemorizeTarget).mockReset().mockResolvedValue(target2);
      jest.mocked(loadTodayWird).mockResolvedValue({ plan: DEFAULT_HIFZ_PLAN, newLines: 3, memorizeLinesToday: 3, memorizeDoneToday: true, daily: { backlog: false } } as never);
      jest.mocked(returnToTabs).mockClear();
      const v4 = await openMemorize();
      await gradeLook(3);
      expect(screen.getByText(s.hifzMemorizeMore)).toBeTruthy();
      expect(screen.queryByText(s.hifzMemorizeStart)).toBeNull();
      press(s.flashcardsSummaryDone);
      await flush();
      expect(returnToTabs).toHaveBeenCalledTimes(1);
      v4.unmount();

      // Skip to new, multiple counted looks, double-tap/Close wait, save failure/retry and deleted chunk.
      jest.mocked(loadTodayWird).mockResolvedValue({ plan: DEFAULT_HIFZ_PLAN, newLines: 3, memorizeLinesToday: 3, daily: { backlog: false } } as never);
      jest.mocked(saveSecondLook).mockClear();
      const v5 = await openMemorize();
      expect(screen.getByText(s.hifzSecondLookSkipHint)).toBeTruthy();
      press(s.hifzSecondLookSkipToNew);
      expect(screen.getByText(s.hifzMemorizeIntention)).toBeTruthy();
      expect(saveSecondLook).not.toHaveBeenCalled();
      expect(preventing()).toBe(false);
      v5.unmount();

      jest.mocked(loadSecondLooks).mockResolvedValueOnce({ due: [mkLook(1), mkLook(2)], nextAt: null });
      const v6 = await openMemorize();
      expect(screen.getByText("1 of 2")).toBeTruthy();
      expect(screen.getByText(s.hifzSecondLooksSkipHint)).toBeTruthy();
      await gradeLook(4);
      expect(screen.getByText("2 of 2")).toBeTruthy();
      expect(screen.getByText(s.hifzSecondLookSkipHint)).toBeTruthy();
      expect(screen.getByText("Page 5 · Lines 2 to 2")).toBeTruthy();
      mockGrading = null;
      expect(screen.getByRole("button", { name: s.hifzDrillShow })).toBeTruthy();
      expect(jest.mocked(saveSecondLook).mock.calls.map(([, i]) => i.cardId)).toEqual(["chunk:madani15:5:1-1"]);
      v6.unmount();

      jest.clearAllMocks();
      const lookGate = deferred<LookSave>();
      jest.mocked(saveSecondLook).mockReturnValueOnce(lookGate.promise);
      const v7 = await openMemorize();
      press(s.hifzDrillShow);
      await act(async () => {
        void grading().onGrade(3);
        void grading().onGrade(3);
      });
      expect(saveSecondLook).toHaveBeenCalledTimes(1);
      expect(preventing()).toBe(true);
      press(s.genericClose);
      expect(returnToTabs).not.toHaveBeenCalled();
      await act(async () => lookGate.resolve(lookSaved));
      await flush();
      expect(returnToTabs).toHaveBeenCalledTimes(1);
      expect(endReviewSession).toHaveBeenCalled();
      v7.unmount();

      jest.mocked(saveSecondLook).mockReset().mockRejectedValueOnce(new Error("disk full")).mockResolvedValueOnce(lookSaved);
      const v8 = await openMemorize();
      await gradeLook(3);
      expect(screen.getByText(s.hifzSaveFailed)).toBeTruthy();
      await act(async () => void grading().onGrade(3));
      await flush();
      expect(saveSecondLook).toHaveBeenCalledTimes(2);
      expect(screen.getByText(s.hifzSecondLookSaved)).toBeTruthy();
      v8.unmount();

      jest.mocked(saveSecondLook).mockRejectedValueOnce(new StudyCardDeletedError());
      await openMemorize();
      await gradeLook(3);
      expect(screen.queryByText(s.hifzSaveFailed)).toBeNull();
      expect(screen.getByText(s.hifzMemorizeIntention)).toBeTruthy();
    });

    it("handles no-new-lines, backlog, zero newLines, future look time, load error and post-check copy variants", async () => {
      jest.mocked(nextMemorizeTarget).mockResolvedValue(null);
      const v1 = await openMemorize();
      await gradeLook(3);
      expect(screen.getByText(s.hifzSecondLookSaved)).toBeTruthy();
      expect(screen.queryByText(s.hifzMemorizeNoNew)).toBeNull();
      v1.unmount();

      jest.mocked(returnToTabs).mockClear();
      jest.mocked(saveSecondLook).mockClear();
      const v2 = await openMemorize();
      press(s.hifzSecondLookSkipForNow);
      await flush();
      expect(returnToTabs).toHaveBeenCalledTimes(1);
      expect(saveSecondLook).not.toHaveBeenCalled();
      v2.unmount();

      for (const [isBacklog, wird] of [[true, { newLines: 3, daily: { backlog: true } }], [false, { newLines: 0, daily: { backlog: false } }]] as const) {
        jest.mocked(nextMemorizeTarget).mockClear();
        jest.mocked(loadTodayWird).mockResolvedValue({ plan: DEFAULT_HIFZ_PLAN, memorizeLinesToday: 0, ...wird } as never);
        const v = await openMemorize();
        expect(nextMemorizeTarget).not.toHaveBeenCalled();
        await gradeLook(3);
        expect(screen.queryByText(s.hifzMemorizeIntention)).toBeNull();
        expect(screen.getByText(s.hifzSecondLookSaved)).toBeTruthy();
        if (isBacklog) expect(screen.getByText(s.hifzCatchUpFirst)).toBeTruthy();
        v.unmount();
      }

      jest.mocked(loadTodayWird).mockResolvedValue({ plan: DEFAULT_HIFZ_PLAN, newLines: 3, memorizeLinesToday: 0, daily: { backlog: false } } as never);
      const nextAt = new Date(Date.now() + 40 * MINUTE);
      jest.mocked(loadSecondLooks).mockResolvedValueOnce({ due: [], nextAt });
      const v3 = await openMemorize();
      expect(screen.getByText(s.hifzMemorizeNoNew)).toBeTruthy();
      expect(screen.getByText(interpolate(s.hifzSecondLookOpensAt, { time: nextAt.toLocaleTimeString("en", { hour: "numeric", minute: "2-digit" }) }))).toBeTruthy();
      v3.unmount();

      jest.mocked(nextMemorizeTarget).mockResolvedValue(target2);
      jest.mocked(loadSecondLooks).mockRejectedValueOnce(new Error("locked"));
      const v4 = await openMemorize();
      expect(screen.getByText(s.hifzMemorizeIntention)).toBeTruthy();
      expect(screen.queryByText(s.hifzLoadFailed)).toBeNull();
      v4.unmount();

      // Post-fluent-check promises, commitment, immediate look start and completion copy variants.
      async function finishLesson(result: Partial<ChunkSave>, rating: 1 | 2 | 3 | 4 = 3) {
        jest.mocked(loadSecondLooks).mockResolvedValue({ due: [], nextAt: null });
        jest.mocked(completeMemorizeChunk).mockResolvedValue({ wird: { kind: "none" }, pageAdded: false, secondLookAt: null, ...result } as ChunkSave);
        const buttons = await openMemorizeCheck();
        await act(async () => void buttons.onGrade(rating));
        await flush();
        expect(screen.getByText(rating >= 3 ? s.hifzMemorizeDoneTitle : s.hifzMemorizeNotFluentTitle)).toBeTruthy();
      }
      const lookAt = new Date(Date.now() + 60 * MINUTE);
      const time = lookAt.toLocaleTimeString("en", { hour: "numeric", minute: "2-digit" });

      mockShowsCommitment = true;
      await finishLesson({ secondLookAt: lookAt }, 3);
      expect(screen.getByText(interpolate(s.hifzMemorizeSecondLookAt, { time }))).toBeTruthy();
      expect(screen.getByText(s.hifzMemorizeDonePartial)).toBeTruthy();
      expect(screen.getByRole("button", { name: interpolate(s.hifzMemorizeBackAt, { time }) })).toBeTruthy();
      expect(screen.queryByRole("button", { name: s.habitCommitTomorrow })).toBeNull();
      screen.unmount();

      await finishLesson({ secondLookAt: null }, 3);
      expect(screen.getByRole("button", { name: s.habitCommitTomorrow })).toBeTruthy();
      expect(screen.queryByText(/second look/)).toBeNull();
      screen.unmount();

      mockShowsCommitment = false;
      await finishLesson({ secondLookAt: lookAt }, 2);
      expect(screen.getByText(interpolate(s.hifzMemorizeSecondLookAt, { time }))).toBeTruthy();
      expect(screen.queryByText(s.hifzMemorizeNotFluent)).toBeNull();
      expect(screen.queryByText(s.hifzMemorizeDonePartial)).toBeNull();
      screen.unmount();

      jest.mocked(returnToTabs).mockClear();
      await finishLesson({ secondLookAt: null, secondLookNow: true }, 1);
      expect(screen.getByText(s.hifzMemorizeSecondLookNow)).toBeTruthy();
      expect(screen.queryByText(s.hifzMemorizeNotFluent)).toBeNull();
      jest.mocked(loadSecondLooks).mockResolvedValueOnce({ due: [mkLook(2)], nextAt: null });
      press(s.hifzSecondLookStart);
      await flush();
      expect(screen.getByText(s.hifzSecondLookTitle)).toBeTruthy();
      expect(screen.getByText("Page 5 · Lines 2 to 2")).toBeTruthy();
      expect(returnToTabs).not.toHaveBeenCalled();
      screen.unmount();

      await finishLesson({ secondLookAt: null }, 1);
      expect(screen.getByText(s.hifzMemorizeNotFluent)).toBeTruthy();
      expect(screen.queryByText(s.hifzMemorizeDoneTitle)).toBeNull();
      expect(screen.queryByText(s.hifzMemorizeDone)).toBeNull();
      expect(screen.queryByText(/second look/)).toBeNull();
      screen.unmount();

      jest.mocked(nextMemorizeTarget).mockResolvedValue({ ...target2, completesPage: true });
      jest.mocked(saveMemorizeCleanRun).mockResolvedValueOnce({ wird: { kind: "none" }, pageAdded: true } as CleanRunSave);
      await finishLesson({ secondLookAt: null }, 1);
      expect(screen.getByText(s.hifzMemorizeNotFluentReview)).toBeTruthy();
      expect(screen.queryByText(s.hifzMemorizeNotFluent)).toBeNull();
      screen.unmount();

      await finishLesson({ secondLookAt: null }, 1);
      expect(screen.getByText(s.hifzMemorizeNotFluent)).toBeTruthy();
      expect(screen.queryByText(s.hifzMemorizeNotFluentReview)).toBeNull();
      screen.unmount();

      await finishLesson({ secondLookAt: null }, 3);
      expect(screen.getByText(s.hifzMemorizeDonePartial)).toBeTruthy();
      screen.unmount();

      // Rapid second grade during post-save chooseTargetAgain must not double-grade the same look.
      jest.mocked(saveSecondLook).mockClear();
      jest.mocked(saveSecondLook).mockResolvedValue(undefined as never);
      const reloadTarget = deferred<typeof target2>();
      jest
        .mocked(nextMemorizeTarget)
        .mockResolvedValueOnce(target2)
        .mockImplementationOnce(() => reloadTarget.promise);
      jest.mocked(loadSecondLooks).mockResolvedValueOnce({ due: [mkLook(1)], nextAt: null });
      const v5 = await openMemorize();
      press(s.hifzDrillShow);
      const lookButtons = grading();
      await act(async () => {
        void lookButtons.onGrade(3);
        await Promise.resolve();
        await Promise.resolve();
      });
      // saveSecondLook resolved, chooseTargetAgain is still pending; a second tap must be ignored.
      act(() => {
        void lookButtons.onGrade(3);
      });
      expect(saveSecondLook).toHaveBeenCalledTimes(1);
      await act(async () => {
        reloadTarget.resolve(target2);
        await reloadTarget.promise;
      });
      await flush();
      expect(saveSecondLook).toHaveBeenCalledTimes(1);
      v5.unmount();
    });
  });
});
