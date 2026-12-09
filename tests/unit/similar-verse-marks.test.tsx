import React from "react";
import { Dimensions, I18nManager, Platform } from "react-native";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AyahBlock } from "@/components/mushaf/AyahBlock";
import type { HifzVisibility } from "@/components/mushaf/MushafPage";
import { PageMushaf } from "@/components/mushaf/PageMushaf";
import { ReadingSettingsSheet } from "@/components/mushaf/ReadingSettingsSheet";
import { OperationNoticeProvider } from "@/components/ui/OperationNoticeProvider";
import { pageCardId } from "@/lib/hifz/units";
import { strings } from "@/lib/i18n/strings";
import { SettingsProvider } from "@/lib/settings/context";
import { DirectionProvider } from "@/lib/ui/direction";

type Language = "en" | "ar";
type Fixture = { saved: Map<string, string>; memorizedPages: number[]; failSimilar: boolean };

const MARKED = { surah: 2, ayah: 5 };
const PLAIN = { surah: 2, ayah: 6 };
const SIBLING = { surah: 31, ayah: 5 };
const PAGE = 2;
const SIBLING_PAGE = 412;
const MARKED_GLYPHS = ["G-a", "G-b", "G-m5"];
const PLAIN_GLYPHS = ["G-c", "G-m6"];
const MARKED_TEXT = "نَصٌّ عَرَبِيٌّ تَجْرِيبِيٌّ";
const PLAIN_TEXT = "مِثَالٌ";
const refRows = [
  { group_id: "fixture-group", kind: "similar", sort_order: 0, ...MARKED, surah_name_ar: "سورة أ", pre_text: "بداية أولى", similar_text: "عبارة مشتركة", post_text: "نهاية أولى", v2_page: PAGE, text_uthmani: "نص أول" },
  { group_id: "fixture-group", kind: "similar", sort_order: 1, ...SIBLING, surah_name_ar: "سورة ب", pre_text: "بداية ثانية", similar_text: "عبارة مشتركة", post_text: "نهاية ثانية", v2_page: SIBLING_PAGE, text_uthmani: "نص ثان" },
];
const verseText = (row: (typeof refRows)[number]) => `${row.pre_text} ${row.similar_text} ${row.post_text}`;
const meaning = (lang: Language, surah: number, ayah: number) =>
  lang === "ar" ? `معنى تجريبي ${surah}:${ayah}` : `Fixture meaning ${surah}:${ayah}`;

let fixture: Fixture;
let reads: string[];
let mockDb: ReturnType<typeof createDb>;
const mockSelectAyah = jest.fn();
const originalWindow = Dimensions.get("window");
const originalScreen = Dimensions.get("screen");

const keysOf = (params: readonly unknown[]) =>
  Array.from({ length: Math.floor(params.length / 2) }, (_, i) => ({ surah: Number(params[i * 2]), ayah: Number(params[i * 2 + 1]) }));

