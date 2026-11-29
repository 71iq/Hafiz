import * as BackgroundTask from "expo-background-task";
import * as TaskManager from "expo-task-manager";
import { useAuthStore } from "@/lib/auth/store";
import { openSharedDatabase } from "@/lib/database/provider";
import {
  backgroundIntervalMinutes,
  ENGAGEMENT_TASK,
  runEngagementBackgroundWork,
} from "@/lib/engagement/background";
import { lockOwner } from "@/lib/engagement/lock";
import { pruneEngagementLog } from "@/lib/engagement/log";
import { settleHabitDays } from "@/lib/habit/queries";
import { rescheduleRemindersHoldingLock } from "@/lib/notifications/schedule";
import { readUiLanguage } from "@/lib/notifications/settings";
import { isSupabaseConfigured } from "@/lib/supabase";
import { runBackgroundSync } from "@/lib/sync/useSync";
import { publishWidgetInBackground } from "@/lib/widget/publish";

/**
 * Engagement 3.13: the periodic work, defined when the entry module (index.ts) loads, so a headless
 * start by WorkManager finds it before React renders anything. It never writes a wird day.
 */
async function runPeriodicWork(): Promise<void> {
  const { db, release } = await openSharedDatabase();
  try {
    const language = await readUiLanguage(db).catch(() => "en" as const);
    const result = await runEngagementBackgroundWork(
      db,
      {
        pull: async () => {
          if (!isSupabaseConfigured()) return;
          // A headless start has no screen that restored the session yet.
          await useAuthStore.getState().initialize();
          await runBackgroundSync(db);
        },
        settle: () => settleHabitDays(db),
        replan: () => rescheduleRemindersHoldingLock(db, { language }),
        publishWidget: () => publishWidgetInBackground(db),
        prune: () => pruneEngagementLog(db),
      },
      { owner: lockOwner("background") },
    );
    if (result.outcome === "done" && result.failed.length > 0) throw new Error(`failed: ${result.failed.join(", ")}`);
  } finally {
    release();
  }
}

TaskManager.defineTask(ENGAGEMENT_TASK, async () => {
  try {
    await runPeriodicWork();
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch (error) {
    console.warn("[Engagement] Periodic work failed:", error);
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

/**
 * 3.13: registers the periodic work, or registers it again when the interval it needs changed (24 h,
 * or 2 h while a link exists). Android also registers it natively at process start
 * (EngagementWork.kt). Links do not exist yet (WP-21), so the interval is daily. On iOS it is best
 * effort.
 */
export async function ensureEngagementBackgroundTask(linkCount = 0): Promise<void> {
  if ((await BackgroundTask.getStatusAsync()) !== BackgroundTask.BackgroundTaskStatus.Available) return;
  const interval = backgroundIntervalMinutes(linkCount);
  const registered = (await TaskManager.getRegisteredTasksAsync()).find((task) => task.taskName === ENGAGEMENT_TASK);
  const current = (registered?.options as { minimumInterval?: unknown } | undefined)?.minimumInterval;
  if (registered && current === interval) return;
  // Re-registering with new options keeps the old schedule, so a changed interval starts over.
  if (registered) await BackgroundTask.unregisterTaskAsync(ENGAGEMENT_TASK);
  await BackgroundTask.registerTaskAsync(ENGAGEMENT_TASK, { minimumInterval: interval });
}

// Registered when the entry module loads, on every start, headless ones included: it does nothing
// when the task is already registered with the interval it needs.
ensureEngagementBackgroundTask().catch((error: unknown) => {
  console.warn("[Engagement] Could not register the periodic work:", error);
});
