import { createContext, useContext, useSyncExternalStore } from "react";

export type WordRef = {
  surah: number;
  ayah: number;
  wordPos: number;
  v2Page: number;
};

export type TooltipPosition = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type WordSelectionStore = {
  subscribe: (listener: () => void) => () => void;
  isWordSelected: (surah: number, ayah: number, wordPos: number) => boolean;
  hasDetailWord: () => boolean;
};

export type WordActions = {
  setTooltipWord: (word: WordRef | null, position?: TooltipPosition) => void;
  openDetail: (word: WordRef) => void;
  closeDetail: () => void;
  clearTooltip: () => void;
  clearTooltipDelayed: () => void;
  cancelTooltipClear: () => void;
  navigateToAyah: (surah: number, ayah: number, wordPos?: number) => void;
  hasReaderNavigation: boolean;
  setNavigateToAyah: (fn: (surah: number, ayah: number, wordPos?: number) => void) => void;
};

const NOOP = () => {};
const NOOP_SUBSCRIBE = () => NOOP;

export const DEFAULT_WORD_ACTIONS: WordActions = {
  setTooltipWord: NOOP,
  openDetail: NOOP,
  closeDetail: NOOP,
  clearTooltip: NOOP,
  clearTooltipDelayed: NOOP,
  cancelTooltipClear: NOOP,
  navigateToAyah: NOOP,
  hasReaderNavigation: false,
  setNavigateToAyah: NOOP,
};

export const WordSelectionStoreContext = createContext<WordSelectionStore | null>(null);
export const WordActionsContext = createContext<WordActions | null>(null);

/**
 * Granular per-word selection subscription: only re-renders a WordToken when THIS specific word's
 * tooltip/detail selection boolean flips, instead of re-rendering every mounted WordToken.
 */
export function useWordSelected(surah: number, ayah: number, wordPos: number): boolean {
  const store = useContext(WordSelectionStoreContext);
  return useSyncExternalStore(
    store ? store.subscribe : NOOP_SUBSCRIBE,
    () => (store ? store.isWordSelected(surah, ayah, wordPos) : false),
    () => false,
  );
}

/** Stable word-interaction callbacks that do not change when tooltip or detail state updates. */
export function useWordActions(): WordActions {
  return useContext(WordActionsContext) ?? DEFAULT_WORD_ACTIONS;
}
