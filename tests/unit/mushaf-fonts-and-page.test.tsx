import React from "react";
import { ActivityIndicator, Dimensions, I18nManager, Platform, StyleSheet } from "react-native";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react-native";
import { Qcf2AyahText } from "@/components/flashcards/Qcf2AyahText";
import { GoToNavigator } from "@/components/mushaf/GoToNavigator";
import { MushafPage, type PageLineLayout } from "@/components/mushaf/MushafPage";
import { ReaderToolbar } from "@/components/mushaf/ReaderToolbar";
import { SurahHeader } from "@/components/mushaf/SurahHeader";
import {
  isQuranPageFontLoaded,
  isSurahNameFontLoaded,
  loadQuranPageFont,
  loadSurahNameFont,
  surahNameGlyph,
  type QuranPageFontStyle,
} from "@/lib/fonts/loader";
import { useQuranPageFontReady } from "@/lib/fonts/use-quran-page-font";
import { strings } from "@/lib/i18n/strings";
import {
  PHONE_TOOLBAR_WIDTH,
  TOOLBAR_GAP,
  TOOLBAR_GUTTER,
  TOOLBAR_TARGET,
  toolbarRowWidth,
  usesWideToolbar,
  wideToolbarWidth,
} from "@/lib/mushaf/reader-toolbar";
import { deferred } from "@/tests/jest/async";
import { makeSettings, type MockSettings } from "@/tests/jest/settings";

let mockSettings: MockSettings = makeSettings({ effectiveTheme: "white", markSimilarVerses: false });
const mockDb = { getAllAsync: jest.fn() };
const mockSelectAyah = jest.fn();

