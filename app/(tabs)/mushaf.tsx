import { useContext, useEffect, useState, useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import { useAuthStore } from "@/lib/auth/store";
import { subscribeSyncCompleted, syncChangedLocalData } from "@/lib/sync/events";
import { useIsFocused } from "@react-navigation/native";
import { router } from "expo-router";
import { AuthReopenSurfaces } from "@/components/auth/AuthReopenSurfaces";
import { View, Text, Platform, useWindowDimensions } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { ChromeAnimatedView, useMushafChromeAnimation } from "@/lib/ui/chrome-animation";
import { FlashList, FlashListRef } from "@shopify/flash-list";
import { WEB_FIXED_POSITION, webBackdropBlur } from "@/lib/ui/web-style";
import { hiddenChromeProps, useChrome } from "@/lib/ui/chrome";
import { useDatabase } from "@/lib/database/provider";
import { loadSurahs } from "@/lib/database/quran-metadata";
import { useWeakSpotsLoader } from "@/lib/hifz/use-weak-spots";
import { useSettings, withThemeOpacity } from "@/lib/settings/context";
import { useStrings } from "@/lib/i18n/useStrings";
import { WordInteractionProvider, useWordInteraction } from "@/lib/word/context";
import { WordActionsContext, WordSelectionStoreContext, type WordSelectionStore } from "@/lib/word/store";
import { SelectionProvider, useSelection } from "@/lib/selection/context";
import { SelectionStoreContext, type SelectionStore } from "@/lib/selection/store";
import { SurahHeader } from "@/components/mushaf/SurahHeader";
import { AyahBlock } from "@/components/mushaf/AyahBlock";
import { PageMushaf, prepareReaderPages } from "@/components/mushaf/PageMushaf";
import { GoToNavigator, type GoToTab, type GoToTarget } from "@/components/mushaf/GoToNavigator";
import { MushafIndicator } from "@/components/mushaf/MushafIndicator";
import { MushafSlider } from "@/components/mushaf/MushafSlider";
import { FocusModeControls } from "@/components/mushaf/FocusModeControls";
import { HifzControls } from "@/components/mushaf/HifzControls";
import { WordDetailSheet } from "@/components/mushaf/WordDetailSheet";
import { RecitationRangeSheet } from "@/components/mushaf/RecitationRangeSheet";
import { RecitationPlayerBar } from "@/components/mushaf/RecitationPlayerBar";
import {
  keepPageReveals,
  NO_VERSE_REVEALS,
  setVerseReveal,
  type VerseReveals,
} from "@/components/mushaf/verse-reveals";
import { ReadingSettingsSheet } from "@/components/mushaf/ReadingSettingsSheet";
import { ReaderToolbar } from "@/components/mushaf/ReaderToolbar";
import { ReaderHelpSheet } from "@/components/mushaf/ReaderHelpSheet";
import { QuranLoadError } from "@/components/mushaf/QuranLoadError";
import {
  MushafHiddenChromeBand,
  MushafLoadingSkeleton,
  MushafReturnPill,
  MushafRetryJumpPill,
  MushafWeakSpotBanner,
} from "@/components/mushaf/MushafOverlays";
import { useMushafFocusMode } from "@/components/mushaf/useMushafFocus";
import { useMushafChromeGestures } from "@/components/mushaf/useMushafChromeGestures";
import { useMushafHifz, type HifzPageAyah } from "@/components/mushaf/useMushafHifz";
import { useMushafKeyboardShortcuts } from "@/components/mushaf/useMushafKeyboard";
import { useMushafPosition, type MushafTarget } from "@/components/mushaf/useMushafPosition";
import {
  loadMushafIndex,
  findJuzForAyah,
  findHizbForAyah,
  topmostAyahForPage,
  pageForAyah,
  type MushafIndex,
} from "@/lib/mushaf/position";
import { useAyahAudio, type AyahAudioTarget } from "@/lib/audio/ayah-audio";
import { useFollowRecitation } from "@/lib/audio/use-follow-recitation";
import { FloatingWordTooltip } from "@/components/mushaf/WordTooltip";
import { SelectionActionBar } from "@/components/mushaf/SelectionActionBar";
import { WebSelectionMenu } from "@/components/mushaf/WebSelectionMenu";
import { BookmarksSheet } from "@/components/mushaf/BookmarksSheet";
import { Toast } from "@/components/ui/Toast";
import { isRecitationEnabled } from "@/lib/quran-foundation/config";
import { loadQuranPageFont } from "@/lib/fonts/loader";
import { scrollToVisibleIndex, type VerseScrollResult } from "@/lib/mushaf/scroll-to-visible-index";
import { toArabicNumber } from "@/lib/arabic";
import { SIDEBAR_BREAKPOINT, VIEWPORT_BREAKPOINTS } from "@/lib/ui/viewport";
import { SearchCommand } from "@/components/SearchCommand";

const PAGE_RAIL_MAX_WIDTH = 760;
const HEADER_CONTENT_STYLE = { position: "absolute", top: 0, left: 0, right: 0 } as const;
const READER_INTERACTION_SELECTOR =
  '[data-hafiz-quran-token], [data-hafiz-word-tooltip="true"], [data-hafiz-reader-interaction="true"]';

/** Registers an ayah navigation callback inside WordInteractionProvider */
function AyahNavigationRegistrar({ onNavigateToTarget }: { onNavigateToTarget: (target: MushafTarget) => void }) {
  const actions = useContext(WordActionsContext);
  if (actions) {
    return (
      <AyahNavigationRegistrarInner
        onNavigateToTarget={onNavigateToTarget}
        setNavigateToAyah={actions.setNavigateToAyah}
        closeDetail={actions.closeDetail}
      />
    );
  }
  return <AyahNavigationRegistrarContextBacked onNavigateToTarget={onNavigateToTarget} />;
}

function AyahNavigationRegistrarContextBacked({
  onNavigateToTarget,
}: {
  onNavigateToTarget: (target: MushafTarget) => void;
}) {
  const { setNavigateToAyah, closeDetail } = useWordInteraction();
  return (
    <AyahNavigationRegistrarInner
      onNavigateToTarget={onNavigateToTarget}
      setNavigateToAyah={setNavigateToAyah}
      closeDetail={closeDetail}
    />
  );
}

function AyahNavigationRegistrarInner({
  onNavigateToTarget,
  setNavigateToAyah,
  closeDetail,
}: {
  onNavigateToTarget: (target: MushafTarget) => void;
  setNavigateToAyah: (fn: (surah: number, ayah: number, wordPos?: number) => void) => void;
  closeDetail: () => void;
}) {
  useEffect(() => {
    setNavigateToAyah((surah: number, ayah: number, wordPos?: number) => {
      closeDetail();
      onNavigateToTarget({ surah, ayah, wordPos });
    });
  }, [setNavigateToAyah, closeDetail, onNavigateToTarget]);

  return null;
}

type SurahRow = {
  number: number;
  name_arabic: string;
  name_english: string;
  ayah_count: number;
  revelation_type: string;
};

type AyahRow = {
  surah: number;
  ayah: number;
  text_qcf2: string;
  text_uthmani: string;
  v2_page: number;
};

type MushafItem =
  | {
      type: "surah-header";
      surahNumber: number;
      nameArabic: string;
      nameEnglish: string;
      ayahCount: number;
      revelationType: string;
    }
  | {
      type: "ayah";
      surah: number;
      ayah: number;
      text: string;
      textUthmani: string;
      v2Page: number;
    };

export default function MushafScreen() {
  const owner = useAuthStore((state) => state.user?.id ?? null);
  const initialized = useAuthStore((state) => state.isInitialized);
  const [session, setSession] = useState({ owner, initialized, key: 0 });
  if (owner !== session.owner || initialized !== session.initialized) {
    // The startup session can arrive after this screen consumed a link.
    // Keep that active navigation, but reset all reader state on account changes.
    const firstIdentity = !session.initialized && session.owner === null;
    const reset = owner !== session.owner && !firstIdentity;
    setSession({ owner, initialized, key: reset ? session.key + 1 : session.key });
  }
  return <ReaderSession key={session.key} />;
}

function ReaderSession() {
  const isFocused = useIsFocused();
  const visited = useRef(isFocused);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (isFocused) visited.current = true;
    // A pull can replace the saved page while the tab is still warming on Home.
    return subscribeSyncCompleted((summary) => {
      if (
        !isFocused &&
        (summary.accountRestored || summary.localDataReplaced || (!visited.current && syncChangedLocalData(summary)))
      ) {
        setRevision((value) => value + 1);
      }
    });
  }, [isFocused]);
  return (
    <WordInteractionProvider key={revision}>
      <SelectionProvider>
        <MushafInteractionBridge />
      </SelectionProvider>
    </WordInteractionProvider>
  );
}

