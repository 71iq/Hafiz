import { DatabaseSync } from "node:sqlite";
import React from "react";
import { Text } from "react-native";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { WordDetailSheet } from "@/components/mushaf/WordDetailSheet";
import { OperationNoticeProvider } from "@/components/ui/OperationNoticeProvider";
import { strings } from "@/lib/i18n/strings";
import type { WordRef } from "@/lib/word/context";
import type { WordMeaningArRow } from "@/lib/word/queries";
import { deferred } from "@/tests/jest/async";
import { makeSettings, type MockSettings } from "@/tests/jest/settings";

let mockSettings: MockSettings = makeSettings({ uiLanguage: "ar", effectiveTheme: "white" });
let mockDetailWord: WordRef | null = null;
let mockPageFontReady = false;
let mockStubTabs = false;
let mockNeighborLookup: Promise<void> | null = null;
const mockOpenDetail = jest.fn();
const mockCloseDetail = jest.fn(() => {
  mockDetailWord = null;
});
const mockUpsert = jest.fn();
const mockDelete = jest.fn();
const mockFetchMeaning = jest.fn<Promise<WordMeaningArRow | null>, unknown[]>();
const mockFetchWordRoot = jest.fn();
const mockFetchWordText = jest.fn();
const mockFetchWordTranslation = jest.fn();
const mockFetchWordNeighbors = jest.fn();
const mockFetchReaderWordPositions = jest.fn();
const mockGetFirstAsync = jest.fn();
const mockDb = {
  getFirstAsync: (...args: unknown[]) => mockGetFirstAsync(...args),
  getAllAsync: jest.fn(async () => []),
};

