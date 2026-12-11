import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { AppState } from "react-native";
import type { AppDatabase } from "@/lib/database/types";
import { readUserSetting } from "@/lib/database/setting-reads";
import { writeUserSetting } from "@/lib/database/user-settings";
import { useWeakSpotMarker } from "@/lib/hifz/use-weak-spots";
import { useAsyncValue } from "@/lib/ui/use-async-load";
import type { HifzVisibility } from "@/components/mushaf/MushafPage";

export type HifzPageAyah = { key: string; wordCount: number };
const EMPTY_HIFZ_PAGE_AYAHS: HifzPageAyah[] = [];
/** Device-only (off the sync allowlist): the reader has dismissed the weak-spot explanation. */
const WEAK_SPOT_NOTE_KEY = "device_weak_spot_note_seen";

export function useMushafHifz(params: {
  db: AppDatabase;
  currentPage: number;
  currentPageRef: MutableRefObject<number>;
  goToPageRef: MutableRefObject<((page: number) => void) | null>;
  isPageMode: boolean;
  isFocused: boolean;
  hifzEnabled: boolean;
  setHifzEnabled: (enabled: boolean) => void;
  focusModeActive: boolean;
  hifzAutoDelayMs: number;
  hifzAutoAdvancePage: boolean;
  verseModeHifzAyahs: HifzPageAyah[];
  setChromeVisible: (visible: boolean) => void;
}) {
  const {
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
  } = params;

  const [hifzRevealedAyahCount, setHifzRevealedAyahCount] = useState(0);
  const [hifzActiveAyahKey, setHifzActiveAyahKey] = useState<string | null>(null);
  const [hifzActiveVisibleWordCount, setHifzActiveVisibleWordCount] = useState(0);
  const [hifzAutoRunning, setHifzAutoRunning] = useState(false);

  const hifzCurrentPageAyahsRef = useRef({ page: currentPage, ayahs: EMPTY_HIFZ_PAGE_AYAHS });
  const hifzEnabledRef = useRef(false);
  hifzEnabledRef.current = hifzEnabled;
  const hifzAutoAdvancePageRef = useRef(false);
  hifzAutoAdvancePageRef.current = hifzAutoAdvancePage;
  const hifzAutoPageChangeRef = useRef(false);
  const hifzAutoTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const hifzProgressRef = useRef({
    revealedAyahCount: 0,
    activeAyahKey: null as string | null,
    activeVisibleWordCount: 0,
  });

  const pageModeHifzData = useAsyncValue<{ page: number; ayahs: HifzPageAyah[] } | null>(
    isPageMode ? currentPage : null,
    async () => {
      const rows = await db.getAllAsync<{ surah: number; ayah: number; text_qcf2: string }>(
        "SELECT surah, ayah, text_qcf2 FROM quran_text WHERE v2_page = ? ORDER BY surah, ayah",
        [currentPage],
      );
      return {
        page: currentPage,
        ayahs: rows.map((row) => ({
          key: `${row.surah}:${row.ayah}`,
          wordCount: Math.max(0, row.text_qcf2.split(" ").filter(Boolean).length - 1),
        })),
      };
    },
    null,
    "[Mushaf] failed to load page hifz ayahs:",
    db,
  );
  const pageModeHifzAyahs = pageModeHifzData?.page === currentPage ? pageModeHifzData.ayahs : EMPTY_HIFZ_PAGE_AYAHS;
  const currentPageHifzAyahs = isPageMode ? pageModeHifzAyahs : verseModeHifzAyahs;
  hifzCurrentPageAyahsRef.current = { page: currentPage, ayahs: currentPageHifzAyahs };

  // ERR-06: the first time weak-spot markers appear on the open page, one dismissible note says what
  // they mean. The dismissal is read only once markers show, and stays on this device.
  const isWeakSpot = useWeakSpotMarker();
  const weakSpotsOnPage = useMemo(
    () =>
      currentPageHifzAyahs.some(({ key, wordCount }) => {
        const [surah, ayah] = key.split(":").map(Number);
        for (let word = 1; word <= Math.max(1, wordCount); word += 1) {
          if (isWeakSpot(surah, ayah, word)) return true;
        }
        return false;
      }),
    [currentPageHifzAyahs, isWeakSpot],
  );
  const [weakSpotNoteSeen, setWeakSpotNoteSeen] = useState<boolean | null>(null);
  useEffect(() => {
    if (!weakSpotsOnPage || weakSpotNoteSeen !== null) return;
    let active = true;
    readUserSetting(db, WEAK_SPOT_NOTE_KEY)
      .then((value) => {
        if (active) setWeakSpotNoteSeen(value === "1");
      })
      .catch(() => {
        if (active) setWeakSpotNoteSeen(true);
      });
    return () => {
      active = false;
    };
  }, [db, weakSpotNoteSeen, weakSpotsOnPage]);
  const dismissWeakSpotNote = useCallback(() => {
    setWeakSpotNoteSeen(true);
    writeUserSetting(db, WEAK_SPOT_NOTE_KEY, "1").catch((e) => console.warn("[Mushaf] failed to save the weak-spot note:", e));
  }, [db]);

  const applyHifzProgress = useCallback(
    (next: { revealedAyahCount: number; activeAyahKey: string | null; activeVisibleWordCount: number }) => {
      hifzProgressRef.current = next;
      setHifzRevealedAyahCount(next.revealedAyahCount);
      setHifzActiveAyahKey(next.activeAyahKey);
      setHifzActiveVisibleWordCount(next.activeVisibleWordCount);
    },
    [],
  );

  const setRevealedAyahCount = useCallback(
    (revealedAyahCount: number) => applyHifzProgress({ revealedAyahCount, activeAyahKey: null, activeVisibleWordCount: 0 }),
    [applyHifzProgress],
  );
  const resetHifzProgress = useCallback(() => setRevealedAyahCount(0), [setRevealedAyahCount]);

  const clearHifzTimer = useCallback(() => {
    if (hifzAutoTimerRef.current) {
      clearInterval(hifzAutoTimerRef.current);
      hifzAutoTimerRef.current = null;
    }
  }, []);

  const stopHifzAuto = useCallback(() => {
    clearHifzTimer();
    setHifzAutoRunning(false);
  }, [clearHifzTimer]);

  const resetHifzForNavigation = useCallback(() => {
    if (!hifzEnabledRef.current) return;
    stopHifzAuto();
  }, [stopHifzAuto]);

  const handleHifzPageComplete = useCallback(() => {
    const page = currentPageRef.current;
    if (hifzAutoAdvancePageRef.current && page < 604 && goToPageRef.current) {
      hifzAutoPageChangeRef.current = true;
      resetHifzProgress();
      goToPageRef.current(page + 1);
      return;
    }
    stopHifzAuto();
  }, [currentPageRef, goToPageRef, resetHifzProgress, stopHifzAuto]);

  // One reveal step: the next word, finishing the ayah at its last word. A manual step never
  // completes or advances the page.
  const stepHifzAuto = useCallback(
    (manual = false) => {
      if (!hifzEnabledRef.current) {
        stopHifzAuto();
        return;
      }
      const { page, ayahs: pageAyahs } = hifzCurrentPageAyahsRef.current;
      if (page !== currentPageRef.current || pageAyahs.length === 0) return;

      const progress = hifzProgressRef.current;
      let activeAyahKey = progress.activeAyahKey;
      let activeVisibleWordCount = progress.activeVisibleWordCount;
      let activeIndex = activeAyahKey ? pageAyahs.findIndex((ayah) => ayah.key === activeAyahKey) : -1;

      if (activeIndex < 0) {
        if (progress.revealedAyahCount >= pageAyahs.length) {
          if (!manual) handleHifzPageComplete();
          return;
        }
        activeIndex = progress.revealedAyahCount;
        activeAyahKey = pageAyahs[activeIndex]?.key ?? null;
        activeVisibleWordCount = 0;
      }

      const activeAyah = pageAyahs[activeIndex];
      if (!activeAyah || !activeAyahKey) {
        if (!manual) handleHifzPageComplete();
        return;
      }

      if (activeAyah.wordCount <= 0 || activeVisibleWordCount + 1 >= activeAyah.wordCount) {
        const revealedAyahCount = Math.max(progress.revealedAyahCount, activeIndex + 1);
        applyHifzProgress({
          revealedAyahCount,
          activeAyahKey: null,
          activeVisibleWordCount: 0,
        });
        if (revealedAyahCount >= pageAyahs.length && !manual) {
          if (!hifzAutoAdvancePageRef.current || currentPageRef.current >= 604) {
            handleHifzPageComplete();
          }
        }
        return;
      }

      applyHifzProgress({
        revealedAyahCount: progress.revealedAyahCount,
        activeAyahKey,
        activeVisibleWordCount: activeVisibleWordCount + 1,
      });
    },
    [applyHifzProgress, currentPageRef, handleHifzPageComplete, stopHifzAuto],
  );

  useEffect(() => {
    clearHifzTimer();
    if (!hifzAutoRunning || !isFocused) return;
    const start = () => {
      if (hifzAutoTimerRef.current !== null) return;
      hifzAutoTimerRef.current = setInterval(() => stepHifzAuto(), hifzAutoDelayMs);
    };
    if (AppState.currentState !== "background" && AppState.currentState !== "inactive") start();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") start();
      else clearHifzTimer();
    });
    return () => {
      sub.remove();
      clearHifzTimer();
    };
  }, [clearHifzTimer, hifzAutoDelayMs, hifzAutoRunning, isFocused, stepHifzAuto]);

  useEffect(() => {
    if (!hifzEnabled) return;
    if (hifzAutoPageChangeRef.current) {
      hifzAutoPageChangeRef.current = false;
      return;
    }
    stopHifzAuto();
  }, [currentPage, hifzEnabled, stopHifzAuto]);

  // Verse view has no reveal rail: auto reveal stops, the page's reveals wait for the return.
  useEffect(() => {
    if (isPageMode || !hifzEnabled) return;
    stopHifzAuto();
  }, [hifzEnabled, isPageMode, stopHifzAuto]);

  const showHifzControls = isPageMode && hifzEnabled && !focusModeActive;
  const hifzVisibility = useMemo<HifzVisibility | null>(
    () =>
      showHifzControls
        ? {
            enabled: true,
            page: currentPage,
            revealedAyahCount: hifzRevealedAyahCount,
            activeAyahKey: hifzActiveAyahKey,
            activeVisibleWordCount: hifzActiveVisibleWordCount,
          }
        : null,
    [currentPage, hifzActiveAyahKey, hifzActiveVisibleWordCount, hifzRevealedAyahCount, showHifzControls],
  );
  const canRevealNextHifzAyah =
    showHifzControls &&
    currentPageHifzAyahs.length > 0 &&
    (hifzRevealedAyahCount < currentPageHifzAyahs.length || hifzActiveAyahKey !== null);
  const canHidePreviousHifzAyah =
    showHifzControls && (hifzRevealedAyahCount > 0 || hifzActiveAyahKey !== null);
  const hifzPageComplete =
    showHifzControls &&
    !hifzAutoRunning &&
    currentPageHifzAyahs.length > 0 &&
    hifzActiveAyahKey === null &&
    hifzRevealedAyahCount >= currentPageHifzAyahs.length;

  const toggleHifzMode = useCallback(() => {
    if (hifzEnabled) {
      stopHifzAuto();
      resetHifzProgress();
      setHifzEnabled(false);
      return;
    }
    resetHifzProgress();
    setHifzEnabled(true);
    setChromeVisible(true);
  }, [hifzEnabled, resetHifzProgress, setChromeVisible, setHifzEnabled, stopHifzAuto]);

  const revealNextHifzAyah = useCallback(() => {
    stopHifzAuto();
    const activeIndex = hifzActiveAyahKey
      ? currentPageHifzAyahs.findIndex((ayah) => ayah.key === hifzActiveAyahKey)
      : -1;
    setRevealedAyahCount(Math.min(currentPageHifzAyahs.length, activeIndex >= 0 ? activeIndex + 1 : hifzRevealedAyahCount + 1));
  }, [currentPageHifzAyahs, hifzActiveAyahKey, hifzRevealedAyahCount, setRevealedAyahCount, stopHifzAuto]);

  const hidePreviousHifzAyah = useCallback(() => {
    stopHifzAuto();
    setRevealedAyahCount(hifzActiveAyahKey ? hifzRevealedAyahCount : Math.max(0, hifzRevealedAyahCount - 1));
  }, [hifzActiveAyahKey, hifzRevealedAyahCount, setRevealedAyahCount, stopHifzAuto]);

  const startHifzAuto = useCallback(() => {
    if (!hifzEnabled) setHifzEnabled(true);
    setHifzAutoRunning(true);
    stepHifzAuto();
  }, [hifzEnabled, setHifzEnabled, stepHifzAuto]);

  const revealNextHifzWord = useCallback(() => {
    stopHifzAuto();
    stepHifzAuto(true);
  }, [stepHifzAuto, stopHifzAuto]);

  const repeatHifzPage = useCallback(() => {
    stopHifzAuto();
    resetHifzProgress();
  }, [resetHifzProgress, stopHifzAuto]);

  const goToNextHifzPage = useCallback(() => {
    if (currentPageRef.current < 604) goToPageRef.current?.(currentPageRef.current + 1);
  }, [currentPageRef, goToPageRef]);

  return {
    hifzEnabled,
    setHifzEnabled,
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
  };
}
