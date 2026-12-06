import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect } from "@react-navigation/native";
import type { AppDatabase } from "@/lib/database/types";
import { settledFreshness, subscribeSessionSettled } from "@/lib/engagement/session-end-hold";
import { subscribeReviewActivity } from "@/lib/fsrs/review-events";
import { makeUpCutoffFor, type DhuhrResolver } from "@/lib/habit/cutoff";
import { addDays, localDateOf } from "@/lib/habit/dates";
import { loadHabitOverview, settleHabitDays, type HabitOverview } from "@/lib/habit/queries";
import { nextLocalMidnight, useDayBoundaryRefresh } from "@/lib/habit/use-day-boundary";
import { readDhuhrResolver } from "@/lib/prayer/settings";
import { subscribeSyncCompleted } from "@/lib/sync/events";

type Listener = () => void;
const habitListeners = new Set<Listener>();

/** Tell open screens that a habit setting or excuse changed. */
export function emitHabitChanged(): void {
  for (const listener of habitListeners) listener();
}

export function subscribeHabitChanged(listener: Listener): () => void {
  habitListeners.add(listener);
  return () => {
    habitListeners.delete(listener);
  };
}

/**
 * The next instant the overview changes by time alone: yesterday's make-up cutoff while it is still
 * ahead today (Dhuhr, or 12:30 without prayer times), otherwise the next local midnight.
 */
export function nextHabitBoundary(now: Date, dhuhr?: DhuhrResolver): Date {
  const cutoff = makeUpCutoffFor(addDays(localDateOf(now), -1), dhuhr);
  return cutoff.getTime() > now.getTime() ? cutoff : nextLocalMidnight(now);
}

/**
 * The wird overview for a screen. Each load first runs the idempotent settle pass (8.4), on focus,
 * after reviews, after sync, after habit changes, on return to the foreground and at the next day
 * boundary (useDayBoundaryRefresh), so grace and paused days are recorded before they are shown. A
 * failed load keeps the last good overview. Without `dhuhr`, the make-up cutoff follows the saved
 * prayer location (lib/prayer/settings), read once per load.
 */
export function useHabitOverview(db: AppDatabase, dhuhr?: DhuhrResolver) {
  const [overview, setOverview] = useState<HabitOverview | null>(null);
  const [failed, setFailed] = useState(false);
  const [boundary, setBoundary] = useState<number | null>(null);
  const latest = useRef(0);

  /** Resolves true when this load applied and no newer one started. */
  const reload = useCallback(async (): Promise<boolean> => {
    const load = ++latest.current;
    const now = new Date();
    let resolver = dhuhr;
    try {
      resolver ??= await readDhuhrResolver(db);
      await settleHabitDays(db, { now, dhuhr: resolver });
      const next = await loadHabitOverview(db, { now, dhuhr: resolver });
      if (load !== latest.current) return false;
      setOverview(next);
      setFailed(false);
      return true;
    } catch (error) {
      console.warn("[Habit] Overview failed to load:", error);
      if (load === latest.current) setFailed(true);
      return false;
    } finally {
      if (load === latest.current) setBoundary(nextHabitBoundary(now, resolver).getTime());
    }
  }, [db, dhuhr]);
  const refresh = useCallback(async () => {
    await reload();
  }, [reload]);

  // A screen behind another (Home behind a review) skips events: each grade would otherwise reload
  // history it cannot show. Focus always refreshes, so nothing is missed. The session's end refreshes
  // it once even behind (B3-FIX H1), so Home is current before Done or Back shows it again.
  // B3-FIX D: a refresh at the session end that finished behind it stands in for the focus reload.
  const focused = useRef(false);
  const [fresh] = useState(settledFreshness);
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      if (!fresh.take()) refresh();
      return () => {
        focused.current = false;
        fresh.clear();
      };
    }, [fresh, refresh]),
  );
  const refreshIfFocused = useCallback(() => {
    if (focused.current) refresh();
    else fresh.clear();
  }, [fresh, refresh]);
  const refreshAtSessionEnd = useCallback(() => {
    fresh.clear();
    void reload().then((applied) => {
      if (applied && !focused.current) fresh.mark();
    });
  }, [fresh, reload]);
  useEffect(() => subscribeReviewActivity(refreshIfFocused), [refreshIfFocused]);
  useEffect(() => subscribeSessionSettled(refreshAtSessionEnd), [refreshAtSessionEnd]);
  useEffect(() => subscribeHabitChanged(refreshIfFocused), [refreshIfFocused]);
  useEffect(
    () =>
      subscribeSyncCompleted(({ pulled }) => {
        if (pulled > 0) refreshIfFocused();
      }),
    [refreshIfFocused],
  );
  useDayBoundaryRefresh(boundary, refreshIfFocused);

  return { overview, failed, refresh };
}
