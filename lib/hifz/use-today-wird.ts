import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect } from "@react-navigation/native";
import type { AppDatabase } from "@/lib/database/types";
import { subscribeSessionSettled } from "@/lib/engagement/session-end-hold";
import { subscribeReviewActivity } from "@/lib/fsrs/review-events";
import { localDateOf } from "@/lib/habit/dates";
import { nextLocalMidnight, useDayBoundaryRefresh } from "@/lib/habit/use-day-boundary";
import { subscribeHabitChanged } from "@/lib/habit/use-habit-overview";
import { countMistakeInbox } from "@/lib/hifz/errors";
import { loadTodayWird, type TodayWird } from "@/lib/hifz/pages";
import { monthlyCheckDueFor } from "@/lib/hifz/progress";
import { countDueRemediation, nextRemediationAt } from "@/lib/hifz/remediation";
import { countSecondLooks } from "@/lib/hifz/memorize";
import { REVIEW_LEARN_AHEAD_MS } from "@/lib/fsrs/review-transition";
import { subscribeSyncCompleted } from "@/lib/sync/events";

/**
 * Today's hifz wird, the count of spots to strengthen (inbox items, plus half pages and seams that
 * are relearning) and the second looks due now (SBQ-03) for a screen, refreshed on focus, after
 * reviews, after sync, after plan changes, on return to the foreground, when the next second look is
 * offered, and at local midnight (useDayBoundaryRefresh). Nothing here depends on the make-up cutoff,
 * so it does not reload then. `wird` is null when no plan is set up; undefined while loading.
 */
export function useTodayWird(
  db: AppDatabase,
  {
    onBoundary,
  }: {
    /**
     * Called when a timer brings work due (a half page or seam, a page's learning step, a second look,
     * midnight) while the screen is focused, so the screen can refresh what it derives from that work.
     */
    onBoundary?: () => void;
  } = {},
) {
  const [wird, setWird] = useState<TodayWird | null | undefined>(undefined);
  const [inboxCount, setInboxCount] = useState(0);
  const [monthlyCheckDue, setMonthlyCheckDue] = useState(false);
  const [secondLooksDue, setSecondLooksDue] = useState(0);
  /** Half pages, seams and cloze cards due now: review work the wird includes (SCH-06, SCH-08, ERR-06). */
  const [remediationDue, setRemediationDue] = useState(0);
  const [nextLookAt, setNextLookAt] = useState<Date | null>(null);
  const [boundary, setBoundary] = useState<number | null>(null);
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const load = ++latest.current;
    const now = new Date();
    let nextBoundary = nextLocalMidnight(now).getTime();
    try {
      const [next, inbox, remediation, nextRemediation, looks] = await Promise.all([
        loadTodayWird(db, now),
        countMistakeInbox(db, localDateOf(now)),
        countDueRemediation(db, now),
        nextRemediationAt(db, now),
        // The cue is extra: a failed count leaves it off rather than failing the wird.
        countSecondLooks(db, now).catch((error) => {
          console.warn("[Hifz] Second looks failed to load:", error);
          return { due: 0, nextAt: null, offeredAt: null };
        }),
      ]);
      const monthly = next ? await monthlyCheckDueFor(db, next.cards, now) : false;
      if (looks.offeredAt) nextBoundary = Math.min(nextBoundary, looks.offeredAt.getTime());
      // A half page or seam on its 10-minute step becomes work left when it comes due.
      if (nextRemediation) nextBoundary = Math.min(nextBoundary, nextRemediation.getTime());
      // A page's learning step comes back as a task once it is within the review learn-ahead window.
      if (next?.nextStepAt) nextBoundary = Math.min(nextBoundary, next.nextStepAt.getTime() - REVIEW_LEARN_AHEAD_MS);
      if (load !== latest.current) return;
      setWird(next);
      setInboxCount(inbox + remediation);
      setRemediationDue(remediation);
      setMonthlyCheckDue(monthly);
      setSecondLooksDue(next ? looks.due : 0);
      setNextLookAt(next ? looks.nextAt : null);
    } catch (error) {
      console.warn("[Hifz] Today's wird failed to load:", error);
      if (load === latest.current) setWird((current) => current ?? null);
    } finally {
      if (load === latest.current) setBoundary(nextBoundary);
    }
  }, [db]);

  // A screen behind another (Home behind a review) skips events: each grade would otherwise reload
  // history it cannot show. Focus always refreshes, so nothing is missed. The session's end refreshes
  // it once even behind (B3-FIX H1), so Home is current before Done or Back shows it again.
  const focused = useRef(false);
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      refresh();
      return () => {
        focused.current = false;
      };
    }, [refresh]),
  );
  const refreshIfFocused = useCallback(() => {
    if (focused.current) refresh();
  }, [refresh]);
  const onBoundaryRef = useRef(onBoundary);
  onBoundaryRef.current = onBoundary;
  const boundaryReached = useCallback(() => {
    if (!focused.current) return;
    refresh();
    onBoundaryRef.current?.();
  }, [refresh]);
  useEffect(() => subscribeReviewActivity(refreshIfFocused), [refreshIfFocused]);
  useEffect(() => subscribeSessionSettled(refresh), [refresh]);
  useEffect(() => subscribeHabitChanged(refreshIfFocused), [refreshIfFocused]);
  useEffect(
    () =>
      subscribeSyncCompleted(({ pulled }) => {
        if (pulled > 0) refreshIfFocused();
      }),
    [refreshIfFocused],
  );
  useDayBoundaryRefresh(boundary, boundaryReached);

  return { wird, inboxCount, remediationDue, monthlyCheckDue, secondLooksDue, nextLookAt, refresh };
}
