import { Fragment, memo, useContext, useEffect, useState, useMemo, useRef, useCallback, useSyncExternalStore } from "react";
import { useWeakSpotMarker } from "@/lib/hifz/use-weak-spots";
import { useSimilarMarks } from "@/lib/hifz/use-similar-markers";
import { useDatabaseStatus } from "@/lib/database/provider";
import { View, Text, Pressable, ActivityIndicator, Platform, type GestureResponderEvent } from "react-native";
import { Bismillah } from "./Bismillah";
import { SurahHeader } from "./SurahHeader";
import { WordToken } from "./WordToken";
import { AyahReadout } from "./AyahReadout";
import { SimilarVersePageMarker } from "./SimilarVerseMarker";
import {
  isQuranPageFontLoaded,
  loadQuranPageFont,
  quranPageFontName,
  quranPageMarkerFontPaletteStyle,
  quranPageFontPaletteStyle,
} from "@/lib/fonts/loader";
import { useSurahNameFont } from "@/lib/fonts/use-surah-name-font";
import { useSelection } from "@/lib/selection/context";
import { SelectionStoreContext, type SelectionStore } from "@/lib/selection/store";
import type { Selection } from "@/lib/selection/types";
import { useSettings } from "@/lib/settings/context";
import { interpolate, useStrings } from "@/lib/i18n/useStrings";
import { shouldJustifyMushafLine } from "@/lib/mushaf/page-layout";
import { claimReaderTap } from "@/lib/mushaf/reader-tap-guard";
import { formatAyahRef } from "@/lib/arabic";

export type PageWordsByLine = Record<string, string>;
export type PageWordsData = PageWordsByLine[];

// Authoritative per-page, per-line word mapping from quran.com
// pageWordsData[pageIndex] = { "lineNumber": "word1 word2 ..." }
// On native: require() (small enough at 400KB). On web: lazy-fetched.
let pageWordsData: PageWordsData | null =
  Platform.OS !== "web"
    ? require("../../assets/data/layout/page-words.json")
    : null;

let pageWordsPromise: Promise<PageWordsData> | null = null;

export function loadPageWordsData(): Promise<PageWordsData> {
  if (pageWordsData) return Promise.resolve(pageWordsData);
  if (!pageWordsPromise) {
    pageWordsPromise = fetch("/data/layout/page-words.json")
      .then((r) => {
        if (!r.ok) throw new Error(`page-words HTTP ${r.status}`);
        return r.json();
      })
      .then((data) => {
        pageWordsData = data;
        return data;
      })
      .finally(() => {
        pageWordsPromise = null;
      });
  }
  return pageWordsPromise;
}

type AyahData = {
  surah: number;
  ayah: number;
  textQcf2: string;
  textUthmani: string;
};

type SurahInfo = {
  number: number;
  name_arabic: string;
  name_english: string;
  ayah_count: number;
  revelation_type: string;
};

export type PageLineLayout = {
  line_number: number;
  line_type: string; // "surah_name" | "basmallah" | "ayah"
  is_centered: number;
  first_word_id: number | null;
  last_word_id: number | null;
  surah_number: number | null;
};

export type HifzVisibility = {
  enabled: boolean;
  page: number;
  revealedAyahCount: number;
  activeAyahKey: string | null;
  activeVisibleWordCount: number;
};

type Props = {
  pageNumber: number;
  ayahs: AyahData[];
  surahMap: Map<number, SurahInfo>;
  fontSize: number;
  lineHeight: number;
  width: number;
  lineLayout?: PageLineLayout[];
  globalWordOffset?: number;
  usePageWords?: boolean;
  pageWordLineNumbers?: number[];
  onOpenAyahDetail?: (surah: number, ayah: number) => void;
  /** MUT-02: opens the similar verses of a marked ayah. Without it the page marks nothing. */
  onOpenSimilarVerses?: (surah: number, ayah: number) => void;
  highlightedAyahKey?: string | null;
  highlightedWord?: { surah: number; ayah: number; wordPos: number } | null;
  paddingTop?: number;
  paddingBottom?: number;
  sidePadding?: number;
  lineWidth?: number;
  lineSlotHeight?: number;
  allowLineWrap?: boolean;
  showLoadingIndicator?: boolean;
  hifzVisibility?: HifzVisibility | null;
  /** Localized marker names from the page list, so each page does not subscribe to UI strings. */
  markerLabels?: AyahMarkerLabels;
};

export type AyahMarkerLabels = {
  /** "Ayah {{ref}}" */
  label: string;
  openDetails: string;
  select: string;
};

// Identity for a single visual word on the page
type WordIdentity = {
  surah: number;
  ayah: number;
  wordPos: number;
  isMarker: boolean;
};

type PageGlyph = {
  glyph: string;
  identity: WordIdentity;
  ayahStart?: { text: string; lastWordPos: number };
};


const MUSHAF_LINE_WIDTH_SCALE = 19.5;
const MUSHAF_LINE_WIDTH_SCALE_V4_TAJWEED = 21.5;

export function mushafLineWidthScale(fontStyle: string): number {
  return fontStyle.startsWith("v4")
    ? MUSHAF_LINE_WIDTH_SCALE_V4_TAJWEED
    : MUSHAF_LINE_WIDTH_SCALE;
}

