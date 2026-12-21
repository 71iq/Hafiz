import path from "node:path";
import React from "react";
import { Platform, StyleSheet, Text, View, type StyleProp, type TextStyle } from "react-native";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { AyahWordText } from "@/components/mushaf/WordSpan";
import { WordToken } from "@/components/mushaf/WordToken";
import { IrabTab } from "@/components/mushaf/word-tabs/IrabTab";
import { OccurrencesTab } from "@/components/mushaf/word-tabs/OccurrencesTab";
import { TasreefTab } from "@/components/mushaf/word-tabs/TasreefTab";
import { fetchAyahOpenings, fetchUthmaniWordsForSelection } from "@/lib/selection/queries";
import { strings } from "@/lib/i18n/strings";
import { mapTajweedToWord } from "@/lib/word/tajweed-labels";
import { fetchReaderWordPositions, fetchTableWordPos } from "@/lib/word/queries";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";
import { makeSettings, type MockSettings } from "@/tests/jest/settings";

const mockDb = { getFirstAsync: jest.fn(), getAllAsync: jest.fn() };
let mockSettings: MockSettings = makeSettings({ uiLanguage: "en", viewMode: "page", pageScroll: "vertical" });
const mockOpenDetail = jest.fn();
const mockMarkActivity = jest.fn();
const mockLongPress = jest.fn();
const mockFetchWordRoot = jest.fn();
const mockFetchWordIrabDaasForAyah = jest.fn();

jest.mock("@/lib/database/provider", () => ({ useDatabase: () => mockDb }));
jest.mock("@/lib/settings/context", () => ({ useSettings: () => mockSettings }));
jest.mock("@/lib/word/context", () => ({
  useWordInteraction: () => ({
    tooltipWord: null,
    setTooltipWord: jest.fn(),
    openDetail: mockOpenDetail,
    navigateToAyah: jest.fn(),
  }),
}));
jest.mock("@/lib/ui/chrome", () => ({
  useChrome: () => ({ markActivity: mockMarkActivity }),
  useChromeActions: () => ({ markActivity: mockMarkActivity }),
}));
jest.mock("@/components/mushaf/useWordTap", () => ({
  useWordTap: () => ({
    wordRef: { current: null },
    isTooltipSelected: false,
    isTouchInput: true,
    openDetail: jest.fn(),
    press: jest.fn(),
    longPress: mockLongPress,
  }),
}));
jest.mock("@/lib/word/queries", () => {
  const actual = jest.requireActual<typeof import("@/lib/word/queries")>("@/lib/word/queries");
  return {
    ...actual,
    fetchWordRoot: (...args: unknown[]) => mockFetchWordRoot(...args),
    fetchWordIrabDaasForAyah: (...args: unknown[]) => mockFetchWordIrabDaasForAyah(...args),
  };
});

const actualWordQueries = jest.requireActual<typeof import("@/lib/word/queries")>("@/lib/word/queries");

beforeEach(() => {
  mockSettings = makeSettings({ uiLanguage: "en", viewMode: "page", pageScroll: "vertical" });
  mockDb.getFirstAsync.mockReset();
  mockDb.getAllAsync.mockReset();
  mockOpenDetail.mockClear();
  mockMarkActivity.mockClear();
  mockLongPress.mockClear();
  mockFetchWordRoot.mockReset().mockImplementation((...args: Parameters<typeof actualWordQueries.fetchWordRoot>) =>
    actualWordQueries.fetchWordRoot(...args),
  );
  mockFetchWordIrabDaasForAyah
    .mockReset()
    .mockImplementation((...args: Parameters<typeof actualWordQueries.fetchWordIrabDaasForAyah>) =>
      actualWordQueries.fetchWordIrabDaasForAyah(...args),
    );
});

