import React, { createContext, useContext, useState, useCallback, useEffect, useMemo, useRef } from "react";
import { SelectionStoreContext, type SelectionStore } from "./store";
import { useDatabase } from "@/lib/database/provider";
import { useOperationNotice } from "@/components/ui/OperationNoticeProvider";
import { hapticLight } from "@/lib/haptics";
import type { Selection, HighlightEntry, BookmarkEntry } from "./types";
import {
  fetchAllBookmarks,
  addBookmark as dbAddBookmark,
  removeBookmark as dbRemoveBookmark,
  fetchAllHighlights,
  addHighlightsForSelectionRefs,
  removeHighlightsForAyah,
  removeHighlightsByIds,
  replaceAyahHighlight,
  type QuranSelectionWordRef,
} from "./queries";

type SelectionContextType = {
  selection: Selection | null;
  highlights: Map<string, HighlightEntry[]>;
  bookmarks: Set<string>;
  bookmarksList: BookmarkEntry[];
  selectAyah: (surah: number, ayah: number) => void;
  clearSelection: () => void;
  addHighlightForSelection: (color: string) => Promise<void>;
  addHighlightForRefs: (refs: QuranSelectionWordRef[], color: string) => Promise<void>;
  removeHighlightForSelection: () => Promise<void>;
  /** Highlight rows that color any selected word (word ranges, or the whole ayah). */
  highlightIdsForRefs: (refs: QuranSelectionWordRef[]) => number[];
  /** Removes exactly the highlight rows that color the selected words. */
  removeHighlightsForRefs: (refs: QuranSelectionWordRef[]) => Promise<void>;
  toggleBookmarkForSelection: () => Promise<"added" | "removed" | null>;
  showToast: (msg: string) => void;
  refreshHighlights: () => Promise<void>;
  refreshBookmarks: () => Promise<void>;
  isBookmarked: (surah: number, ayah: number) => boolean;
  getHighlightColor: (surah: number, ayah: number) => string | undefined;
  getWordHighlightColor: (surah: number, ayah: number, wordPos: number) => string | undefined;
};

const SelectionContext = createContext<SelectionContextType>({
  selection: null,
  highlights: new Map(),
  bookmarks: new Set(),
  bookmarksList: [],
  selectAyah: () => {},
  clearSelection: () => {},
  addHighlightForSelection: async () => {},
  addHighlightForRefs: async () => {},
  removeHighlightForSelection: async () => {},
  highlightIdsForRefs: () => [],
  removeHighlightsForRefs: async () => {},
  toggleBookmarkForSelection: async () => null,
  showToast: () => {},
  refreshHighlights: async () => {},
  refreshBookmarks: async () => {},
  isBookmarked: () => false,
  getHighlightColor: () => undefined,
  getWordHighlightColor: () => undefined,
});

export function useSelection() {
  return useContext(SelectionContext);
}

function ayahKey(surah: number, ayah: number): string {
  return `${surah}:${ayah}`;
}