function isAsciiSpace(code: number): boolean {
  return code === 32 || (code >= 9 && code <= 13);
}

/** Count whitespace-separated glyph tokens without allocating intermediate arrays. */
export function countGlyphTokens(text: string | undefined): number {
  if (!text) return 0;
  let count = 0;
  let inToken = false;
  for (let i = 0; i < text.length; i++) {
    if (isAsciiSpace(text.charCodeAt(i))) {
      inToken = false;
    } else if (!inToken) {
      inToken = true;
      count += 1;
    }
  }
  return count;
}

/**
 * Build the canonical QCF2 token stream for this page. `page-words.json`
 * is stale on some v2 page boundaries, so this stream is the source of truth.
 */
function buildPageGlyphs(ayahs: AyahData[]): PageGlyph[] {
  const glyphs: PageGlyph[] = [];
  for (let aIdx = 0; aIdx < ayahs.length; aIdx++) {
    const a = ayahs[aIdx];
    const text = a.textQcf2;
    const len = text.length;
    const tokenCount = countGlyphTokens(text);
    if (tokenCount === 0) continue;
    let pos = 0;
    let idx = 0;
    while (pos < len) {
      while (pos < len && text.charCodeAt(pos) === 32) pos++;
      if (pos >= len) break;
      const start = pos;
      while (pos < len && text.charCodeAt(pos) !== 32) pos++;
      const token = text.slice(start, pos);
      const isLast = idx === tokenCount - 1;
      if (isLast) {
        glyphs.push({
          glyph: token,
          identity: {
            surah: a.surah,
            ayah: a.ayah,
            wordPos: 0,
            isMarker: true,
          },
        });
      } else {
        glyphs.push({
          glyph: token,
          ayahStart: idx === 0 ? { text: a.textUthmani, lastWordPos: tokenCount - 1 } : undefined,
          identity: {
            surah: a.surah,
            ayah: a.ayah,
            wordPos: idx + 1,
            isMarker: false,
          },
        });
      }
      idx++;
    }
  }
  return glyphs;
}

export function splitGlyphs(text: string | undefined): string[] {
  if (!text) return [];
  const out: string[] = [];
  const len = text.length;
  let i = 0;
  while (i < len) {
    while (i < len && isAsciiSpace(text.charCodeAt(i))) i += 1;
    if (i >= len) break;
    const start = i;
    while (i < len && !isAsciiSpace(text.charCodeAt(i))) i += 1;
    out.push(text.slice(start, i));
  }
  return out;
}

export function flattenPageWords(lineWords: PageWordsByLine): string[] {
  return Object.keys(lineWords)
    .sort((a, b) => Number(a) - Number(b))
    .flatMap((key) => splitGlyphs(lineWords[key]));
}

function hasNonWhitespace(text: string | undefined): boolean {
  if (!text) return false;
  for (let i = 0; i < text.length; i++) {
    if (!isAsciiSpace(text.charCodeAt(i))) return true;
  }
  return false;
}

export function pageWordLineNumbers(lineWords: PageWordsByLine): number[] {
  const nums: number[] = [];
  for (const key in lineWords) {
    const n = Number(key);
    if (Number.isFinite(n) && hasNonWhitespace(lineWords[key])) nums.push(n);
  }
  nums.sort((a, b) => a - b);
  return nums;
}

/**
 * Verifies that `lineWords` tokens match `ayahs` QCF2 tokens identically without allocating
 * split/flatMap arrays or substrings, returning the sorted non-empty line numbers on match.
 */
export function matchPageWordsAndLineNumbers(
  ayahs: readonly { textQcf2: string }[],
  lineWords: PageWordsByLine,
): number[] | null {
  const lineNums: number[] = [];
  const lineTexts: string[] = [];
  let prevNum = -Infinity;
  let sorted = true;
  for (const key in lineWords) {
    const text = lineWords[key];
    if (!text) continue;
    const num = Number(key);
    if (num < prevNum) sorted = false;
    prevNum = num;
    lineNums.push(num);
    lineTexts.push(text);
  }
  const lineCount = lineNums.length;
  if (!sorted && lineCount > 1) {
    // Insertion sort on <=15 lines avoids allocating wrapper objects.
    for (let i = 1; i < lineCount; i++) {
      const n = lineNums[i];
      const t = lineTexts[i];
      let j = i - 1;
      while (j >= 0 && lineNums[j] > n) {
        lineNums[j + 1] = lineNums[j];
        lineTexts[j + 1] = lineTexts[j];
        j--;
      }
      lineNums[j + 1] = n;
      lineTexts[j + 1] = t;
    }
  }

  let aIdx = 0;
  let aPos = 0;
  let lIdx = 0;
  let lPos = 0;
  const nonEmptyLineNums: number[] = [];
  let lineHasToken = false;

  for (;;) {
    // Advance ayah cursor to next token
    let aText = "";
    let aStart = 0;
    let aEnd = 0;
    while (aIdx < ayahs.length) {
      aText = ayahs[aIdx].textQcf2;
      while (aPos < aText.length && isAsciiSpace(aText.charCodeAt(aPos))) aPos++;
      if (aPos < aText.length) {
        aStart = aPos;
        while (aPos < aText.length && !isAsciiSpace(aText.charCodeAt(aPos))) aPos++;
        aEnd = aPos;
        break;
      }
      aIdx++;
      aPos = 0;
    }

    // Advance lineWords cursor to next token
    let lText = "";
    let lStart = 0;
    let lEnd = 0;
    while (lIdx < lineCount) {
      lText = lineTexts[lIdx];
      while (lPos < lText.length && isAsciiSpace(lText.charCodeAt(lPos))) lPos++;
      if (lPos < lText.length) {
        if (!lineHasToken) {
          lineHasToken = true;
          const n = lineNums[lIdx];
          if (Number.isFinite(n)) nonEmptyLineNums.push(n);
        }
        lStart = lPos;
        while (lPos < lText.length && !isAsciiSpace(lText.charCodeAt(lPos))) lPos++;
        lEnd = lPos;
        break;
      }
      lIdx++;
      lPos = 0;
      lineHasToken = false;
    }

    const aDone = aIdx >= ayahs.length;
    const lDone = lIdx >= lineCount;
    if (aDone && lDone) return nonEmptyLineNums;
    if (aDone !== lDone) return null;

    const tokenLen = aEnd - aStart;
    if (tokenLen !== lEnd - lStart) return null;
    for (let k = 0; k < tokenLen; k++) {
      if (aText.charCodeAt(aStart + k) !== lText.charCodeAt(lStart + k)) return null;
    }
  }
}