function createDb() {
  const db = {
    getAllAsync: jest.fn(async (sql: string, params: readonly unknown[] = []): Promise<unknown[]> => {
      if (sql.includes("FROM user_settings WHERE key IN")) {
        return params.flatMap((k) => (fixture.saved.has(String(k)) ? [{ key: k, value: fixture.saved.get(String(k)) }] : []));
      }
      if (sql.includes("FROM page_map")) return [1, PAGE].map((page) => ({ page, surah_start: 2, ayah_start: 1, surah_end: 2, ayah_end: 6 }));
      if (sql.startsWith("SELECT surah, ayah, text_qcf2, text_uthmani, v2_page FROM quran_text")) {
        return [
          { ...MARKED, text_qcf2: MARKED_GLYPHS.join(" "), text_uthmani: MARKED_TEXT, v2_page: PAGE },
          { ...PLAIN, text_qcf2: PLAIN_GLYPHS.join(" "), text_uthmani: PLAIN_TEXT, v2_page: PAGE },
        ];
      }
      if (sql.includes("FROM surahs ORDER BY number")) return [{ number: 2, name_arabic: "سورة تجريبية", name_english: "Fixture", ayah_count: 6, revelation_type: "Madaniyah" }];
      if (sql.includes("FROM page_lines")) return [{ page_number: PAGE, line_number: 1, line_type: "ayah", is_centered: 0, first_word_id: 1, last_word_id: 5, surah_number: null }];
      if (sql.includes("FROM juz_map") || sql === "SELECT source, text FROM tafseer WHERE surah = ? AND ayah = ?") return [];
      if (sql.includes("FROM mutashabihat_refs r")) {
        reads.push(`similar:${params.join(",")}`);
        if (fixture.failSimilar) throw new Error("synthetic similar-verse read failure");
        return params.includes(PAGE) ? refRows : [];
      }
      if (sql.includes("FROM study_cards")) {
        reads.push("memorized");
        return fixture.memorizedPages.map((page) => ({ id: pageCardId(page) }));
      }
      if (sql.includes("FROM translations WHERE")) return keysOf(params).map(({ surah, ayah }) => ({ surah, ayah, text: meaning("en", surah, ayah) }));
      if (sql.includes("FROM tafseer WHERE source = 'muyassar'")) return keysOf(params).map(({ surah, ayah }) => ({ surah, ayah, text: meaning("ar", surah, ayah) }));
      throw new Error(`Unexpected read: ${sql}`);
    }),
    getFirstAsync: jest.fn(async (sql: string, params: readonly unknown[] = []): Promise<unknown> => {
      if (sql.includes("JOIN surahs s ON s.number = q.surah")) {
        const [surah, ayah] = params.map(Number);
        const glyphs = surah === MARKED.surah && ayah === MARKED.ayah ? MARKED_GLYPHS : PLAIN_GLYPHS;
        return { text_uthmani: "نص تجريبي", text_qcf2: glyphs.join(" "), v2_page: PAGE, surah_name_arabic: "سورة تجريبية", surah_name_english: "Fixture" };
      }
      if (sql.includes("FROM translations WHERE surah = ? AND ayah = ?")) return { text_en: "Fixture translation" };
      if (sql.includes("FROM quran_text")) return null;
      throw new Error(`Unexpected read: ${sql}`);
    }),
    runAsync: jest.fn(async (sql: string, params: readonly unknown[] = []) => {
      if (!sql.startsWith("INSERT OR REPLACE INTO user_settings")) throw new Error(`Unexpected write: ${sql}`);
      fixture.saved.set(String(params[0]), String(params[1]));
      return { changes: 1, lastInsertRowId: 0 };
    }),
    withTransactionAsync: async (task: (tx: unknown) => Promise<void>) => task(db),
  };
  return db;
}

jest.mock("@/lib/database/provider", () => ({
  useDatabase: () => mockDb,
  useDatabaseStatus: () => ({ db: mockDb, isReady: true, progress: null, error: null }),
}));
jest.mock("nativewind", () => ({ useColorScheme: () => ({ setColorScheme: () => undefined }), vars: (v: Record<string, string>) => v }));
jest.mock("@/lib/database/sync-queue", () => ({ enqueueSync: async () => undefined }));
jest.mock("@/lib/translations/import", () => ({ importTranslation: async () => { throw new Error("Translation imports are not part of this fixture"); } }));
jest.mock("@/lib/selection/context", () => ({
  useSelection: () => ({
    selection: null, selectAyah: mockSelectAyah, getHighlightColor: () => undefined,
    getWordHighlightColor: () => undefined, isBookmarked: () => false, showToast: () => undefined, refreshBookmarks: async () => undefined,
  }),
}));
jest.mock("@/lib/audio/ayah-audio", () => ({
  useAyahAudio: () => ({ getAyahState: () => ({ active: false, playing: false, loading: false }), toggleAyah: async () => ({ ok: true }) }),
}));
jest.mock("@/lib/selection/queries", () => ({
  addBookmark: async () => undefined, removeBookmark: async () => undefined, fetchSurahName: async () => "", fetchUthmaniRange: async () => "",
}));
jest.mock("@/lib/ui/reduced-motion", () => ({ useReducedMotionPreference: () => true }));
jest.mock("@/lib/quran-foundation/config", () => ({ isQfContentEnabled: () => false, isRecitationEnabled: () => false }));
jest.mock("@/components/reflections/ReflectionsSection", () => ({ ReflectionsSection: () => null }));
jest.mock("@/components/notes/PrivateNotesSection", () => ({ PrivateNotesSection: () => null }));
jest.mock("@/components/mushaf/word-tabs/QiraatTab", () => ({ QiraatTab: () => null }));
jest.mock("@/components/settings/TafsirSourcePicker", () => ({ TafsirSourcePicker: () => null }));
jest.mock("@/lib/fonts/loader", () => ({
  isSurahNameFontLoaded: () => true, loadSurahNameFont: async () => undefined, surahNameGlyph: () => undefined,
  surahNameBismillahGlyphs: () => "", surahNameFontName: () => "FixtureSurahFont", isQuranPageFontLoaded: () => true,
  loadQuranPageFont: async () => undefined, quranPageFontName: () => "FixturePageFont",
  quranPageFontPaletteStyle: () => ({}), quranPageMarkerFontPaletteStyle: () => ({}),
}));

