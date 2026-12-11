import type { AppDatabase } from "@/lib/database/types";
import type { SessionResult } from "@/lib/engagement/session-end";
import type { WirdProgressEvent } from "@/lib/habit/queries";
import type { UIStrings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";
import { formatClockMinutesForDisplay } from "@/lib/notifications/clock";
import { loadReviewSittingAhead } from "@/lib/notifications/review-today";
import { readReminderPrefs } from "@/lib/notifications/settings";
import { prayerLabel } from "@/lib/notifications/templates";
import type { ReminderAnchor } from "@/lib/notifications/types";
import { useAsyncValue } from "@/lib/ui/use-async-load";

/** What a session screen passes: its strongest wird event, the overview after it, and how it went. */
export type SessionHabitInput = SessionResult;

const EVENT_RANK: Record<Exclude<WirdProgressEvent["kind"], "none">, number> = {
  minimum_met: 1,
  made_up: 2,
  earned_back: 3,
};

/** Keep the most notable event of a session for its summary. */
export function strongerWirdEvent(
  current: SessionHabitInput["event"],
  next: WirdProgressEvent,
): SessionHabitInput["event"] {
  if (next.kind === "none") return current;
  if (!current || EVENT_RANK[next.kind] >= EVENT_RANK[current.kind]) return next;
  return current;
}

/**
 * STR-20's next version is the tomorrow intention, one of the session end's offers (7.2, D-55), so
 * Done keeps its own text.
 */
export function showsCommitment(_input: SessionResult): boolean {
  return false;
}

/**
 * STR-20 (before v4): the label Done carried, naming when the person comes back. Kept for the session
 * screens that still read it; showsCommitment no longer asks for it.
 */
export function useCommitmentLabel(
  db: AppDatabase,
  s: UIStrings,
  language: "en" | "ar",
  sessionResult?: unknown,
): string {
  const review = useAsyncValue<ReminderAnchor | null>(
    sessionResult === null ? null : "review",
    () => loadReviewSittingAhead(db),
    null,
    "[Habit] Could not read the second sitting:",
    db,
    sessionResult,
  );
  const anchor = useAsyncValue<ReminderAnchor | null>(
    "anchor",
    async () => (await readReminderPrefs(db)).anchor,
    null,
    "[Habit] Could not read the reminder anchor:",
    db,
  );
  if (review) {
    return review.kind === "prayer"
      ? interpolate(s.habitCommitReviewAfter, { prayer: prayerLabel(review.prayer, language) })
      : interpolate(s.habitCommitReviewAt, { time: formatClockMinutesForDisplay(review.minutes, language) });
  }
  if (!anchor) return s.habitCommitTomorrow;
  return anchor.kind === "prayer"
    ? interpolate(s.habitCommitTomorrowAfter, { prayer: prayerLabel(anchor.prayer, language) })
    : interpolate(s.habitCommitTomorrowAt, { time: formatClockMinutesForDisplay(anchor.minutes, language) });
}