function glyphsMatchCanonical(pageWordGlyphs: string[], pageGlyphs: PageGlyph[]): boolean {
  return pageWordGlyphs.length === pageGlyphs.length &&
    pageWordGlyphs.every((glyph, index) => glyph === pageGlyphs[index]?.glyph);
}

export type PreparedPageLayout =
  | Readonly<{
      usePageWords: false;
      lastAyahLineNumber: number | null;
      structuralLinesByNumber: Map<number, PageLineLayout[]>;
    }>
  | Readonly<{
      usePageWords: true;
      lastAyahLineNumber: number | null;
      structuralLinesByNumber: Map<number, PageLineLayout[]>;
      pageWordEntries: ReadonlyArray<{
        lineNumber: number;
        structural: PageLineLayout[];
        words: string[];
        lineStartIndex: number;
        centered: boolean;
      }>;
    }>;

export type PreparedMushafPage = Readonly<{
  pageGlyphs: PageGlyph[];
  ayahIndexByKey: Map<string, number>;
  needsSurahNameFont: boolean;
  preparedLayout: PreparedPageLayout | null;
}>;

type MushafPageCacheEntry = Readonly<{
  ayahs: readonly AyahData[];
  lineLayout: readonly PageLineLayout[] | undefined;
  lineWords: PageWordsByLine | null;
  pageUsesPageWords: boolean | undefined;
  precomputedPageWordLineNumbers: readonly number[] | undefined;
  result: PreparedMushafPage;
}>;

const EMPTY_LINE_WORDS: PageWordsByLine = {};
const MAX_PREPARED_MUSHAF_PAGES = 32;
const preparedMushafPageCache = new Map<number, MushafPageCacheEntry>();

/**
 * Prepare glyphs, ayah indices, and line layout for a Mushaf page with a bounded 32-page LRU
 * cache keyed by `(pageNumber)` and validated by reference equality of all inputs so flipping
 * `N -> N+1 -> N` or scrolling across adjacent pages avoids recomputation with zero staleness.
 */
