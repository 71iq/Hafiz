type Listener = () => void;
const listeners = new Set<Listener>();

/** Called by a reschedule run that scheduled or cancelled a reminder (lib/notifications/schedule.ts). */
export function notifyRemindersRescheduled(): void {
  for (const listener of listeners) listener();
}

/**
 * Called after a run that scheduled or cancelled a reminder, so the widget can move its change
 * points onto the new reminder times (engagement 4.3). Returns the unsubscribe function.
 */
export function subscribeRemindersRescheduled(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
