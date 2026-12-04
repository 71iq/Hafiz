/**
 * Engagement 3.13: web has no periodic work. Reminders on web are the Home banner (3.15), and the
 * background task module is never loaded there.
 */
export async function ensureEngagementBackgroundTask(_linkCount = 0): Promise<void> {}