describe("Reader glyph to word-table position mapping (SPEC 3.10)", () => {
  let store: OutboxDatabase;

  beforeAll(async () => {
    store = await openOutboxDatabase();
    store.sql.exec(`ATTACH DATABASE '${path.resolve(__dirname, "../../assets/data/quran.db")}' AS bundled`);
    store.sql.exec("INSERT INTO main.surahs SELECT * FROM bundled.surahs");
    store.sql.exec("DELETE FROM main.quran_text");
    store.sql.exec("INSERT INTO main.quran_text SELECT * FROM bundled.quran_text");
  });

  afterAll(async () => {
    await store.close();
  });

  it("uses actual opening words after the legacy basmala migration", async () => {
    const rows = store.sql.prepare("SELECT surah, ayah, text_uthmani FROM quran_text WHERE ayah=1").all() as {
      surah: number;
      ayah: number;
      text_uthmani: string;
    }[];
    const openings = await fetchAyahOpenings(store.db, rows);
    for (const row of rows) {
      const words = row.text_uthmani.split(" ");
      expect(openings.get(row.surah + ":1")).toBe(words.slice(0, 6).join(" ") + (words.length > 6 ? " …" : ""));
    }
    expect(await actualWordQueries.fetchWordText(store.db, 67, 1, 1)).toBe("تَبَٰرَكَ");
  });

  it.each([
    [67, 1, [1, 2], 0, 2],
    [2, 26, [1, 2, 3], 0, 2],
    [36, 52, [7, 8], 5, 7],
    [2, 181, [3], 2, 4],
    [8, 6, [4, 5], 3, 5],
  ] as const)(
    "copies selected page glyphs as the corresponding Unicode words in %i:%i",
    async (surah, ayah, positions, start, end) => {
      const row = store.sql.prepare("SELECT text_uthmani FROM quran_text WHERE surah=? AND ayah=?").get(surah, ayah)!;
      const selected = await fetchUthmaniWordsForSelection(
        store.db,
        positions.map((wordPos) => ({ surah, ayah, wordPos })),
      );
      expect(selected?.text.split(" ").slice(0, -1)).toEqual(String(row.text_uthmani).split(" ").slice(start, end));
    },
  );

  it.each([
    [2, 1, 1, "madd_6"],
    [4, 1, 2, "lam_shamsiyyah"],
    [95, 1, 1, "hamzat_wasl"],
    [97, 1, 1, "ghunnah"],
    [2, 34, 13, "hamzat_wasl"],
  ] as const)("places source tajweed annotations on the reader word at %i:%i:%i", async (surah, ayah, pos, rule) => {
    const text = await actualWordQueries.fetchTextUthmani(store.db, surah, ayah);
    const rows = await store.db.getAllAsync<import("@/lib/word/queries").TajweedRow>(
      "SELECT * FROM bundled.tajweed_rules WHERE surah=? AND ayah=?",
      [surah, ayah],
    );
    expect(mapTajweedToWord(text!, rows, pos, surah, ayah).map((r) => r.rule)).toContain(rule);
  });

  it("maps ordinary, hizb-mark, pause-mark, missing, and merged word positions", async () => {
    expect(await fetchTableWordPos(store.db, 2, 255, 10)).toBe(10);
    expect(await fetchTableWordPos(store.db, 2, 26, 1)).toBe(1);
    expect(await fetchTableWordPos(store.db, 2, 26, 2)).toBe(1);
    expect(await fetchTableWordPos(store.db, 2, 26, 3)).toBe(2);
    expect(await fetchTableWordPos(store.db, 36, 52, 5)).toBe(5);
    expect(await fetchTableWordPos(store.db, 36, 52, 7)).toBe(6);
    expect(await fetchTableWordPos(store.db, 36, 52, 8)).toBe(7);
    expect(await fetchTableWordPos(store.db, 999, 1, 4)).toBe(4);
    expect(await fetchReaderWordPositions(store.db, 8, 6, 7)).toEqual({ table: 6, unicode: 7 });
    expect(await fetchReaderWordPositions(store.db, 37, 130, 4)).toEqual({ table: 3, unicode: 4 });
    expect(await fetchReaderWordPositions(store.db, 2, 26, 3)).toEqual({ table: 2, unicode: 2 });
    expect(await fetchReaderWordPositions(store.db, 2, 255, 10)).toEqual({ table: 10, unicode: 10 });
  });
});

