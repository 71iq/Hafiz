package com.anonymous.hafiz.widget

import android.app.ActivityManager
import android.app.AlarmManager
import android.app.ApplicationExitInfo
import android.app.PendingIntent
import android.app.usage.UsageStatsManager
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.WritableMap

/**
 * The widget bridge (lib/widget/platform.android.ts). A legacy module, so it needs no codegen; React
 * Native's interop layer exposes it under the new architecture. Every method runs on the widget
 * executor, so publishing never races a render.
 */
class HafizWidgetModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
  private val sounds = ZaytSounds(reactContext)
  private val placementListener: () -> Unit = {
    val context = reactApplicationContext
    if (context.hasActiveReactInstance()) context.emitDeviceEvent(PLACEMENT_EVENT, null)
  }

  override fun getName(): String = NAME

  override fun initialize() {
    super.initialize()
    reactApplicationContext.addLifecycleEventListener(sounds)
    WidgetEvents.register(placementListener)
  }

  override fun invalidate() {
    reactApplicationContext.removeLifecycleEventListener(sounds)
    sounds.dispose()
    WidgetEvents.unregister(placementListener)
    super.invalidate()
  }

  @ReactMethod
  fun audioContext(promise: Promise) {
    promise.resolve(Arguments.createMap().apply {
      putInt("ringerMode", sounds.ringerMode())
      putBoolean("musicActive", sounds.musicActive())
    })
  }

  @ReactMethod
  fun playZaytSound(id: String, kind: String, promise: Promise) = sounds.play(id, kind, promise)

  @ReactMethod
  fun stopZaytSound(id: String) = sounds.cancel(id)

  private fun placementMap(): WritableMap {
    val placement = WidgetWork.placement(reactApplicationContext)
    return Arguments.createMap().apply {
      putInt("small", placement.small)
      putInt("medium", placement.medium)
    }
  }

  @ReactMethod
  fun publishTimeline(json: String, promise: Promise) = publish(json, false, promise)

  @ReactMethod
  fun publishCelebration(json: String, promise: Promise) = publish(json, true, promise)

  /**
   * Engagement 4.10: the Zayt widget's timeline and the "Today's page" timeline (null without a
   * plan) in one store and one render. A timeline that does not pass clears both.
   */
  @ReactMethod
  fun publishWithPage(json: String, pageJson: String?, celebrate: Boolean, promise: Promise) =
    publish(json, celebrate, promise, page = true, pageJson = pageJson)

  private fun publish(json: String, celebrate: Boolean, promise: Promise, page: Boolean = false, pageJson: String? = null) {
    val context = reactApplicationContext.applicationContext
    WidgetWork.executor.execute {
      try {
        val timeline = try {
          if (pageJson != null) PageWidgetTimelineParser.parse(pageJson)
          WidgetTimelineParser.parse(json)
        } catch (error: InvalidTimelineException) {
          WidgetLog.reason("publish", error.reason)
          WidgetStore.deleteTimeline(context)
          WidgetStore.deletePage(context)
          WidgetWork.refresh(context)
          promise.reject(E_INVALID, error.reason)
          return@execute
        }
        WidgetStore.save(context, json, timeline)
        if (page) WidgetStore.savePage(context, pageJson)
        WidgetWork.refresh(context, celebrate)
        promise.resolve(placementMap())
      } catch (error: Exception) {
        WidgetLog.failure("publish", error)
        promise.reject(E_FAILED, error.javaClass.simpleName)
      }
    }
  }

  /**
   * Engagement 4.3 and 4.7: renders the stored timeline again without publishing, so an entry whose
   * change point moved onto a notification shows when that notification arrives.
   */
  @ReactMethod
  fun refreshNow(promise: Promise) {
    val context = reactApplicationContext.applicationContext
    WidgetWork.executor.execute {
      try {
        WidgetWork.refresh(context)
        promise.resolve(null)
      } catch (error: Exception) {
        WidgetLog.failure("refreshNow", error)
        promise.reject(E_FAILED, error.javaClass.simpleName)
      }
    }
  }

  /**
   * Engagement 2.8.1, D-40: today's Later offer for HafizLaterReceiver, or null for none, written at
   * each replan. `readAt` is when that run read the receiver's log. The widget re-renders, since the
   * Later chip depends on it.
   */
  @ReactMethod
  fun setLaterOffer(json: String?, readAt: Double, promise: Promise) {
    val context = reactApplicationContext.applicationContext
    WidgetWork.executor.execute {
      try {
        LaterStore.saveOffer(context, json, readAt.toLong())
        WidgetWork.refresh(context)
        promise.resolve(null)
      } catch (error: Exception) {
        WidgetLog.failure("laterOffer", error)
        promise.reject(E_FAILED, error.javaClass.simpleName)
      }
    }
  }

  /** The Later reminders HafizLaterReceiver scheduled since the last acknowledgement, as JSON. */
  @ReactMethod
  fun readLaterLog(promise: Promise) {
    val context = reactApplicationContext.applicationContext
    WidgetWork.executor.execute {
      try {
        promise.resolve(LaterStore.readLog(context))
      } catch (error: Exception) {
        promise.reject(E_FAILED, error.javaClass.simpleName)
      }
    }
  }

  @ReactMethod
  fun ackLaterLog(logIds: ReadableArray, promise: Promise) {
    val context = reactApplicationContext.applicationContext
    val ids = (0 until logIds.size()).mapNotNull { logIds.getString(it) }.toSet()
    WidgetWork.executor.execute {
      try {
        LaterStore.ackLog(context, ids)
        promise.resolve(null)
      } catch (error: Exception) {
        promise.reject(E_FAILED, error.javaClass.simpleName)
      }
    }
  }

  /** Update the presentation gate after a completion, pause, or same-day correction. */
  @ReactMethod
  fun setNotificationDayCoverage(date: String, until: Double, allowMakeUp: Boolean, promise: Promise) {
    val context = reactApplicationContext.applicationContext
    WidgetWork.executor.execute {
      try {
        LaterStore.setDayCoverage(context, date, until.toLong(), allowMakeUp)
        promise.resolve(null)
      } catch (error: Exception) {
        promise.reject(E_FAILED, error.javaClass.simpleName)
      }
    }
  }

  @ReactMethod
  fun clearTimeline(promise: Promise) {
    val context = reactApplicationContext.applicationContext
    WidgetWork.executor.execute {
      try {
        WidgetStore.deleteTimeline(context)
        WidgetStore.deletePage(context)
        WidgetWork.refresh(context)
        promise.resolve(null)
      } catch (error: Exception) {
        WidgetLog.failure("clear", error)
        promise.reject(E_FAILED, error.javaClass.simpleName)
      }
    }
  }

  @ReactMethod
  fun getPlacement(promise: Promise) {
    WidgetWork.executor.execute {
      try {
        promise.resolve(placementMap())
      } catch (error: Exception) {
        promise.reject(E_FAILED, error.javaClass.simpleName)
      }
    }
  }

  @ReactMethod
  fun canRequestPin(promise: Promise) {
    WidgetWork.executor.execute {
      try {
        promise.resolve(pinSupported())
      } catch (error: Exception) {
        promise.reject(E_FAILED, error.javaClass.simpleName)
      }
    }
  }

  @ReactMethod
  fun requestPin(kind: String, promise: Promise) {
    val context = reactApplicationContext.applicationContext
    WidgetWork.executor.execute {
      try {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || !pinSupported() || (kind != "small" && kind != "medium")) {
          promise.resolve(false)
          return@execute
        }
        val provider = ComponentName(
          context,
          if (kind == "small") HafizWidgetSmallProvider::class.java else HafizWidgetMediumProvider::class.java,
        )
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or
          (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0)
        // Explicit, and mutable because the system adds EXTRA_APPWIDGET_ID to it.
        val callback = PendingIntent.getBroadcast(
          context,
          if (kind == "small") REQUEST_PIN_SMALL else REQUEST_PIN_MEDIUM,
          Intent(context, HafizWidgetSystemReceiver::class.java).setAction(HafizWidgetSystemReceiver.ACTION_PINNED),
          flags,
        )
        val extras = Bundle().apply {
          putParcelable(AppWidgetManager.EXTRA_APPWIDGET_PREVIEW, WidgetRenderer.buildPreview(context, kind))
        }
        promise.resolve(AppWidgetManager.getInstance(context).requestPinAppWidget(provider, extras, callback))
      } catch (error: Exception) {
        WidgetLog.failure("pin", error)
        promise.reject(E_FAILED, error.javaClass.simpleName)
      }
    }
  }

  /**
   * Engagement 3.13: what can keep a reminder from arriving on time. Notifications allowed, the exact
   * alarm grant (API 31+, always true before), background restriction (API 28+), the standby
   * bucket (API 28+, null before) and, from API 30, when Hafiz was force-stopped in the last 14 days
   * (GR1-02). Read on the calling thread: each is one system call.
   */
  @ReactMethod
  fun reliability(promise: Promise) {
    try {
      val context = reactApplicationContext.applicationContext
      promise.resolve(
        Arguments.createMap().apply {
          putBoolean("notificationsEnabled", NotificationManagerCompat.from(context).areNotificationsEnabled())
          putBoolean("exactAlarms", canScheduleExactAlarms(context))
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val activity = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            putBoolean("backgroundRestricted", activity.isBackgroundRestricted)
            val usage = context.getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
            putInt("standbyBucket", usage.appStandbyBucket)
          } else {
            putBoolean("backgroundRestricted", false)
            putNull("standbyBucket")
          }
          putInt("sdk", Build.VERSION.SDK_INT)
          putArray("stoppedAt", forceStops(context))
        },
      )
    } catch (error: Exception) {
      promise.reject(E_FAILED, error.javaClass.simpleName)
    }
  }

  /**
   * GR1-02: the times, in milliseconds, Hafiz's process ended at the user's or a battery manager's
   * force-stop in the last 14 days (ApplicationExitInfo REASON_USER_REQUESTED, API 30+), which also
   * cleared its alarms. Exits for an install or update and "kill background" are left out. Empty
   * before API 30.
   */
  private fun forceStops(context: Context): com.facebook.react.bridge.WritableArray {
    val stops = Arguments.createArray()
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return stops
    val since = System.currentTimeMillis() - FORCE_STOP_WINDOW_MS
    val activity = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
    activity.getHistoricalProcessExitReasons(context.packageName, 0, 16)
      .filter { exit ->
        val description = exit.description?.lowercase() ?: ""
        exit.reason == ApplicationExitInfo.REASON_USER_REQUESTED && exit.timestamp >= since &&
          FORCE_STOP_WORDS.any { description.contains(it) } && UPDATE_WORDS.none { description.contains(it) }
      }
      .forEach { stops.pushDouble(it.timestamp.toDouble()) }
    return stops
  }

  /**
   * Engagement 3.13: opens Android's "Alarms and reminders" page for Hafiz (API 31+), where the user
   * allows exact alarms. Resolves false where there is no such page.
   */
  @ReactMethod
  fun openExactAlarmSettings(promise: Promise) {
    try {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
        promise.resolve(false)
        return
      }
      val context = reactApplicationContext.applicationContext
      val intent = Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:${context.packageName}"))
      val activity = reactApplicationContext.currentActivity
      if (activity != null) activity.startActivity(intent)
      else context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      promise.resolve(true)
    } catch (error: Exception) {
      WidgetLog.failure("exactAlarmSettings", error)
      promise.resolve(false)
    }
  }

  private fun canScheduleExactAlarms(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true
    return (context.getSystemService(Context.ALARM_SERVICE) as AlarmManager).canScheduleExactAlarms()
  }

  private fun pinSupported(): Boolean =
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
      AppWidgetManager.getInstance(reactApplicationContext).isRequestPinAppWidgetSupported

  /** Required by NativeEventEmitter. */
  @ReactMethod
  fun addListener(eventName: String) {}

  /** Required by NativeEventEmitter. */
  @ReactMethod
  fun removeListeners(count: Int) {}

  companion object {
    const val NAME = "HafizWidget"
    const val PLACEMENT_EVENT = "HafizWidgetPlacement"
    private const val E_INVALID = "E_WIDGET_INVALID"
    private const val E_FAILED = "E_WIDGET_FAILED"
    private const val REQUEST_PIN_SMALL = 1002
    private const val REQUEST_PIN_MEDIUM = 1003
    private const val FORCE_STOP_WINDOW_MS = 14L * 24 * 60 * 60 * 1000
    /**
     * A force-stop's exit description reads "stop <package> due to ..." (seen on API 31). "kill
     * background" shares the reason but leaves the alarms, and an install or update is not a stop.
     */
    private val FORCE_STOP_WORDS = listOf("stop ", "force")
    private val UPDATE_WORDS = listOf("install", "replace", "update", "upgrade")
  }
}