export function prepareMushafPageData(
  pageNumber: number,
  ayahs: AyahData[],
  lineLayout: PageLineLayout[] | undefined,
  lineWords: PageWordsByLine | null,
  pageUsesPageWords: boolean | undefined,
  precomputedPageWordLineNumbers: number[] | undefined,
): PreparedMushafPage {
  const cached = preparedMushafPageCache.get(pageNumber);
  if (
    cached &&
    cached.ayahs === ayahs &&
    cached.lineLayout === lineLayout &&
    cached.lineWords === lineWords &&
    cached.pageUsesPageWords === pageUsesPageWords &&
    cached.precomputedPageWordLineNumbers === precomputedPageWordLineNumbers
  ) {
    // Refresh LRU position.
    preparedMushafPageCache.delete(pageNumber);
    preparedMushafPageCache.set(pageNumber, cached);
    return cached.result;
  }

  const pageGlyphs = buildPageGlyphs(ayahs);
  const ayahIndexByKey = new Map<string, number>();
  for (let i = 0; i < pageGlyphs.length; i += 1) {
    const id = pageGlyphs[i].identity;
    const key = `${id.surah}:${id.ayah}`;
    if (!ayahIndexByKey.has(key)) ayahIndexByKey.set(key, ayahIndexByKey.size);
  }

  let needsSurahNameFont = false;
  let preparedLayout: PreparedPageLayout | null = null;
  if (lineLayout && lineLayout.length > 0) {
    let lastAyahLineNumber: number | null = null;
    const structuralLinesByNumber = new Map<number, PageLineLayout[]>();
    const ayahLineByNumber = new Map<number, PageLineLayout>();
    for (let i = 0; i < lineLayout.length; i += 1) {
      const line = lineLayout[i];
      if (line.line_type === "ayah") {
        lastAyahLineNumber = line.line_number;
        ayahLineByNumber.set(line.line_number, line);
      } else {
        if (line.line_type === "surah_name" || line.line_type === "basmallah") {
          needsSurahNameFont = true;
        }
        let list = structuralLinesByNumber.get(line.line_number);
        if (!list) {
          list = [];
          structuralLinesByNumber.set(line.line_number, list);
        }
        list.push(line);
      }
    }

    let usePageWords = false;
    let orderedPageWordLineNumbers: number[] = [];
    if (lineWords !== null) {
      if (pageUsesPageWords && precomputedPageWordLineNumbers) {
        usePageWords = true;
        orderedPageWordLineNumbers = precomputedPageWordLineNumbers;
      } else {
        const matched = matchPageWordsAndLineNumbers(ayahs, lineWords);
        if (matched !== null) {
          usePageWords = true;
          orderedPageWordLineNumbers = matched;
        } else {
          const pageWordGlyphs = flattenPageWords(lineWords);
          usePageWords = glyphsMatchCanonical(pageWordGlyphs, pageGlyphs);
          if (usePageWords) {
            orderedPageWordLineNumbers = pageWordLineNumbers(lineWords);
          }
        }
      }
    }

    if (!usePageWords) {
      preparedLayout = {
        usePageWords: false,
        lastAyahLineNumber,
        structuralLinesByNumber,
      };
    } else {
      const lineNumberSet = new Set<number>(orderedPageWordLineNumbers);
      for (let i = 0; i < lineLayout.length; i += 1) lineNumberSet.add(lineLayout[i].line_number);
      const orderedLineNumbers = Array.from(lineNumberSet).sort((a, b) => a - b);
      const pageWordEntries: Array<{
        lineNumber: number;
        structural: PageLineLayout[];
        words: string[];
        lineStartIndex: number;
        centered: boolean;
      }> = new Array(orderedLineNumbers.length);
      let wordIndex = 0;
      for (let i = 0; i < orderedLineNumbers.length; i += 1) {
        const lineNumber = orderedLineNumbers[i];
        const structural = structuralLinesByNumber.get(lineNumber) ?? [];
        const words = splitGlyphs(lineWords![String(lineNumber)]);
        const lineStartIndex = wordIndex;
        wordIndex += words.length;
        const centered = ayahLineByNumber.get(lineNumber)?.is_centered === 1;
        pageWordEntries[i] = { lineNumber, structural, words, lineStartIndex, centered };
      }
      preparedLayout = {
        usePageWords: true,
        lastAyahLineNumber,
        structuralLinesByNumber,
        pageWordEntries,
      };
    }
  }

  const result: PreparedMushafPage = {
    pageGlyphs,
    ayahIndexByKey,
    needsSurahNameFont,
    preparedLayout,
  };
  if (preparedMushafPageCache.size >= MAX_PREPARED_MUSHAF_PAGES) {
    const oldest = preparedMushafPageCache.keys().next().value;
    if (oldest !== undefined) preparedMushafPageCache.delete(oldest);
  }
  preparedMushafPageCache.set(pageNumber, {
    ayahs,
    lineLayout,
    lineWords,
    pageUsesPageWords,
    precomputedPageWordLineNumbers,
    result,
  });
  return result;
}

function selectionForPage(selection: Selection | null, ayahs: readonly AyahData[]): Selection | null {
  if (!selection || ayahs.length === 0) return null;
  const first = ayahs[0];
  const last = ayahs[ayahs.length - 1];
  if (
    selection.end.surah < first.surah ||
    (selection.end.surah === first.surah && selection.end.ayah < first.ayah)
  ) {
    return null;
  }
  if (
    selection.start.surah > last.surah ||
    (selection.start.surah === last.surah && selection.start.ayah > last.ayah)
  ) {
    return null;
  }
  return selection;
}

type PageSelectionBindings = {
  getHighlightColor: (surah: number, ayah: number) => string | undefined;
  getWordHighlightColor: (surah: number, ayah: number, wordPos: number) => string | undefined;
  selectAyah: (surah: number, ayah: number) => void;
  selection: Selection | null;
};

function MushafPageStoreBacked({ props, selectionStore }: { props: Props; selectionStore: SelectionStore }) {
  const selection = useSyncExternalStore(
    selectionStore.subscribeSelection,
    () => selectionForPage(selectionStore.getSelection(), props.ayahs),
    () => null,
  );
  // Subscribe only to highlight changes touching ayahs on this page.
  useSyncExternalStore(
    selectionStore.subscribeHighlights,
    () => selectionStore.getPageHighlightsSignature(props.ayahs),
    () => "",
  );
  return (
    <MushafPageContent
      {...props}
      getHighlightColor={selectionStore.getHighlightColor}
      getWordHighlightColor={selectionStore.getWordHighlightColor}
      selectAyah={selectionStore.selectAyah}
      selection={selection}
    />
  );
}