describe("Word detail tabs (Occurrences, Irab, Tasreef)", () => {
  it("pages root occurrences 50 at a time instead of rendering all at once", async () => {
    const TOTAL = 120;
    const rows = Array.from({ length: TOTAL }, (_, i) => ({ surah: 2, ayah: i + 1, word_pos: 1, word_text: `w${i + 1}` }));
    mockFetchWordRoot.mockResolvedValue({ root: "قول" });
    mockDb.getFirstAsync.mockImplementation(async (sql: string) => (sql.includes("COUNT(*)") ? { n: TOTAL } : null));
    mockDb.getAllAsync.mockImplementation(async (_sql: string, [, limit, offset]: [string, number, number]) =>
      rows.slice(offset, offset + limit),
    );

    render(<OccurrencesTab surah={2} ayah={1} wordPos={1} />);
    expect(await screen.findByText("120 occurrences")).toBeTruthy();
    expect(screen.getByText("w50")).toBeTruthy();
    expect(screen.queryByText("w51")).toBeNull();

    fireEvent.press(screen.getByText("Show more (70 left)"));
    expect(await screen.findByText("w100")).toBeTruthy();
    expect(screen.queryByText("w101")).toBeNull();

    fireEvent.press(screen.getByText("Show more (20 left)"));
    expect(await screen.findByText("w120")).toBeTruthy();
    expect(screen.queryByText(/Show more/)).toBeNull();
  });

  it("deduplicates a phrase stored once per word in IrabTab", async () => {
    mockFetchWordIrabDaasForAyah.mockResolvedValue([
      { surah: 17, ayah: 106, word_pos: 3, word: "لتقرأه", irab: "اللام لام التعليل" },
      { surah: 17, ayah: 106, word_pos: 4, word: "على الناس", irab: "متعلقان بتقرأه" },
      { surah: 17, ayah: 106, word_pos: 5, word: "على الناس", irab: "متعلقان بتقرأه" },
    ]);

    render(<IrabTab surah={17} ayah={106} wordPos={5} />);
    expect(await screen.findByText("لتقرأه")).toBeTruthy();
    expect(screen.getAllByText("على الناس")).toHaveLength(1);
    expect(screen.getAllByText("متعلقان بتقرأه")).toHaveLength(1);
  });

  it("shows root and lemma in English TasreefTab even when no pattern is available", async () => {
    mockDb.getFirstAsync.mockImplementation((query: string) => {
      if (query.includes("FROM word_irab")) {
        return Promise.resolve({
          arabic_word: "يَعْمَهُونَ",
          morphological_tag: null,
          syntactic_function: null,
          root: null,
          lemma: null,
          pattern: null,
        });
      }
      if (query.includes("FROM word_roots")) {
        return Promise.resolve({ root: "عمه", lemma: "يَعْمَهُ" });
      }
      return Promise.resolve(null);
    });

    const { getByText, queryByText } = render(<TasreefTab surah={2} ayah={15} wordPos={7} />);
    await waitFor(() => expect(getByText(strings.en.rootLabel)).toBeTruthy());
    expect(getByText("عمه")).toBeTruthy();
    expect(getByText(strings.en.lemmaLabel)).toBeTruthy();
    expect(getByText("يَعْمَهُ")).toBeTruthy();
    expect(queryByText(strings.en.noTasreefData)).toBeNull();
  });
});