export function SelectionProvider({ children }: { children: React.ReactNode }) {
  const db = useDatabase();
  const [selection, setSelection] = useState<Selection | null>(null);
  const [highlights, setHighlights] = useState<Map<string, HighlightEntry[]>>(new Map());
  const [bookmarks, setBookmarks] = useState<Set<string>>(new Set());
  const [bookmarksList, setBookmarksList] = useState<BookmarkEntry[]>([]);
  const mountedRef = useRef(true);
  const selectionRef = useRef(selection);
  const bookmarksRef = useRef(bookmarks);
  const highlightsRef = useRef(highlights);
  const bookmarkListenersRef = useRef<Set<() => void>>(new Set());
  const highlightListenersRef = useRef<Set<() => void>>(new Set());
  const selectionListenersRef = useRef<Set<() => void>>(new Set());

  useEffect(() => {
    return () => { mountedRef.current = false; };
  }, []);

  const refreshHighlights = useCallback(async () => {
    try {
      const rows = await fetchAllHighlights(db);
      const map = new Map<string, HighlightEntry[]>();
      for (const h of rows) {
        const key = ayahKey(h.surah, h.ayah);
        let existing = map.get(key);
        if (!existing) {
          existing = [];
          map.set(key, existing);
        }
        existing.push(h);
      }
      // Preserve array references for ayahs whose highlights did not change so per-ayah subscribers skip re-rendering.
      const prevMap = highlightsRef.current;
      for (const [key, entries] of map) {
        const prev = prevMap.get(key);
        if (
          prev &&
          prev.length === entries.length &&
          prev.every(
            (p, idx) =>
              p.id === entries[idx].id &&
              p.color === entries[idx].color &&
              p.wordStart === entries[idx].wordStart &&
              p.wordEnd === entries[idx].wordEnd,
          )
        ) {
          map.set(key, prev);
        }
      }
      if (mountedRef.current) {
        highlightsRef.current = map;
        setHighlights(map);
        for (const listener of highlightListenersRef.current) listener();
      }
    } catch (e) {
      console.warn("[Selection] Failed to load highlights:", e);
    }
  }, [db]);

  const refreshBookmarks = useCallback(async () => {
    try {
      const rows = await fetchAllBookmarks(db);
      const set = new Set<string>();
      for (const b of rows) set.add(ayahKey(b.surah, b.ayah));
      if (mountedRef.current) {
        bookmarksRef.current = set;
        setBookmarks(set);
        setBookmarksList(rows);
        for (const listener of bookmarkListenersRef.current) listener();
      }
    } catch (e) {
      console.warn("[Selection] Failed to load bookmarks:", e);
    }
  }, [db]);

  useEffect(() => {
    refreshHighlights();
    refreshBookmarks();
  }, [refreshHighlights, refreshBookmarks]);

  const selectAyah = useCallback((surah: number, ayah: number) => {
    const next: Selection = { start: { surah, ayah }, end: { surah, ayah } };
    selectionRef.current = next;
    setSelection(next);
    for (const listener of selectionListenersRef.current) listener();
  }, []);

  const clearSelection = useCallback(() => {
    if (selectionRef.current === null) return;
    selectionRef.current = null;
    setSelection(null);
    for (const listener of selectionListenersRef.current) listener();
  }, []);

  const addHighlightForSelection = useCallback(
    async (color: string) => {
      if (!selection) return;
      const { start } = selection;
      try {
        await replaceAyahHighlight(db, start.surah, start.ayah, color);
        await refreshHighlights();
      } catch (e) {
        console.warn("[Selection] Failed to add highlight:", e);
        throw e;
      }
    },
    [selection, db, refreshHighlights]
  );

  const addHighlightForRefs = useCallback(
    async (refs: QuranSelectionWordRef[], color: string) => {
      if (refs.length === 0) return;
      try {
        await addHighlightsForSelectionRefs(db, refs, color);
        await refreshHighlights();
      } catch (e) {
        console.warn("[Selection] Failed to add text highlight:", e);
        throw e;
      }
    },
    [db, refreshHighlights],
  );

  const removeHighlightForSelection = useCallback(
    async () => {
      if (!selection) return;
      const { start } = selection;
      try {
        await removeHighlightsForAyah(db, start.surah, start.ayah);
        await refreshHighlights();
      } catch (e) {
        console.warn("[Selection] Failed to remove highlight:", e);
        throw e;
      }
    },
    [selection, db, refreshHighlights]
  );

  const highlightIdsForRefs = useCallback(
    (refs: QuranSelectionWordRef[]): number[] => {
      const ids = new Set<number>();
      for (const ref of refs) {
        for (const entry of highlights.get(ayahKey(ref.surah, ref.ayah)) ?? []) {
          const wholeAyah = entry.wordStart === null && entry.wordEnd === null;
          const coversWord =
            !ref.isMarker &&
            entry.wordStart !== null &&
            entry.wordEnd !== null &&
            ref.wordPos >= entry.wordStart &&
            ref.wordPos <= entry.wordEnd;
          if (wholeAyah || coversWord) ids.add(entry.id);
        }
      }
      return Array.from(ids);
    },
    [highlights],
  );

  const removeHighlightsForRefs = useCallback(
    async (refs: QuranSelectionWordRef[]) => {
      const ids = highlightIdsForRefs(refs);
      if (ids.length === 0) return;
      try {
        await removeHighlightsByIds(db, ids);
        await refreshHighlights();
      } catch (e) {
        console.warn("[Selection] Failed to remove text highlight:", e);
        throw e;
      }
    },
    [db, highlightIdsForRefs, refreshHighlights],
  );

  const toggleBookmarkForSelection = useCallback(
    async (): Promise<"added" | "removed" | null> => {
      if (!selection) return null;
      hapticLight();
      const { start } = selection;
      const key = ayahKey(start.surah, start.ayah);
      try {
        if (bookmarks.has(key)) {
          await dbRemoveBookmark(db, start.surah, start.ayah);
          await refreshBookmarks();
          return "removed";
        } else {
          await dbAddBookmark(db, start.surah, start.ayah);
          await refreshBookmarks();
          return "added";
        }
      } catch (e) {
        console.warn("[Selection] Failed to toggle bookmark:", e);
        throw e;
      }
    },
    [selection, db, bookmarks, refreshBookmarks]
  );

  // Feedback goes through the root notice owner, which renders inside the top sheet. A toast kept in
  // the reader screen sits behind an open sheet's Android Modal window and is never seen.
  const showToast = useOperationNotice();

  const isBookmarked = useCallback(
    (surah: number, ayah: number): boolean => bookmarks.has(ayahKey(surah, ayah)),
    [bookmarks]
  );

  const getHighlightColor = useCallback(
    (surah: number, ayah: number): string | undefined => {
      const entries = highlights.get(ayahKey(surah, ayah));
      return entries?.find((entry) => entry.wordStart === null && entry.wordEnd === null)?.color;
    },
    [highlights]
  );

  const getWordHighlightColor = useCallback(
    (surah: number, ayah: number, wordPos: number): string | undefined => {
      const entries = highlights.get(ayahKey(surah, ayah));
      return entries?.find((entry) => (
        entry.wordStart !== null &&
        entry.wordEnd !== null &&
        wordPos >= entry.wordStart &&
        wordPos <= entry.wordEnd
      ))?.color;
    },
    [highlights],
  );

  const showToastRef = useRef(showToast);
  const refreshBookmarksRef = useRef(refreshBookmarks);
  showToastRef.current = showToast;
  refreshBookmarksRef.current = refreshBookmarks;

  const selectionStore = useMemo<SelectionStore>(
    () => ({
      subscribeBookmarks: (listener) => {
        bookmarkListenersRef.current.add(listener);
        return () => {
          bookmarkListenersRef.current.delete(listener);
        };
      },
      subscribeHighlights: (listener) => {
        highlightListenersRef.current.add(listener);
        return () => {
          highlightListenersRef.current.delete(listener);
        };
      },
      subscribeSelection: (listener) => {
        selectionListenersRef.current.add(listener);
        return () => {
          selectionListenersRef.current.delete(listener);
        };
      },
      isBookmarked: (surah, ayah) => bookmarksRef.current.has(ayahKey(surah, ayah)),
      getAyahHighlights: (surah, ayah) => highlightsRef.current.get(ayahKey(surah, ayah)),
      getHighlightColor: (surah, ayah) => {
        const entries = highlightsRef.current.get(ayahKey(surah, ayah));
        return entries?.find((entry) => entry.wordStart === null && entry.wordEnd === null)?.color;
      },
      getWordHighlightColor: (surah, ayah, wordPos) => {
        const entries = highlightsRef.current.get(ayahKey(surah, ayah));
        return entries?.find(
          (entry) =>
            entry.wordStart !== null &&
            entry.wordEnd !== null &&
            wordPos >= entry.wordStart &&
            wordPos <= entry.wordEnd,
        )?.color;
      },
      getPageHighlightsSignature: (ayahs) => {
        const map = highlightsRef.current;
        if (map.size === 0 || ayahs.length === 0) return "";
        let sig = "";
        for (let i = 0; i < ayahs.length; i++) {
          const a = ayahs[i];
          const entries = map.get(ayahKey(a.surah, a.ayah));
          if (!entries || entries.length === 0) continue;
          for (let j = 0; j < entries.length; j++) {
            const e = entries[j];
            sig += `${a.surah}:${a.ayah}:${e.id}:${e.color}:${e.wordStart ?? ""}:${e.wordEnd ?? ""}|`;
          }
        }
        return sig;
      },
      getSelection: () => selectionRef.current,
      selectAyah,
      showToast: (msg) => showToastRef.current(msg),
      refreshBookmarks: () => refreshBookmarksRef.current(),
    }),
    [selectAyah],
  );

  const value = useMemo(
    () => ({
      selection,
      highlights,
      bookmarks,
      bookmarksList,
      selectAyah,
      clearSelection,
      addHighlightForSelection,
      addHighlightForRefs,
      removeHighlightForSelection,
      highlightIdsForRefs,
      removeHighlightsForRefs,
      toggleBookmarkForSelection,
      showToast,
      refreshHighlights,
      refreshBookmarks,
      isBookmarked,
      getHighlightColor,
      getWordHighlightColor,
    }),
    [
      selection,
      highlights,
      bookmarks,
      bookmarksList,
      selectAyah,
      clearSelection,
      addHighlightForSelection,
      addHighlightForRefs,
      removeHighlightForSelection,
      highlightIdsForRefs,
      removeHighlightsForRefs,
      toggleBookmarkForSelection,
      showToast,
      refreshHighlights,
      refreshBookmarks,
      isBookmarked,
      getHighlightColor,
      getWordHighlightColor,
    ],
  );

  return (
    <SelectionStoreContext.Provider value={selectionStore}>
      <SelectionContext.Provider value={value}>{children}</SelectionContext.Provider>
    </SelectionStoreContext.Provider>
  );
}
