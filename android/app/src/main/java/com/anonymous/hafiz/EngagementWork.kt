package com.anonymous.hafiz

import android.content.Context
import android.util.Log
import expo.modules.interfaces.taskManager.TaskServiceProviderHelper

/**
 * Engagement 3.13, D-19: registers the periodic engagement task with expo-background-task from
 * Application.onCreate, so the work exists after an update or a reboot before any JavaScript runs on
 * the new version. The package-replaced and boot broadcasts that the widget and expo-notifications
 * receive start the process, which runs onCreate.
 *
 * Creating the task service restores a task JavaScript registered before; when there is none, this
 * registers it with the same name and options lib/engagement/background-task.native.ts uses. The
 * consumer class is looked up by name so this file needs no compile-time link to the module.
 */
object EngagementWork {
  /** Must equal ENGAGEMENT_TASK in lib/engagement/background.ts. */
  const val TASK_NAME = "hafiz-engagement-periodic"

  /** Must equal DAILY_INTERVAL_MINUTES in lib/engagement/background.ts. */
  private const val DAILY_INTERVAL_MINUTES = 24 * 60

  private const val CONSUMER = "expo.modules.backgroundtask.BackgroundTaskConsumer"
  private const val TAG = "HafizEngagementWork"

  fun ensureRegistered(context: Context) {
    try {
      val service = TaskServiceProviderHelper.getTaskServiceImpl(context.applicationContext) ?: run {
        Log.w(TAG, "no task service")
        return
      }
      // A bare app's task scope and app URL are both its package name (expo-constants, TaskManagerInternalModule).
      val scope = context.packageName
      if (service.hasRegisteredTask(TASK_NAME, scope)) return
      service.registerTask(
        TASK_NAME,
        scope,
        scope,
        Class.forName(CONSUMER),
        mapOf<String, Any>("minimumInterval" to DAILY_INTERVAL_MINUTES),
      )
      Log.i(TAG, "registered")
    } catch (error: Throwable) {
      // Never stop the app from starting; JavaScript registers the task again on the next open.
      Log.w(TAG, "register failed: ${error.javaClass.simpleName}")
    }
  }
}