describe("RF-189 WordToken ink layer and RF-184 AyahWordText gestures", () => {
  const RAHMAN = "ﱃ";
  const flat = (node: { props: { style?: unknown } }): TextStyle =>
    StyleSheet.flatten(node.props.style as StyleProp<TextStyle>) ?? {};
  const renderWord = (props: Partial<React.ComponentProps<typeof WordToken>> = {}) =>
    render(
      <WordToken
        glyph={RAHMAN}
        fontFamily="QCF2_P001"
        fontSize={30}
        lineHeight={54}
        surah={1}
        ayah={1}
        wordPos={3}
        v2Page={1}
        compactLayout
        {...props}
      />,
    );
  const renderAyah = () =>
    render(
      <AyahWordText
        words={["ﱁ", "ﱂ", "ﱃ"]}
        surah={1}
        ayah={1}
        v2Page={1}
        fontSize={28}
        lineHeight={50}
        testID="ayah-text"
        wordHighlightColor={() => undefined}
      />,
    );

  const originalOS = Platform.OS;
  afterEach(() => {
    Platform.OS = originalOS;
  });

  it("draws Android page-view glyph in a wider non-interactive layer without clipping", () => {
    Platform.OS = "android";
    const view = renderWord({ highlightColor: "#0d9488" });
    const sizing = view.getByText(RAHMAN, { includeHiddenElements: true });
    const ink = view.getByText("\u200f" + RAHMAN, { includeHiddenElements: true });
    const spacer = ink.findByType(View);
    expect(view.queryByText(RAHMAN)).toBeNull();
    expect(view.queryByText("\u200f" + RAHMAN)).toBeNull();
    fireEvent(view.getByRole("button", { name: "1:1:3" }), "accessibilityAction", { nativeEvent: { actionName: "activate" } });
    expect(mockLongPress).toHaveBeenCalledTimes(1);
    expect(flat(sizing).opacity).toBe(0);
    expect(flat(sizing).position).toBeUndefined();
    expect(flat(sizing).backgroundColor).toBeUndefined();
    const backgrounds = view.UNSAFE_root.findAll(
      (node) => String(node.type) === "View" && flat(node).backgroundColor === "#0d948820",
    );
    expect(backgrounds).toHaveLength(1);
    expect(backgrounds[0].props.pointerEvents).toBe("none");
    expect(flat(backgrounds[0])).toMatchObject({ position: "absolute", top: 0, bottom: 0, start: 0, end: 0 });
    let layer = ink.parent;
    while (layer && String(layer.type) !== "View") layer = layer.parent;
    if (!layer) throw new Error("ink layer View not found");
    expect(layer.props.pointerEvents).toBe("none");
    expect(flat(layer).position).toBe("absolute");
    expect(flat(layer).left).toBeLessThanOrEqual(-60);
    expect(flat(layer).right).toBeLessThanOrEqual(-150);
    expect(flat(ink).paddingRight).toBeUndefined();
    expect(flat(ink).textAlign).toBe("right");
    expect(flat(spacer).width).toBe(-Number(flat(layer).right));
    expect(flat(ink).opacity).toBeUndefined();
    expect(flat(ink).backgroundColor).toBeUndefined();
  });

  it("offsets the ink spacer for non-compact padded words and keeps word color", () => {
    Platform.OS = "android";
    const view = renderWord({ compactLayout: false });
    const sizing = view.getByText(RAHMAN, { includeHiddenElements: true });
    const ink = view.getByText("\u200f" + RAHMAN, { includeHiddenElements: true });
    const spacer = ink.findByType(View);
    expect(flat(sizing).paddingHorizontal).toBe(1);
    const compact = renderWord();
    const compactInk = compact.getByText("\u200f" + RAHMAN, { includeHiddenElements: true });
    expect(flat(spacer).width).toBe(Number(flat(compactInk.findByType(View)).width) + 2);
    expect(ink.props.className).toBe(sizing.props.className);
  });

  it("renders hidden words as an opacity-0 underline and keeps one text per word on web", () => {
    Platform.OS = "android";
    const hiddenView = renderWord({ hidden: true });
    expect(hiddenView.queryByRole("button")).toBeNull();
    expect(hiddenView.queryByText(RAHMAN)).toBeNull();
    expect(hiddenView.getAllByText(RAHMAN, { includeHiddenElements: true })).toHaveLength(1);
    expect(flat(hiddenView.getByText(RAHMAN, { includeHiddenElements: true })).opacity).toBe(0);
  });

  it("keeps one text per word on the web", () => {
    Platform.OS = "web";
    const view = renderWord();
    expect(view.getAllByText(RAHMAN, { includeHiddenElements: true })).toHaveLength(1);
    expect(view.queryByText(RAHMAN)).toBeNull();
    expect(flat(view.getByText(RAHMAN, { includeHiddenElements: true })).color).toBeUndefined();
  });

  it("opens word detail on long-press over a word and ignores presses without a word or after pressOut", () => {
    const view = renderAyah();
    const ayahText = view.getByTestId("ayah-text", { includeHiddenElements: true });
    expect(view.queryByText("ﱂ")).toBeNull();
    fireEvent(ayahText, "longPress");
    expect(mockOpenDetail).not.toHaveBeenCalled();

    fireEvent(view.getByText("ﱂ", { includeHiddenElements: true }), "pressIn");
    fireEvent(ayahText, "longPress");
    expect(mockMarkActivity).toHaveBeenCalledTimes(1);
    expect(mockOpenDetail).toHaveBeenCalledWith({ surah: 1, ayah: 1, wordPos: 2, v2Page: 1 });

    fireEvent(ayahText, "pressOut");
    fireEvent(view.getByText("\uFC43", { includeHiddenElements: true }), "pressIn");
    fireEvent(ayahText, "pressOut");
    fireEvent(ayahText, "longPress");
    expect(mockOpenDetail).toHaveBeenCalledTimes(1);
  });

  it("routes a long press starting on the ayah end marker to ayah selection, not word detail", () => {
    const onMarkerLongPress = jest.fn();
    const onMarkerPress = jest.fn();
    const view = render(
      <AyahWordText
        words={["ﱁ", "ﱂ"]}
        marker={<Text onPress={onMarkerPress}>{"ﱃ"}</Text>}
        surah={2}
        ayah={255}
        v2Page={42}
        fontSize={28}
        lineHeight={50}
        testID="ayah-text"
        wordHighlightColor={() => undefined}
        onMarkerLongPress={onMarkerLongPress}
      />,
    );
    fireEvent(view.getByText("ﱃ", { includeHiddenElements: true }), "pressIn");
    fireEvent(view.getByTestId("ayah-text", { includeHiddenElements: true }), "longPress");
    expect(onMarkerLongPress).toHaveBeenCalledTimes(1);
    expect(mockOpenDetail).not.toHaveBeenCalled();
    expect(onMarkerPress).not.toHaveBeenCalled();
  });
});
