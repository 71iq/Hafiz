package com.anonymous.hafiz.widget

import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import expo.modules.notifications.notifications.model.NotificationContent
import expo.modules.notifications.notifications.model.NotificationRequest
import expo.modules.notifications.notifications.triggers.DateTrigger
import expo.modules.notifications.service.delegates.ExpoPresentationDelegate
import expo.modules.notifications.service.delegates.ExpoSchedulingDelegate
import org.json.JSONObject
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * Engagement 2.8.1, D-40: Later from a reminder's action and from the widget's chip, with Hafiz closed.
 * The expo-notifications patch sends a reminder's `later` action here (ACTION_LATER), and the widget's
 * chip sends ACTION_WIDGET. The receiver takes today's Later from the offer JavaScript left
 * (LaterStore), raises the gate `wird:<date>` to the Later time plus 30 minutes, builds a
 * NotificationRequest from the pre-rendered text and schedules it with expo-notifications' own
 * scheduling delegate, so the tap, boot rescheduling and the response flow through expo-notifications
 * like any reminder. It cancels the reminders the caps drop for it, takes the reminder it was asked
 * from out of the tray, shows "Later: {{time}}" on the widget, and logs the Later for the next
 * JavaScript run.
 *
 * A tap often starts Hafiz's process cold, and on a slow phone that start uses much of Android's
 * broadcast deadline. So the alarm is set in this process, on the receiver's own thread, before the
 * widget re-renders: NotificationsService.schedule would send a second broadcast, and the WidgetWork
 * executor may hold a render queued ahead of the tap. If Android stops the process during the render,
 * the Later is already set.
 *
 * Not exported: the patch's action and the chip are explicit broadcasts from this app.
 */
class HafizLaterReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val pending = goAsync()
    val app = context.applicationContext
    work.execute {
      try {
        handle(app, intent)
      } catch (error: Exception) {
        WidgetLog.failure("later", error)
      }
      // The widget's note or dropped chip comes after the Later is set.
      WidgetWork.executor.execute {
        try {
          WidgetWork.refresh(app)
        } catch (error: Exception) {
          WidgetLog.failure("later", error)
        } finally {
          pending.finish()
        }
      }
    }
  }

  private fun handle(context: Context, intent: Intent) {
    val now = System.currentTimeMillis()
    val fromWidget = intent.action == ACTION_WIDGET
    // Also guard a previously rendered chip or a host that omits its category.
    if (fromWidget && context.getSystemService(KeyguardManager::class.java)?.isDeviceLocked != false) return
    val identifier = if (fromWidget) null else intent.getStringExtra(EXTRA_IDENTIFIER)
    val data = intent.getStringExtra(EXTRA_DATA)?.let { text -> try { JSONObject(text) } catch (_: Exception) { null } }
    if (!fromWidget && data?.optString("source") != "hafiz-reminder") return
    val postedAt = identifier?.let { postTimeOf(context, it) }
    val taken = LaterStore.take(
      context,
      now,
      source = if (fromWidget) "widget" else "notification",
      notificationDate = data?.optString("localDate")?.takeIf { it.isNotEmpty() },
      fromLogId = data?.optString("logId")?.takeIf { it.isNotEmpty() },
      postedAt = postedAt,
    )
    if (taken == null) {
      // Nothing to move to (2.8.1 "not offered when no point remains"): the reminder stays without its
      // Later button, and the widget drops a chip that no longer applies.
      Log.i(TAG, "no Later point")
      if (identifier != null) dropLaterAction(context, identifier, data?.optString("logId")?.takeIf { it.isNotEmpty() })
      return
    }
    val choice = taken.choice
    val content = NotificationContent.Builder()
      .setTitle(choice.title)
      .setText(choice.body)
      .setBody(taken.data)
      .setAutoDismiss(true)
      .build()
    val scheduling = ExpoSchedulingDelegate(context)
    scheduling.scheduleNotification(NotificationRequest(taken.osId, content, DateTrigger(LaterStore.CHANNEL_ID, choice.at)))
    if (choice.drops.isNotEmpty()) scheduling.removeScheduledNotifications(choice.drops)
    // NOT-05b: the follow-up replaces the reminder it was asked from.
    if (identifier != null) ExpoPresentationDelegate(context).dismissNotifications(listOf(identifier))
    Log.i(TAG, "Later set for ${choice.at}, ${choice.drops.size} dropped")
  }

  /**
   * The Later button was planned while a point remained; once none does, a tap reposts the reminder
   * without it, silently, so the button never sits there doing nothing. Hafiz reminders carry only the
   * Later action (platform.native.ts CATEGORY_ID). A repost gives the notification a new post time,
   * so the original one is logged first for the reliability card (3.13), which keeps the first.
   */
  private fun dropLaterAction(context: Context, identifier: String, logId: String?) {
    try {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      val active = manager.activeNotifications.firstOrNull { it.tag == identifier } ?: return
      val notification = active.notification
      if (notification.actions.isNullOrEmpty()) return
      if (logId != null) LaterStore.notePosted(context, logId, active.postTime)
      notification.actions = null
      notification.flags = notification.flags or Notification.FLAG_ONLY_ALERT_ONCE
      manager.notify(active.tag, active.id, notification)
      Log.i(TAG, "Later button removed")
    } catch (error: Exception) {
      WidgetLog.failure("later", error)
    }
  }

  /** When Android posted the reminder the action came from, for the reliability card (3.13). */
  private fun postTimeOf(context: Context, identifier: String): Long? = try {
    (context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
      .activeNotifications.firstOrNull { it.tag == identifier }?.postTime
  } catch (_: Exception) {
    null
  }

  companion object {
    private const val TAG = "HafizLater"
    /** One thread for taps, so two quick taps take one Later; never queued behind a widget render. */
    private val work: ExecutorService = Executors.newSingleThreadExecutor { runnable ->
      Thread(runnable, "HafizLater").apply { isDaemon = true }
    }
    /** The patch's broadcast for a reminder's `later` action (patches/expo-notifications+55.0.27.patch). */
    const val ACTION_LATER = "com.anonymous.hafiz.action.LATER"
    const val ACTION_WIDGET = "com.anonymous.hafiz.action.LATER_WIDGET"
    const val EXTRA_IDENTIFIER = "identifier"
    const val EXTRA_DATA = "data"
  }
}
