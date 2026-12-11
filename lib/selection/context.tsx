import React, { createContext, useContext, useState, useCallback, useEffect, useMemo, useRef } from "react";
import { SelectionStoreContext, type SelectionStore } from "./store";
import { useDatabase } from "@/lib/database/provider";
import { useOperationNotice } from "@/components/ui/OperationNoticeProvider";
import { hapticLight } from "@/lib/haptics";
import { subscribeSyncCompleted, syncChangedLocalData } from "@/lib/sync/events";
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
  toggleBookmark?: (surah: number, ayah: number) => Promise<"added" | "removed">;
  removeBookmark?: (surah: number, ayah: number) => Promise<void>;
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
  const bookmarksListRef = useRef(bookmarksList);
  const highlightsRef = useRef(highlights);
  const bookmarkListenersRef = useRef<Set<() => void>>(new Set());
  const highlightListenersRef = useRef<Set<() => void>>(new Set());
  const selectionListenersRef = useRef<Set<() => void>>(new Set());
  // Monotonic load IDs keep stale reads from overwriting newer refreshes or optimistic writes.
  const highlightsLoadIdRef = useRef(0);
  const bookmarksLoadIdRef = useRef(0);
  // Per-ayah serialization & generations for optimistic bookmark/highlight mutations.
  const bookmarkQueuesRef = useRef(new Map<string, Promise<unknown>>());
  const bookmarkGenRef = useRef(new Map<string, number>());
  const bookmarkInFlightRef = useRef(0);
  const highlightQueuesRef = useRef(new Map<string, Promise<unknown>>());
  const highlightGenRef = useRef(new Map<string, number>());
  const highlightInFlightRef = useRef(0);

  const notifyBookmarkListeners = useCallback(() => {
    for (const listener of [...bookmarkListenersRef.current]) listener();
  }, []);

  const notifyHighlightListeners = useCallback(() => {
    for (const listener of [...highlightListenersRef.current]) listener();
  }, []);

  const notifySelectionListeners = useCallback(() => {
    for (const listener of [...selectionListenersRef.current]) listener();
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      highlightsLoadIdRef.current += 1;
      bookmarksLoadIdRef.current += 1;
    };
  }, []);

  const refreshHighlights = useCallback(async () => {
    const requestId = ++highlightsLoadIdRef.current;
    try {
      const rows = await fetchAllHighlights(db);
      if (!mountedRef.current || requestId !== highlightsLoadIdRef.current) return;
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
      highlightsRef.current = map;
      setHighlights(map);
      notifyHighlightListeners();
    } catch (e) {
      console.warn("[Selection] Failed to load highlights:", e);
    }
  }, [db, notifyHighlightListeners]);

  const refreshBookmarks = useCallback(async () => {
    const requestId = ++bookmarksLoadIdRef.current;
    try {
      const rows = await fetchAllBookmarks(db);
      if (!mountedRef.current || requestId !== bookmarksLoadIdRef.current) return;
      const set = new Set<string>();
      for (const b of rows) set.add(ayahKey(b.surah, b.ayah));
      bookmarksRef.current = set;
      bookmarksListRef.current = rows;
      setBookmarks(set);
      setBookmarksList(rows);
      notifyBookmarkListeners();
    } catch (e) {
      console.warn("[Selection] Failed to load bookmarks:", e);
    }
  }, [db, notifyBookmarkListeners]);

  useEffect(() => {
    void refreshHighlights();
    void refreshBookmarks();
  }, [refreshHighlights, refreshBookmarks]);

  useEffect(
    () =>
      subscribeSyncCompleted((summary) => {
        if (!syncChangedLocalData(summary)) return;
        void refreshHighlights();
        void refreshBookmarks();
      }),
    [refreshBookmarks, refreshHighlights],
  );

  const selectAyah = useCallback(
    (surah: number, ayah: number) => {
      const next: Selection = { start: { surah, ayah }, end: { surah, ayah } };
      selectionRef.current = next;
      setSelection(next);
      notifySelectionListeners();
    },
    [notifySelectionListeners],
  );

  const clearSelection = useCallback(() => {
    if (selectionRef.current === null) return;
    selectionRef.current = null;
    setSelection(null);
    notifySelectionListeners();
  }, [notifySelectionListeners]);

  const enqueueKeyed = <T,>(
    queues: Map<string, Promise<unknown>>,
    key: string,
    work: () => Promise<T>,
  ): Promise<T> => {
    const prev = queues.get(key) ?? Promise.resolve();
    const run = prev.then(work, work);
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    queues.set(key, settled);
    void settled.then(() => {
      if (queues.get(key) === settled) queues.delete(key);
    });
    return run;
  };

  const applyHighlightsMap = useCallback(
    (nextMap: Map<string, HighlightEntry[]>) => {
      if (!mountedRef.current) return;
      highlightsRef.current = nextMap;
      setHighlights(nextMap);
      notifyHighlightListeners();
    },
    [notifyHighlightListeners],
  );

  const applyBookmarksState = useCallback(
    (nextSet: Set<string>, nextList: BookmarkEntry[]) => {
      if (!mountedRef.current) return;
      bookmarksRef.current = nextSet;
      bookmarksListRef.current = nextList;
      setBookmarks(nextSet);
      setBookmarksList(nextList);
      notifyBookmarkListeners();
    },
    [notifyBookmarkListeners],
  );

  const addHighlightForSelection = useCallback(
    async (color: string) => {
      const currentSelection = selectionRef.current;
      if (!currentSelection) return;
      const { surah, ayah } = currentSelection.start;
      const key = ayahKey(surah, ayah);
      const gen = (highlightGenRef.current.get(key) ?? 0) + 1;
      highlightGenRef.current.set(key, gen);
      highlightsLoadIdRef.current += 1;
      highlightInFlightRef.current += 1;

      const prevEntries = highlightsRef.current.get(key);
      const optimisticMap = new Map(highlightsRef.current);
      const keptWordEntries = (prevEntries ?? []).filter((entry) => entry.wordStart !== null || entry.wordEnd !== null);
      optimisticMap.set(key, [
        ...keptWordEntries,
        { id: -gen, surah, ayah, color, wordStart: null, wordEnd: null },
      ]);
      applyHighlightsMap(optimisticMap);

      try {
        await enqueueKeyed(highlightQueuesRef.current, key, () => replaceAyahHighlight(db, surah, ayah, color));
      } catch (e) {
        console.warn("[Selection] Failed to add highlight:", e);
        if (mountedRef.current && highlightGenRef.current.get(key) === gen) {
          const rollbackMap = new Map(highlightsRef.current);
          if (prevEntries) rollbackMap.set(key, prevEntries);
          else rollbackMap.delete(key);
          applyHighlightsMap(rollbackMap);
        }
        throw e;
      } finally {
        highlightInFlightRef.current = Math.max(0, highlightInFlightRef.current - 1);
        if (highlightInFlightRef.current === 0 && mountedRef.current) {
          await refreshHighlights();
        }
      }
    },
    [applyHighlightsMap, db, refreshHighlights],
  );

  const addHighlightForRefs = useCallback(
    async (refs: QuranSelectionWordRef[], color: string) => {
      if (refs.length === 0) return;
      highlightsLoadIdRef.current += 1;
      highlightInFlightRef.current += 1;
      try {
        await addHighlightsForSelectionRefs(db, refs, color);
      } catch (e) {
        console.warn("[Selection] Failed to add text highlight:", e);
        throw e;
      } finally {
        highlightInFlightRef.current = Math.max(0, highlightInFlightRef.current - 1);
        if (highlightInFlightRef.current === 0 && mountedRef.current) {
          await refreshHighlights();
        }
      }
    },
    [db, refreshHighlights],
  );

  const removeHighlightForSelection = useCallback(async () => {
    const currentSelection = selectionRef.current;
    if (!currentSelection) return;
    const { surah, ayah } = currentSelection.start;
    const key = ayahKey(surah, ayah);
    const gen = (highlightGenRef.current.get(key) ?? 0) + 1;
    highlightGenRef.current.set(key, gen);
    highlightsLoadIdRef.current += 1;
    highlightInFlightRef.current += 1;

    const prevEntries = highlightsRef.current.get(key);
    const optimisticMap = new Map(highlightsRef.current);
    optimisticMap.delete(key);
    applyHighlightsMap(optimisticMap);

    try {
      await enqueueKeyed(highlightQueuesRef.current, key, () => removeHighlightsForAyah(db, surah, ayah));
    } catch (e) {
      console.warn("[Selection] Failed to remove highlight:", e);
      if (mountedRef.current && highlightGenRef.current.get(key) === gen) {
        const rollbackMap = new Map(highlightsRef.current);
        if (prevEntries) rollbackMap.set(key, prevEntries);
        else rollbackMap.delete(key);
        applyHighlightsMap(rollbackMap);
      }
      throw e;
    } finally {
      highlightInFlightRef.current = Math.max(0, highlightInFlightRef.current - 1);
      if (highlightInFlightRef.current === 0 && mountedRef.current) {
        await refreshHighlights();
      }
    }
  }, [applyHighlightsMap, db, refreshHighlights]);

  const highlightIdsForRefs = useCallback(
    (refs: QuranSelectionWordRef[]): number[] => {
      const ids = new Set<number>();
      for (const ref of refs) {
        for (const entry of highlightsRef.current.get(ayahKey(ref.surah, ref.ayah)) ?? []) {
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
    [],
  );

  const removeHighlightsForRefs = useCallback(
    async (refs: QuranSelectionWordRef[]) => {
      const ids = highlightIdsForRefs(refs);
      if (ids.length === 0) return;
      highlightsLoadIdRef.current += 1;
      highlightInFlightRef.current += 1;
      try {
        await removeHighlightsByIds(db, ids);
      } catch (e) {
        console.warn("[Selection] Failed to remove text highlight:", e);
        throw e;
      } finally {
        highlightInFlightRef.current = Math.max(0, highlightInFlightRef.current - 1);
        if (highlightInFlightRef.current === 0 && mountedRef.current) {
          await refreshHighlights();
        }
      }
    },
    [db, highlightIdsForRefs, refreshHighlights],
  );

  const commitBookmarkChange = useCallback(
    async (surah: number, ayah: number, targetBookmarked: boolean): Promise<"added" | "removed"> => {
      const key = ayahKey(surah, ayah);
      const gen = (bookmarkGenRef.current.get(key) ?? 0) + 1;
      bookmarkGenRef.current.set(key, gen);
      bookmarksLoadIdRef.current += 1;
      bookmarkInFlightRef.current += 1;

      const prevSet = bookmarksRef.current;
      const prevList = bookmarksListRef.current;
      const hadKey = prevSet.has(key);
      const nextSet = new Set(prevSet);
      let nextList: BookmarkEntry[];
      if (targetBookmarked) {
        nextSet.add(key);
        nextList = hadKey
          ? prevList
          : [{ surah, ayah, createdAt: new Date().toISOString() }, ...prevList];
      } else {
        nextSet.delete(key);
        nextList = prevList.filter((entry) => entry.surah !== surah || entry.ayah !== ayah);
      }
      applyBookmarksState(nextSet, nextList);

      try {
        await enqueueKeyed(bookmarkQueuesRef.current, key, () =>
          targetBookmarked ? dbAddBookmark(db, surah, ayah) : dbRemoveBookmark(db, surah, ayah),
        );
        return targetBookmarked ? "added" : "removed";
      } catch (e) {
        console.warn("[Selection] Failed to update bookmark:", e);
        if (mountedRef.current && bookmarkGenRef.current.get(key) === gen) {
          const rollbackSet = new Set(bookmarksRef.current);
          let rollbackList = bookmarksListRef.current;
          if (hadKey) {
            rollbackSet.add(key);
            const restored = prevList.find((entry) => entry.surah === surah && entry.ayah === ayah);
            if (restored && !rollbackList.some((entry) => entry.surah === surah && entry.ayah === ayah)) {
              rollbackList = [restored, ...rollbackList];
            }
          } else {
            rollbackSet.delete(key);
            rollbackList = rollbackList.filter((entry) => entry.surah !== surah || entry.ayah !== ayah);
          }
          applyBookmarksState(rollbackSet, rollbackList);
        }
        throw e;
      } finally {
        bookmarkInFlightRef.current = Math.max(0, bookmarkInFlightRef.current - 1);
        if (bookmarkInFlightRef.current === 0 && mountedRef.current) {
          await refreshBookmarks();
        }
      }
    },
    [applyBookmarksState, db, refreshBookmarks],
  );

  const toggleBookmark = useCallback(
    async (surah: number, ayah: number): Promise<"added" | "removed"> => {
      const key = ayahKey(surah, ayah);
      const targetBookmarked = !bookmarksRef.current.has(key);
      return commitBookmarkChange(surah, ayah, targetBookmarked);
    },
    [commitBookmarkChange],
  );

  const removeBookmark = useCallback(
    async (surah: number, ayah: number): Promise<void> => {
      await commitBookmarkChange(surah, ayah, false);
    },
    [commitBookmarkChange],
  );

  const toggleBookmarkForSelection = useCallback(async (): Promise<"added" | "removed" | null> => {
    const currentSelection = selectionRef.current;
    if (!currentSelection) return null;
    hapticLight();
    const { surah, ayah } = currentSelection.start;
    return toggleBookmark(surah, ayah);
  }, [toggleBookmark]);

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
  const toggleBookmarkRef = useRef(toggleBookmark);
  showToastRef.current = showToast;
  refreshBookmarksRef.current = refreshBookmarks;
  toggleBookmarkRef.current = toggleBookmark;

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
      toggleBookmark: (surah, ayah) => toggleBookmarkRef.current(surah, ayah),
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
      toggleBookmark,
      removeBookmark,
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
      toggleBookmark,
      removeBookmark,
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
