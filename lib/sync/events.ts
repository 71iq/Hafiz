export type SyncCompletedSummary = {
  pushed: number;
  pulled: number;
  accountRestored?: boolean;
  localDataReplaced?: boolean;
  /** This sync finished the account's restore on this device, with or without remote data. */
  restoreCompleted?: boolean;
};

/** True when a completed sync may have changed the local database rows a screen displays. */
export function syncChangedLocalData(summary: SyncCompletedSummary): boolean {
  return (
    summary.pulled > 0 ||
    Boolean(summary.localDataReplaced || summary.accountRestored || summary.restoreCompleted)
  );
}

type Listener = (summary: SyncCompletedSummary) => void;

const listeners = new Set<Listener>();

export function emitSyncCompleted(summary: SyncCompletedSummary) {
  for (const listener of [...listeners]) listener(summary);
}

export function subscribeSyncCompleted(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

type PulledListener = () => void;
const pulledListeners = new Set<PulledListener>();

/**
 * An ordinary sync run finished for the current account, whether or not it moved rows. A link post
 * waits for this run's first sync pull (lib/engagement/links-load.ts), and a run that moves nothing
 * announces no sync-completed event, so this is how the link pull learns the copy is current.
 */
export function emitSyncPulled() {
  for (const listener of [...pulledListeners]) listener();
}

export function subscribeSyncPulled(listener: PulledListener) {
  pulledListeners.add(listener);
  return () => {
    pulledListeners.delete(listener);
  };
}

type QueuedListener = () => void;
const queuedListeners = new Set<QueuedListener>();

/** A local change was queued for sync; the sync hook pushes it shortly after. */
export function emitSyncQueued() {
  for (const listener of [...queuedListeners]) listener();
}

export function subscribeSyncQueued(listener: QueuedListener) {
  queuedListeners.add(listener);
  return () => {
    queuedListeners.delete(listener);
  };
}
