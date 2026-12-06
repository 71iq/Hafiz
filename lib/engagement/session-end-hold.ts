/**
 * GR2-03: the session end's card fills before the background work the last grade sets off. A grade
 * starts the reminder replan and the widget timeline after a short settle, and both read the whole
 * review history. On one SQLite connection they queued ahead of the card's own reads, so the
 * celebration waited for work nobody was looking at. SessionHabitCards holds that work while its
 * card loads; the replan and the widget publish wait here, then run as before.
 *
 * A hold is released once the card has rendered, when the session end unmounts, when the app leaves
 * the foreground, or after MAX_HOLD_MS at the latest, so a stuck read can never stop the reminders.
 * Leaving the foreground releases at once: the OS can freeze JS before the timer fires, and a replan
 * that never ran would leave today's wird reminder in place after the wird was done.
 */
import { AppState, type NativeEventSubscription } from "react-native";

export const MAX_HOLD_MS = 20_000;

/** Work waiting for its holds to clear. */
type Gate = { holds: number; waiters: (() => void)[] };
/** The reminder replan and the widget publish. */
const background: Gate = { holds: 0, waiters: [] };
/** B3-FIX D: only the post-session refresh (noteSessionEnded), which waits for both gates. */
const settle: Gate = { holds: 0, waiters: [] };
const releases = new Set<() => void>();
let appState: NativeEventSubscription | null = null;

function watchAppState() {
  if (appState) return;
  appState = AppState.addEventListener("change", (state) => {
    if (state !== "background" && state !== "inactive") return;
    for (const release of [...releases]) release();
  });
}

function unwatchAppState() {
  if (releases.size > 0 || !appState) return;
  appState.remove();
  appState = null;
}

function wake(gate: Gate) {
  if (gate.holds > 0) return;
  const ready = gate.waiters;
  gate.waiters = [];
  for (const run of ready) {
    try {
      run();
    } catch (error) {
      console.warn("[Engagement] Held background work failed to start:", error);
    }
  }
}

function hold(gate: Gate, maxMs: number): () => void {
  gate.holds += 1;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    clearTimeout(timer);
    releases.delete(release);
    unwatchAppState();
    gate.holds -= 1;
    wake(gate);
  };
  const timer = setTimeout(release, maxMs);
  releases.add(release);
  watchAppState();
  return release;
}

function runAfter(gate: Gate, work: () => void): void {
  if (gate.holds === 0) work();
  else gate.waiters.push(work);
}

/** Holds the background work; the returned function releases it, and only the first call counts. */
export function holdBackgroundWork(maxMs: number = MAX_HOLD_MS): () => void {
  return hold(background, maxMs);
}

/**
 * B3-FIX D: holds only the refresh after the session end, for reads the end screen still makes once
 * its card has rendered. The replan and the widget publish do not wait for it. Same release rules.
 */
export function holdSessionSettle(maxMs: number = MAX_HOLD_MS): () => void {
  return hold(settle, maxMs);
}

/** Resolves at once when nothing holds the background work, else when the last hold is released. */
export function afterHeldWork(): Promise<void> {
  return new Promise((resolve) => runAfter(background, resolve));
}

/** Runs `work` now when nothing holds the background work, else once the last hold is released. */
export function runAfterHeldWork(work: () => void): void {
  runAfter(background, work);
}

/** Runs `work` once neither the background work nor the end screen's reads are held. */
function whenBothClear(work: () => void): void {
  runAfter(background, () => {
    if (settle.holds === 0) work();
    else runAfter(settle, () => whenBothClear(work));
  });
}

const settledListeners = new Set<() => void>();
let settlePending = false;

/**
 * B3-FIX H1: a session screen reached its end screen. Home stays mounted behind a session and skips
 * each grade's reload, so it used to show the day before the session for a moment after Done or Back.
 * Once the session end's held work is done (its card rendered and its celebrations written, so Home
 * never reads a moment the session end is about to record), each subscriber refreshes once. Several
 * ends before that coalesce into one refresh.
 */
export function noteSessionEnded(): void {
  if (settlePending) return;
  settlePending = true;
  whenBothClear(() => {
    settlePending = false;
    for (const listener of [...settledListeners]) {
      try {
        listener();
      } catch (error) {
        console.warn("[Engagement] A refresh after the session end failed to start:", error);
      }
    }
  });
}

/** Called once per noteSessionEnded, after the held work, even while the subscriber is not in front. */
export function subscribeSessionSettled(listener: () => void): () => void {
  settledListeners.add(listener);
  return () => {
    settledListeners.delete(listener);
  };
}

/** How long after a post-session refresh a screen's focus reload is still skipped (B3-FIX D). */
export const SETTLED_FRESH_MS = 60_000;

export type SettledFreshness = Readonly<{
  /** The refresh after the session end finished while the screen was behind it. */
  mark: () => void;
  /** A change the screen listens to arrived while it was behind, or it lost focus. */
  clear: () => void;
  /** On focus: true, once, when the focus reload can be skipped. */
  take: () => boolean;
}>;

/**
 * B3-FIX D: Home reloads once behind the session end (noteSessionEnded), then again on focus when the
 * user taps Done, so the same reads ran twice. A focus within SETTLED_FRESH_MS of a refresh that
 * finished behind the session, on the same day and with no other change since, skips its reload.
 */
export function settledFreshness(freshMs: number = SETTLED_FRESH_MS): SettledFreshness {
  let fresh: { at: number; day: string } | null = null;
  return {
    mark: () => {
      const now = new Date();
      fresh = { at: now.getTime(), day: now.toDateString() };
    },
    clear: () => {
      fresh = null;
    },
    take: () => {
      const last = fresh;
      fresh = null;
      const now = new Date();
      return last !== null && now.getTime() - last.at <= freshMs && now.toDateString() === last.day;
    },
  };
}
