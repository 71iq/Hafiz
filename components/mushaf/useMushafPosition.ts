import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { AppState, Platform } from "react-native";
import { useFocusEffect } from "expo-router";
import type { AppDatabase } from "@/lib/database/types";
import { putUserSetting } from "@/lib/database/user-settings";
import { subscribeSyncCompleted, syncChangedLocalData } from "@/lib/sync/events";
import { useAuthStore } from "@/lib/auth/store";
import { consumePendingDeepLink, peekPendingDeepLink, subscribePendingDeepLink } from "@/lib/deep-link";
import { positionForMode, type MushafIndex } from "@/lib/mushaf/position";
import type { VerseScrollResult } from "@/lib/mushaf/scroll-to-visible-index";
import {
  ARRIVAL_MS,
  INITIAL_POSITION_SESSION,
  RETURN_PILL_MS,
  captureReturnToken,
  expireReturnToken,
  mayApplySavedPosition,
  mayPersistPosition,
  parseSavedPosition,
  reducePositionSession,
  serializePosition,
  takeReturnToken,
  type ReaderPosition,
  type ReaderPositionEvent,
  type ReturnToken,
} from "@/lib/navigation/reader-session";

export type MushafTarget = { surah: number; ayah: number; wordPos?: number };

export function useMushafPosition(params: {
  db: AppDatabase;
  isFocused: boolean;
  viewMode: "page" | "verse";
  setViewMode: (mode: "page" | "verse") => void;
  isPageMode: boolean;
  loading: boolean;
  settingsLoaded: boolean;
  hasVerseItems: boolean;
  findAyahIndex: (surah: number, ayah: number) => number;
  currentPage: number;
  currentPageRef: MutableRefObject<number>;
  topAyah: { surah: number; ayah: number } | null;
  topAyahRef: MutableRefObject<{ surah: number; ayah: number } | null>;
  mushafIndex: MushafIndex | null;
  indexFailed: boolean;
  readerOverlayOpen: boolean;
  tapRevealGuardUntilRef: MutableRefObject<number>;
  goToPageRef: MutableRefObject<((page: number) => void) | null>;
  suspendFollowRef: MutableRefObject<() => void>;
  commitCurrentPage: (page: number) => void;
  setVerseTopAyah: (ayah: { surah: number; ayah: number }) => void;
  scheduleVerseScrollToIndex: (index: number, animated?: boolean) => Promise<VerseScrollResult>;
  navigateToTargetRef: MutableRefObject<(target: MushafTarget, animated?: boolean) => void>;
}) {
  const {
    db,
    isFocused,
    viewMode,
    setViewMode,
    isPageMode,
    loading,
    settingsLoaded,
    hasVerseItems,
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
  } = params;

  // C06 saved-position bookkeeping: an explicit target outranks hydration, and an arrival is not saved
  // until the reader deliberately scrolls, pages or switches view.
  const positionSessionRef = useRef(INITIAL_POSITION_SESSION);
  const dispatchPosition = useCallback((event: ReaderPositionEvent) => {
    positionSessionRef.current = reducePositionSession(positionSessionRef.current, event);
  }, []);
  const markDeliberateMovement = useCallback(() => dispatchPosition("deliberate-move"), [dispatchPosition]);

  // C07 arrival: one wash per arrival with its own generation, cleared after three seconds or by the
  // next deliberate tap. An older timer can never clear a newer arrival.
  const [arrival, setArrival] = useState<{ id: number; surah: number; ayah: number; wordPos: number | null } | null>(null);
  const arrivalSeqRef = useRef(0);
  const arrivalTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startArrival = useCallback((target: MushafTarget) => {
    const id = ++arrivalSeqRef.current;
    if (arrivalTimerRef.current) clearTimeout(arrivalTimerRef.current);
    setArrival({
      id,
      surah: target.surah,
      ayah: target.ayah,
      wordPos: typeof target.wordPos === "number" ? target.wordPos : null,
    });
    arrivalTimerRef.current = setTimeout(() => {
      arrivalTimerRef.current = null;
      setArrival((current) => (current?.id === id ? null : current));
    }, ARRIVAL_MS);
  }, []);
  const clearArrival = useCallback(() => {
    if (arrivalTimerRef.current) {
      clearTimeout(arrivalTimerRef.current);
      arrivalTimerRef.current = null;
    }
    setArrival((current) => (current ? null : current));
  }, []);
  useEffect(
    () => () => {
      if (arrivalTimerRef.current) clearTimeout(arrivalTimerRef.current);
    },
    [],
  );
  const highlightedKey = arrival ? `${arrival.surah}:${arrival.ayah}` : null;
  const highlightedWord = useMemo(
    () => (arrival && arrival.wordPos !== null ? { surah: arrival.surah, ayah: arrival.ayah, wordPos: arrival.wordPos } : null),
    [arrival],
  );

  // ---- C06 target contract and the shared "Back to where I was" pill ----
  const ownerId = useAuthStore((state) => state.user?.id ?? null);
  const ownerRef = useRef(ownerId);
  ownerRef.current = ownerId;
  // The saved position, read once so a jump can offer it back and hydration can apply it.
  const savedPositionRef = useRef<ReaderPosition | null>(null);
  const lastStored = useRef<{ value: string | null }>({ value: null });
  const readFailedRef = useRef(false);
  const [savedPositionLoaded, setSavedPositionLoaded] = useState(false);
  useEffect(() => {
    let active = true;
    db.getFirstAsync<{ value: string }>("SELECT value FROM user_settings WHERE key = 'last_mushaf_position'")
      .then((row) => {
        if (!active) return;
        lastStored.current = { value: row?.value ?? null };
        savedPositionRef.current = parseSavedPosition(row?.value);
      })
      .catch((e) => {
        if (active) readFailedRef.current = true;
        console.warn("[Mushaf] reading the saved position failed:", e);
      })
      .finally(() => {
        if (active) setSavedPositionLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [db]);

  const [returnToken, setReturnToken] = useState<ReturnToken | null>(null);
  const returnSeqRef = useRef(0);
  const returnTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dismissReturn = useCallback(() => {
    if (returnTimerRef.current) {
      clearTimeout(returnTimerRef.current);
      returnTimerRef.current = null;
    }
    setReturnToken((current) => (current ? null : current));
  }, []);
  useEffect(() => dismissReturn, [dismissReturn]);
  // Another account never restores this account's position.
  useEffect(() => {
    dismissReturn();
  }, [dismissReturn, ownerId]);

  const currentReaderPosition = useCallback((): ReaderPosition | null => {
    if (!positionSessionRef.current.restoreSettled) return savedPositionRef.current;
    if (isPageMode) return { mode: "page", page: currentPageRef.current };
    const top = topAyahRef.current;
    return top ? { mode: "verse", surah: top.surah, ayah: top.ayah } : savedPositionRef.current;
  }, [currentPageRef, isPageMode, topAyahRef]);

  /** An explicit jump: capture the return position once, hold saving, then move and wash. */
  const performJump = useCallback(
    (target: MushafTarget) => {
      const id = ++returnSeqRef.current;
      const token = captureReturnToken(currentReaderPosition(), ownerRef.current, id);
      if (returnTimerRef.current) clearTimeout(returnTimerRef.current);
      returnTimerRef.current = token
        ? setTimeout(() => {
            returnTimerRef.current = null;
            setReturnToken((current) => expireReturnToken(current, id));
          }, RETURN_PILL_MS)
        : null;
      setReturnToken(token);
      dispatchPosition("explicit-jump");
      navigateToTargetRef.current(target, false);
    },
    [currentReaderPosition, dispatchPosition, navigateToTargetRef],
  );

  // A target waits until no reader overlay is open (the commit that closed the opening sheet) and
  // the reader's data is ready, then moves the reader exactly once.
  const queuedTargetRef = useRef<MushafTarget | null>(null);
  const [targetQueueVersion, setTargetQueueVersion] = useState(0);
  const requestTarget = useCallback(
    (target: MushafTarget) => {
      queuedTargetRef.current = target;
      // Recorded now, so a saved-position read finishing later cannot move the reader away.
      dispatchPosition("explicit-jump");
      setTargetQueueVersion((version) => version + 1);
    },
    [dispatchPosition],
  );
  const readerDataReady = settingsLoaded && !loading && (isPageMode || hasVerseItems);
  useEffect(() => {
    const target = queuedTargetRef.current;
    if (!target || readerOverlayOpen || !readerDataReady) return;
    queuedTargetRef.current = null;
    performJump(target);
  }, [performJump, readerDataReady, readerOverlayOpen, targetQueueVersion]);

  // Links, Search, bookmarks and other screens submit through the target store; it is consumed once.
  const consumeLinkTarget = useCallback(() => {
    const target = consumePendingDeepLink();
    if (target) requestTarget(target);
  }, [requestTarget]);
  useFocusEffect(
    useCallback(() => {
      consumeLinkTarget();
      const unsubscribe = subscribePendingDeepLink(consumeLinkTarget);
      return () => {
        unsubscribe();
        // Leaving the reader dismisses the return pill.
        dismissReturn();
      };
    }, [consumeLinkTarget, dismissReturn]),
  );

  // Restores a captured or saved position in its own mode, switching view first when needed.
  const pendingPositionRef = useRef<ReaderPosition | null>(null);
  const [pendingPositionVersion, setPendingPositionVersion] = useState(0);
  const applyPosition = useCallback(
    (position: ReaderPosition) => {
      tapRevealGuardUntilRef.current = Date.now() + 1500;
      if (position.mode === "page") {
        if (goToPageRef.current) goToPageRef.current(position.page);
        else commitCurrentPage(position.page);
        return;
      }
      const idx = findAyahIndex(position.surah, position.ayah);
      if (idx < 0) return;
      setVerseTopAyah({ surah: position.surah, ayah: position.ayah });
      void scheduleVerseScrollToIndex(idx, false);
    },
    [commitCurrentPage, findAyahIndex, goToPageRef, scheduleVerseScrollToIndex, setVerseTopAyah, tapRevealGuardUntilRef],
  );
  useEffect(() => {
    const position = pendingPositionRef.current;
    if (!position || position.mode !== viewMode || !readerDataReady) return;
    pendingPositionRef.current = null;
    applyPosition(position);
  }, [applyPosition, pendingPositionVersion, readerDataReady, viewMode]);

  const restoreReturn = useCallback(() => {
    const current = returnToken;
    if (!current) return;
    const { position } = takeReturnToken(current, current.id, ownerRef.current);
    dismissReturn();
    if (!position) return;
    markDeliberateMovement();
    // Returning is explicit navigation: a following recitation waits for Back to ayah.
    suspendFollowRef.current();
    pendingPositionRef.current = position;
    if (position.mode !== viewMode) setViewMode(position.mode);
    setPendingPositionVersion((version) => version + 1);
  }, [dismissReturn, markDeliberateMovement, returnToken, setViewMode, suspendFollowRef, viewMode]);

  // Persist the last deliberately read position (debounced). A pending save is flushed at once when
  // the app goes to the background, the web page hides or the reader unmounts, so leaving within
  // 600 ms of the last scroll keeps it. An arrival the reader never engaged with is not saved.
  const lastSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const initialPageRef = useRef<number | null>(1);
  const pendingSaveRef = useRef<{ position: ReaderPosition; expected: { value: string | null } } | null>(null);
  // Session replacement unmounts the previous reader. Its cleanup must not
  // flush a pending page into newly restored data.
  useEffect(
    () =>
      subscribeSyncCompleted((summary) => {
        // A move after a pull supersedes it. A move already pending keeps its own baseline.
        if (syncChangedLocalData(summary)) {
          const baseline = { value: lastStored.current.value };
          lastStored.current = baseline;
          // The connection serializes this read before any subsequent position write.
          void db
            .getFirstAsync<{ value: string }>("SELECT value FROM user_settings WHERE key = 'last_mushaf_position'")
            .then((row) => {
              baseline.value = row?.value ?? null;
            })
            .catch(() => {});
        }
        if (summary.accountRestored || summary.localDataReplaced) {
          pendingSaveRef.current = null;
          dismissReturn();
        }
      }),
    [db, dismissReturn],
  );
  const flushPendingPosition = useCallback(() => {
    if (lastSaveTimerRef.current) {
      clearTimeout(lastSaveTimerRef.current);
      lastSaveTimerRef.current = null;
    }
    const pending = pendingSaveRef.current;
    pendingSaveRef.current = null;
    if (!pending || !mayPersistPosition(positionSessionRef.current)) return;
    const owner = ownerRef.current;
    const isCurrent = () => (useAuthStore.getState().user?.id ?? null) === owner;
    if (!isCurrent()) return;
    // A restore can commit before the sync-completed event. Check the position
    // inside the same serialized transaction that would update it and the outbox.
    const next = serializePosition(pending.position);
    const expected = pending.expected;
    void db
      .withTransactionAsync(async (tx) => {
        const row = await tx.getFirstAsync<{ value: string }>(
          "SELECT value FROM user_settings WHERE key = 'last_mushaf_position'",
        );
        if (!isCurrent()) return;
        const stored = row?.value ?? null;
        if (stored !== expected.value) {
          if (lastStored.current === expected) lastStored.current = { value: stored };
          return;
        }
        if (stored === next) return;
        await putUserSetting(tx, "last_mushaf_position", next);
        expected.value = next;
      })
      .catch(() => {});
  }, [db]);
  useEffect(() => {
    if (loading || !isFocused) return;
    // Restoring a page is a read. Avoid updating its sync timestamp until the
    // reader moves away, then allow ordinary saves including a return to it.
    if (isPageMode && currentPage === initialPageRef.current) return;
    if (positionSessionRef.current.restoreSettled) initialPageRef.current = null;
    const value: ReaderPosition | null = isPageMode
      ? { mode: "page", page: currentPage }
      : topAyah
        ? { mode: "verse", surah: topAyah.surah, ayah: topAyah.ayah }
        : null;
    if (!value) return;
    pendingSaveRef.current = { position: value, expected: lastStored.current };
    if (lastSaveTimerRef.current) clearTimeout(lastSaveTimerRef.current);
    lastSaveTimerRef.current = setTimeout(() => {
      lastSaveTimerRef.current = null;
      flushPendingPosition();
    }, 600);
    // The top ayah's surah and ayah, not its object identity, decide a save.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flushPendingPosition, loading, isPageMode, currentPage, topAyah?.surah, topAyah?.ayah]);
  const flushPendingPositionRef = useRef(flushPendingPosition);
  flushPendingPositionRef.current = flushPendingPosition;
  useEffect(() => {
    const leave = () => {
      flushPendingPositionRef.current();
      dismissReturn();
    };
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") leave();
    });
    const onPageHide = () => flushPendingPositionRef.current();
    if (Platform.OS === "web" && typeof window !== "undefined") window.addEventListener("pagehide", onPageHide);
    return () => {
      subscription.remove();
      if (Platform.OS === "web" && typeof window !== "undefined") window.removeEventListener("pagehide", onPageHide);
      flushPendingPositionRef.current();
    };
  }, [dismissReturn]);

  // Restore the saved position once the reader's data is ready, converting it to the current view
  // (a saved page opens verse view at its first ayah, a saved ayah opens page view at its page). An
  // explicit target that already arrived wins, and hydration finishing later cannot move the reader.
  const [positionReady, setPositionReady] = useState(false);
  const restoredOnceRef = useRef(false);
  useEffect(() => {
    if (restoredOnceRef.current) return;
    if (!settingsLoaded || !savedPositionLoaded || loading || (!isPageMode && !hasVerseItems)) return;
    const saved = savedPositionRef.current;
    // A saved page needs no index. Only conversion between reader modes has to wait.
    if (saved && saved.mode !== viewMode && !mushafIndex && !indexFailed && !positionSessionRef.current.explicitTarget)
      return;
    restoredOnceRef.current = true;
    setPositionReady(true);
    const settle = () => dispatchPosition("restore-settled");
    const explicitWins = () =>
      !mayApplySavedPosition(positionSessionRef.current) || peekPendingDeepLink() !== null || queuedTargetRef.current !== null;
    const position = saved?.mode === viewMode ? saved : saved && mushafIndex ? positionForMode(mushafIndex, saved, viewMode) : null;
    // A fallback page after a failed read or conversion is not a new reading position.
    if (!position && (saved || readFailedRef.current)) dispatchPosition("restore-failed");
    if (!position || explicitWins()) {
      settle();
      return;
    }
    if (position.mode === "page") {
      // Committed through the page prop: PageMushaf applies it once its page data has loaded,
      // whereas a direct jump before then was silently dropped.
      if (position.page > 1 && currentPageRef.current === 1) {
        tapRevealGuardUntilRef.current = Date.now() + 1500;
        initialPageRef.current = position.page;
        commitCurrentPage(position.page);
      }
      settle();
      return;
    }
    const idx = findAyahIndex(position.surah, position.ayah);
    if (idx < 0) {
      settle();
      return;
    }
    setTimeout(() => {
      if (explicitWins()) {
        settle();
        return;
      }
      setVerseTopAyah({ surah: position.surah, ayah: position.ayah });
      // Saving starts once the restored ayah is in view, so the first rows never overwrite it.
      void scheduleVerseScrollToIndex(idx, false).finally(settle);
    }, 150);
  }, [
    savedPositionLoaded,
    settingsLoaded,
    indexFailed,
    loading,
    hasVerseItems,
    findAyahIndex,
    mushafIndex,
    isPageMode,
    viewMode,
    scheduleVerseScrollToIndex,
    commitCurrentPage,
    dispatchPosition,
    currentPageRef,
    tapRevealGuardUntilRef,
    setVerseTopAyah,
  ]);

  return {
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
  };
}
