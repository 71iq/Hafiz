import { createContext } from "react";
import type { HighlightEntry, Selection } from "./types";

export type SelectionStore = {
  subscribeBookmarks: (listener: () => void) => () => void;
  subscribeHighlights: (listener: () => void) => () => void;
  subscribeSelection: (listener: () => void) => () => void;
  isBookmarked: (surah: number, ayah: number) => boolean;
  getAyahHighlights: (surah: number, ayah: number) => readonly HighlightEntry[] | undefined;
  getHighlightColor: (surah: number, ayah: number) => string | undefined;
  getWordHighlightColor: (surah: number, ayah: number, wordPos: number) => string | undefined;
  getPageHighlightsSignature: (ayahs: readonly { surah: number; ayah: number }[]) => string;
  getSelection: () => Selection | null;
  selectAyah: (surah: number, ayah: number) => void;
  showToast: (msg: string) => void;
  refreshBookmarks: () => Promise<void>;
  toggleBookmark?: (surah: number, ayah: number) => Promise<"added" | "removed">;
};

export const SelectionStoreContext = createContext<SelectionStore | null>(null);
