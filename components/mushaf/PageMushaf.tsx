import { memo, useEffect, useState, useCallback, useRef, useMemo } from "react";
import {
  View,
  Text,
  FlatList,
  Animated as RNAnimated,
  ActivityIndicator,
  Platform,
  useWindowDimensions,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { coalesceInFlight } from "@/lib/bounded-cache";
import type { DatabaseExecutor } from "@/lib/database/types";
import { useDatabase } from "@/lib/database/provider";
import { loadJuzMap, loadPageMap, loadSurahs } from "@/lib/database/quran-metadata";
import {
  DEFAULT_FONT_SIZE_INDEX,
  FONT_SIZE_LINE_HEIGHTS,
  FONT_SIZE_LINE_HEIGHTS_MOBILE,
  FONT_SIZE_STEPS,
  FONT_SIZE_STEPS_MOBILE,
  useSettings,
} from "@/lib/settings/context";
import { useStrings, interpolate } from "@/lib/i18n/useStrings";
import {
  MushafPage,
  countGlyphTokens,
  loadPageWordsData,
  matchPageWordsAndLineNumbers,
  mushafLineWidthScale,
  type AyahMarkerLabels,
  type HifzVisibility,
  type PageLineLayout,
  type PageWordsData,
} from "./MushafPage";
import {
  SEPARATOR_HEIGHT,
  MUSHAF_LINE_COUNT,
  DESKTOP_PAGE_SAFE_GUTTER,
  clampPage,
  fitTypographyToPageWidth,
  computeLineWidth,
  computeVerticalLineMaxWidth,
  getRenderedLineCount,
  buildLayoutOffsets,
} from "@/lib/mushaf/page-layout";
import { estimateAyahLineFraction, findJuzRangeForAyah } from "@/lib/mushaf/position";
import { useReducedMotionPreference } from "@/lib/ui/reduced-motion";
import { LazyAyahDetailModal, type AyahDetailTabKey } from "./LazyAyahDetailModal";
import { QuranLoadError } from "./QuranLoadError";
import { JuzNameText } from "./JuzNameText";
import { toArabicNumber } from "@/lib/arabic";
import { SIDEBAR_BREAKPOINT } from "@/lib/ui/viewport";
import {
  loadQuranPageFont,
  surahNameFontName,
  surahNameGlyph,
} from "@/lib/fonts/loader";
import { alternatePagePalette } from "@/lib/fonts/page-style";
import { useSurahNameFont } from "@/lib/fonts/use-surah-name-font";
import { useHorizontalPageGestures } from "./useHorizontalPageGestures";
import { usePageAutoScroll } from "./usePageAutoScroll";

type PageRow = {
  page: number;
  surah_start: number;
  ayah_start: number;
  surah_end: number;
  ayah_end: number;
};

type AyahRow = {
  surah: number;
  ayah: number;
  text_qcf2: string;
  text_uthmani: string;
  v2_page: number;
};

type SurahRow = {
  number: number;
  name_arabic: string;
  name_english: string;
  ayah_count: number;
  revelation_type: string;
};

type JuzRangeRow = {
  juz: number;
  surah: number;
  ayah_start: number;
  ayah_end: number;
};

type AyahData = {
  surah: number;
  ayah: number;
  textQcf2: string;
  textUthmani: string;
};

type PageLineRow = {
  page_number: number;
  line_number: number;
  line_type: string;
  is_centered: number;
  first_word_id: number | null;
  last_word_id: number | null;
  surah_number: number | null;
};

type PageData = {
  page: number;
  ayahs: AyahData[];
  lineLayout?: PageLineLayout[];
  globalWordOffset?: number;
  pageWordLineNumbers?: number[];
  usePageWords?: boolean;
};

/**
 * Build page data using v2_page assignments.
 * QCF2 glyphs are PUA codepoints tied to per-page fonts, so each ayah
 * must be assigned to the page matching its v2_page.
 */
function buildPageData(
  pages: PageRow[],
  ayahs: AyahRow[],
  lineLookup: Map<number, PageLineLayout[]>,
  offsetLookup: Map<number, number>,
  pageWords: PageWordsData | null
): PageData[] {
  // Group ayahs by their QCF2 page assignment
  const ayahsByPage = new Map<number, AyahRow[]>();
  for (const a of ayahs) {
    if (!a.v2_page) continue;
    let arr = ayahsByPage.get(a.v2_page);
    if (!arr) {
      arr = [];
      ayahsByPage.set(a.v2_page, arr);
    }
    arr.push(a);
  }

  const result: PageData[] = [];
  for (const page of pages) {
    const rows = ayahsByPage.get(page.page) ?? [];
    const pageAyahs: AyahData[] = rows.map(a => ({
      surah: a.surah,
      ayah: a.ayah,
      textQcf2: a.text_qcf2 ?? "",
      textUthmani: a.text_uthmani,
    }));

    const pd: PageData = { page: page.page, ayahs: pageAyahs };
    const lines = lineLookup.get(page.page);
    if (lines) {
      pd.lineLayout = lines;
      pd.globalWordOffset = offsetLookup.get(page.page) ?? 0;
    }
    const lineWords = pageWords?.[page.page - 1] ?? null;
    if (lineWords) {
      const matchedLineNumbers = matchPageWordsAndLineNumbers(pageAyahs, lineWords);
      if (matchedLineNumbers !== null) {
        pd.usePageWords = true;
        pd.pageWordLineNumbers = matchedLineNumbers;
      }
    }
    result.push(pd);
  }

  return result;
}

type ReaderPages = {
  pageData: PageData[];
  surahMap: Map<number, SurahRow>;
  pageRows: PageRow[];
  juzRangeRows: JuzRangeRow[];
};

// Only immutable Quran data belongs here. The position is always read fresh by the reader.
const prepared = new WeakMap<DatabaseExecutor, ReaderPages>();
const preparing = new Map<DatabaseExecutor, Promise<ReaderPages>>();

export function prepareReaderPages(db: DatabaseExecutor): Promise<ReaderPages> {
  const cached = prepared.get(db);
  if (cached) return Promise.resolve(cached);
  return coalesceInFlight(preparing, db, async () => {
    const [pages, ayahs, surahs, pageLines, juzRanges, pageWords] = await Promise.all([
      loadPageMap(db),
      db.getAllAsync<AyahRow>(
        "SELECT surah, ayah, text_qcf2, text_uthmani, v2_page FROM quran_text ORDER BY surah, ayah",
      ),
      loadSurahs(db),
      db.getAllAsync<PageLineRow>(
        "SELECT page_number, line_number, line_type, is_centered, first_word_id, last_word_id, surah_number FROM page_lines ORDER BY page_number, line_number",
      ),
      loadJuzMap(db),
      loadPageWordsData().catch((e) => {
        console.warn("[PageMushaf] failed to load page words:", e);
        return null;
      }),
    ]);

    const map = new Map<number, SurahRow>();
    for (const s of surahs) {
      map.set(s.number, s);
    }

    // Group page lines by page number and compute globalWordOffset per page
    const lineLookup = new Map<number, PageLineLayout[]>();
    const offsetLookup = new Map<number, number>();

    for (const row of pageLines) {
      let lines = lineLookup.get(row.page_number);
      if (!lines) {
        lines = [];
        lineLookup.set(row.page_number, lines);
      }
      lines.push({
        line_number: row.line_number,
        line_type: row.line_type,
        is_centered: row.is_centered,
        first_word_id: row.first_word_id,
        last_word_id: row.last_word_id,
        surah_number: row.surah_number,
      });

      // Track min first_word_id per page for offset calculation
      if (typeof row.first_word_id === "number" && row.first_word_id > 0) {
        const current = offsetLookup.get(row.page_number);
        if (current === undefined || row.first_word_id - 1 < current) {
          offsetLookup.set(row.page_number, row.first_word_id - 1);
        }
      }
    }

    const data = buildPageData(pages as PageRow[], ayahs, lineLookup, offsetLookup, pageWords);
    const result = {
      pageData: data,
      surahMap: map,
      pageRows: pages as PageRow[],
      juzRangeRows: juzRanges as JuzRangeRow[],
    };
    // Retry incomplete or offline fallback layouts on the next open.
    if (
      data.length === 604 &&
      ayahs.length === 6236 &&
      map.size === 114 &&
      pageWords?.length === 604 &&
      data.every((page) => page.lineLayout?.length)
    ) {
      prepared.set(db, result);
    }
    return result;
  });
}

const emptyPages: ReaderPages = { pageData: [], surahMap: new Map(), pageRows: [], juzRangeRows: [] };

type Props = {
  currentPage?: number;
  onPageChange?: (page: number) => void;
  goToPageRef?: React.MutableRefObject<((page: number) => void) | null>;
  onScroll?: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
  pagePaddingTop?: number;
  pagePaddingBottom?: number;
  pageSidePadding?: number;
  horizontalTopInset?: number;
  horizontalBottomInset?: number;
  scrollBottomInset?: number;
  onHorizontalGesture?: () => void;
  highlightedAyahKey?: string | null;
  highlightedWord?: { surah: number; ayah: number; wordPos: number } | null;
  autoScrollActive?: boolean;
  autoScrollPlaying?: boolean;
  autoScrollSpeed?: number;
  onAutoScrollUserPause?: () => void;
  onAutoScrollEnd?: () => void;
  hifzVisibility?: HifzVisibility | null;
  /** Changes with every arrival, so a repeated jump to the same ayah is placed and announced again. */
  arrivalId?: number;
  /** Filled with a reader for the ayah at the top of the viewport (the view-switch anchor). */
  topAyahRef?: React.MutableRefObject<(() => { surah: number; ayah: number } | null) | null>;
  /** Arrow-key paging is off while an overlay or menu owns the keyboard. */
  keyboardPagingEnabled?: boolean;
  /** Reports the reader's own keyboard page turn, which counts as deliberate movement. */
  onUserNavigate?: () => void;
};

// Fixed heights for getItemLayout calculation
const HORIZONTAL_PAGE_TOP_PADDING = 0;
const HORIZONTAL_PAGE_BOTTOM_RESERVE = 8;
const PAGE_PILL_MS = 1500;
const PAGE_PILL_FADE_MS = 150;
/** Arrivals place the target this far down the viewport, matching verse view. */
const ARRIVAL_VIEWPORT_FRACTION = 0.25;

const PageSeparator = memo(function PageSeparator({
  page,
  surahNumber,
  surahName,
  juz,
  isRTL,
  width,
}: {
  page: number;
  surahNumber: number | null;
  surahName: string | null;
  juz: number | null;
  isRTL: boolean;
  width: number;
}) {
  const pageLabel = isRTL ? toArabicNumber(page) : String(page);
  const surahLabel = surahName ? (isRTL ? `سورة ${surahName}` : `Surah ${surahName}`) : "";
  const juzLabel = juz ? (isRTL ? `الجزء ${toArabicNumber(juz)}` : `Juz ${juz}`) : "";
  const glyph = typeof surahNumber === "number" ? surahNameGlyph(surahNumber) : undefined;
  const surahNameFontReady = useSurahNameFont(Boolean(isRTL && glyph));
  const useGlyph = Boolean(isRTL && glyph && surahNameFontReady);

  return (
    <View className="items-center justify-center px-3" style={{ height: SEPARATOR_HEIGHT }}>
      <View className="flex-row items-center justify-between" style={{ direction: isRTL ? "rtl" : "ltr", width }}>
        <Text
          accessibilityLabel={surahLabel}
          className="text-warm-500 dark:text-neutral-400"
          style={{
            fontFamily: useGlyph ? surahNameFontName() : "Manrope_500Medium",
            fontSize: useGlyph ? 18 : 12,
            lineHeight: useGlyph ? 22 : undefined,
            writingDirection: useGlyph ? "ltr" : isRTL ? "rtl" : "ltr",
          }}
          numberOfLines={1}
        >
          {useGlyph ? glyph : surahLabel}
        </Text>

        <View className="flex-row items-center" style={{ width: "40%" }}>
          <View className="flex-1 h-px bg-warm-200 dark:bg-neutral-700" />
          {/* Android measured three Arabic-Indic digits a little narrower than it draws them, so the
              last one wrapped out of view (442 drew as ٤٤); the minimum width holds any page number. */}
          <Text
            className="px-3 text-xs text-warm-400 dark:text-neutral-500"
            style={{ minWidth: 64, textAlign: "center", writingDirection: "ltr", flexShrink: 0 }}
            numberOfLines={1}
          >
            {pageLabel}
          </Text>
          <View className="flex-1 h-px bg-warm-200 dark:bg-neutral-700" />
        </View>

        <JuzNameText
          juz={juz}
          enabled={isRTL}
          fallback={juzLabel}
          className="text-warm-500 dark:text-neutral-400"
          style={{ fontFamily: "Manrope_500Medium", fontSize: 12 }}
          glyphStyle={{ fontSize: 18, lineHeight: 22 }}
          numberOfLines={1}
        />
      </View>
    </View>
  );
});

export function PageMushaf({
  currentPage: requestedPage,
  onPageChange,
  goToPageRef,
  onScroll,
  pagePaddingTop = 8,
  pagePaddingBottom = 32,
  pageSidePadding = 16,
  horizontalTopInset = 0,
  horizontalBottomInset = 0,
  scrollBottomInset,
  onHorizontalGesture,
  highlightedAyahKey = null,
  highlightedWord = null,
  autoScrollActive = false,
  autoScrollPlaying = false,
  autoScrollSpeed = 1,
  onAutoScrollUserPause,
  onAutoScrollEnd,
  hifzVisibility = null,
  arrivalId = 0,
  topAyahRef,
  keyboardPagingEnabled = true,
  onUserNavigate,
}: Props) {
  const reduceMotion = useReducedMotionPreference();
  const db = useDatabase();
  const { fontSize, fontSizeIndex, lineHeight, pageScroll, isRTL, uiLanguage, quranRenderFontStyle: quranFontStyle } = useSettings();
  const s = useStrings();
  const markerLabels = useMemo<AyahMarkerLabels>(
    () => ({ label: s.ayahMarkerLabel, openDetails: s.ayahMarkerOpenDetails, select: s.ayahMarkerSelect }),
    [s.ayahMarkerLabel, s.ayahMarkerOpenDetails, s.ayahMarkerSelect],
  );
  const { width, height: windowHeight } = useWindowDimensions();
  const [containerWidth, setContainerWidth] = useState(0);
  const [containerHeight, setContainerHeight] = useState(0);
  const pageWidth = containerWidth || width;
  const effectiveContainerHeight = containerHeight > 0 ? containerHeight : Math.max(0, windowHeight);
  const horizontal = pageScroll === "horizontal";
  const verticalScrollBottomInset = scrollBottomInset ?? pagePaddingBottom + 24;
  const pageAvailableWidth = Math.max(0, pageWidth - pageSidePadding * 2);
  const compactPageWidth = width < SIDEBAR_BREAKPOINT;
  const compactDefaultFontSize = FONT_SIZE_STEPS_MOBILE[DEFAULT_FONT_SIZE_INDEX];
  const lineWidthScale = mushafLineWidthScale(quranFontStyle);
  const verticalUsesJustifiedLayout = fontSizeIndex === DEFAULT_FONT_SIZE_INDEX;
  const verticalAllowsLineWrap = !verticalUsesJustifiedLayout;
  const verticalFitWidth = compactPageWidth
    ? pageAvailableWidth
    : Math.max(0, pageAvailableWidth - DESKTOP_PAGE_SAFE_GUTTER * 2);
  const verticalTypography = useMemo(
    () =>
      verticalUsesJustifiedLayout
        ? fitTypographyToPageWidth(fontSize, lineHeight, verticalFitWidth, lineWidthScale)
        : { fontSize, lineHeight },
    [fontSize, lineHeight, lineWidthScale, verticalFitWidth, verticalUsesJustifiedLayout]
  );
  const verticalLineMaxWidth = useMemo(
    () =>
      verticalUsesJustifiedLayout
        ? computeVerticalLineMaxWidth(verticalTypography.fontSize, pageAvailableWidth, compactPageWidth, lineWidthScale)
        : pageAvailableWidth,
    [compactPageWidth, lineWidthScale, pageAvailableWidth, verticalTypography.fontSize, verticalUsesJustifiedLayout]
  );
  const verticalShouldFillAvailable =
    verticalAllowsLineWrap || (compactPageWidth && verticalTypography.fontSize >= compactDefaultFontSize);
  const verticalLineWidth = useMemo(
    () => computeLineWidth(verticalTypography.fontSize, pageAvailableWidth, verticalLineMaxWidth, lineWidthScale, verticalShouldFillAvailable),
    [lineWidthScale, pageAvailableWidth, verticalLineMaxWidth, verticalShouldFillAvailable, verticalTypography.fontSize]
  );
  const verticalLineSlotHeight = verticalTypography.lineHeight;
  const verticalLineHeightMultiplier = verticalAllowsLineWrap
    ? Math.max(1, Math.ceil((verticalTypography.fontSize * lineWidthScale) / Math.max(1, verticalLineWidth)))
    : 1;
  const [result, setResult] = useState<{ db: DatabaseExecutor; pages: ReaderPages | null } | null>(() => {
    const pages = prepared.get(db);
    return pages ? { db, pages } : null;
  });
  const pages = result?.db === db ? result.pages : undefined;
  const { pageData, surahMap, pageRows, juzRangeRows } = pages ?? emptyPages;
  const loading = pages === undefined;
  const loadFailed = pages === null;
  const initialPage = clampPage(requestedPage);
  const [currentPage, setCurrentPage] = useState(initialPage);
  const [detailAyah, setDetailAyah] = useState<{ surah: number; ayah: number } | null>(null);
  const [detailTab, setDetailTab] = useState<AyahDetailTabKey>("tafsir");
  const currentPageRef = useRef(initialPage);
  const pageIndicatorMountedRef = useRef(false);
  const pageIndicatorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flatListRef = useRef<FlatList>(null);
  const retryAnchorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const verticalOffsetRef = useRef(0);
  const contentHeightRef = useRef(0);
  const [showPageIndicator, setShowPageIndicator] = useState(false);
  const pageIndicatorOpacity = useRef(new RNAnimated.Value(0)).current;
  const currentPageLabel = isRTL ? toArabicNumber(currentPage) : String(currentPage);
  const totalPageLabel = isRTL ? toArabicNumber(604) : "604";
  const verticalAutoScrollEnabled = autoScrollActive && !horizontal;

  const onContainerLayout = useCallback((e: LayoutChangeEvent) => {
    const nextWidth = Math.round(e.nativeEvent.layout.width);
    const nextHeight = Math.round(e.nativeEvent.layout.height);
    if (nextWidth > 0) {
      setContainerWidth((current) => (current === nextWidth ? current : nextWidth));
    }
    if (nextHeight > 0) {
      setContainerHeight((current) => (current === nextHeight ? current : nextHeight));
    }
  }, []);

  // Layout offsets for getItemLayout — enables instant scrollToIndex. Derived in the render that has
  // the pages, so loading them does not produce a second, identical layout that the anchor below
  // would treat as a font change.
  const layoutInfo = useMemo(
    () =>
      pageData.length > 0
        ? buildLayoutOffsets(pageData, verticalLineSlotHeight, pagePaddingTop, pagePaddingBottom, verticalLineHeightMultiplier)
        : null,
    [pageData, pagePaddingBottom, pagePaddingTop, verticalLineHeightMultiplier, verticalLineSlotHeight]
  );

  const { pauseAutoScrollForUser } = usePageAutoScroll({
    verticalAutoScrollEnabled,
    autoScrollPlaying,
    autoScrollSpeed,
    loading,
    layoutInfo,
    effectiveContainerHeight,
    pageCount: pageData.length,
    verticalLineSlotHeight,
    verticalScrollBottomInset,
    currentPageRef,
    contentHeightRef,
    verticalOffsetRef,
    flatListRef,
    onAutoScrollUserPause,
    onAutoScrollEnd,
  });

  useEffect(() => {
    if (!loading) return;
    let cancelled = false;
    prepareReaderPages(db).then(
      (pages) => {
        if (!cancelled) setResult({ db, pages });
      },
      (error: unknown) => {
        if (cancelled) return;
        console.error("[PageMushaf] Failed to load data:", error);
        setResult({ db, pages: null });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [db, loading]);

  const pageMetaMap = useMemo(() => {
    const meta = new Map<number, { surahNumber: number | null; surahName: string | null; juz: number | null }>();
    if (pageRows.length === 0 || surahMap.size === 0) return meta;
    const juzBySurah = new Map<number, JuzRangeRow[]>();
    for (const row of juzRangeRows) {
      let list = juzBySurah.get(row.surah);
      if (!list) {
        list = [];
        juzBySurah.set(row.surah, list);
      }
      list.push(row);
    }
    for (const p of pageRows) {
      const surah = surahMap.get(p.surah_start);
      const surahName = uiLanguage === "ar" ? surah?.name_arabic ?? null : surah?.name_english ?? null;
      const candidates = juzBySurah.get(p.surah_start);
      const juz = candidates ? (findJuzRangeForAyah(candidates, p.surah_start, p.ayah_start)?.juz ?? null) : null;
      meta.set(p.page, { surahNumber: p.surah_start, surahName, juz });
    }
    return meta;
  }, [juzRangeRows, pageRows, surahMap, uiLanguage]);

  // A font or size change rebuilds every page height while the list keeps its pixel offset, which
  // landed on a different page. Keep the reader on the same page at the same relative position.
  // When the pages grow, the target can lie past the end of the old content and Android clamps the
  // scroll there, so the offset stays pending until the list reports content tall enough to hold it.
  const previousLayoutRef = useRef(layoutInfo);
  const pendingAnchorOffsetRef = useRef<number | null>(null);
  useEffect(() => {
    const previous = previousLayoutRef.current;
    previousLayoutRef.current = layoutInfo;
    if (horizontal || !previous || !layoutInfo || previous === layoutInfo) return;
    const index = currentPageRef.current - 1;
    const previousStart = previous.offsets[index];
    const previousHeight = previous.heights[index];
    const nextStart = layoutInfo.offsets[index];
    const nextHeight = layoutInfo.heights[index];
    if ([previousStart, previousHeight, nextStart, nextHeight].some((value) => typeof value !== "number")) return;
    const progress = previousHeight > 0
      ? Math.max(0, Math.min(1, (verticalOffsetRef.current - previousStart) / previousHeight))
      : 0;
    const offset = nextStart + progress * nextHeight;
    verticalOffsetRef.current = offset;
    pendingAnchorOffsetRef.current = offset + effectiveContainerHeight > contentHeightRef.current ? offset : null;
    flatListRef.current?.scrollToOffset({ offset, animated: false });
    if (pendingAnchorOffsetRef.current === null) return;
    // Never leave page tracking suspended if the list does not report a new size.
    const timer = setTimeout(() => {
      pendingAnchorOffsetRef.current = null;
    }, 1500);
    return () => clearTimeout(timer);
    // The container height is read for this layout change only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [horizontal, layoutInfo]);

  // getItemLayout enables instant scrollToIndex without rendering intermediate items
  const getItemLayout = useCallback(
    (_data: ArrayLike<PageData> | null | undefined, index: number) => {
      if (!layoutInfo || index < 0 || index >= layoutInfo.heights.length) {
        // Fallback estimate
        const estHeight = 15 * verticalLineSlotHeight + pagePaddingTop + pagePaddingBottom + (index > 0 ? SEPARATOR_HEIGHT : 0);
        return { length: estHeight, offset: index * estHeight, index };
      }
      return {
        length: layoutInfo.heights[index],
        offset: layoutInfo.offsets[index],
        index,
      };
    },
    [layoutInfo, verticalLineSlotHeight, pagePaddingTop, pagePaddingBottom]
  );

  // Pages this list reported through onPageChange that the parent has not passed back yet. The parent
  // passes each one back as the page prop, sometimes a render after a newer report, so a late copy of
  // an earlier page must not move the list back to it.
  const reportedPagesRef = useRef<number[]>([]);
  const updateCurrentPage = useCallback(
    (page: number) => {
      if (page < 1 || page > pageData.length) return;
      if (currentPageRef.current === page) return;
      currentPageRef.current = page;
      reportedPagesRef.current = [...reportedPagesRef.current.slice(-7), page];
      setCurrentPage(page);
      onPageChange?.(page);
    },
    [onPageChange, pageData.length]
  );

  // The page pill shows for 1500 ms after a page change, and on every arrival in swipe view so a jump
  // is noticed even onto a similar-looking page. It fades over 150 ms, instantly with reduced motion.
  const flashPageIndicator = useCallback(() => {
    if (pageIndicatorTimerRef.current) clearTimeout(pageIndicatorTimerRef.current);
    setShowPageIndicator(true);
    if (reduceMotion) pageIndicatorOpacity.setValue(1);
    else RNAnimated.timing(pageIndicatorOpacity, { toValue: 1, duration: PAGE_PILL_FADE_MS, useNativeDriver: true }).start();
    pageIndicatorTimerRef.current = setTimeout(() => {
      pageIndicatorTimerRef.current = null;
      if (reduceMotion) {
        pageIndicatorOpacity.setValue(0);
        setShowPageIndicator(false);
        return;
      }
      RNAnimated.timing(pageIndicatorOpacity, { toValue: 0, duration: PAGE_PILL_FADE_MS, useNativeDriver: true }).start(
        ({ finished }) => {
          if (finished) setShowPageIndicator(false);
        },
      );
    }, PAGE_PILL_MS);
  }, [pageIndicatorOpacity, reduceMotion]);

  useEffect(() => {
    if (!pageIndicatorMountedRef.current) {
      pageIndicatorMountedRef.current = true;
      return;
    }
    flashPageIndicator();
    // Only a page change shows the pill here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPage]);

  useEffect(() => {
    if (horizontal && arrivalId > 0 && highlightedAyahKey) flashPageIndicator();
    // Each arrival shows the pill once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [arrivalId]);

  useEffect(
    () => () => {
      if (pageIndicatorTimerRef.current) clearTimeout(pageIndicatorTimerRef.current);
    },
    [],
  );

  const { dragX, resetForJump, horizontalGestureProps } = useHorizontalPageGestures({
    horizontal,
    pageWidth,
    pageCount: pageData.length,
    reduceMotion,
    currentPageRef,
    updateCurrentPage,
    onHorizontalGesture,
  });

  const jumpToPage = useCallback(
    (page: number, animated = false) => {
      if (page < 1 || page > pageData.length) return;
      if (horizontal) {
        resetForJump();
      } else {
        const index = page - 1;
        const offset = layoutInfo?.offsets[index];
        // A jump replaces any position still waiting to be confirmed. A layout anchor planted before
        // a cold start's target arrived otherwise kept retrying its own offset (page 1) and pulled
        // the list back from the target.
        pendingAnchorOffsetRef.current = null;
        if (typeof offset === "number") {
          verticalOffsetRef.current = offset;
          flatListRef.current?.scrollToOffset({
            offset,
            animated,
          });
        } else {
          flatListRef.current?.scrollToIndex({
            index,
            animated,
          });
        }
      }
      updateCurrentPage(page);
    },
    [horizontal, layoutInfo, pageData.length, resetForJump, updateCurrentPage]
  );

  // Expose goToPage function to parent — instant jump via getItemLayout
  useEffect(() => {
    if (goToPageRef) {
      goToPageRef.current = (page: number) => jumpToPage(page, false);
    }
  }, [goToPageRef, jumpToPage]);

  // A changed page prop moves the list, including one set before the pages loaded. A prop that only
  // passes back a page this list reported is not a request.
  const appliedRequestRef = useRef<number | null>(null);
  useEffect(() => {
    if (requestedPage === undefined || pageData.length === 0) return;
    const page = clampPage(requestedPage, pageData.length);
    if (appliedRequestRef.current === page) return;
    appliedRequestRef.current = page;
    const reported = reportedPagesRef.current;
    const echo = reported.lastIndexOf(page);
    if (echo >= 0) {
      reportedPagesRef.current = reported.slice(echo + 1);
      return;
    }
    reportedPagesRef.current = [];
    if (page !== currentPageRef.current) {
      jumpToPage(page, false);
    }
  }, [jumpToPage, pageData.length, requestedPage]);

  // An arrival places its target ayah (or, for a surah's first ayah, the surah header) about 25% from
  // the top of the viewport, as verse view does, instead of leaving the page top in view. The
  // position on the page comes from the page's line layout.
  useEffect(() => {
    if (horizontal || !highlightedAyahKey || !layoutInfo || pageData.length === 0) return;
    const index = pageData.findIndex((item) =>
      item.ayahs.some((ayah) => `${ayah.surah}:${ayah.ayah}` === highlightedAyahKey)
    );
    if (index < 0) return;
    const pageStart = layoutInfo.offsets[index];
    const pageHeight = layoutInfo.heights[index];
    if (typeof pageStart !== "number" || typeof pageHeight !== "number") return;
    const [targetSurah, targetAyah] = highlightedAyahKey.split(":").map(Number);
    const fraction = estimateAyahLineFraction(
      pageData[index].ayahs.map((ayah) => ({
        surah: ayah.surah,
        ayah: ayah.ayah,
        glyphCount: countGlyphTokens(ayah.textQcf2),
      })),
      { surah: targetSurah, ayah: targetAyah },
      pageData[index].lineLayout,
      pageData[index].globalWordOffset,
    );
    if (fraction === null) return;
    const contentHeight = pageHeight - pagePaddingTop - pagePaddingBottom - SEPARATOR_HEIGHT;
    const targetY = pageStart + pagePaddingTop + fraction * contentHeight;
    const offset = Math.max(pageStart, targetY - effectiveContainerHeight * ARRIVAL_VIEWPORT_FRACTION);
    if (Math.abs(offset - pageStart) < 2 && fraction === 0) return;
    // On a cold start the list is still applying its initial page, so the offset stays pending and is
    // retried until a scroll event confirms it, as for a font size change.
    const frame = requestAnimationFrame(() => {
      verticalOffsetRef.current = offset;
      pendingAnchorOffsetRef.current = offset;
      retryPendingAnchor();
    });
    const timer = setTimeout(() => {
      if (pendingAnchorOffsetRef.current === offset) pendingAnchorOffsetRef.current = null;
    }, 1500);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
    // Only a new arrival scrolls; later layout or size changes keep the reader's own position.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlightedAyahKey, arrivalId, horizontal, pageData.length > 0, layoutInfo !== null]);

  // The view-switch anchor: the ayah at the top of the viewport in vertical view, or the page's first
  // ayah in swipe view.
  useEffect(() => {
    if (!topAyahRef) return;
    topAyahRef.current = () => {
      const pageIndex = currentPageRef.current - 1;
      const page = pageData[pageIndex];
      if (!page || page.ayahs.length === 0) return null;
      const first = { surah: page.ayahs[0].surah, ayah: page.ayahs[0].ayah };
      if (horizontal || !layoutInfo) return first;
      const pageStart = layoutInfo.offsets[pageIndex];
      const pageHeight = layoutInfo.heights[pageIndex];
      if (typeof pageStart !== "number" || typeof pageHeight !== "number" || pageHeight <= 0) return first;
      const contentHeight = Math.max(1, pageHeight - pagePaddingTop - pagePaddingBottom - SEPARATOR_HEIGHT);
      const fraction = (verticalOffsetRef.current - pageStart - pagePaddingTop) / contentHeight;
      if (fraction <= 0) return first;
      const glyphs = page.ayahs.map((ayah) => countGlyphTokens(ayah.textQcf2));
      const total = glyphs.reduce((sum, count) => sum + count, 0);
      let seen = 0;
      for (let i = 0; i < page.ayahs.length; i += 1) {
        seen += glyphs[i];
        if (total > 0 && seen / total > fraction) return { surah: page.ayahs[i].surah, ayah: page.ayahs[i].ayah };
      }
      return { surah: page.ayahs[page.ayahs.length - 1].surah, ayah: page.ayahs[page.ayahs.length - 1].ayah };
    };
    return () => {
      topAyahRef.current = null;
    };
  }, [horizontal, layoutInfo, pageData, pagePaddingBottom, pagePaddingTop, topAyahRef]);

  // Warm just the first settled viewport. Android retains registered typefaces,
  // so loading a second palette on every scroll would double the reader's font use.
  const warmedFirstView = useRef(false);
  useEffect(() => {
    const alternate = alternatePagePalette(quranFontStyle);
    if (!alternate || !pageData.length || warmedFirstView.current) return;
    const timer = setTimeout(() => {
      warmedFirstView.current = true;
      const pages = horizontal ? [currentPage] : [currentPage, currentPage + 1, currentPage - 1];
      for (const page of pages) {
        if (page >= 1 && page <= pageData.length) loadQuranPageFont(alternate, page).catch(console.warn);
      }
    }, 1000);
    return () => clearTimeout(timer);
  }, [currentPage, horizontal, pageData.length, quranFontStyle]);

  // Neighbouring page fonts load ahead in both modes, so a page scrolled into view is not a spinner.
  useEffect(() => {
    loadQuranPageFont(quranFontStyle, currentPage).catch(console.warn);
    if (pageData.length === 0) return;
    const start = Math.max(1, currentPage - 2);
    const end = Math.min(pageData.length, currentPage + 2);
    for (let page = start; page <= end; page++) {
      if (page !== currentPage) loadQuranPageFont(quranFontStyle, page).catch(console.warn);
    }
    loadQuranPageFont(quranFontStyle, 1).catch(console.warn);
  }, [currentPage, pageData.length, quranFontStyle]);

  useEffect(() => {
    if (Platform.OS !== "web" || !keyboardPagingEnabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select" || target?.isContentEditable) return;
      if (typeof document !== "undefined" && document.querySelector('[aria-modal="true"]')) return;

      const current = currentPageRef.current;
      let next: number | null = null;
      if (horizontal) return;
      if (event.key === "ArrowDown") next = current + 1;
      if (event.key === "ArrowUp") next = current - 1;
      if (next === null) return;

      event.preventDefault();
      pauseAutoScrollForUser();
      onUserNavigate?.();
      jumpToPage(Math.max(1, Math.min(pageData.length, next)), true);
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [horizontal, jumpToPage, keyboardPagingEnabled, onUserNavigate, pageData.length, pauseAutoScrollForUser]);

  const handleScrollToIndexFailed = useCallback(
    ({ index }: { index: number }) => {
      if (layoutInfo && index >= 0 && index < layoutInfo.offsets.length) {
        flatListRef.current?.scrollToOffset({
          offset: layoutInfo.offsets[index],
          animated: false,
        });
      }
    },
    [layoutInfo]
  );

  const pageForVerticalOffset = useCallback(
    (offset: number) => {
      if (!layoutInfo || pageData.length === 0) return null;
      const probe = offset + Math.min(240, Math.max(0, effectiveContainerHeight * 0.3));
      let low = 0;
      let high = layoutInfo.offsets.length - 1;
      while (low <= high) {
        const mid = Math.floor((low + high) / 2);
        if (layoutInfo.offsets[mid] <= probe) {
          low = mid + 1;
        } else {
          high = mid - 1;
        }
      }
      const index = Math.max(0, Math.min(pageData.length - 1, high));
      return pageData[index]?.page ?? null;
    },
    [effectiveContainerHeight, layoutInfo, pageData]
  );

  const handleVerticalScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const pending = pendingAnchorOffsetRef.current;
      if (pending !== null) {
        if (Math.abs(event.nativeEvent.contentOffset.y - pending) > 2) {
          onScroll?.(event);
          return;
        }
        pendingAnchorOffsetRef.current = null;
      }
      verticalOffsetRef.current = event.nativeEvent.contentOffset.y;
      const page = pageForVerticalOffset(event.nativeEvent.contentOffset.y);
      if (page !== null) updateCurrentPage(page);
      onScroll?.(event);
    },
    [onScroll, pageForVerticalOffset, updateCurrentPage]
  );

  // The JS layout can report the new content height before the native scroll view has it, so the
  // pending offset is retried briefly until a scroll event confirms the list reached it.
  const retryPendingAnchor = useCallback((attempt = 0) => {
    if (retryAnchorTimerRef.current !== null) {
      clearTimeout(retryAnchorTimerRef.current);
      retryAnchorTimerRef.current = null;
    }
    const pending = pendingAnchorOffsetRef.current;
    if (pending === null) return;
    flatListRef.current?.scrollToOffset({ offset: pending, animated: false });
    if (attempt < 20) {
      retryAnchorTimerRef.current = setTimeout(() => {
        retryAnchorTimerRef.current = null;
        retryPendingAnchor(attempt + 1);
      }, 50);
    }
  }, []);

  const handleContentSizeChange = useCallback(
    (_width: number, height: number) => {
      contentHeightRef.current = height;
      const pending = pendingAnchorOffsetRef.current;
      if (pending === null || pending + effectiveContainerHeight > height) return;
      retryPendingAnchor();
    },
    [effectiveContainerHeight, retryPendingAnchor]
  );

  const openAyahDetail = useCallback((surah: number, ayah: number) => {
    pauseAutoScrollForUser();
    setDetailTab("tafsir");
    setDetailAyah({ surah, ayah });
  }, [pauseAutoScrollForUser]);

  // MUT-02: a similar-verse mark opens the same detail sheet on its Similar verses tab.
  const openSimilarVerses = useCallback((surah: number, ayah: number) => {
    pauseAutoScrollForUser();
    setDetailTab("similar");
    setDetailAyah({ surah, ayah });
  }, [pauseAutoScrollForUser]);

  const horizontalPages = useMemo(() => {
    if (!horizontal || pageData.length === 0) return [];
    const start = Math.max(1, currentPage - 1);
    const end = Math.min(pageData.length, currentPage + 1);
    return pageData.slice(start - 1, end);
  }, [currentPage, horizontal, pageData]);

  const horizontalRenderedLineCount = useMemo(
    () => horizontalPages.reduce((max, data) => Math.max(max, getRenderedLineCount(data)), MUSHAF_LINE_COUNT),
    [horizontalPages],
  );

  const horizontalTypography = useMemo(() => {
    const fitHeightRaw = containerHeight || Math.max(0, windowHeight - 120);
    const fitHeight = Math.max(0, fitHeightRaw);
    if (!horizontal || fitHeight <= 0) {
      return { fontSize, lineHeight };
    }
    const compactHorizontal = width < SIDEBAR_BREAKPOINT;
    const baseFontSize = compactHorizontal
      ? FONT_SIZE_STEPS_MOBILE[DEFAULT_FONT_SIZE_INDEX]
      : FONT_SIZE_STEPS[DEFAULT_FONT_SIZE_INDEX];
    const baseLineHeight = compactHorizontal
      ? FONT_SIZE_LINE_HEIGHTS_MOBILE[DEFAULT_FONT_SIZE_INDEX]
      : FONT_SIZE_LINE_HEIGHTS[DEFAULT_FONT_SIZE_INDEX];
    const minLineHeight = compactHorizontal ? 30 : 42;
    const minFontSize = compactHorizontal ? 16 : 20;
    const availableLineHeight = Math.floor(
      (fitHeight - HORIZONTAL_PAGE_BOTTOM_RESERVE - HORIZONTAL_PAGE_TOP_PADDING) /
        horizontalRenderedLineCount
    );
    const heightFittedLineHeight = Math.max(minLineHeight, Math.min(baseLineHeight, availableLineHeight));
    const heightFittedFontSize = Math.min(
      baseFontSize,
      Math.floor(baseFontSize * (heightFittedLineHeight / baseLineHeight))
    );
    const widthFitted = fitTypographyToPageWidth(
      Math.max(minFontSize, heightFittedFontSize),
      heightFittedLineHeight,
      pageAvailableWidth,
      lineWidthScale
    );
    return {
      fontSize: widthFitted.fontSize,
      lineHeight: widthFitted.lineHeight,
    };
  }, [containerHeight, fontSize, horizontal, horizontalRenderedLineCount, lineHeight, lineWidthScale, pageAvailableWidth, width, windowHeight]);
  const horizontalLineWidth = useMemo(
    () => computeLineWidth(
      horizontalTypography.fontSize,
      pageAvailableWidth,
      pageAvailableWidth,
      lineWidthScale,
      compactPageWidth && horizontalTypography.fontSize >= compactDefaultFontSize
    ),
    [compactDefaultFontSize, compactPageWidth, horizontalTypography.fontSize, lineWidthScale, pageAvailableWidth]
  );

  const extraData = useMemo(
    () => ({
      fontSize,
      lineHeight,
      verticalTypography,
      pageWidth,
      verticalLineWidth,
      verticalLineSlotHeight,
      horizontalTypography,
      horizontalLineWidth,
      effectiveContainerHeight,
      highlightedAyahKey,
      highlightedWord,
      verticalScrollBottomInset,
      hifzVisibility,
    }),
    [
      fontSize,
      lineHeight,
      verticalTypography,
      horizontalTypography,
      highlightedAyahKey,
      highlightedWord,
      horizontalLineWidth,
      effectiveContainerHeight,
      pageWidth,
      verticalLineSlotHeight,
      verticalLineWidth,
      verticalScrollBottomInset,
      hifzVisibility,
    ]
  );

  useEffect(() => {
    return () => {
      if (retryAnchorTimerRef.current !== null) {
        clearTimeout(retryAnchorTimerRef.current);
        retryAnchorTimerRef.current = null;
      }
      if (pageIndicatorTimerRef.current !== null) {
        clearTimeout(pageIndicatorTimerRef.current);
        pageIndicatorTimerRef.current = null;
      }
    };
  }, []);

  const sharedPageProps = useMemo(
    () => ({
      surahMap,
      width: pageWidth,
      onOpenAyahDetail: openAyahDetail,
      onOpenSimilarVerses: openSimilarVerses,
      highlightedAyahKey,
      highlightedWord,
      sidePadding: pageSidePadding,
      hifzVisibility,
      markerLabels,
    }),
    [hifzVisibility, highlightedAyahKey, highlightedWord, markerLabels, openAyahDetail, openSimilarVerses, pageSidePadding, pageWidth, surahMap],
  );

  const renderMushafPage = useCallback(
    (
      item: PageData,
      layout: {
        fontSize: number;
        lineHeight: number;
        paddingTop: number;
        paddingBottom: number;
        lineWidth: number;
        lineSlotHeight: number;
        allowLineWrap: boolean;
        showLoadingIndicator?: boolean;
      },
    ) => (
      <MushafPage
        {...sharedPageProps}
        {...layout}
        pageNumber={item.page}
        ayahs={item.ayahs}
        lineLayout={item.lineLayout}
        globalWordOffset={item.globalWordOffset}
        usePageWords={item.usePageWords}
        pageWordLineNumbers={item.pageWordLineNumbers}
      />
    ),
    [sharedPageProps],
  );

  const renderPage = useCallback(
    ({ item, index }: { item: PageData; index: number }) => {
      const meta = pageMetaMap.get(item.page);
      return (
        // A page waiting for its font renders a small placeholder; holding the computed height keeps
        // later pages at the offsets getItemLayout reports, so jumps and the page number stay right.
        <View style={layoutInfo ? { minHeight: layoutInfo.heights[index] } : undefined}>
          {renderMushafPage(item, {
            fontSize: verticalTypography.fontSize,
            lineHeight: verticalTypography.lineHeight,
            paddingTop: pagePaddingTop,
            paddingBottom: pagePaddingBottom,
            lineWidth: verticalLineWidth,
            lineSlotHeight: verticalLineSlotHeight,
            allowLineWrap: verticalAllowsLineWrap,
          })}
          {index < pageData.length - 1 && (
            <PageSeparator
              page={item.page}
              surahNumber={meta?.surahNumber ?? null}
              surahName={meta?.surahName ?? null}
              juz={meta?.juz ?? null}
              isRTL={isRTL}
              width={verticalLineWidth}
            />
          )}
        </View>
      );
    },
    [
      isRTL,
      layoutInfo,
      pageData.length,
      pageMetaMap,
      pagePaddingBottom,
      pagePaddingTop,
      renderMushafPage,
      verticalAllowsLineWrap,
      verticalLineSlotHeight,
      verticalLineWidth,
      verticalTypography,
    ]
  );

  const keyExtractor = useCallback((item: PageData) => `page-${item.page}`, []);

  if (!loading && loadFailed && pageData.length === 0) {
    return (
      <QuranLoadError
        onRetry={() => {
          setResult(null);
        }}
      />
    );
  }

  if (loading) {
    return (
      <View className="flex-1 items-center justify-center">
        <ActivityIndicator size="large" color="#0d9488" />
        <Text className="text-warm-500 dark:text-neutral-400 mt-3 text-sm">{s.loading}</Text>
      </View>
    );
  }

  return (
    <View className="flex-1" onLayout={onContainerLayout}>
      {horizontal ? (
        <View
          className="flex-1 overflow-hidden"
          {...horizontalGestureProps}
        >
          <RNAnimated.View
            style={{
              flex: 1,
              position: "relative",
              transform: [{ translateX: dragX }],
            }}
          >
            {horizontalPages.map((item) => (
              <View
                key={`page-${item.page}`}
                style={{
                  position: "absolute",
                  top: 0,
                  bottom: 0,
                  left: (currentPage - item.page) * pageWidth,
                  width: pageWidth,
                }}
              >
                <View
                  style={{
                    flex: 1,
                    justifyContent: "center",
                    paddingTop: horizontalTopInset,
                    paddingBottom: horizontalBottomInset,
                  }}
                >
                  {renderMushafPage(item, {
                    fontSize: horizontalTypography.fontSize,
                    lineHeight: horizontalTypography.lineHeight,
                    paddingTop: HORIZONTAL_PAGE_TOP_PADDING,
                    paddingBottom: 0,
                    lineWidth: horizontalLineWidth,
                    lineSlotHeight: horizontalTypography.lineHeight,
                    allowLineWrap: false,
                    showLoadingIndicator: false,
                  })}
                </View>
              </View>
            ))}
          </RNAnimated.View>
        </View>
      ) : (
        <FlatList
          ref={flatListRef}
          data={pageData}
          renderItem={renderPage}
          keyExtractor={keyExtractor}
          getItemLayout={getItemLayout}
          extraData={extraData}
          onScroll={handleVerticalScroll}
          onContentSizeChange={handleContentSizeChange}
          onScrollBeginDrag={pauseAutoScrollForUser}
          onMomentumScrollBegin={pauseAutoScrollForUser}
          onTouchStart={pauseAutoScrollForUser}
          onScrollToIndexFailed={handleScrollToIndexFailed}
          scrollEventThrottle={16}
          showsVerticalScrollIndicator={false}
          initialScrollIndex={Math.max(0, currentPage - 1)}
          // A page is a few hundred native views, but rendering only one ahead left blank pages
          // during a fast scroll; two per batch and a window of five keep pages ready.
          initialNumToRender={2}
          maxToRenderPerBatch={2}
          updateCellsBatchingPeriod={50}
          windowSize={5}
          contentContainerStyle={{ paddingBottom: verticalScrollBottomInset }}
          // Every page sits at the offset getItemLayout reports, and this list keeps its own place
          // when page heights change. Browser scroll anchoring moved it again when the list rendered
          // the pages around an arrival: 2:255 on page 42 jumped 768 px down onto page 43.
          style={Platform.OS === "web" ? ({ overflowAnchor: "none" } as object) : undefined}
          {...(Platform.OS === "web" ? ({ onWheel: pauseAutoScrollForUser } as Record<string, unknown>) : {})}
        />
      )}

      <LazyAyahDetailModal target={detailAyah} onClose={() => setDetailAyah(null)} initialTab={detailTab} />

      {showPageIndicator && (
        <RNAnimated.View
          pointerEvents="none"
          className="absolute bottom-3 left-0 right-0 items-center"
          style={{ opacity: pageIndicatorOpacity }}
        >
          <View className="bg-warm-800/80 dark:bg-neutral-800/90 rounded-full px-4 py-1.5">
            <Text accessibilityLiveRegion="polite" className="text-white text-xs font-semibold">
              {interpolate(s.pageXOfY, { page: currentPageLabel, total: totalPageLabel })}
            </Text>
          </View>
        </RNAnimated.View>
      )}
    </View>
  );
}