function MushafPageContextBacked({ props }: { props: Props }) {
  const { getHighlightColor, getWordHighlightColor, selectAyah, selection } = useSelection();
  return (
    <MushafPageContent
      {...props}
      getHighlightColor={getHighlightColor}
      getWordHighlightColor={getWordHighlightColor}
      selectAyah={selectAyah}
      selection={selection}
    />
  );
}

function MushafPageInner(props: Props) {
  const selectionStore = useContext(SelectionStoreContext);
  if (selectionStore) {
    return <MushafPageStoreBacked props={props} selectionStore={selectionStore} />;
  }
  return <MushafPageContextBacked props={props} />;
}

function MushafPageContent({
  pageNumber,
  ayahs,
  surahMap,
  fontSize,
  lineHeight,
  width,
  lineLayout,
  globalWordOffset,
  usePageWords: pageUsesPageWords,
  pageWordLineNumbers: precomputedPageWordLineNumbers,
  onOpenAyahDetail,
  onOpenSimilarVerses,
  highlightedAyahKey,
  highlightedWord,
  paddingTop = 8,
  paddingBottom = 32,
  sidePadding = 16,
  lineWidth,
  lineSlotHeight,
  allowLineWrap = false,
  showLoadingIndicator = true,
  hifzVisibility = null,
  markerLabels,
  getHighlightColor,
  getWordHighlightColor,
  selectAyah,
  selection,
}: Props & PageSelectionBindings) {
  const [fontVisible, setFontVisible] = useState(false);
  // A failed page font load showed a spinner forever; it now offers a retry.
  const [fontLoadFailed, setFontLoadFailed] = useState(false);
  const [fontLoadAttempt, setFontLoadAttempt] = useState(0);
  const [wordsLoaded, setWordsLoaded] = useState(!!pageWordsData);
  const isWeakSpot = useWeakSpotMarker();
  // The long-pressed ayah stays marked while its action bar is open, so the reader sees what it acts on.
  const isSelectedAyah = (surah: number, ayah: number) => {
    if (!selection) return false;
    const { start, end } = selection;
    const afterStart = surah > start.surah || (surah === start.surah && ayah >= start.ayah);
    const beforeEnd = surah < end.surah || (surah === end.surah && ayah <= end.ayah);
    return afterStart && beforeEnd;
  };
  const {
    quranRenderFontStyle: quranFontStyle,
    quranMarkerStyle,
    showAyahMarkers,
    effectiveTheme,
    markSimilarVerses,
    isLoaded: settingsLoaded,
    isDark,
    isRTL,
  } = useSettings();
  const arrivalWash = isDark ? "rgba(45, 212, 191, 0.15)" : "rgba(13, 148, 136, 0.15)";
  // MUT-02: the page's similar-verse marks sit on its ayah end markers, so hidden markers mark nothing.
  // Nothing is read until the saved setting is known, so a reader who turned the marks off reads none.
  const { db } = useDatabaseStatus();
  const similarMarks = useSimilarMarks(
    db,
    pageNumber,
    settingsLoaded === true &&
      markSimilarVerses === true &&
      showAyahMarkers &&
      onOpenSimilarVerses !== undefined &&
      ayahs.length > 0,
  );
  // A long press selects the ayah; its release must not also open the ayah's details.
  const skipNextMarkerPressRef = useRef<string | null>(null);

  // On web, trigger async load of page-words data
  useEffect(() => {
    if (pageWordsData) { setWordsLoaded(true); return; }
    loadPageWordsData()
      .then(() => setWordsLoaded(true))
      .catch(console.warn);
  }, []);

  useEffect(() => {
    setFontVisible(false);
    setFontLoadFailed(false);

    let cancelled = false;
    let revealFrame: number | null = null;
    const reveal = () => {
      revealFrame = requestAnimationFrame(() => {
        revealFrame = null;
        if (!cancelled) setFontVisible(true);
      });
    };

    const fontsReady = isQuranPageFontLoaded(quranFontStyle, pageNumber);

    if (fontsReady) {
      reveal();
      return () => {
        cancelled = true;
        if (revealFrame !== null) cancelAnimationFrame(revealFrame);
      };
    }

    loadQuranPageFont(quranFontStyle, pageNumber)
      .then(() => {
        if (!cancelled) reveal();
      })
      .catch((error) => {
        console.warn(error);
        if (!cancelled) setFontLoadFailed(true);
      });
    return () => {
      cancelled = true;
      if (revealFrame !== null) cancelAnimationFrame(revealFrame);
    };
  }, [pageNumber, quranFontStyle, fontLoadAttempt]);

  const currentLineWords = wordsLoaded ? ((pageWordsData ?? [])[pageNumber - 1] ?? EMPTY_LINE_WORDS) : null;
  const { pageGlyphs, ayahIndexByKey, needsSurahNameFont, preparedLayout } = useMemo(
    () =>
      prepareMushafPageData(
        pageNumber,
        ayahs,
        lineLayout,
        currentLineWords,
        pageUsesPageWords,
        precomputedPageWordLineNumbers,
      ),
    [ayahs, currentLineWords, lineLayout, pageNumber, pageUsesPageWords, precomputedPageWordLineNumbers],
  );

  const surahNameFontReady = useSurahNameFont(needsSurahNameFont);

  const isHifzWordHidden = useCallback(
    ({ surah, ayah, wordPos }: Pick<WordIdentity, "surah" | "ayah" | "wordPos">) => {
      if (!hifzVisibility?.enabled) return false;
      if (hifzVisibility.page !== pageNumber) return true;
      const key = `${surah}:${ayah}`;
      const ayahIndex = ayahIndexByKey.get(key);
      if (ayahIndex === undefined) return true;
      if (ayahIndex < hifzVisibility.revealedAyahCount) return false;
      if (
        key === hifzVisibility.activeAyahKey &&
        wordPos <= hifzVisibility.activeVisibleWordCount
      ) {
        return false;
      }
      return true;
    },
    [ayahIndexByKey, hifzVisibility, pageNumber]
  );

  // A single marker tap opens ayah details on every platform. The press claims the touch so the
  // reader's tap layer does not also toggle the controls.
  const handleMarkerPressIn = useCallback(() => {
    skipNextMarkerPressRef.current = null;
    claimReaderTap();
  }, []);

  const handleMarkerPress = useCallback((surah: number, ayah: number) => {
    if (!onOpenAyahDetail) return;
    const key = `${surah}:${ayah}`;
    if (skipNextMarkerPressRef.current === key) {
      skipNextMarkerPressRef.current = null;
      return;
    }
    onOpenAyahDetail(surah, ayah);
  }, [onOpenAyahDetail]);

  const handleMarkerLongPress = useCallback((surah: number, ayah: number) => {
    const key = `${surah}:${ayah}`;
    skipNextMarkerPressRef.current = key;
    claimReaderTap();
    selectAyah(surah, ayah);
  }, [selectAyah]);

  // The similar-verse mark covers its ayah end marker and takes its presses, so the marker's own
  // long-press guard is not set: no marker press follows to skip.
  const handleSimilarLongPress = useCallback((surah: number, ayah: number) => {
    claimReaderTap();
    selectAyah(surah, ayah);
  }, [selectAyah]);

  const maxContentWidth = Math.max(0, width - sidePadding * 2);
  const lineWidthScale = mushafLineWidthScale(quranFontStyle);
  const contentWidth = Math.max(0, Math.min(lineWidth ?? fontSize * lineWidthScale, maxContentWidth));
  const visualLineHeight = lineSlotHeight ?? lineHeight;
  const fontFamily = quranPageFontName(quranFontStyle, pageNumber);
  const fontPaletteStyle = quranPageFontPaletteStyle(quranFontStyle, pageNumber, effectiveTheme);
  const markerFontPaletteStyle = quranPageMarkerFontPaletteStyle(
    quranFontStyle,
    pageNumber,
    effectiveTheme,
    quranMarkerStyle,
  );

  // Show loading indicator while font is not loaded at all
  if (!isQuranPageFontLoaded(quranFontStyle, pageNumber)) {
    return (
      <View style={{ width, minHeight: 200 }} className="items-center justify-center gap-3">
        {fontLoadFailed ? (
          <PageFontRetry onRetry={() => setFontLoadAttempt((attempt) => attempt + 1)} />
        ) : (
          showLoadingIndicator && <ActivityIndicator size="small" color="#0d9488" />
        )}
      </View>
    );
  }

  let content;
  if (preparedLayout && lineLayout) {
    const { lastAyahLineNumber } = preparedLayout;

    const renderStructuralLine = (line: PageLineLayout) => {
      if (line.line_type === "surah_name") {
        const surah = line.surah_number ? surahMap.get(line.surah_number) : null;
        if (surah) {
          return (
            <SurahHeader
              key={`line-${line.line_number}-header`}
              surahNumber={surah.number}
              nameArabic={surah.name_arabic}
              nameEnglish={surah.name_english}
              ayahCount={surah.ayah_count}
              revelationType={surah.revelation_type}
              hideBismillah
              compact
            />
          );
        }
        return null;
      }

      if (line.line_type === "basmallah") {
        const bismHeight = visualLineHeight * 0.85 + 8;
        // The bundled layout records the surah number on the preceding header.
        const surah = line.surah_number ?? lineLayout.find(
          (row) => row.line_type === "surah_name" && row.line_number === line.line_number - 1,
        )?.surah_number;
        return (
          <View
            key={`line-${line.line_number}-bism`}
            className="items-center"
            style={{ height: bismHeight, justifyContent: "center" }}
          >
            <Bismillah
              surahNumber={surah}
              fontReady={surahNameFontReady}
              fontSize={fontSize * 0.85}
              lineHeight={lineHeight * 0.85}
            />
          </View>
        );
      }

      return null;
    };

    const renderQuranLine = (
      key: string,
      lineNumber: number,
      words: string[],
      lineStartIndex: number,
      centered: boolean,
    ) => {
      if (words.length === 0) return null;
      const shouldStretchLine = shouldJustifyMushafLine(pageNumber, lineNumber, centered, words.length);
      const lineHeightStyle = allowLineWrap ? visualLineHeight : lineHeight;
      const lineGap = pageNumber === 2 && (lineNumber === 4 || lineNumber === 5) ? fontSize * 0.12 : fontSize * 0.28;

      return (
        <View
          key={key}
          style={{
            direction: "ltr",
            flexDirection: "row-reverse",
            flexWrap: allowLineWrap ? "wrap" : "nowrap",
            justifyContent: shouldStretchLine && !allowLineWrap ? "space-between" : "center",
            width: contentWidth,
            minHeight: lineHeightStyle,
            height: allowLineWrap ? undefined : lineHeightStyle,
            gap: shouldStretchLine && !allowLineWrap ? undefined : lineGap,
            rowGap: allowLineWrap ? Math.max(2, fontSize * 0.12) : undefined,
            alignItems: "center",
            alignContent: "center",
            paddingHorizontal: 0,
            overflow: "visible",
          }}
        >
          {words.map((w, i) => {
            const token = pageGlyphs[lineStartIndex + i];
            const identity = token?.identity;
            if (identity && !identity.isMarker) {
              const isTargetWord =
                highlightedWord &&
                highlightedWord.surah === identity.surah &&
                highlightedWord.ayah === identity.ayah &&
                highlightedWord.wordPos === identity.wordPos;
              const isTargetAyah =
                !highlightedWord &&
                highlightedAyahKey === `${identity.surah}:${identity.ayah}`;
              const hlColor = isSelectedAyah(identity.surah, identity.ayah)
                ? "#0d9488"
                : getWordHighlightColor(identity.surah, identity.ayah, identity.wordPos) ??
                  getHighlightColor(identity.surah, identity.ayah);
              const ayahStart = token.ayahStart;
              // A QCF2 token may contain extra pause marks or several words. Expose the entire
              // ayah once, only when all of its visual word positions are revealed.
              return (
                <Fragment key={`w-${lineNumber}-${i}`}>
                  {ayahStart && !isHifzWordHidden({ ...identity, wordPos: ayahStart.lastWordPos }) && (
                    <AyahReadout text={ayahStart.text} />
                  )}
                  <WordToken
                    glyph={w}
                    fontFamily={fontFamily}
                    fontPalette={fontPaletteStyle?.fontPalette ?? null}
                    fontSize={fontSize}
                    lineHeight={lineHeight}
                    surah={identity.surah}
                    ayah={identity.ayah}
                    wordPos={identity.wordPos}
                    v2Page={pageNumber}
                    highlightColor={hlColor}
                    arrivalWash={isTargetWord || isTargetAyah ? arrivalWash : undefined}
                    hidden={isHifzWordHidden(identity)}
                    weakSpot={isWeakSpot(identity.surah, identity.ayah, identity.wordPos)}
                    compactLayout
                  />
                </Fragment>
              );
            }
            // Ayah end marker — opens ayah details modal
            if (identity && identity.isMarker) {
              if (!showAyahMarkers) return null;
              const isTargetAyah =
                !highlightedWord &&
                highlightedAyahKey === `${identity.surah}:${identity.ayah}`;
              const similarMarked = similarMarks.has(`${identity.surah}:${identity.ayah}`);
              return (
                <Pressable
                  key={`w-${lineNumber}-${i}`}
                  onPressIn={handleMarkerPressIn}
                  onPress={() => handleMarkerPress(identity.surah, identity.ayah)}
                  onLongPress={() => handleMarkerLongPress(identity.surah, identity.ayah)}
                  delayLongPress={300}
                  accessibilityRole="button"
                  accessibilityLabel={
                    markerLabels
                      ? interpolate(markerLabels.label, { ref: formatAyahRef(isRTL, identity.surah, identity.ayah) })
                      : formatAyahRef(isRTL, identity.surah, identity.ayah)
                  }
                  accessibilityActions={
                    markerLabels
                      ? [
                          { name: "activate", label: markerLabels.openDetails },
                          { name: "longpress", label: markerLabels.select },
                        ]
                      : undefined
                  }
                  onAccessibilityAction={(event) => {
                    if (event.nativeEvent.actionName === "longpress") selectAyah(identity.surah, identity.ayah);
                    else onOpenAyahDetail?.(identity.surah, identity.ayah);
                  }}
                  {...(Platform.OS === "web"
                    ? ({
                        // touchend still belongs to the marker. Its compatibility click would hit
                        // the action sheet now under the finger, including its dismiss backdrop.
                        onTouchEnd: (event: GestureResponderEvent) => {
                          if (isSelectedAyah(identity.surah, identity.ayah)) event.preventDefault();
                        },
                        // Shift+F10 or the context-menu key on a focused marker selects the ayah.
                        onContextMenu: (event: any) => {
                          event?.preventDefault?.();
                          handleMarkerLongPress(identity.surah, identity.ayah);
                        },
                        dataSet: {
                          hafizQuranToken: "marker",
                          hafizSurah: String(identity.surah),
                          hafizAyah: String(identity.ayah),
                          hafizWordPos: "0",
                          hafizAyahMarker: "true",
                          hafizQuranHidden: "false",
                        },
                      } as any)
                    : {})}
                  style={({ pressed }) => ({
                    transform: [{ scale: pressed ? 0.95 : 1 }],
                    // @ts-ignore
                    cursor: "pointer",
                    ...(Platform.OS === "web" ? ({ userSelect: "text" } as any) : null),
                    // The mark's target reaches past the marker; above the next word, its taps reach it.
                    ...(similarMarked ? { zIndex: 1 } : null),
                  })}
                >
                  <Text
                    aria-hidden
                    selectable={Platform.OS === "web"}
                    className="text-charcoal dark:text-neutral-100"
                    style={{
                      fontFamily,
                      ...markerFontPaletteStyle,
                      fontSize,
                      lineHeight,
                      paddingHorizontal: 0,
                      writingDirection: "rtl",
                      ...(Platform.OS === "web" ? ({ userSelect: "text" } as any) : null),
                      ...(isTargetAyah && {
                        backgroundColor: arrivalWash,
                        borderRadius: 6,
                      }),
                    }}
                  >
                    {w}
                  </Text>
                  {similarMarked ? (
                    <SimilarVersePageMarker
                      surah={identity.surah}
                      ayah={identity.ayah}
                      fontSize={fontSize}
                      lineHeight={lineHeight}
                      onPress={() => onOpenSimilarVerses?.(identity.surah, identity.ayah)}
                      onLongPress={() => handleSimilarLongPress(identity.surah, identity.ayah)}
                    />
                  ) : null}
                </Pressable>
              );
            }
            // No identity fallback
            if (hifzVisibility?.enabled) return null;
            return (
              <Text
                key={`w-${lineNumber}-${i}`}
                aria-hidden
                className="text-charcoal dark:text-neutral-100"
                style={{ fontFamily, ...fontPaletteStyle, fontSize, lineHeight, paddingHorizontal: 0 }}
              >
                {w}
              </Text>
            );
          })}
        </View>
      );
    };

    if (preparedLayout.usePageWords) {
      const rows = [];
      for (const entry of preparedLayout.pageWordEntries) {
        for (const line of entry.structural) {
          rows.push(renderStructuralLine(line));
        }
        if (entry.words.length === 0) continue;
        rows.push(
          renderQuranLine(
            `line-${entry.lineNumber}-quran`,
            entry.lineNumber,
            entry.words,
            entry.lineStartIndex,
            entry.centered,
          ),
        );
      }

      content = rows;
    } else {
      content = lineLayout.map((line) => {
        if (line.line_type !== "ayah") {
          return renderStructuralLine(line);
        }

        if (
          typeof line.first_word_id !== "number" ||
          typeof line.last_word_id !== "number" ||
          typeof globalWordOffset !== "number"
        ) {
          return null;
        }

        const lineStartIndex = Math.max(0, line.first_word_id - globalWordOffset - 1);
        let lineEndIndex = Math.max(lineStartIndex, line.last_word_id - globalWordOffset);
        if (line.line_number === lastAyahLineNumber && lineEndIndex < pageGlyphs.length) {
          lineEndIndex = pageGlyphs.length;
        }
        const words = pageGlyphs.slice(lineStartIndex, lineEndIndex).map((token) => token.glyph);
        return renderQuranLine(
          `line-${line.line_number}`,
          line.line_number,
          words,
          lineStartIndex,
          line.is_centered === 1,
        );
      });
    }
  } else {
    // Continuous fallback has no word-level reveal targets.
    const visibleAyahs = ayahs.filter(
      ({ surah, ayah, textQcf2 }) =>
        !isHifzWordHidden({ surah, ayah, wordPos: Math.max(1, splitGlyphs(textQcf2).length - 1) }),
    );
    content = (
      <>
        <AyahReadout text={visibleAyahs.map((a) => a.textUthmani).join(" ")} />
        <Text
          aria-hidden
          className="text-charcoal dark:text-neutral-100"
          style={{
            fontFamily,
            ...fontPaletteStyle,
            fontSize,
            lineHeight,
            textAlign: "justify",
            writingDirection: "rtl",
          }}
        >
          {visibleAyahs.map((a, i) => (
            <Text key={`${a.surah}-${a.ayah}`}>
              {a.textQcf2}
              {i < visibleAyahs.length - 1 ? " " : ""}
            </Text>
          ))}
        </Text>
      </>
    );
  }

  return (
    <View style={{
      alignItems: "center",
      paddingHorizontal: sidePadding,
      paddingTop,
      paddingBottom,
      opacity: fontVisible ? 1 : 0,
    }}>
      <View style={{ width: contentWidth }}>
        {content}
      </View>
    </View>
  );
}

export const MushafPage = memo(MushafPageInner);

/** Shown when a page font fails to load. Kept separate so pages do not subscribe to UI strings. */
function PageFontRetry({ onRetry }: { onRetry: () => void }) {
  const s = useStrings();
  return (
    <>
      <Text className="text-warm-500 dark:text-neutral-400" style={{ fontFamily: "Manrope_500Medium", fontSize: 14 }}>
        {s.mushafPageLoadFailed}
      </Text>
      <Pressable
        accessibilityRole="button"
        onPress={onRetry}
        className="rounded-full bg-primary-accent/10 dark:bg-primary-bright/10 px-4 py-2"
      >
        <Text className="text-primary-accent dark:text-primary-bright" style={{ fontFamily: "Manrope_600SemiBold", fontSize: 14 }}>
          {s.mushafPageRetry}
        </Text>
      </Pressable>
    </>
  );
}