function MushafInteractionBridge() {
  const selectionStore = useContext(SelectionStoreContext);
  const wordStore = useContext(WordSelectionStoreContext);
  if (selectionStore && wordStore) {
    return <MushafStoreBacked selectionStore={selectionStore} wordStore={wordStore} />;
  }
  return <MushafContextBacked />;
}

function MushafStoreBacked({
  selectionStore,
  wordStore,
}: {
  selectionStore: SelectionStore;
  wordStore: WordSelectionStore;
}) {
  const hasSelection = useSyncExternalStore(
    selectionStore.subscribeSelection,
    () => selectionStore.getSelection() !== null,
    () => false,
  );
  const hasDetailWord = useSyncExternalStore(
    wordStore.subscribe,
    () => wordStore.hasDetailWord(),
    () => false,
  );
  return <MushafInner hasSelection={hasSelection} hasDetailWord={hasDetailWord} />;
}

function MushafContextBacked() {
  const { selection } = useSelection();
  const { detailWord } = useWordInteraction();
  return <MushafInner hasSelection={selection !== null} hasDetailWord={detailWord !== null} />;
}

function MushafInner({ hasSelection, hasDetailWord }: { hasSelection: boolean; hasDetailWord: boolean }) {
  const db = useDatabase();
  const isFocused = useIsFocused();
  // ERR-06: weak-spot markers for the pages and verses below.
  useWeakSpotsLoader(db);
  const {
    fontSize,
    lineHeight,
    viewMode,
    setViewMode,
    pageScroll,
    hifzAutoDelayMs,
    hifzAutoAdvancePage,
    focusScrollSpeed,
    setFocusScrollSpeed,
    audioFollow,
    isDark,
    isRTL,
    themeSurface,
    uiLanguage,
    quranRenderFontStyle: quranFontStyle,
    isLoaded: settingsLoaded,
  } = useSettings();
  const s = useStrings();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const isPhone = windowWidth < SIDEBAR_BREAKPOINT;
  const isTablet = windowWidth >= SIDEBAR_BREAKPOINT && windowWidth < VIEWPORT_BREAKPOINTS.desktop;
  const { visible: chromeVisible, setVisible: setChromeVisible, setImmersive } = useChrome();
  const lastScrollYRef = useRef(0);
  const touchMovedRef = useRef(false);
  const tapRevealGuardUntilRef = useRef(0);
  const suspendFollowRef = useRef<() => void>(() => {});
  const onBeforeEnterFocusRef = useRef<() => void>(() => {});
  const [initialTargetPending, setInitialTargetPending] = useState(false);
  const navigateToTargetRef = useRef<(target: MushafTarget, animated?: boolean) => void>(() => {});

  // Header slides/fades out AND collapses its height so the list fills the freed vertical space.
  const [measuredHeaderH, setMeasuredHeaderH] = useState<number | null>(null);
  const { headerAnimStyle, sliderAnimStyle } = useMushafChromeAnimation(chromeVisible, measuredHeaderH);
  const onHeaderLayout = useCallback((e: { nativeEvent: { layout: { height: number } } }) => {
    const h = Math.round(e.nativeEvent.layout.height);
    if (h > 0) setMeasuredHeaderH((current) => (current === h ? current : h));
  }, []);

  const [items, setItems] = useState<MushafItem[]>([]);
  const [loading, setLoading] = useState(true);
  // A failed Quran-data query shows Retry instead of an empty reader.
  const [quranLoadFailed, setQuranLoadFailed] = useState(false);
  const [quranLoadAttempt, setQuranLoadAttempt] = useState(0);
  const [showNavigator, setShowNavigator] = useState(false);
  const [showBookmarks, setShowBookmarks] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [showRecitation, setShowRecitation] = useState(false);
  const [showReadingSettings, setShowReadingSettings] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [navigatorTab, setNavigatorTab] = useState<GoToTab>("surah");
  const [currentPage, setCurrentPage] = useState(1);
  const [verseHideMode, setVerseHideMode] = useState(false);
  // Hide mode: revealed ayahs (key to page) live here so virtualization never re-hides them.
  const [verseReveals, setVerseReveals] = useState<VerseReveals>(NO_VERSE_REVEALS);
  const [hifzEnabled, setHifzEnabled] = useState(false);
  const [indexFailed, setIndexFailed] = useState(false);
  const [mushafIndex, setMushafIndex] = useState<MushafIndex | null>(null);
  const [verseTopAyah, setVerseTopAyah] = useState<{ surah: number; ayah: number } | null>(null);
  const isPageMode = viewMode === "page";
  const topAyah = useMemo(
    () => (isPageMode && mushafIndex ? (topmostAyahForPage(mushafIndex, currentPage) ?? verseTopAyah) : verseTopAyah),
    [currentPage, isPageMode, mushafIndex, verseTopAyah],
  );
  const currentPageRef = useRef(1);
  currentPageRef.current = currentPage;
  const topAyahRef = useRef<{ surah: number; ayah: number } | null>(null);
  topAyahRef.current = topAyah;
  const goToPageRef = useRef<((page: number) => void) | null>(null);
  const flashListRef = useRef<FlashListRef<MushafItem>>(null);
  const pendingVersePageRef = useRef<number | null>(null);
  // The view-switch anchor from page view: the ayah at the top of the viewport.
  const pendingVerseAnchorRef = useRef<{ surah: number; ayah: number } | null>(null);
  const pageTopAyahRef = useRef<(() => { surah: number; ayah: number } | null) | null>(null);
  const verseScrollRequestRef = useRef(0);
  const navigationSeqRef = useRef(0);

  const readerOverlayOpen =
    showNavigator || showBookmarks || showSearch || showRecitation || showReadingSettings || showHelp || hasDetailWord;
  const canUseFocusMode = isPageMode && pageScroll === "vertical" && !hifzEnabled;

  const {
    focusModeActive,
    focusModePlaying,
    focusControlsVisible,
    focusToastMessage,
    revealFocusControls,
    pauseFocusAutoScroll,
    enterFocusMode,
    exitFocusMode,
    handleFocusSpeedChange,
    handleFocusPlayPause,
    handleFocusAutoScrollEnd,
    dismissFocusToast,
  } = useMushafFocusMode({
    canUseFocusMode,
    anyOverlayOrSelectionOpen: readerOverlayOpen || hasSelection,
    focusEndReachedLabel: s.focusEndReached,
    setFocusScrollSpeed,
    setChromeVisible,
    setImmersive,
    onBeforeEnterFocusRef,
  });

  // Load shared juz/surah/page index once for the indicator
  useEffect(() => {
    let cancelled = false;
    loadMushafIndex(db)
      .then((index) => {
        if (!cancelled) setMushafIndex(index);
      })
      .catch((e) => {
        if (!cancelled) setIndexFailed(true);
        console.warn("[Mushaf] failed to load index:", e);
      });
    return () => {
      cancelled = true;
    };
  }, [db]);

  useEffect(() => {
    if (viewMode === "page") {
      setLoading(false);
      return;
    }
    if (items.length > 0) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    async function loadQuran() {
      try {
        setLoading(true);
        setQuranLoadFailed(false);
        const [surahs, ayahs] = await Promise.all([
          loadSurahs(db),
          db.getAllAsync<AyahRow>(
            "SELECT surah, ayah, text_qcf2, text_uthmani, v2_page FROM quran_text ORDER BY surah, ayah",
          ),
        ]);
        const surahMap = new Map<number, SurahRow>();
        for (const surah of surahs) {
          surahMap.set(surah.number, surah);
        }

        const flatItems: MushafItem[] = [];
        let currentSurah = 0;

        for (const row of ayahs) {
          if (row.surah !== currentSurah) {
            currentSurah = row.surah;
            const surah = surahMap.get(currentSurah);
            if (surah) {
              flatItems.push({
                type: "surah-header",
                surahNumber: surah.number,
                nameArabic: surah.name_arabic,
                nameEnglish: surah.name_english,
                ayahCount: surah.ayah_count,
                revelationType: surah.revelation_type,
              });
            }
          }

          flatItems.push({
            type: "ayah",
            surah: row.surah,
            ayah: row.ayah,
            text: row.text_qcf2,
            textUthmani: row.text_uthmani,
            v2Page: row.v2_page,
          });
        }

        if (!cancelled) {
          setItems(flatItems);
        }
      } catch (err) {
        console.error("[Mushaf] Failed to load Quran data:", err);
        if (!cancelled) setQuranLoadFailed(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    loadQuran();
    return () => {
      cancelled = true;
    };
  }, [db, items.length, viewMode, quranLoadAttempt]);

  const verseModeHifzAyahs = useMemo<HifzPageAyah[]>(
    () =>
      items
        .filter(
          (item): item is Extract<MushafItem, { type: "ayah" }> => item.type === "ayah" && item.v2Page === currentPage,
        )
        .map((item) => ({
          key: `${item.surah}:${item.ayah}`,
          wordCount: Math.max(0, item.text.split(" ").filter(Boolean).length - 1),
        })),
    [currentPage, items],
  );

  const {
    hifzAutoRunning,
    showHifzControls,
    hifzVisibility,
    canRevealNextHifzAyah,
    canHidePreviousHifzAyah,
    hifzPageComplete,
    weakSpotsOnPage,
    weakSpotNoteSeen,
    dismissWeakSpotNote,
    clearHifzTimer,
    resetHifzProgress,
    stopHifzAuto,
    resetHifzForNavigation,
    toggleHifzMode,
    revealNextHifzAyah,
    revealNextHifzWord,
    hidePreviousHifzAyah,
    startHifzAuto,
    repeatHifzPage,
    goToNextHifzPage,
  } = useMushafHifz({
    db,
    currentPage,
    currentPageRef,
    goToPageRef,
    isPageMode,
    isFocused,
    hifzEnabled,
    setHifzEnabled,
    focusModeActive,
    hifzAutoDelayMs,
    hifzAutoAdvancePage,
    verseModeHifzAyahs,
    setChromeVisible,
  });

  onBeforeEnterFocusRef.current = () => {
    resetHifzProgress();
    stopHifzAuto();
    setHifzEnabled(false);
  };

  const commitCurrentPage = useCallback(
    (page: number) => {
      const next = Math.max(1, Math.min(604, Number.isFinite(page) ? Math.round(page) : 1));
      // A new page and its empty reveal state render together.
      if (next !== currentPageRef.current) {
        resetHifzProgress();
        setVerseReveals((prev) => keepPageReveals(prev, next));
      }
      currentPageRef.current = next;
      setCurrentPage(next);
    },
    [resetHifzProgress],
  );

  const clearVerseScrollRetry = useCallback(() => {
    verseScrollRequestRef.current += 1;
  }, []);

  const scheduleVerseScrollToIndex = useCallback(
    (index: number, animated = false) => {
      // Programmatic scrolls (restore, search results, links) must not read as the reader scrolling.
      tapRevealGuardUntilRef.current = Date.now() + 1500;
      clearVerseScrollRetry();
      const request = verseScrollRequestRef.current;
      return scrollToVisibleIndex(
        () => flashListRef.current,
        index,
        animated,
        () => verseScrollRequestRef.current === request,
      );
    },
    [clearVerseScrollRetry],
  );

  useEffect(
    () => () => {
      navigationSeqRef.current += 1;
      clearHifzTimer();
      clearVerseScrollRetry();
    },
    [clearHifzTimer, clearVerseScrollRetry],
  );

  const findAyahIndex = useCallback(
    (surah: number, ayah: number) =>
      items.findIndex((it) => it.type === "ayah" && it.surah === surah && it.ayah === ayah),
    [items],
  );

  const {
    positionReady,
    markDeliberateMovement,
    arrival,
    startArrival,
    clearArrival,
    highlightedKey,
    highlightedWord,
    returnToken,
    requestTarget,
    restoreReturn,
  } = useMushafPosition({
    db,
    isFocused,
    viewMode,
    setViewMode,
    isPageMode,
    loading,
    settingsLoaded,
    hasVerseItems: items.length > 0,
    findAyahIndex,
    currentPage,
    currentPageRef,
    topAyah,
    topAyahRef,
    mushafIndex,
    indexFailed,
    readerOverlayOpen,
    tapRevealGuardUntilRef,
    goToPageRef,
    suspendFollowRef,
    commitCurrentPage,
    setVerseTopAyah,
    scheduleVerseScrollToIndex,
    navigateToTargetRef,
  });

  // On a direct open there may be no Home preload. Start the immutable reads
  // alongside restoration, without mounting the list at a provisional page.
  useEffect(() => {
    if (!isPageMode || positionReady) return;
    void prepareReaderPages(db).catch(() => {
      // PageMushaf retries on mount and owns the visible error state.
    });
  }, [db, isPageMode, positionReady]);

  // A running recitation highlights the ayah being recited, ahead of an arrival highlight.
  const { rangeState: recitation, session: audioSession } = useAyahAudio();
  const recitingKey =
    isFocused && recitation.active && recitation.currentAyah
      ? `${recitation.currentAyah.surah}:${recitation.currentAyah.ayah}`
      : null;
  const displayedHighlightKey = recitingKey ?? highlightedKey;

  const scrollToTarget = useCallback(
    async (
      target: MushafTarget,
      animated = true,
      isCurrent: () => boolean = () => true,
    ): Promise<VerseScrollResult | null> => {
      if (viewMode === "verse") {
        const idx = findAyahIndex(target.surah, target.ayah);
        if (idx >= 0) {
          const item = items[idx];
          if (item?.type === "ayah") {
            await loadQuranPageFont(quranFontStyle, item.v2Page);
            if (!isCurrent()) return null;
          }
          // A surah's first ayah opens on its header, so the reader sees which surah begins.
          const previous = items[idx - 1];
          const scrollIndex =
            target.ayah === 1 && previous?.type === "surah-header" && previous.surahNumber === target.surah
              ? idx - 1
              : idx;
          const result = await scheduleVerseScrollToIndex(scrollIndex, animated);
          if (!isCurrent()) return null;
          setVerseTopAyah({ surah: target.surah, ayah: target.ayah });
          if (item?.type === "ayah") {
            commitCurrentPage(item.v2Page);
          }
          return result;
        }
        return null;
      }

      const ayahIdx = findAyahIndex(target.surah, target.ayah);
      const ayahItem = ayahIdx >= 0 ? items[ayahIdx] : undefined;
      let page = ayahItem?.type === "ayah" ? ayahItem.v2Page : null;
      if (!page) {
        const row = await db.getFirstAsync<{ v2_page: number }>(
          "SELECT v2_page FROM quran_text WHERE surah = ? AND ayah = ?",
          [target.surah, target.ayah],
        );
        if (!isCurrent()) return null;
        page = row?.v2_page ?? null;
      }
      if (page && isCurrent()) {
        commitCurrentPage(page);
        goToPageRef.current?.(page);
      }
      return null;
    },
    [commitCurrentPage, db, findAyahIndex, items, quranFontStyle, scheduleVerseScrollToIndex, viewMode],
  );

  const [retryTarget, setRetryTarget] = useState<MushafTarget | null>(null);
  const navigateToTarget = useCallback(
    (target: MushafTarget, animated = true) => {
      const request = ++navigationSeqRef.current;
      const isCurrent = () => request === navigationSeqRef.current;
      tapRevealGuardUntilRef.current = Date.now() + 1500;
      pauseFocusAutoScroll();
      resetHifzForNavigation();
      suspendFollowRef.current();
      setRetryTarget(null);
      if (!positionReady && isPageMode) setInitialTargetPending(true);
      void scrollToTarget(target, animated, isCurrent)
        .then((result) => {
          // Measurement never confirmed the target: offer an explicit retry instead of guessing.
          if (isCurrent() && result === "failed") setRetryTarget(target);
        })
        .catch((e) => {
          console.warn("[Mushaf] target navigation failed:", e);
        })
        .finally(() => {
          if (isCurrent()) {
            setInitialTargetPending(false);
            startArrival(target);
          }
        });
    },
    [isPageMode, pauseFocusAutoScroll, positionReady, resetHifzForNavigation, scrollToTarget, startArrival],
  );
  navigateToTargetRef.current = navigateToTarget;

  const { handleScrollChrome, keepChromeVisibleDuringFontChange, readerTapProps, screenDismissHighlightProps } =
    useMushafChromeGestures({
      isFocused,
      chromeVisible,
      setChromeVisible,
      focusModeActive,
      focusModePlaying,
      focusControlsVisible,
      revealFocusControls,
      pauseFocusAutoScroll,
      windowHeight,
      tabMushafLabel: s.tabMushaf,
      readerInteractionSelector: READER_INTERACTION_SELECTOR,
      lastScrollYRef,
      touchMovedRef,
      tapRevealGuardUntilRef,
      suspendFollowRef,
      markDeliberateMovement,
      clearArrival,
    });

  const handleVerseRevealChange = useCallback((surah: number, ayah: number, revealed: boolean, page: number) => {
    setVerseReveals((prev) => setVerseReveal(prev, surah, ayah, page, revealed));
  }, []);
  // Turning hide mode on or off starts from no reveals.
  const toggleVerseHideMode = useCallback(() => {
    setVerseHideMode((prev) => !prev);
    setVerseReveals(NO_VERSE_REVEALS);
  }, []);

  const renderItem = useCallback(
    ({ item }: { item: MushafItem }) => {
      if (item.type === "surah-header") {
        return (
          <SurahHeader
            surahNumber={item.surahNumber}
            nameArabic={item.nameArabic}
            nameEnglish={item.nameEnglish}
            ayahCount={item.ayahCount}
            revelationType={item.revelationType}
          />
        );
      }
      return (
        <AyahBlock
          surah={item.surah}
          ayah={item.ayah}
          text={item.text}
          textUthmani={item.textUthmani}
          v2Page={item.v2Page}
          fontSize={fontSize}
          lineHeight={lineHeight}
          hideMode={verseHideMode}
          revealed={verseReveals.has(`${item.surah}:${item.ayah}`)}
          onRevealChange={handleVerseRevealChange}
          highlighted={displayedHighlightKey === `${item.surah}:${item.ayah}`}
          highlightedWordPos={
            highlightedWord?.surah === item.surah && highlightedWord?.ayah === item.ayah
              ? highlightedWord.wordPos
              : null
          }
        />
      );
    },
    [
      fontSize,
      lineHeight,
      verseHideMode,
      verseReveals,
      handleVerseRevealChange,
      displayedHighlightKey,
      highlightedWord,
    ],
  );

  const getItemType = useCallback((item: MushafItem) => item.type, []);
  const keyExtractor = useCallback(
    (item: MushafItem, _index: number) =>
      item.type === "surah-header" ? `header-${item.surahNumber}` : `ayah-${item.surah}-${item.ayah}`,
    [],
  );

  // Go to closes first; the target then waits for that close like any other explicit jump.
  const handleGoToTarget = useCallback(
    (target: GoToTarget) => {
      setShowNavigator(false);
      if (target.kind === "ayah") {
        requestTarget({ surah: target.surah, ayah: target.ayah });
        return;
      }
      const first = mushafIndex ? topmostAyahForPage(mushafIndex, target.page) : null;
      if (first) requestTarget(first);
      else if (goToPageRef.current) {
        resetHifzForNavigation();
        suspendFollowRef.current();
        goToPageRef.current(target.page);
      }
    },
    [mushafIndex, requestTarget, resetHifzForNavigation],
  );

  const handleBookmarkNavigate = useCallback(
    (surah: number, ayah: number, wordPos?: number) => requestTarget({ surah, ayah, wordPos }),
    [requestTarget],
  );

  const openModal = useCallback(
    (setter: (open: boolean) => void) => () => {
      pauseFocusAutoScroll();
      setter(true);
    },
    [pauseFocusAutoScroll],
  );
  const handleOpenBookmarks = useMemo(() => openModal(setShowBookmarks), [openModal]);
  const handleOpenSearch = useMemo(() => openModal(setShowSearch), [openModal]);
  const handleOpenRecitation = useMemo(() => openModal(setShowRecitation), [openModal]);
  const handleOpenHelp = useMemo(() => openModal(setShowHelp), [openModal]);
  const handleOpenReadingSettings = useMemo(() => openModal(setShowReadingSettings), [openModal]);

  const handleOpenNavigator = useCallback(
    (tab: GoToTab = "surah") => {
      pauseFocusAutoScroll();
      setNavigatorTab(tab);
      setShowNavigator(true);
    },
    [pauseFocusAutoScroll],
  );

  const handleGoHome = useCallback(() => {
    pauseFocusAutoScroll();
    router.navigate("/(tabs)/home");
  }, [pauseFocusAutoScroll]);

  // A view switch keeps the top visible ayah (including a tall one) and washes it so it is easy to
  // find in the other view. It counts as deliberate movement, so the new position is saved.
  const toggleViewMode = useCallback(() => {
    markDeliberateMovement();
    if (isPageMode) {
      pendingVersePageRef.current = currentPageRef.current;
      const anchor =
        pageTopAyahRef.current?.() ?? (mushafIndex ? topmostAyahForPage(mushafIndex, currentPageRef.current) : null);
      pendingVerseAnchorRef.current = anchor;
      if (anchor) setVerseTopAyah(anchor);
      setViewMode("verse");
      return;
    }
    if (topAyah) {
      const idx = findAyahIndex(topAyah.surah, topAyah.ayah);
      const ayahItem = idx >= 0 ? items[idx] : undefined;
      if (ayahItem?.type === "ayah") {
        commitCurrentPage(ayahItem.v2Page);
      }
      startArrival(topAyah);
    }
    setViewMode("page");
  }, [
    commitCurrentPage,
    findAyahIndex,
    isPageMode,
    items,
    markDeliberateMovement,
    mushafIndex,
    setViewMode,
    startArrival,
    topAyah,
  ]);

  const showBottomSlider = isPageMode && !focusModeActive && !hifzEnabled;
  const pageFontSizeLocked = isPageMode && pageScroll === "horizontal";
  const mobileBottomNavHeight = 54;
  const mobileBottomNavGap = 6;
  const mobileBottomNavOffset = isPhone ? Math.max(insets.bottom, 10) + mobileBottomNavHeight + mobileBottomNavGap : 0;
  const railBottomOffset = isPhone ? mobileBottomNavOffset : isTablet ? Math.max(insets.bottom, 16) : 0;
  const [railHeight, setRailHeight] = useState(60);
  // The player bar sits above the page rail while it shows; the return pill sits above both.
  const playerBarBottom =
    railBottomOffset + (showHifzControls || (showBottomSlider && chromeVisible) ? railHeight + 8 : 8);
  // Mirrors RecitationPlayerBar's own rule: every session except a reciter preview shows the bar.
  const playerBarVisible = !!audioSession && audioSession.kind !== "preview";
  const pageScrollBottomInset = focusModeActive ? Math.max(insets.bottom, 12) + 96 : isPageMode ? 8 : undefined;
  const floatingRailSurface = {
    backgroundColor: withThemeOpacity(themeSurface, 0.95),
    borderWidth: 1,
    borderColor: isDark ? "rgba(255,255,255,0.08)" : "rgba(255,255,255,0.72)",
    shadowColor: "#000",
    shadowOpacity: isDark ? 0.24 : 0.12,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 10,
  } as const;
  const floatingPosition = Platform.OS === "web" && (isPhone || isTablet) ? WEB_FIXED_POSITION : "absolute";
  const pageHeaderOverlayStyle =
    isPageMode && pageScroll === "horizontal"
      ? ({
          position: floatingPosition,
          top: Platform.OS === "web" ? 0 : insets.top,
          left: 0,
          right: 0,
          zIndex: 80,
        } as const)
      : null;

  // The reader follows a range recitation onto the page, or verse, being recited, until the reader
  // scrolls, pages or jumps away; Back to ayah brings it back.
  const followRecitedAyah = useCallback(
    ({ surah, ayah }: AyahAudioTarget) => {
      tapRevealGuardUntilRef.current = Date.now() + 1500;
      if (isPageMode) {
        if (!mushafIndex) return;
        const page = pageForAyah(mushafIndex, surah, ayah);
        if (page && page !== currentPageRef.current) goToPageRef.current?.(page);
        return;
      }
      const idx = findAyahIndex(surah, ayah);
      if (idx >= 0) flashListRef.current?.scrollToIndex({ index: idx, animated: true, viewPosition: 0.2 });
    },
    [findAyahIndex, isPageMode, mushafIndex],
  );
  const {
    suspended: followSuspended,
    suspend: suspendFollow,
    backToAyah,
  } = useFollowRecitation({
    followEnabled: audioFollow,
    rangeActive: recitation.active,
    recitingAyah: isFocused && recitation.active ? recitation.currentAyah : null,
    follow: followRecitedAyah,
  });
  suspendFollowRef.current = suspendFollow;

  const scrollVerseOffset = useCallback((offset: number) => {
    flashListRef.current?.scrollToOffset({ offset, animated: true });
  }, []);

  useMushafKeyboardShortcuts({
    isFocused,
    readerOverlayOpen,
    focusModeActive,
    isPageMode,
    windowHeight,
    currentPageRef,
    lastScrollYRef,
    goToPageRef,
    scrollVerseOffset,
    markDeliberateMovement,
    suspendFollowRef,
    onOpenSearch: handleOpenSearch,
    onOpenHelp: handleOpenHelp,
  });

  // Verse view: the current ayah is the first one at least half visible. An ayah taller than twice
  // the viewport can never reach that, so the ayah covering the top edge counts when none does.
  const primaryTopAyahRef = useRef<Extract<MushafItem, { type: "ayah" }> | null>(null);
  const edgeTopAyahRef = useRef<Extract<MushafItem, { type: "ayah" }> | null>(null);
  const viewabilityConfigCallbackPairs = useRef(
    (() => {
      const firstAyah = (viewableItems: Array<{ item: MushafItem }>) =>
        (viewableItems.map((v) => v.item).find((it) => it.type === "ayah") as
          | Extract<MushafItem, { type: "ayah" }>
          | undefined) ?? null;
      const apply = () => {
        const ayah = primaryTopAyahRef.current ?? edgeTopAyahRef.current;
        if (!ayah) return;
        setVerseTopAyah((current) =>
          current?.surah === ayah.surah && current.ayah === ayah.ayah
            ? current
            : { surah: ayah.surah, ayah: ayah.ayah },
        );
        commitCurrentPage(ayah.v2Page);
      };
      return [
        {
          viewabilityConfig: { itemVisiblePercentThreshold: 50 },
          onViewableItemsChanged: ({ viewableItems }: { viewableItems: Array<{ item: MushafItem }> }) => {
            primaryTopAyahRef.current = firstAyah(viewableItems);
            apply();
          },
        },
        {
          viewabilityConfig: { itemVisiblePercentThreshold: 0 },
          onViewableItemsChanged: ({ viewableItems }: { viewableItems: Array<{ item: MushafItem }> }) => {
            edgeTopAyahRef.current = firstAyah(viewableItems);
            apply();
          },
        },
      ];
    })(),
  ).current;

  // An inactive web route measures its rows at zero height. FlashList then tries to fill its
  // viewport with thousands of ayahs before the next screen can paint.
  const showVerseList = Platform.OS !== "web" || isFocused;
  const initialVerseIndex = useMemo(() => {
    if (viewMode !== "verse" || !showVerseList || items.length === 0) return undefined;
    const page = pendingVersePageRef.current ?? currentPage;
    const anchor = Platform.OS === "web" && pendingVersePageRef.current === null ? topAyahRef.current : null;
    if (anchor) {
      const exact = items.findIndex(
        (item) =>
          item.type === "ayah" && item.v2Page === page && item.surah === anchor.surah && item.ayah === anchor.ayah,
      );
      if (exact >= 0) return exact;
    }
    const index = items.findIndex((item) => item.type === "ayah" && item.v2Page === page);
    return index >= 0 ? index : undefined;
  }, [currentPage, items, showVerseList, viewMode]);

  useEffect(() => {
    if (viewMode !== "verse" || pendingVersePageRef.current == null || items.length === 0) return;
    const page = pendingVersePageRef.current;
    const anchor = pendingVerseAnchorRef.current;
    const anchorIndex = anchor ? findAyahIndex(anchor.surah, anchor.ayah) : -1;
    const index =
      anchorIndex >= 0 ? anchorIndex : items.findIndex((item) => item.type === "ayah" && item.v2Page === page);
    if (index < 0) return;
    pendingVersePageRef.current = null;
    pendingVerseAnchorRef.current = null;
    void scheduleVerseScrollToIndex(index, false);
    if (anchor && anchorIndex >= 0) {
      setVerseTopAyah(anchor);
      startArrival(anchor);
    }
  }, [findAyahIndex, items, scheduleVerseScrollToIndex, startArrival, viewMode]);

  // Resolve indicator labels from current top ayah
  const indicator = useMemo(() => {
    if (!mushafIndex || !topAyah) {
      return {
        name: null as string | null,
        juz: null as number | null,
        hizb: null as number | null,
      };
    }
    const sm = mushafIndex.surahByNumber.get(topAyah.surah);
    const juz = findJuzForAyah(mushafIndex, topAyah.surah, topAyah.ayah);
    const hizb = findHizbForAyah(mushafIndex, topAyah.surah, topAyah.ayah);
    const name = uiLanguage === "ar" ? sm?.name_arabic : sm?.name_english;
    return { name: name ?? null, juz, hizb };
  }, [mushafIndex, topAyah, uiLanguage]);

  const handlePageHorizontalGesture = useCallback(() => {
    touchMovedRef.current = true;
    markDeliberateMovement();
    suspendFollowRef.current();
  }, [markDeliberateMovement]);
  const handlePageUserNavigate = useCallback(() => {
    markDeliberateMovement();
    suspendFollowRef.current();
  }, [markDeliberateMovement]);
  const verseExtraData = useMemo(
    () => ({
      fontSize,
      verseHideMode,
      verseReveals,
      highlightedKey: displayedHighlightKey,
      highlightedWord,
    }),
    [displayedHighlightKey, fontSize, highlightedWord, verseHideMode, verseReveals],
  );

  if (isPageMode ? !positionReady || initialTargetPending : loading) {
    return <MushafLoadingSkeleton />;
  }

  return (
    <>
      <AyahNavigationRegistrar onNavigateToTarget={requestTarget} />
      <SafeAreaView className="flex-1 bg-surface dark:bg-surface-dark" edges={["top"]} {...screenDismissHighlightProps}>
        {/* Reader toolbar: six 44px targets below 768px (or whenever the full toolbar does not fit). */}
        <ChromeAnimatedView
          pointerEvents={chromeVisible ? "auto" : "none"}
          {...(!chromeVisible && hiddenChromeProps)}
          style={[pageHeaderOverlayStyle, headerAnimStyle]}
        >
          <View
            onLayout={onHeaderLayout}
            style={[
              HEADER_CONTENT_STYLE,
              {
                paddingTop: 4,
                paddingBottom: 2,
                backgroundColor: withThemeOpacity(themeSurface, isPageMode && pageScroll === "horizontal" ? 0.92 : 1),
                ...(isPageMode && pageScroll === "horizontal" ? webBackdropBlur(12) : null),
              },
            ]}
          >
            <ReaderToolbar
              viewportWidth={windowWidth}
              isPageMode={isPageMode}
              onToggleMode={toggleViewMode}
              onSearch={handleOpenSearch}
              hideActive={isPageMode ? hifzEnabled : verseHideMode}
              onToggleHide={isPageMode ? toggleHifzMode : toggleVerseHideMode}
              recitationAvailable={isRecitationEnabled()}
              recitationActive={showRecitation}
              onRecitation={handleOpenRecitation}
              settingsActive={showReadingSettings}
              onReadingSettings={handleOpenReadingSettings}
              onBookmarks={handleOpenBookmarks}
              onGoTo={() => handleOpenNavigator("surah")}
              onHome={handleGoHome}
              focusAvailable={canUseFocusMode}
              onFocus={enterFocusMode}
              onHelp={handleOpenHelp}
            />
          </View>
        </ChromeAnimatedView>

        {!isPhone && !isPageMode && (
          <ChromeAnimatedView
            pointerEvents={chromeVisible ? "box-none" : "none"}
            {...(!chromeVisible && hiddenChromeProps)}
            style={headerAnimStyle}
          >
            <MushafIndicator
              surahName={indicator.name}
              juz={indicator.juz}
              onOpenSurah={() => handleOpenNavigator("surah")}
              onOpenJuz={() => handleOpenNavigator("juz")}
            />
          </ChromeAnimatedView>
        )}

        {/* Content */}
        {isPageMode ? (
          <View className="flex-1" {...readerTapProps} style={{ paddingTop: 0, paddingBottom: isPhone ? 8 : 0 }}>
            <View className="flex-1" style={{ overflow: "hidden" }}>
              <PageMushaf
                currentPage={currentPage}
                onPageChange={commitCurrentPage}
                goToPageRef={goToPageRef}
                onScroll={handleScrollChrome}
                onHorizontalGesture={handlePageHorizontalGesture}
                pagePaddingTop={isPhone ? 14 : 8}
                pagePaddingBottom={isPhone ? 12 : isTablet ? 0 : 32}
                scrollBottomInset={pageScrollBottomInset}
                pageSidePadding={isPhone ? 6 : 16}
                horizontalTopInset={0}
                horizontalBottomInset={0}
                highlightedAyahKey={displayedHighlightKey}
                highlightedWord={highlightedWord}
                autoScrollActive={focusModeActive}
                autoScrollPlaying={focusModePlaying}
                autoScrollSpeed={focusScrollSpeed}
                onAutoScrollUserPause={pauseFocusAutoScroll}
                onAutoScrollEnd={handleFocusAutoScrollEnd}
                hifzVisibility={hifzVisibility}
                arrivalId={arrival?.id ?? 0}
                topAyahRef={pageTopAyahRef}
                keyboardPagingEnabled={isFocused && !readerOverlayOpen}
                onUserNavigate={handlePageUserNavigate}
              />
            </View>
            {focusModeActive ? (
              <FocusModeControls
                playing={focusModePlaying}
                speed={focusScrollSpeed}
                onPlayPause={handleFocusPlayPause}
                onSpeedChange={handleFocusSpeedChange}
                onExit={exitFocusMode}
                visible={focusModeActive}
                collapsed={!focusControlsVisible}
              />
            ) : null}
            {!chromeVisible && !focusModeActive && pageScroll === "horizontal" && (
              <View
                pointerEvents="none"
                style={{
                  position: "absolute",
                  bottom: 12,
                  left: currentPage % 2 === 0 ? 12 : undefined,
                  right: currentPage % 2 === 0 ? undefined : 12,
                }}
              >
                <Text
                  className="text-warm-500 dark:text-neutral-400"
                  style={{ fontFamily: "Manrope_500Medium", fontSize: 12 }}
                >
                  {isRTL ? toArabicNumber(currentPage) : String(currentPage)}
                </Text>
              </View>
            )}
          </View>
        ) : (
          <View className="flex-1" {...readerTapProps}>
            {quranLoadFailed && items.length === 0 ? (
              <QuranLoadError onRetry={() => setQuranLoadAttempt((attempt) => attempt + 1)} />
            ) : (
              showVerseList && (
                <FlashList
                  ref={flashListRef}
                  data={items}
                  renderItem={renderItem}
                  getItemType={getItemType}
                  keyExtractor={keyExtractor}
                  extraData={verseExtraData}
                  contentContainerStyle={{ paddingBottom: isPhone ? 24 : 56 }}
                  onScroll={handleScrollChrome}
                  scrollEventThrottle={16}
                  viewabilityConfigCallbackPairs={viewabilityConfigCallbackPairs}
                  initialScrollIndex={initialVerseIndex}
                />
              )
            )}
          </View>
        )}

        {!chromeVisible && !focusModeActive && (
          <MushafHiddenChromeBand topInset={insets.top} isPageMode={isPageMode} indicator={indicator} />
        )}

        {showNavigator ? (
          <GoToNavigator
            visible={showNavigator}
            onClose={() => setShowNavigator(false)}
            onSelectTarget={handleGoToTarget}
            initialTab={navigatorTab}
          />
        ) : null}

        {showBookmarks ? (
          <BookmarksSheet
            visible={showBookmarks}
            onClose={() => setShowBookmarks(false)}
            onNavigate={handleBookmarkNavigate}
          />
        ) : null}

        {showRecitation ? (
          <RecitationRangeSheet
            visible={showRecitation}
            onClose={() => setShowRecitation(false)}
            currentAyah={topAyah}
          />
        ) : null}

        {showReadingSettings ? (
          <ReadingSettingsSheet
            visible={showReadingSettings}
            fontSizeLocked={pageFontSizeLocked}
            onClose={() => setShowReadingSettings(false)}
            onFontSizeChangeStart={keepChromeVisibleDuringFontChange}
          />
        ) : null}

        {showHelp ? <ReaderHelpSheet visible={showHelp} onClose={() => setShowHelp(false)} /> : null}

        <FloatingWordTooltip />

        {showSearch ? (
          <SearchCommand
            visible={showSearch}
            onClose={() => setShowSearch(false)}
            onNavigateToAyah={handleBookmarkNavigate}
          />
        ) : null}

        <WordDetailSheet />
        <SelectionActionBar />
        {isFocused && <WebSelectionMenu />}

        {/* Bottom page rail / Hifz controls — fades with chrome */}
        {(showBottomSlider || showHifzControls) && (
          <ChromeAnimatedView
            pointerEvents={chromeVisible || showHifzControls ? "box-none" : "none"}
            {...(!chromeVisible && !showHifzControls && hiddenChromeProps)}
            style={[
              {
                position: floatingPosition,
                left: 0,
                right: 0,
                bottom: railBottomOffset,
                zIndex: 70,
                alignItems: "center",
                paddingHorizontal: isPhone ? 12 : 16,
              },
              showHifzControls ? null : sliderAnimStyle,
            ]}
          >
            <View
              onLayout={(event) => setRailHeight(Math.round(event.nativeEvent.layout.height))}
              style={[
                {
                  width: "100%",
                  maxWidth: isPhone ? undefined : PAGE_RAIL_MAX_WIDTH,
                  borderRadius: 22,
                  overflow: "hidden",
                  ...webBackdropBlur(14),
                },
                floatingRailSurface,
              ]}
            >
              {showHifzControls ? (
                <HifzControls
                  canRevealNext={canRevealNextHifzAyah}
                  canHidePrevious={canHidePreviousHifzAyah}
                  autoRunning={hifzAutoRunning}
                  pageComplete={hifzPageComplete}
                  onRevealNext={revealNextHifzAyah}
                  onRevealNextWord={revealNextHifzWord}
                  onHidePrevious={hidePreviousHifzAyah}
                  onStartAuto={startHifzAuto}
                  onStopAuto={stopHifzAuto}
                  onRepeatPage={repeatHifzPage}
                  onNextPage={currentPage < 604 ? goToNextHifzPage : undefined}
                />
              ) : (
                <MushafSlider
                  currentPage={currentPage}
                  interactive={chromeVisible}
                  onUserActivity={() => setChromeVisible(true)}
                  onCommit={(p) => {
                    markDeliberateMovement();
                    suspendFollowRef.current();
                    if (isPageMode) goToPageRef.current?.(p);
                    else {
                      const ayah = mushafIndex ? topmostAyahForPage(mushafIndex, p) : null;
                      if (ayah) {
                        const idx = findAyahIndex(ayah.surah, ayah.ayah);
                        if (idx >= 0) flashListRef.current?.scrollToIndex({ index: idx, animated: true });
                      }
                    }
                  }}
                  onExpand={() => handleOpenNavigator("surah")}
                  index={mushafIndex}
                />
              )}
            </View>
          </ChromeAnimatedView>
        )}

        <RecitationPlayerBar
          bottom={playerBarBottom}
          fixed={isPhone || isTablet}
          horizontalPadding={isPhone ? 12 : 16}
          surface={floatingRailSurface}
          onOpenSheet={handleOpenRecitation}
          showBackToAyah={followSuspended}
          onBackToAyah={backToAyah}
        />

        {weakSpotsOnPage && weakSpotNoteSeen === false && chromeVisible && !focusModeActive && !recitation.active && (
          <MushafWeakSpotBanner
            floatingPosition={floatingPosition}
            bottom={railBottomOffset + (showBottomSlider || showHifzControls ? 68 : 8)}
            isPhone={isPhone}
            floatingRailSurface={floatingRailSurface}
            onDismiss={dismissWeakSpotNote}
          />
        )}

        <AuthReopenSurfaces surface="mushaf" />
        {returnToken && !focusModeActive && (
          <MushafReturnPill
            floatingPosition={floatingPosition}
            bottom={playerBarBottom + (playerBarVisible ? 60 + (followSuspended ? 52 : 0) : 0)}
            floatingRailSurface={floatingRailSurface}
            onPress={restoreReturn}
          />
        )}

        {retryTarget && !isPageMode && (
          <MushafRetryJumpPill
            floatingPosition={floatingPosition}
            top={(measuredHeaderH ?? 56) + 8}
            floatingRailSurface={floatingRailSurface}
            target={retryTarget}
            onPress={() => navigateToTarget(retryTarget, false)}
          />
        )}

        <Toast message={focusToastMessage} onDismiss={dismissFocusToast} duration={3000} />
      </SafeAreaView>
    </>
  );
}