jest.mock("@/lib/word/context", () => ({
  useWordInteraction: () => ({
    detailWord: mockDetailWord,
    openDetail: mockOpenDetail,
    closeDetail: mockCloseDetail,
    navigateToAyah: jest.fn(),
    hasReaderNavigation: true,
  }),
}));
jest.mock("@/lib/database/provider", () => ({ useDatabase: () => mockDb }));
jest.mock("@/lib/settings/context", () => ({
  ...jest.requireActual("@/lib/settings/context"),
  useSettings: () => mockSettings,
}));
jest.mock("@/lib/fonts/use-quran-page-font", () => ({ useQuranPageFontReady: () => mockPageFontReady }));
jest.mock("@/lib/fonts/loader", () => ({
  ...jest.requireActual("@/lib/fonts/loader"),
  quranPageFontName: () => "SyntheticFont",
  quranPageFontPaletteStyle: () => ({}),
}));
jest.mock("@/components/mushaf/AyahDetailModal", () => ({ AyahDetailModal: () => null }));
jest.mock("@/lib/fsrs/queries", () => ({
  addMeaningCard: jest.fn(async () => undefined),
  isMeaningCardSaved: jest.fn(async () => false),
}));
jest.mock("@/lib/word/queries", () => ({
  fetchReaderWordPositions: (...args: unknown[]) => mockFetchReaderWordPositions(...args),
  fetchWordNeighbors: (...args: unknown[]) => mockFetchWordNeighbors(...args),
  fetchWordText: (...args: unknown[]) => mockFetchWordText(...args),
  fetchWordQcf2Glyph: async () => null,
  fetchWordRoot: (...args: unknown[]) => mockFetchWordRoot(...args),
  fetchWordMeaningAr: (...args: unknown[]) => mockFetchMeaning(...args),
  fetchWordTranslation: (...args: unknown[]) => mockFetchWordTranslation(...args),
  upsertUserWordMeaning: (...args: unknown[]) => mockUpsert(...args),
  deleteUserWordMeaning: (...args: unknown[]) => mockDelete(...args),
}));
jest.mock("@/components/ui/ConfirmDialog", () => ({
  ConfirmDialog: (props: {
    visible: boolean;
    title: string;
    message: string;
    cancelLabel: string;
    confirmLabel: string;
    error?: string | null;
    onCancel: () => void;
    onConfirm: () => void;
  }) => {
    const R = jest.requireActual<typeof import("react")>("react");
    const { Pressable, Text: RNText, View } = jest.requireActual<typeof import("react-native")>("react-native");
    if (!props.visible) return null;
    return R.createElement(
      View,
      null,
      R.createElement(RNText, null, props.title),
      R.createElement(RNText, null, props.message),
      props.error ? R.createElement(RNText, null, props.error) : null,
      R.createElement(Pressable, { accessibilityRole: "button", onPress: props.onCancel }, R.createElement(RNText, null, `dialog:${props.cancelLabel}`)),
      R.createElement(Pressable, { accessibilityRole: "button", onPress: props.onConfirm }, R.createElement(RNText, null, `dialog:${props.confirmLabel}`)),
    );
  },
}));
jest.mock("@/components/mushaf/word-tabs/MeaningTab", () => {
  const actual = jest.requireActual("@/components/mushaf/word-tabs/MeaningTab");
  const R = jest.requireActual<typeof import("react")>("react");
  const { Text: RNText } = jest.requireActual<typeof import("react-native")>("react-native");
  return { MeaningTab: (props: Record<string, unknown>) => (mockStubTabs ? R.createElement(RNText, null, "meaning-panel") : R.createElement(actual.MeaningTab, props)) };
});
jest.mock("@/components/mushaf/word-tabs/IrabTab", () => {
  const actual = jest.requireActual("@/components/mushaf/word-tabs/IrabTab");
  const R = jest.requireActual<typeof import("react")>("react");
  const { Text: RNText } = jest.requireActual<typeof import("react-native")>("react-native");
  return { IrabTab: (props: Record<string, unknown>) => (mockStubTabs ? R.createElement(RNText, null, "grammar-panel") : R.createElement(actual.IrabTab, props)) };
});
jest.mock("@/components/mushaf/word-tabs/TajweedTab", () => {
  const actual = jest.requireActual("@/components/mushaf/word-tabs/TajweedTab");
  const R = jest.requireActual<typeof import("react")>("react");
  const { Text: RNText } = jest.requireActual<typeof import("react-native")>("react-native");
  return { TajweedTab: (props: Record<string, unknown>) => (mockStubTabs ? R.createElement(RNText, null, "tajweed-panel") : R.createElement(actual.TajweedTab, props)) };
});
jest.mock("@/components/mushaf/word-tabs/TasreefTab", () => {
  const actual = jest.requireActual("@/components/mushaf/word-tabs/TasreefTab");
  const R = jest.requireActual<typeof import("react")>("react");
  const { Text: RNText } = jest.requireActual<typeof import("react-native")>("react-native");
  return { TasreefTab: (props: Record<string, unknown>) => (mockStubTabs ? R.createElement(RNText, null, "morphology-panel") : R.createElement(actual.TasreefTab, props)) };
});
jest.mock("@/components/mushaf/word-tabs/OccurrencesTab", () => {
  const actual = jest.requireActual("@/components/mushaf/word-tabs/OccurrencesTab");
  const R = jest.requireActual<typeof import("react")>("react");
  const { Text: RNText } = jest.requireActual<typeof import("react-native")>("react-native");
  return { OccurrencesTab: (props: Record<string, unknown>) => (mockStubTabs ? R.createElement(RNText, null, "occurrences-panel") : R.createElement(actual.OccurrencesTab, props)) };
});

function Wrapper({ children }: React.PropsWithChildren) {
  return (
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>
      <OperationNoticeProvider ready>{children}</OperationNoticeProvider>
    </SafeAreaProvider>
  );
}

afterEach(() => {
  mockDetailWord = null;
  mockNeighborLookup = null;
  jest.restoreAllMocks();
});

