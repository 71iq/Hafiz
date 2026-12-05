/**
 * GR2-03: the session end's card fills before the background work the last grade sets off. A grade
 * starts the reminder replan and the widget timeline after a short settle, and both read the whole
 * review history. On one SQLite connection they queued ahead of the card's own reads, so the
 * celebration waited for work nobody was looking at. SessionHabitCards holds that work while its
 * card loads; the replan and the widget publish wait here, then run as before.
 *
 * A hold is released once the card has rendered, when the session end unmounts, or after
 * MAX_HOLD_MS at the latest, so a stuck read can never stop the reminders.
 */
export const MAX_HOLD_MS = 20_000;

let holds = 0;
let waiters: (() => void)[] = [];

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
    holds -= 1;
    wake();
  };
  const timer = setTimeout(release, maxMs);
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
