import React, { createContext, useContext, useEffect, useState, useCallback, useMemo, useRef } from "react";
import {
  WordActionsContext,
  WordSelectionStoreContext,
  type TooltipPosition,
  type WordActions,
  type WordRef,
  type WordSelectionStore,
} from "./store";

export type { TooltipPosition, WordRef } from "./store";

type WordInteractionContextType = {
  tooltipWord: WordRef | null;
  tooltipPosition: TooltipPosition | null;
  detailWord: WordRef | null;
  setTooltipWord: (word: WordRef | null, position?: TooltipPosition) => void;
  openDetail: (word: WordRef) => void;
  closeDetail: () => void;
  clearTooltip: () => void;
  clearTooltipDelayed: () => void;
  cancelTooltipClear: () => void;
  navigateToAyah: (surah: number, ayah: number, wordPos?: number) => void;
  /** True inside the reader, where navigateToAyah moves the open Mushaf. */
  hasReaderNavigation: boolean;
  setNavigateToAyah: (fn: (surah: number, ayah: number, wordPos?: number) => void) => void;
};

const WordInteractionContext = createContext<WordInteractionContextType>({
  tooltipWord: null,
  tooltipPosition: null,
  detailWord: null,
  setTooltipWord: () => {},
  openDetail: () => {},
  closeDetail: () => {},
  clearTooltip: () => {},
  clearTooltipDelayed: () => {},
  cancelTooltipClear: () => {},
  navigateToAyah: () => {},
  hasReaderNavigation: false,
  setNavigateToAyah: () => {},
});

export function useWordInteraction() {
  return useContext(WordInteractionContext);
}

function sameWord(word: WordRef | null, surah: number, ayah: number, wordPos: number): boolean {
  return word !== null && word.surah === surah && word.ayah === ayah && word.wordPos === wordPos;
}

export function WordInteractionProvider({ children }: { children: React.ReactNode }) {
  const [tooltipWord, setTooltipWordState] = useState<WordRef | null>(null);
  const [tooltipPosition, setTooltipPosition] = useState<TooltipPosition | null>(null);
  const [detailWord, setDetailWordState] = useState<WordRef | null>(null);
  const tooltipWordRef = useRef<WordRef | null>(null);
  const detailWordRef = useRef<WordRef | null>(null);
  const listenersRef = useRef<Set<() => void>>(new Set());
  const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const notifyStore = useCallback(() => {
    for (const listener of [...listenersRef.current]) listener();
  }, []);

  useEffect(
    () => () => {
      if (clearTimerRef.current) {
        clearTimeout(clearTimerRef.current);
        clearTimerRef.current = null;
      }
    },
    [],
  );

  const setTooltipWord = useCallback(
    (word: WordRef | null, position?: TooltipPosition) => {
      // Cancel any pending delayed clear when showing a new tooltip
      if (clearTimerRef.current) {
        clearTimeout(clearTimerRef.current);
        clearTimerRef.current = null;
      }
      const prev = tooltipWordRef.current;
      // Toggle off if same word tapped again
      if (
        prev &&
        word &&
        prev.surah === word.surah &&
        prev.ayah === word.ayah &&
        prev.wordPos === word.wordPos
      ) {
        tooltipWordRef.current = null;
        setTooltipPosition(null);
        setTooltipWordState(null);
        notifyStore();
        return;
      }
      tooltipWordRef.current = word;
      setTooltipPosition(position ?? null);
      setTooltipWordState(word);
      notifyStore();
    },
    [notifyStore],
  );

  const clearTooltip = useCallback(() => {
    if (clearTimerRef.current) {
      clearTimeout(clearTimerRef.current);
      clearTimerRef.current = null;
    }
    if (tooltipWordRef.current !== null) {
      tooltipWordRef.current = null;
      setTooltipWordState(null);
      notifyStore();
    }
  }, [notifyStore]);

  const clearTooltipDelayed = useCallback(() => {
    if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
    clearTimerRef.current = setTimeout(() => {
      clearTimerRef.current = null;
      if (tooltipWordRef.current !== null) {
        tooltipWordRef.current = null;
        setTooltipWordState(null);
        notifyStore();
      }
    }, 1000);
  }, [notifyStore]);

  const cancelTooltipClear = useCallback(() => {
    if (clearTimerRef.current) {
      clearTimeout(clearTimerRef.current);
      clearTimerRef.current = null;
    }
  }, []);

  const openDetail = useCallback(
    (word: WordRef) => {
      if (clearTimerRef.current) {
        clearTimeout(clearTimerRef.current);
        clearTimerRef.current = null;
      }
      detailWordRef.current = word;
      tooltipWordRef.current = null;
      setDetailWordState(word);
      setTooltipWordState(null);
      notifyStore();
    },
    [notifyStore],
  );

  const closeDetail = useCallback(() => {
    if (detailWordRef.current !== null) {
      detailWordRef.current = null;
      setDetailWordState(null);
      notifyStore();
    }
  }, [notifyStore]);

  const navigateRef = useRef<(surah: number, ayah: number, wordPos?: number) => void>(() => {});

  const navigateToAyah = useCallback((surah: number, ayah: number, wordPos?: number) => {
    navigateRef.current(surah, ayah, wordPos);
  }, []);

  const setNavigateToAyah = useCallback((fn: (surah: number, ayah: number, wordPos?: number) => void) => {
    navigateRef.current = fn;
  }, []);

  const selectionStore = useMemo<WordSelectionStore>(
    () => ({
      subscribe: (listener) => {
        listenersRef.current.add(listener);
        return () => {
          listenersRef.current.delete(listener);
        };
      },
      isWordSelected: (surah, ayah, wordPos) =>
        sameWord(tooltipWordRef.current, surah, ayah, wordPos) || sameWord(detailWordRef.current, surah, ayah, wordPos),
      hasDetailWord: () => detailWordRef.current !== null,
    }),
    [],
  );

  const actions = useMemo<WordActions>(
    () => ({
      setTooltipWord,
      openDetail,
      closeDetail,
      clearTooltip,
      clearTooltipDelayed,
      cancelTooltipClear,
      navigateToAyah,
      hasReaderNavigation: true,
      setNavigateToAyah,
    }),
    [
      setTooltipWord,
      openDetail,
      closeDetail,
      clearTooltip,
      clearTooltipDelayed,
      cancelTooltipClear,
      navigateToAyah,
      setNavigateToAyah,
    ],
  );

  // Memoized so legacy consumers re-render only when tooltip or detail state actually changes.
  const value = useMemo(
    () => ({
      tooltipWord,
      tooltipPosition,
      detailWord,
      ...actions,
    }),
    [tooltipWord, tooltipPosition, detailWord, actions],
  );

  return (
    <WordActionsContext.Provider value={actions}>
      <WordSelectionStoreContext.Provider value={selectionStore}>
        <WordInteractionContext.Provider value={value}>
          {children}
        </WordInteractionContext.Provider>
      </WordSelectionStoreContext.Provider>
    </WordActionsContext.Provider>
  );
}
