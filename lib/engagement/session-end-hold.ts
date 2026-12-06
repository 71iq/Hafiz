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

let holds = 0;
let waiters: (() => void)[] = [];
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

function wake() {
  if (holds > 0) return;
  const ready = waiters;
  waiters = [];
  for (const run of ready) {
    try {
      run();
    } catch (error) {
      console.warn("[Engagement] Held background work failed to start:", error);
    }
  }
}

/** Holds the background work; the returned function releases it, and only the first call counts. */
export function holdBackgroundWork(maxMs: number = MAX_HOLD_MS): () => void {
  holds += 1;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    clearTimeout(timer);
    releases.delete(release);
    unwatchAppState();
    holds -= 1;
    wake();
  };
  const timer = setTimeout(release, maxMs);
  releases.add(release);
  watchAppState();
  return release;
}

/** Resolves at once when nothing holds the background work, else when the last hold is released. */
export function afterHeldWork(): Promise<void> {
  if (holds === 0) return Promise.resolve();
  return new Promise((resolve) => waiters.push(resolve));
}

/** Runs `work` now when nothing holds the background work, else once the last hold is released. */
export function runAfterHeldWork(work: () => void): void {
  if (holds === 0) work();
  else waiters.push(work);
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
  runAfterHeldWork(() => {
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