jest.mock("@/lib/settings/context", () => ({ useSettings: () => mockSettings }));
jest.mock("@/lib/database/provider", () => ({
  useDatabase: () => mockDb,
  useDatabaseStatus: () => ({ db: mockDb }),
}));
jest.mock("@/lib/hifz/use-similar-markers", () => ({
  useSimilarMarks: (_db: unknown, _page: number, enabled: boolean) => new Map(enabled ? [["2:5", []]] : []),
}));
jest.mock("@/lib/selection/context", () => ({
  useSelection: () => ({
    getHighlightColor: () => undefined,
    getWordHighlightColor: () => undefined,
    selectAyah: mockSelectAyah,
  }),
}));
jest.mock("@/lib/ui/reduced-motion", () => ({ useReducedMotionPreference: () => true }));
jest.mock("@/components/mushaf/SurahInfoModal", () => ({ SurahInfoModal: () => null }));
jest.mock("@/components/mushaf/WordToken", () => {
  const { Text } = jest.requireActual<typeof import("react-native")>("react-native");
  const ReactActual = jest.requireActual<typeof import("react")>("react");
  return {
    WordToken: ({ glyph }: { glyph: string }) => ReactActual.createElement(Text, { style: { width: 30 } }, glyph),
  };
});
jest.mock("@/components/ui/ResponsiveOverlay", () => ({
  ...jest.requireActual("@/components/ui/ResponsiveOverlay"),
  ResponsiveOverlay: ({ children }: { children: React.ReactNode }) => children,
  OverlayHeader: () => null,
  OverlayBody: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("@/lib/fonts/loader", () => ({
  isSurahNameFontLoaded: jest.fn(() => true),
  loadSurahNameFont: jest.fn(() => Promise.resolve()),
  surahNameGlyph: jest.fn(() => undefined),
  surahNameBismillahGlyphs: () => "SYNTHETIC-BISMILLAH",
  surahNameFontName: () => "SyntheticSurahFont",
  isQuranPageFontLoaded: jest.fn(() => true),
  loadQuranPageFont: jest.fn(() => Promise.resolve()),
  quranPageFontName: (style: string, page: number) => `${style}_${page}`,
  quranPageFontPaletteStyle: () => ({}),
  quranPageMarkerFontPaletteStyle: () => ({}),
}));

const originalWindow = Dimensions.get("window");
const originalScreen = Dimensions.get("screen");

beforeEach(() => {
  mockSettings = makeSettings({ effectiveTheme: "white", markSimilarVerses: false });
  mockDb.getAllAsync.mockReset();
  mockSelectAyah.mockReset();
  jest.mocked(isSurahNameFontLoaded).mockReset().mockReturnValue(true);
  jest.mocked(loadSurahNameFont).mockReset().mockResolvedValue(undefined);
  jest.mocked(surahNameGlyph).mockReset().mockReturnValue(undefined);
  jest.mocked(isQuranPageFontLoaded).mockReset().mockReturnValue(true);
  jest.mocked(loadQuranPageFont).mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("MushafPage similar-verse mark layout (MUT-02) and font retry", () => {
  type Node = {
    type: string;
    props: Record<string, unknown> & { style?: unknown; testID?: string };
    children: (Node | string)[] | null;
  };
  const children = (node: Node) => (node.children ?? []).filter((c): c is Node => typeof c !== "string");
  const styleOf = (node: Node): Record<string, unknown> =>
    (StyleSheet.flatten(node.props.style as Parameters<typeof StyleSheet.flatten>[0]) as Record<string, unknown>) ?? {};
  function find(node: Node, test: (n: Node) => boolean): Node | null {
    if (test(node)) return node;
    for (const child of children(node)) {
      const found = find(child, test);
      if (found) return found;
    }
    return null;
  }

  it("draws the similar-verse mark out of flow so the line and words keep their layout", async () => {
    const ayahs = [
      { surah: 2, ayah: 5, textQcf2: "G-a G-b G-m5", textUthmani: "نص تجريبي" },
      { surah: 2, ayah: 6, textQcf2: "G-c G-m6", textUthmani: "مثال" },
    ];
    const lineLayout: PageLineLayout[] = [
      { line_number: 3, line_type: "ayah", is_centered: 0, first_word_id: 1, last_word_id: 5, surah_number: null },
    ];
    const page = (key: string) => (
      <MushafPage
        key={key}
        pageNumber={3}
        ayahs={ayahs}
        surahMap={new Map()}
        fontSize={20}
        lineHeight={44}
        width={390}
        lineLayout={lineLayout}
        globalWordOffset={0}
        usePageWords={false}
        onOpenAyahDetail={jest.fn()}
        onOpenSimilarVerses={jest.fn()}
      />
    );
    const lineOf = async (view: ReturnType<typeof render>) => {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
      const tree = view.toJSON() as Node;
      const line = find(tree, (n) => styleOf(n).flexDirection === "row-reverse" && styleOf(n).height === 44);
      if (!line) throw new Error("The page line did not render");
      return { tree, line };
    };

    const view = render(page("plain"));
    const plain = await lineOf(view);
    const lineStyle = styleOf(plain.line);
    const itemStyles = children(plain.line).map(styleOf);
    expect(find(plain.tree, (n) => n.props.testID === "similar-verse-marker")).toBeNull();

    mockSettings = makeSettings({ effectiveTheme: "white", markSimilarVerses: true });
    view.rerender(page("marked"));
    const marked = await lineOf(view);
    const mark = find(marked.tree, (n) => n.props.testID === "similar-verse-marker");
    expect(mark).not.toBeNull();

    expect(styleOf(marked.line)).toEqual(lineStyle);
    const markedItems = children(marked.line).map(styleOf);
    expect(markedItems).toHaveLength(itemStyles.length);
    markedItems.forEach((style, index) => {
      const { zIndex, ...rest } = style;
      expect(rest).toEqual(itemStyles[index]);
      if (zIndex !== undefined) expect(zIndex).toBe(1);
    });
    const layer = find(marked.line, (n) => children(n).includes(mark as Node));
    expect(styleOf(layer as Node)).toMatchObject({ position: "absolute", left: 0, right: 0 });
    expect(styleOf(mark as Node)).toMatchObject({ width: 44 });
    expect(Number(styleOf(mark as Node).height)).toBeGreaterThanOrEqual(44);
    expect(find(marked.line, (n) => n.props.testID === "similar-verse-marker" && n !== mark)).toBeNull();
  });

  it.each([
    ["v4", "v4-dark"],
    ["v4-dark", "v4"],
    ["v4-tajweed", "v4-tajweed-dark"],
    ["v4-tajweed-dark", "v4-tajweed"],
  ] as const)("keeps the same page readable from %s until %s registers", async (from, to) => {
    jest.replaceProperty(Platform, "OS", "android");
    const ready = new Set<QuranPageFontStyle>([from]);
    const load = deferred<void>();
    jest.mocked(isQuranPageFontLoaded).mockImplementation((style, page) => page === 300 && ready.has(style));
    jest.mocked(loadQuranPageFont).mockReturnValue(load.promise);
    const page = (style: QuranPageFontStyle, n = 300) => {
      const isDark = style.endsWith("-dark");
      mockSettings = makeSettings({ isDark, effectiveTheme: isDark ? "dark" : "white", quranRenderFontStyle: style });
      return (
        <MushafPage
          pageNumber={n}
          ayahs={[{ surah: 18, ayah: 54, textQcf2: "GLYPH", textUthmani: "نص" }]}
          surahMap={new Map()}
          fontSize={20}
          lineHeight={44}
          width={390}
        />
      );
    };
    const view = render(page(from));
    const ink = () => find(view.toJSON() as Node, (node) => Boolean(styleOf(node).fontFamily));
    expect(styleOf(ink() as Node).fontFamily).toBe(`${from}_300`);
    view.rerender(page(to));
    expect(view.UNSAFE_queryByType(ActivityIndicator)).toBeNull();
    expect(view.getByText("GLYPH", { includeHiddenElements: true })).toBeTruthy();
    expect(styleOf(ink() as Node)).toMatchObject({
      fontFamily: `${from}_300`,
      backgroundColor: from.endsWith("-dark") ? "#0A0A0A" : "#FFFFFF",
    });
    view.rerender(page(from));
    expect(view.UNSAFE_queryByType(ActivityIndicator)).toBeNull();
    view.rerender(page(to));
    await act(async () => {
      ready.add(to);
      load.resolve();
    });
    await waitFor(() => expect(styleOf(ink() as Node).fontFamily).toBe(`${to}_300`));
    view.rerender(page(from.startsWith("v4-tajweed") ? "v4" : "v4-tajweed"));
    expect(view.UNSAFE_queryByType(ActivityIndicator)).toBeTruthy();
    view.rerender(page("qcf2"));
    expect(view.UNSAFE_queryByType(ActivityIndicator)).toBeTruthy();
    view.rerender(page(from, 301));
    expect(view.UNSAFE_queryByType(ActivityIndicator)).toBeTruthy();
    expect(view.queryByText("GLYPH", { includeHiddenElements: true })).toBeNull();
  });

  it("offers a retry when a page font fails to load and loads again on press", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    let loaded = false;
    jest.mocked(isQuranPageFontLoaded).mockImplementation(() => loaded);
    jest.mocked(loadQuranPageFont).mockRejectedValueOnce(new Error("synthetic font failure"));

    const view = render(
      <MushafPage pageNumber={2} ayahs={[]} surahMap={new Map()} fontSize={24} lineHeight={40} width={360} />,
    );
    await act(async () => {});
    expect(view.getByText(strings.en.mushafPageLoadFailed)).toBeTruthy();

    jest.mocked(loadQuranPageFont).mockImplementationOnce(async () => {
      loaded = true;
    });
    await act(async () => {
      fireEvent.press(view.getByText(strings.en.mushafPageRetry));
    });
    expect(loadQuranPageFont).toHaveBeenCalledTimes(2);
    expect(view.queryByText(strings.en.mushafPageLoadFailed)).toBeNull();

    view.unmount();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
  });
});

describe("Quran page font readiness", () => {
  let loadedSet: Set<string>;
  let resolveLoad: (() => void) | null;

  beforeEach(() => {
    loadedSet = new Set();
    resolveLoad = null;
    jest.mocked(isQuranPageFontLoaded).mockImplementation((style, page) => loadedSet.has(`${style}:${page}`));
    jest.mocked(loadQuranPageFont).mockImplementation(
      (style, page) =>
        new Promise<void>((resolve) => {
          resolveLoad = () => {
            loadedSet.add(`${style}:${page}`);
            resolve();
          };
        }),
    );
  });

  it("mounts review-card glyphs only after their page font is registered", async () => {
    jest.replaceProperty(Platform, "OS", "android");
    const verse = "عَمَّ يَتَسَآءَلُونَ";
    const view = render(
      <Qcf2AyahText textQcf2={"\uFC7A \uFC7B \uFC7C"} textUthmani={verse} v2Page={300} fontSize={28} lineHeight={48} />,
    );
    expect(view.queryByText("\uFC7A", { includeHiddenElements: true })).toBeNull();
    expect(view.queryByLabelText(verse)).toBeNull();

    await act(async () => {
      resolveLoad?.();
    });
    expect(view.getByLabelText(verse)).toHaveTextContent("\uFC7A \uFC7B \uFC7C");
  });

  it("highlights a word-table position past a quarter's ۞ mark glyph", () => {
    jest.replaceProperty(Platform, "OS", "ios");
    loadedSet.add("qcf2:5");
    const view = render(
      <Qcf2AyahText
        textQcf2="MARK W1 W2 W3 END"
        textUthmani="إِنَّ ٱللَّهَ لَا"
        v2Page={5}
        fontSize={28}
        lineHeight={48}
        highlightWordPos={2}
        surah={2}
        ayah={26}
      />,
    );
    const highlighted = (glyph: string) =>
      view.getByText(glyph, { includeHiddenElements: true }).props.style.backgroundColor !== "transparent";
    expect(["MARK", "W1", "W2", "W3"].filter(highlighted)).toEqual(["W2"]);
  });

  it("handles cached fonts, style switches, and missing page numbers", async () => {
    loadedSet.add("qcf2:12");
    const seenCached: boolean[] = [];
    renderHook(() => {
      const ready = useQuranPageFontReady("qcf2", 12);
      seenCached.push(ready);
      return ready;
    });
    expect(seenCached.every(Boolean)).toBe(true);

    loadedSet.add("v4-tajweed:12");
    const seenSwitch: boolean[] = [];
    const { rerender, result } = renderHook(
      ({ style }: { style: QuranPageFontStyle }) => {
        const ready = useQuranPageFontReady(style, 12);
        seenSwitch.push(ready);
        return ready;
      },
      { initialProps: { style: "v4-tajweed" } },
    );
    expect(result.current).toBe(true);
    seenSwitch.length = 0;
    rerender({ style: "v4" });
    expect(seenSwitch).toEqual([false]);
    await act(async () => {
      resolveLoad?.();
    });
    expect(result.current).toBe(true);

    expect(renderHook(() => useQuranPageFontReady("qcf2", undefined)).result.current).toBe(false);
  });
});

describe.each([
  { kind: "header", compact: true, language: "ar", width: 390 },
  { kind: "header", compact: false, language: "ar", width: 390 },
  { kind: "header", compact: true, language: "en", width: 1280 },
  { kind: "header", compact: false, language: "en", width: 1280 },
  { kind: "page", compact: false, language: "ar", width: 390 },
  { kind: "page", compact: false, language: "en", width: 1280 },
] satisfies { kind: "header" | "page"; compact: boolean; language: "ar" | "en"; width: number }[])(
  "$kind compact=$compact $language/$width surah-name font readiness",
  ({ kind, compact, language, width }) => {
    const name = "Synthetic surah name";
    const decorative = "SYNTHETIC-NAME";
    const bismillah = "SYNTHETIC-BISMILLAH";
    const basmallahLayout: PageLineLayout[] = [
      { line_number: 1, line_type: "basmallah", is_centered: 1, first_word_id: null, last_word_id: null, surah_number: 2 },
    ];
    let loaded: boolean;
    let pending: ReturnType<typeof deferred<void>>;
    let frames: FrameRequestCallback[];
    let warn: jest.SpyInstance;

    const subject = (needed = true) => {
      jest.mocked(surahNameGlyph).mockReturnValue(needed ? decorative : undefined);
      return kind === "header" ? (
        <SurahHeader
          surahNumber={2}
          nameArabic={name}
          nameEnglish={name}
          ayahCount={3}
          revelationType="Makkiyah"
          compact={compact}
          hideBismillah={!needed}
        />
      ) : (
        <MushafPage
          pageNumber={1}
          ayahs={[]}
          surahMap={new Map()}
          fontSize={24}
          lineHeight={40}
          width={width}
          lineLayout={needed ? basmallahLayout : []}
        />
      );
    };

    const flushFrames = () => {
      act(() => {
        for (const cb of frames.splice(0)) cb(0);
      });
    };

    const expectReady = (view: ReturnType<typeof render>, ready: boolean) => {
      const literal = "بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ";
      const text = view.getByText(ready ? bismillah : literal);
      expect(text.props.accessibilityLabel).toBe(literal);
      expect(StyleSheet.flatten(text.props.style)).toMatchObject({
        fontFamily: ready ? "SyntheticSurahFont" : undefined,
        writingDirection: "rtl",
        alignSelf: "stretch",
      });
      if (kind === "header") {
        const decorativeShown = (language === "ar" || compact) && ready;
        expect(Boolean(view.queryByText(decorative))).toBe(decorativeShown);
        if (!decorativeShown) expect(view.getByText(name)).toBeTruthy();
        if (compact && language === "en") expect(view.getAllByText(new RegExp(name)).length).toBeGreaterThan(0);
        expect(view.getByRole("button")).toBeTruthy();
      }
    };

    beforeEach(() => {
      loaded = false;
      pending = deferred();
      frames = [];
      mockSettings = makeSettings({
        uiLanguage: language,
        effectiveTheme: language === "en" ? "dark" : "beige",
        markSimilarVerses: false,
      });
      const dim = { width, height: 844, scale: 1, fontScale: 1 };
      act(() => {
        Dimensions.set({ window: dim, screen: dim });
      });
      jest.replaceProperty(I18nManager, "isRTL", language === "ar");
      jest.mocked(isSurahNameFontLoaded).mockImplementation(() => loaded);
      jest.mocked(loadSurahNameFont).mockImplementation(() => pending.promise);
      jest.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
        frames.push(cb);
        return frames.length;
      });
      warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    });

    afterEach(() => {
      act(() => {
        Dimensions.set({ window: originalWindow, screen: originalScreen });
      });
    });

    it("uses the existing cache without loading", () => {
      loaded = true;
      const view = render(subject());
      flushFrames();
      expectReady(view, true);
      expect(loadSurahNameFont).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });

    it("keeps fallback until delayed load + next frame, and retains fallback on rejection", async () => {
      const view = render(subject());
      flushFrames();
      expectReady(view, false);
      expect(loadSurahNameFont).toHaveBeenCalledTimes(1);
      await act(async () => {
        loaded = true;
        pending.resolve();
      });
      expectReady(view, false);
      expect(frames).toHaveLength(1);
      flushFrames();
      expectReady(view, true);
      expect(warn).not.toHaveBeenCalled();
    });

    it("reports rejection and retains the fallback", async () => {
      const view = render(subject());
      flushFrames();
      const error = new Error("Synthetic optional font failure");
      await act(async () => {
        pending.reject(error);
      });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(error);
      expect(frames).toHaveLength(0);
      expectReady(view, false);
    });

    it("loads only when needed, ignores completion while disabled, and never schedules after unmount", async () => {
      const view = render(subject(false));
      flushFrames();
      expect(view.queryByText(bismillah)).toBeNull();
      expect(loadSurahNameFont).not.toHaveBeenCalled();
      view.rerender(subject());
      expectReady(view, false);
      expect(loadSurahNameFont).toHaveBeenCalledTimes(1);
      await act(async () => {
        loaded = true;
        pending.resolve();
      });
      flushFrames();
      expectReady(view, true);
    });

    it("ignores completion after disabling and rechecks the cache when enabled", async () => {
      const view = render(subject());
      flushFrames();
      view.rerender(subject(false));
      await act(async () => {
        loaded = true;
        pending.resolve();
      });
      expect(frames).toHaveLength(0);
      expect(view.queryByText(bismillah)).toBeNull();
      view.rerender(subject());
      expectReady(view, true);
      expect(loadSurahNameFont).toHaveBeenCalledTimes(1);
    });

    it("does not schedule completion after unmount", async () => {
      const view = render(subject());
      flushFrames();
      view.unmount();
      await act(async () => {
        loaded = true;
        pending.resolve();
      });
      expect(frames).toHaveLength(0);
      expect(warn).not.toHaveBeenCalled();
    });
  },
);

describe("ReaderToolbar sizing and 320px phone contract", () => {
  const noop = () => {};
  const toolbar = (viewportWidth: number, overrides: Partial<React.ComponentProps<typeof ReaderToolbar>> = {}) => (
    <ReaderToolbar
      viewportWidth={viewportWidth}
      isPageMode={false}
      onToggleMode={noop}
      onSearch={noop}
      hideActive={false}
      onToggleHide={noop}
      recitationAvailable
      recitationActive={false}
      onRecitation={noop}
      settingsActive={false}
      onReadingSettings={noop}
      onBookmarks={noop}
      onGoTo={noop}
      onHome={noop}
      focusAvailable={false}
      onFocus={noop}
      onHelp={noop}
      {...overrides}
    />
  );

  it("fits six targets on phones and gates the wide toolbar at 768px+", () => {
    expect([TOOLBAR_TARGET, TOOLBAR_GAP, TOOLBAR_GUTTER]).toEqual([44, 4, 16]);
    expect(PHONE_TOOLBAR_WIDTH).toBe(6 * 44 + 5 * 4 + 2 * 16);
    expect(PHONE_TOOLBAR_WIDTH).toBe(316);
    expect(PHONE_TOOLBAR_WIDTH).toBeLessThanOrEqual(320);
    expect(usesWideToolbar(767, 2000, { actionCount: 9, showsDirectionChevron: true })).toBe(false);
    const content = { actionCount: 9, showsDirectionChevron: true };
    const needed = wideToolbarWidth(content);
    expect(needed).toBeGreaterThan(toolbarRowWidth(11));
    expect(usesWideToolbar(1024, needed, content)).toBe(true);
    expect(usesWideToolbar(1024, needed - 1, content)).toBe(false);
  });

  describe.each(["en", "ar"] as const)("at 320px (%s)", (locale) => {
    beforeEach(() => {
      mockSettings = makeSettings({ uiLanguage: locale, effectiveTheme: "white" });
    });

    it("orders the six targets, updates hide labels, and keeps page-mode without a chevron", () => {
      const s = strings[locale];
      const view = render(toolbar(320));
      expect(screen.getAllByRole("button").map((b) => b.props.accessibilityLabel)).toEqual([
        expect.stringContaining(s.mushafViewVerse),
        s.readerSearch,
        s.readerHideAyahText,
        s.recitationToolbar,
        s.readingSettingsButton,
        s.readerMore,
      ]);

      view.rerender(toolbar(320, { hideActive: true, isPageMode: false }));
      expect(screen.getByLabelText(s.readerShowAyahText)).toBeTruthy();

      view.rerender(toolbar(320, { hideActive: true, isPageMode: true }));
      expect(screen.getByLabelText(s.revealPageMode)).toBeTruthy();
      expect(screen.queryByLabelText(s.pageLayoutGroup)).toBeNull();
      expect(screen.getAllByRole("button")).toHaveLength(6);
    });
  });
});

describe("GoToNavigator loading and retry", () => {
  it("waits for both lists before reporting a search miss and keeps typed references available", async () => {
    const surahs = [{ number: 1, name_english: "The Opener", name_arabic: "الفاتحة" }];
    const pending = deferred<typeof surahs>();
    mockDb.getAllAsync.mockReturnValueOnce(pending.promise).mockResolvedValueOnce([]);
    render(<GoToNavigator visible onClose={jest.fn()} onSelectTarget={jest.fn()} />);
    const s = strings.en;
    expect(screen.queryByText(s.noSurahsFound)).toBeNull();
    expect(screen.getByLabelText(s.loading)).toBeTruthy();
    fireEvent.press(screen.getByText(s.tabJuz));
    expect(screen.queryByText(s.noJuzFound)).toBeNull();
    fireEvent.changeText(screen.getByPlaceholderText(s.searchByJuz), "p 300");
    expect(screen.getByRole("button", { name: /300/ })).toBeTruthy();
    fireEvent.press(screen.getByText(s.tabSurah));
    fireEvent.changeText(screen.getByPlaceholderText(s.searchByName), "unmatched");
    expect(screen.queryByText(s.noSurahsFound)).toBeNull();
    await act(async () => {
      pending.resolve(surahs);
    });
    expect(screen.getByText(s.noSurahsFound)).toBeTruthy();
    fireEvent.changeText(screen.getByPlaceholderText(s.searchByName), "");
    expect(screen.getByRole("button", { name: "1 The Opener" })).toBeTruthy();
  });

  it("retries a failed load without showing an empty list while the retry is pending", async () => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const pending = deferred<never[]>();
    mockDb.getAllAsync
      .mockRejectedValueOnce(new Error("fixture read error"))
      .mockResolvedValueOnce([])
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce([]);
    render(<GoToNavigator visible onClose={jest.fn()} onSelectTarget={jest.fn()} />);
    const s = strings.en;
    expect(await screen.findByText(s.goToLoadFailed)).toBeTruthy();
    fireEvent.press(screen.getByText(s.errorTryAgain));
    expect(screen.getByLabelText(s.loading)).toBeTruthy();
    expect(screen.queryByText(s.noSurahsFound)).toBeNull();
    await act(async () => {
      pending.resolve([]);
    });
    expect(screen.getByText(s.noSurahsFound)).toBeTruthy();
  });
});
