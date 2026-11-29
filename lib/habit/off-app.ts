import { addDays, type LocalDate } from "@/lib/habit/dates";
import type { HabitSnapshot } from "@/lib/habit/snapshot";
import { OFF_APP_PREFIX } from "@/lib/habit/types";

/**
 * Engagement spec v4, D-16 and 6.2: "I did my wird away from Hafiz". One tap stages the entry and
 * shows an 8-second undo toast. Nothing is written until the toast expires or the app leaves the
 * foreground, so an undo leaves no trace: an earned status never falls once it is stored or synced.
 *
 * The committed row carries `source_session_id = '!offapp:' + uuid`. `!` sorts below every
 * character of a real session id, so on an equal status a real session from any device wins the
 * tie in both merges (lib/habit/merge.ts and private.merge_habit_day). The Board and public activity
 * leave these days out (D-62); the streak and wird days count them.
 */
export { OFF_APP_PREFIX };

/** D-16: the undo toast's hold time, and the delay before the entry is written. */
export const OFF_APP_UNDO_MS = 8_000;

export function offAppSessionId(uuid: string): string {
  return `${OFF_APP_PREFIX}${uuid}`;
}

export function isOffAppSessionId(id: string | null | undefined): boolean {
  return typeof id === "string" && id.startsWith(OFF_APP_PREFIX);
}

export type OffAppTarget = "today" | "yesterday";

export type OffAppTargets = Readonly<{
  /** Today, while today is not yet a wird day. */
  today: LocalDate | null;
  /** Yesterday, while its make-up window is open. */
  yesterday: LocalDate | null;
}>;

/**
 * D-16: the dates an entry can be made for now. Today while it is not done (a rest, excused or
 * paused day can still become a wird day), and yesterday while it can be made up. Nothing without
 * a plan, and nothing for a date an entry is already waiting to commit.
 */
export function offAppTargets(
  snapshot: Pick<HabitSnapshot, "today" | "streak">,
  { hasPlan, staged = null }: { hasPlan: boolean; staged?: LocalDate | null },
): OffAppTargets {
  if (!hasPlan) return { today: null, yesterday: null };
  const today = snapshot.today;
  const yesterday = addDays(today, -1);
  return {
    today: snapshot.streak.todayStatus !== "done" && staged !== today ? today : null,
    yesterday: snapshot.streak.makeUpPending && staged !== yesterday ? yesterday : null,
  };
}

export type OffAppEntry = Readonly<{
  /** The uuid part of the session id. */
  id: string;
  date: LocalDate;
  target: OffAppTarget;
  /** Writes the entry. Called once, when the toast expires or the app leaves the foreground. */
  commit: () => Promise<void>;
}>;

type Timer = unknown;

export type OffAppQueueDeps = Readonly<{
  setTimer: (run: () => void, ms: number) => Timer;
  clearTimer: (timer: Timer) => void;
  /** Calls `run` whenever the app leaves the foreground; returns the unsubscribe. */
  onBackground?: (run: () => void) => () => void;
  onError?: (error: unknown) => void;
}>;

export type OffAppQueue = Readonly<{
  /** Stage an entry. One waits at a time: staging another commits the waiting one first. */
  stage: (entry: OffAppEntry) => void;
  /** Drop the waiting entry before it is written. Returns whether one was dropped. */
  undo: (id: string) => boolean;
  /** Write the waiting entry now. */
  flush: () => Promise<void>;
  pending: () => OffAppEntry | null;
  /** Called after every change of the waiting entry and after each commit settles. */
  subscribe: (listener: () => void) => () => void;
}>;

export function createOffAppQueue(deps: OffAppQueueDeps): OffAppQueue {
  let waiting: { entry: OffAppEntry; timer: Timer } | null = null;
  let unsubscribeBackground: (() => void) | null = null;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };

  const release = () => {
    unsubscribeBackground?.();
    unsubscribeBackground = null;
  };

  const flush = async () => {
    const current = waiting;
    if (!current) return;
    waiting = null;
    deps.clearTimer(current.timer);
    release();
    notify();
    try {
      await current.entry.commit();
    } catch (error) {
      deps.onError?.(error);
    } finally {
      notify();
    }
  };

  return {
    stage(entry) {
      if (waiting) void flush();
      const timer = deps.setTimer(() => void flush(), OFF_APP_UNDO_MS);
      waiting = { entry, timer };
      unsubscribeBackground = deps.onBackground?.(() => void flush()) ?? null;
      notify();
    },
    undo(id) {
      if (!waiting || waiting.entry.id !== id) return false;
      deps.clearTimer(waiting.timer);
      waiting = null;
      release();
      notify();
      return true;
    },
    flush,
    pending: () => waiting?.entry ?? null,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