describe("custom Arabic word meaning", () => {
  const s = strings.ar;
  const WORD = "ٱلضَّآلِّينَ";
  const row = (overrides: Partial<WordMeaningArRow> = {}): WordMeaningArRow => ({
    surah: 1,
    ayah: 7,
    word_pos: 8,
    word: WORD,
    meaning: "معنى كتبته",
    source: "custom",
    custom_created_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  });

  const renderWord = (surah: number, ayah: number, wordPos: number) => {
    mockDetailWord = { surah, ayah, wordPos, v2Page: 1 };
    return render(<WordDetailSheet />, { wrapper: Wrapper });
  };

  beforeEach(() => {
    mockSettings = makeSettings({ uiLanguage: "ar", effectiveTheme: "white" });
    mockPageFontReady = false;
    mockStubTabs = false;
    mockOpenDetail.mockClear();
    mockUpsert.mockReset();
    mockDelete.mockReset();
    mockGetFirstAsync.mockReset().mockResolvedValue(null);
    mockFetchMeaning.mockReset().mockResolvedValue(null);
    mockFetchWordRoot.mockReset().mockResolvedValue(null);
    mockFetchWordText.mockReset().mockResolvedValue(WORD);
    mockFetchWordTranslation.mockReset().mockResolvedValue({ word_arabic: WORD, translation_en: "those who go astray" });
    mockFetchWordNeighbors.mockReset().mockResolvedValue({ previous: null, next: null });
    mockFetchReaderWordPositions
      .mockReset()
      .mockImplementation(async (_db: unknown, _s: number, _a: number, glyph: number) => ({
        table: glyph === 10 ? 8 : glyph,
        unicode: glyph,
      }));
  });

  it("saves a meaning for a word without one and shows it", async () => {
    mockUpsert.mockResolvedValue(undefined);
    renderWord(1, 7, 10);
    expect(await screen.findByText(s.noWordMeaningFallback)).toBeTruthy();
    expect(mockFetchMeaning).toHaveBeenCalledWith(mockDb, 1, 7, 8);
    mockFetchMeaning.mockResolvedValue(row({ meaning: "الذين ضلوا الطريق" }));
    fireEvent.changeText(screen.getByPlaceholderText(s.customWordMeaningPlaceholder), "  الذين ضلوا الطريق ");
    fireEvent.press(screen.getByText(s.saveCustomWordMeaning));
    await waitFor(() =>
      expect(mockUpsert).toHaveBeenCalledWith(mockDb, { surah: 1, ayah: 7, wordPos: 8, word: WORD, meaning: "الذين ضلوا الطريق" }),
    );
    await waitFor(() => expect(screen.getAllByText("الذين ضلوا الطريق")).toHaveLength(2));
    expect(screen.getByText(s.customWordMeaningYours)).toBeTruthy();
  });

  it("keeps the draft and reports a failed save", async () => {
    mockUpsert.mockRejectedValue(new Error("disk full"));
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    renderWord(1, 7, 8);
    fireEvent.changeText(await screen.findByPlaceholderText(s.customWordMeaningPlaceholder), "معنى");
    fireEvent.press(screen.getByText(s.saveCustomWordMeaning));
    expect(await screen.findByText(s.customWordMeaningFailed)).toBeTruthy();
    expect(screen.getByDisplayValue("معنى")).toBeTruthy();
  });

  it("offers no Edit or Delete for a bundled meaning", async () => {
    mockFetchMeaning.mockResolvedValue(row({ meaning: "المعنى المضمن", source: "bundled", custom_created_at: null }));
    renderWord(1, 7, 8);
    await waitFor(() => expect(screen.getAllByText("المعنى المضمن")).toHaveLength(2));
    expect(screen.queryByText(s.customWordMeaningEdit)).toBeNull();
    expect(screen.queryByText(s.customWordMeaningDelete)).toBeNull();
    expect(screen.queryByText(s.customWordMeaningYours)).toBeNull();
  });

  it("edits the account's custom meaning and asks before discarding a changed draft", async () => {
    mockFetchMeaning.mockResolvedValue(row());
    mockUpsert.mockResolvedValue(undefined);
    renderWord(1, 7, 8);
    fireEvent.press(await screen.findByLabelText(s.customWordMeaningEditLabel));
    fireEvent.changeText(screen.getByDisplayValue("معنى كتبته"), "معنى أدق");
    fireEvent.press(screen.getByText(s.customWordMeaningCancelEdit));
    expect(await screen.findByText(s.discardChangesTitle)).toBeTruthy();
    fireEvent.press(screen.getByText(`dialog:${s.discardChangesKeepEditing}`));
    expect(screen.getByDisplayValue("معنى أدق")).toBeTruthy();

    mockFetchMeaning.mockResolvedValue(row({ meaning: "معنى أدق" }));
    fireEvent.press(screen.getByText(s.saveCustomWordMeaning));
    await waitFor(() =>
      expect(mockUpsert).toHaveBeenCalledWith(mockDb, { surah: 1, ayah: 7, wordPos: 8, word: WORD, meaning: "معنى أدق" }),
    );
    await waitFor(() => expect(screen.getAllByText("معنى أدق")).toHaveLength(2));
    expect(screen.queryByDisplayValue("معنى أدق")).toBeNull();
  });

  it("deletes only after confirmation with canonical key, original content, and creation time", async () => {
    mockFetchMeaning.mockResolvedValue(row());
    mockDelete.mockResolvedValue("deleted");
    renderWord(1, 7, 8);
    fireEvent.press(await screen.findByLabelText(s.customWordMeaningDeleteLabel));
    expect(screen.getByText(s.customWordMeaningDeleteTitle)).toBeTruthy();
    expect(mockDelete).not.toHaveBeenCalled();
    fireEvent.press(screen.getByText(`dialog:${s.customWordMeaningDelete}`));
    await waitFor(() =>
      expect(mockDelete).toHaveBeenCalledWith(mockDb, {
        surah: 1,
        ayah: 7,
        wordPos: 8,
        meaning: "معنى كتبته",
        createdAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    expect(await screen.findByText(s.noWordMeaningFallback)).toBeTruthy();
    expect(screen.queryByText("معنى كتبته")).toBeNull();
  });

  it("keeps the meaning and shows the error inside confirmation when deletion fails", async () => {
    mockFetchMeaning.mockResolvedValue(row());
    mockDelete.mockRejectedValue(new Error("disk full"));
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    renderWord(1, 7, 8);
    fireEvent.press(await screen.findByLabelText(s.customWordMeaningDeleteLabel));
    fireEvent.press(screen.getByText(`dialog:${s.customWordMeaningDelete}`));
    expect(await screen.findByText(s.customWordMeaningDeleteFailed)).toBeTruthy();
    expect(screen.getByText(s.customWordMeaningDeleteTitle)).toBeTruthy();
    expect(screen.getAllByText("معنى كتبته").length).toBeGreaterThan(0);
  });

  it("ignores a deletion that settles after switching to another word", async () => {
    mockFetchMeaning.mockResolvedValue(row());
    const pending = deferred<"deleted">();
    mockDelete.mockReturnValue(pending.promise);
    const view = renderWord(1, 7, 8);
    fireEvent.press(await screen.findByLabelText(s.customWordMeaningDeleteLabel));
    fireEvent.press(screen.getByText(`dialog:${s.customWordMeaningDelete}`));
    mockFetchMeaning.mockResolvedValue(row({ word_pos: 9, meaning: "معنى الكلمة الأخرى" }));
    mockDetailWord = { surah: 1, ayah: 7, wordPos: 9, v2Page: 1 };
    view.rerender(<WordDetailSheet />);
    await waitFor(() => expect(screen.getAllByText("معنى الكلمة الأخرى")).toHaveLength(2));

    await act(async () => {
      pending.resolve("deleted");
    });
    expect(screen.getAllByText("معنى الكلمة الأخرى")).toHaveLength(2);
    expect(screen.queryByText(s.noWordMeaningFallback)).toBeNull();
    expect(screen.queryByText(s.customWordMeaningDeleteTitle)).toBeNull();
  });
});

describe("WordDetailSheet tabs and neighbor stepping", () => {
  const actualQueries = jest.requireActual<typeof import("@/lib/word/queries")>("@/lib/word/queries");
  const quran = new DatabaseSync("assets/data/quran.db", { readOnly: true });
  const word: WordRef = { surah: 2, ayah: 255, wordPos: 3, v2Page: 42 };
  afterAll(() => quran.close());

  beforeEach(() => {
    mockSettings = makeSettings({ uiLanguage: "en", effectiveTheme: "white" });
    mockPageFontReady = true;
    mockStubTabs = true;
    mockOpenDetail.mockClear();
    mockGetFirstAsync.mockReset().mockImplementation(async (sql: string, params: number[] = []) => {
      if (sql.includes("FROM quran_text") || sql.includes("JOIN quran_text")) {
        await mockNeighborLookup;
        return quran.prepare(sql).get(...params) ?? null;
      }
      if (sql.includes("FROM surahs")) return { name_arabic: "البقرة", name_english: "Al-Baqarah" };
      if (sql.includes("COUNT(*)")) return { count: 12 };
      return null;
    });
    mockFetchWordNeighbors.mockReset().mockImplementation((...args: Parameters<typeof actualQueries.fetchWordNeighbors>) =>
      actualQueries.fetchWordNeighbors(...args),
    );
    mockFetchWordText.mockReset().mockResolvedValue("ٱللَّهُ");
    mockFetchWordRoot.mockReset().mockResolvedValue({ root: "أله", lemma: "اللَّه" });
    mockFetchWordTranslation.mockReset().mockResolvedValue({ translation_en: "Allah" });
    mockFetchMeaning.mockReset().mockResolvedValue(null);
    mockFetchReaderWordPositions
      .mockReset()
      .mockImplementation(async (_db: unknown, _s: number, _a: number, pos: number) => ({ table: pos, unicode: pos }));
  });

  it("waits for the open word's neighbors before allowing another step", async () => {
    mockDetailWord = word;
    const view = render(<WordDetailSheet />, { wrapper: Wrapper });
    await act(async () => {});
    const previous = () => view.getByRole("button", { name: strings.en.previousWord });
    expect(previous()).toBeEnabled();

    const pending = deferred<void>();
    mockNeighborLookup = pending.promise;
    mockDetailWord = { ...word, wordPos: 6 };
    view.rerender(<WordDetailSheet />);
    expect(previous()).toBeDisabled();
    fireEvent.press(previous());
    expect(mockOpenDetail).not.toHaveBeenCalled();

    await act(async () => {
      pending.resolve();
    });
    fireEvent.press(previous());
    expect(mockOpenDetail).toHaveBeenCalledWith({ ...word, wordPos: 5 });
  });

  it.each([3, 4])("opens the next glyph after 2:255:%i even without a root row", async (wordPos) => {
    mockDetailWord = { ...word, wordPos };
    const view = render(<WordDetailSheet />, { wrapper: Wrapper });
    await act(async () => {});
    fireEvent.press(view.getByRole("button", { name: strings.en.nextWord }));
    expect(mockOpenDetail).toHaveBeenCalledWith({ ...word, wordPos: wordPos + 1 });
  });

  it("labels tabs plainly, opens Occurrences from Root, and starts the next word on Meaning", async () => {
    mockDetailWord = word;
    const view = render(<WordDetailSheet />, { wrapper: Wrapper });
    await act(async () => {});
    const en = strings.en;
    expect(view.getAllByRole("tab").map((tab) => tab.findByType(Text).props.children)).toEqual([
      en.wordTabMeaning,
      "Grammar",
      en.wordTabTajweed,
      "Morphology",
      en.wordTabOccurrences,
    ]);
    expect(view.getByText("Al-Baqarah 2:255:3")).toBeTruthy();

    fireEvent.press(view.getByRole("button", { name: "Root أله, show occurrences" }));
    expect(view.getByText("occurrences-panel")).toBeTruthy();

    mockDetailWord = null;
    view.rerender(<WordDetailSheet />);
    mockDetailWord = { ...word, wordPos: 4 };
    view.rerender(<WordDetailSheet />);
    await act(async () => {});
    expect(view.getByText("meaning-panel")).toBeTruthy();
    expect(view.queryByText("occurrences-panel")).toBeNull();
  });
});