const METRICS = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } };
const Providers = ({ language, children }: { language: Language; children: React.ReactNode }) => (
  <SafeAreaProvider initialMetrics={METRICS}>
    <SettingsProvider>
      <OperationNoticeProvider ready>
        <DirectionProvider dir={language === "ar" ? "rtl" : "ltr"}>{children}</DirectionProvider>
      </OperationNoticeProvider>
    </SettingsProvider>
  </SafeAreaProvider>
);

const toArabicDigits = (value: number) => String(value).replace(/\d/g, (d) => "٠١٢٣٤٥٦٧٨٩"[Number(d)]);
const markerLabel = (lang: Language, { surah, ayah }: { surah: number; ayah: number }) =>
  strings[lang].hifzSimilarMarker.replace("{{ref}}", lang === "ar" ? `${toArabicDigits(surah)}:${toArabicDigits(ayah)}` : `${surah}:${ayah}`);

async function settle() {
  for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

const renderPageView = (language: Language, { withSettings = false } = {}) =>
  render(
    <Providers language={language}>
      <PageMushaf currentPage={PAGE} />
      {withSettings ? <ReadingSettingsSheet visible onClose={() => undefined} /> : null}
    </Providers>,
  );

const renderVerseView = (language: Language, { withSettings = false } = {}) =>
  render(
    <Providers language={language}>
      <AyahBlock {...MARKED} text={MARKED_GLYPHS.join(" ")} textUthmani={MARKED_TEXT} v2Page={PAGE} fontSize={20} lineHeight={44} />
      <AyahBlock {...PLAIN} text={PLAIN_GLYPHS.join(" ")} textUthmani={PLAIN_TEXT} v2Page={PAGE} fontSize={20} lineHeight={44} />
      {withSettings ? <ReadingSettingsSheet visible onClose={() => undefined} /> : null}
    </Providers>,
  );

async function toggleMarkSetting(language: Language) {
  fireEvent.press(screen.getByLabelText(strings[language].hifzSimilarMarkSetting));
  await settle();
}

async function expectComparisonOpen(language: Language) {
  expect(await screen.findByText(verseText(refRows[0]))).toBeTruthy();
  expect(screen.getByText(verseText(refRows[1]))).toBeTruthy();
  expect(await screen.findByText(meaning(language, MARKED.surah, MARKED.ayah))).toBeTruthy();
  expect(screen.getByText(strings[language].hifzSimilarTitle)).toBeTruthy();
}

beforeEach(() => {
  reads = [];
  mockSelectAyah.mockReset();
  mockDb = createDb();
  const screenSize = { width: 390, height: 844, scale: 1, fontScale: 1 };
  Dimensions.set({ window: screenSize, screen: screenSize });
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
  Dimensions.set({ window: originalWindow, screen: originalScreen });
});

describe.each(["en", "ar"] satisfies Language[])("similar-verse marks in %s", (language) => {
  beforeEach(() => {
    fixture = {
      saved: new Map([["ui_language", language], ["translation_language", "en"], ["view_mode", "page"], ["page_scroll", "horizontal"]]),
      memorizedPages: [SIBLING_PAGE],
      failSimilar: false,
    };
    jest.replaceProperty(I18nManager, "isRTL", language === "ar");
  });

  it("marks only the memorized page-view ayah, opens comparison on press, and selects ayah on long press", async () => {
    const view = renderPageView(language);
    await settle();
    const marker = await screen.findByLabelText(markerLabel(language, MARKED));
    expect(screen.queryByLabelText(markerLabel(language, PLAIN))).toBeNull();
    expect(screen.getAllByTestId("similar-verse-marker")).toHaveLength(1);
    expect(reads.filter((r) => r.startsWith("similar:"))).toEqual([`similar:${PAGE}`]);
    expect(reads.filter((r) => r === "memorized")).toHaveLength(1);

    fireEvent(marker, "longPress");
    expect(mockSelectAyah).toHaveBeenCalledWith(MARKED.surah, MARKED.ayah);
    expect(screen.queryByText(verseText(refRows[1]))).toBeNull();

    fireEvent.press(marker);
    await expectComparisonOpen(language);
    view.unmount();
  });

  it("reads the exact page ayah once after full reveal on Android, even when Unicode and glyph counts differ", async () => {
    jest.replaceProperty(Platform, "OS", "android");
    const subject = (visibility: HifzVisibility) => (
      <Providers language={language}><PageMushaf currentPage={PAGE} hifzVisibility={visibility} /></Providers>
    );
    const visibility = { enabled: true, page: PAGE, revealedAyahCount: 0, activeAyahKey: `${MARKED.surah}:${MARKED.ayah}`, activeVisibleWordCount: 1 };
    const view = render(subject(visibility));
    await settle();
    expect(screen.getByText(MARKED_GLYPHS[0], { includeHiddenElements: true })).toBeTruthy();
    expect(screen.queryByLabelText(MARKED_TEXT, { includeHiddenElements: true })).toBeNull();

    view.rerender(subject({ ...visibility, revealedAyahCount: 1 }));
    expect(screen.getAllByLabelText(MARKED_TEXT)).toHaveLength(1);
    expect(screen.queryByLabelText(PLAIN_TEXT, { includeHiddenElements: true })).toBeNull();
    for (const glyph of [...MARKED_GLYPHS, ...PLAIN_GLYPHS]) expect(screen.queryByText(glyph)).toBeNull();

    view.rerender(subject({ ...visibility, page: PAGE + 1, revealedAyahCount: 2 }));
    expect(screen.queryByLabelText(MARKED_TEXT, { includeHiddenElements: true })).toBeNull();
  });

  it("mounts the Android verse readout after reveal and preserves the marker selection action", async () => {
    jest.replaceProperty(Platform, "OS", "android");
    const onRevealChange = jest.fn();
    const subject = (revealed: boolean) => (
      <Providers language={language}>
        <AyahBlock {...MARKED} text={MARKED_GLYPHS.join(" ")} textUthmani={MARKED_TEXT} v2Page={PAGE} fontSize={20} lineHeight={44} hideMode revealed={revealed} onRevealChange={onRevealChange} />
      </Providers>
    );
    const view = render(subject(false));
    await settle();
    expect(screen.queryByLabelText(MARKED_TEXT, { includeHiddenElements: true })).toBeNull();
    fireEvent.press(screen.getByLabelText(new RegExp(strings[language].tapToReveal)));
    expect(onRevealChange).toHaveBeenCalledWith(MARKED.surah, MARKED.ayah, true, PAGE);

    view.rerender(subject(true));
    const readout = screen.getByLabelText(MARKED_TEXT);
    expect(readout.props.accessibilityLanguage).toBe("ar");
    expect(screen.queryByText(MARKED_GLYPHS[0])).toBeNull();
    fireEvent(readout, "accessibilityAction", { nativeEvent: { actionName: "longpress" } });
    expect(mockSelectAyah).toHaveBeenCalledWith(MARKED.surah, MARKED.ayah);

    view.rerender(subject(false));
    expect(screen.queryByLabelText(MARKED_TEXT, { includeHiddenElements: true })).toBeNull();
  });

  it("re-reads memorized pages on remount, skips unmemorized pages, and hides marks on read failure", async () => {
    const first = renderPageView(language);
    await settle();
    expect(await screen.findByLabelText(markerLabel(language, MARKED))).toBeTruthy();
    first.unmount();

    fixture.memorizedPages = [PAGE];
    mockDb = createDb();
    const second = renderPageView(language);
    await settle();
    expect(screen.getByText(MARKED_GLYPHS[0], { includeHiddenElements: true })).toBeTruthy();
    expect(reads).toContain(`similar:${PAGE}`);
    expect(screen.queryByTestId("similar-verse-marker")).toBeNull();
    second.unmount();

    reads = [];
    fixture.memorizedPages = [SIBLING_PAGE];
    fixture.failSimilar = true;
    mockDb = createDb();
    renderPageView(language);
    await settle();
    expect(reads).toContain(`similar:${PAGE}`);
    expect(screen.getByText(MARKED_GLYPHS[0], { includeHiddenElements: true })).toBeTruthy();
    expect(screen.getByText(PLAIN_GLYPHS[0], { includeHiddenElements: true })).toBeTruthy();
    expect(screen.queryByTestId("similar-verse-marker")).toBeNull();
  });

  it("toggles page-view marks on/off and reads nothing while saved setting starts off", async () => {
    const first = renderPageView(language, { withSettings: true });
    await settle();
    expect(await screen.findByLabelText(markerLabel(language, MARKED))).toBeTruthy();
    await toggleMarkSetting(language);
    expect(screen.queryByTestId("similar-verse-marker")).toBeNull();
    expect(fixture.saved.get("mark_similar_verses")).toBe("false");
    await toggleMarkSetting(language);
    expect(await screen.findByLabelText(markerLabel(language, MARKED))).toBeTruthy();
    expect(fixture.saved.get("mark_similar_verses")).toBe("true");
    first.unmount();

    reads = [];
    fixture.saved.set("mark_similar_verses", "false");
    mockDb = createDb();
    renderPageView(language, { withSettings: true });
    await settle();
    expect(screen.getByText(MARKED_GLYPHS[0], { includeHiddenElements: true })).toBeTruthy();
    expect(screen.queryByTestId("similar-verse-marker")).toBeNull();
    expect(reads).toEqual([]);
    await toggleMarkSetting(language);
    expect(await screen.findByLabelText(markerLabel(language, MARKED))).toBeTruthy();
    expect(reads).toContain(`similar:${PAGE}`);
  });

  it("marks verse-view once per page, opens comparison, and respects the mark setting", async () => {
    const first = renderVerseView(language);
    await settle();
    const marker = await screen.findByLabelText(markerLabel(language, MARKED));
    expect(screen.queryByLabelText(markerLabel(language, PLAIN))).toBeNull();
    expect(reads.filter((r) => r.startsWith("similar:"))).toEqual([`similar:${PAGE}`]);
    fireEvent.press(marker);
    await expectComparisonOpen(language);
    first.unmount();

    reads = [];
    fixture.saved.set("mark_similar_verses", "false");
    mockDb = createDb();
    renderVerseView(language, { withSettings: true });
    await settle();
    expect(screen.getAllByText(strings[language].wordTranslation).length).toBeGreaterThan(0);
    expect(screen.queryByTestId("similar-verse-marker")).toBeNull();
    expect(reads).toEqual([]);
    await toggleMarkSetting(language);
    expect(await screen.findByLabelText(markerLabel(language, MARKED))).toBeTruthy();
    expect(screen.queryByLabelText(markerLabel(language, PLAIN))).toBeNull();
  });
});
