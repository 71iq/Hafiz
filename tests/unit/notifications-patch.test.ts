/**
 * Engagement D-40: the expo-notifications patch and the app's native Later agree on their names. The
 * patch is applied by patch-package on install, so these read the patched sources in node_modules.
 * The behavior itself is checked on the emulator (build note WP-27).
 */
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "../..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const expo = "node_modules/expo-notifications/android/src/main/java/expo/modules/notifications";
const app = "android/app/src/main/java/com/anonymous/hafiz/widget";

describe("the expo-notifications patch (D-40)", () => {
  it("pins expo-notifications to the version the patch was made for", () => {
    const pkg = JSON.parse(read("package.json")) as { dependencies: Record<string, string> };
    expect(pkg.dependencies["expo-notifications"]).toBe("55.0.27");
    expect((JSON.parse(read("node_modules/expo-notifications/package.json")) as { version: string }).version).toBe(
      "55.0.27",
    );
    expect(fs.existsSync(path.join(root, "patches/expo-notifications+55.0.27.patch"))).toBe(true);
  });

  it("builds the patched Android module from source instead of the published AAR", () => {
    const pkg = JSON.parse(read("package.json"));
    expect(pkg.expo.autolinking.android.buildFromSource).toContain("expo-notifications");
  });

  it("is applied: the large icon, the gate, the Later broadcast and the private lock-screen version", () => {
    expect(read(`${expo}/notifications/model/NotificationContent.java`)).toContain('mBody.optString("largeIcon", "")');
    const presentation = read(`${expo}/service/delegates/ExpoPresentationDelegate.kt`);
    expect(presentation).toContain('getSharedPreferences("hafiz_notif_gate", Context.MODE_PRIVATE)');
    expect(presentation).toContain('"com.anonymous.hafiz.action.NOTIFICATION_PRESENTED"');
    const builder = read(`${expo}/notifications/presentation/builders/ExpoNotificationBuilder.kt`);
    expect(builder).toContain('action.identifier == "later"');
    expect(builder).toContain('"com.anonymous.hafiz.action.LATER"');
    expect(builder).toContain("VISIBILITY_PRIVATE");
    expect(builder).toContain('optString("publicTitle", "")');
    // 3.18 set.lockText: Android shows a private notification's text on a default lock screen, so the
    // switch posts reminders as secret.
    expect(builder).toMatch(
      /optBoolean\("lockHidden", false\)\) \{\s*builder\.setVisibility\(NotificationCompat\.VISIBILITY_SECRET\)/,
    );
  });

  it("names what the app declares: the receiver, its action, the gate file and the presented broadcast", () => {
    const manifest = read("android/app/src/main/AndroidManifest.xml");
    expect(manifest).toMatch(
      /<receiver android:name="\.widget\.HafizLaterReceiver" android:exported="false">\s*<intent-filter>\s*<action android:name="com\.anonymous\.hafiz\.action\.LATER"\/>/,
    );
    expect(manifest).toContain('<action android:name="com.anonymous.hafiz.action.NOTIFICATION_PRESENTED"/>');
    expect(read(`${app}/HafizLaterReceiver.kt`)).toContain(
      'const val ACTION_LATER = "com.anonymous.hafiz.action.LATER"',
    );
    expect(read(`${app}/HafizWidgetSystemReceiver.kt`)).toContain(
      '"com.anonymous.hafiz.action.NOTIFICATION_PRESENTED"',
    );
    expect(read(`${app}/LaterStore.kt`)).toContain('GATE_PREFS = "hafiz_notif_gate"');
    // WP-13-gate: the presenter reads the day coverage keys LaterStore.setDayCoverage writes, and
    // yesterday's make-up is exempt from the done day's coverage only.
    const presentation = read(`${expo}/service/delegates/ExpoPresentationDelegate.kt`);
    const store = read(`${app}/LaterStore.kt`);
    expect(presentation).toContain(
      'val coverage = if (type == "makeup_window") "coveredMakeUp:$date" else "covered:$date"',
    );
    expect(store).toContain('editor.putLong("covered:$date", until)');
    expect(store).toContain('editor.remove("covered:$date")');
    expect(store).toContain('editor.putLong("coveredMakeUp:$date", until)');
    expect(store).toContain('editor.remove("coveredMakeUp:$date")');
    // The Later gate: the key the planner puts in data.gate is the one a tap raises and a replan settles.
    expect(presentation).toContain("prefs.getLong(gate, 0L) > now");
    expect(read("lib/notifications/planner.ts")).toContain("gate: `wird:${candidate.localDate}`");
    expect(store).toContain('raiseGate(context, "wird:$date"');
    expect(store).toContain('val key = "wird:$date"');
    expect(store).toMatch(/if \(!unacknowledged\) \{[\s\S]*?settleGate\(context, offer, waiting\)/);
    // The JavaScript action identifier is the one the patch matches.
    expect(read("lib/notifications/platform.native.ts")).toContain('const LATER_ACTION = "later";');
  });

  it("reads the offer and writes the log with the fields JavaScript uses", () => {
    const store = read(`${app}/LaterStore.kt`);
    for (const field of [
      "points",
      "fallback",
      "marks",
      "drops",
      "waiting",
      "gateMs",
      "fingerprint",
      "templateId",
      "label",
      "publicTitle",
      "largeIcon",
      "makeUp",
      "latest",
      "lockHidden",
    ]) {
      expect([field, store.includes(`"${field}"`)]).toEqual([field, true]);
    }
    const offer = read("lib/notifications/later-offer.ts");
    for (const field of [
      "logId",
      "osId",
      "date",
      "templateId",
      "fingerprint",
      "prayer",
      "source",
      "tappedAt",
      "fromLogId",
      "postedAt",
      // GR1-02: the reminders the receiver removed, which JavaScript records as cancelled.
      "drops",
    ]) {
      expect([field, store.includes(`put("${field}"`), offer.includes(`${field}:`)]).toEqual([field, true, true]);
    }
    // The posted note the receiver logs before it reposts a reminder without its Later button.
    for (const field of ["kind", "fromLogId", "postedAt"]) {
      expect([field, store.includes(`put("${field}"`), offer.includes(`${field}:`)]).toEqual([field, true, true]);
    }
    expect(store).toContain('put("kind", "posted")');
    expect(offer).toContain('kind: z.literal("posted")');
  });

  it("takes the Later button off a reminder when a tap finds no point (2.8.1)", () => {
    const receiver = read(`${app}/HafizLaterReceiver.kt`);
    expect(receiver).toMatch(/if \(taken == null\) \{[\s\S]*?dropLaterAction\(context, identifier/);
    expect(receiver).toContain("notification.actions = null");
    expect(receiver).toContain("Notification.FLAG_ONLY_ALERT_ONCE");
    expect(receiver).toContain("LaterStore.notePosted(context, logId, active.postTime)");
  });

  it("sets a cold tap's Later alarm in its own process before the widget re-renders (2.8.1)", () => {
    // On the emulator a cold widget tap ran past the broadcast deadline: the receiver waited behind a
    // queued widget render and NotificationsService.schedule sent a second broadcast, so Android
    // stopped the process before the alarm was set.
    const receiver = read(`${app}/HafizLaterReceiver.kt`);
    const handle = receiver.slice(
      receiver.indexOf("private fun handle("),
      receiver.indexOf("private fun dropLaterAction("),
    );
    expect(handle).toContain("ExpoSchedulingDelegate(context)");
    expect(handle).toContain(".scheduleNotification(NotificationRequest(");
    expect(handle).not.toMatch(/NotificationsService\.|WidgetWork\./);
    const onReceive = receiver.slice(
      receiver.indexOf("override fun onReceive("),
      receiver.indexOf("private fun handle("),
    );
    expect(onReceive.indexOf("handle(app, intent)")).toBeLessThan(onReceive.indexOf("WidgetWork.refresh(app)"));
    expect(onReceive).toMatch(/work\.execute \{\s*try \{\s*handle\(app, intent\)/);
    expect(read(`${app}/LaterStore.kt`)).toMatch(/@Synchronized\s*fun take\(/);
  });
});

describe("reminder reliability patches (GR1-02)", () => {
  it("sets the stored alarms again at the first listing in each process, so a force-stop loses none", () => {
    // A force-stop clears the app's alarms but not expo-notifications' request store, which kept
    // listing reminders that would never fire. On the API 29 emulator the PendingIntent records
    // outlived the force-stop, so a FLAG_NO_CREATE check could not tell (build note GR1-02).
    const delegate = read(`${expo}/service/delegates/ExpoSchedulingDelegate.kt`);
    const listing = delegate.slice(
      delegate.indexOf("override fun getAllScheduledNotifications()"),
      delegate.indexOf("override fun getScheduledNotification("),
    );
    expect(listing).toMatch(/if \(!rearmed\) \{\s*rearmed = true\s*rearm\(requests\)/);
    expect(listing).toContain("return requests");
    // The same PendingIntents the alarms were set with, so AlarmManager replaces live alarms.
    expect(listing).toContain("setupAlarm(next.time, request.identifier)");
    // A reminder due within 2 minutes may be firing now and is left alone.
    expect(listing).toContain("if (next.time <= after) return@forEach");
    expect(delegate).toContain("private const val REARM_AFTER_MS = 2 * 60 * 1000L");
    expect(delegate).toMatch(/@Volatile\s*private var rearmed = false/);
    expect(read(`${expo}/service/NotificationsService.kt`)).not.toContain("FLAG_NO_CREATE");
    // The JavaScript listing is this one, and the replan lists before it reads the force-stops.
    expect(read("lib/notifications/platform.native.ts")).toContain("getAllScheduledNotificationsAsync");
    const schedule = read("lib/notifications/schedule.ts");
    expect(schedule.indexOf("await reminderPlatform.listScheduled();")).toBeLessThan(
      schedule.indexOf("recordForceStops(db, signals.stoppedAt)"),
    );
  });

  it("keeps an alarm within 10 minutes of its time without the exact-alarm grant (B3-FIX H4)", () => {
    // A54 b3: without the grant, allow-while-idle gave the Later follow-up and the daily reminders a
    // window of 3/4 of the lead, capped at an hour. Every reminder and the native Later go through
    // this one setupAlarm (HafizLaterReceiver schedules through ExpoSchedulingDelegate).
    const delegate = read(`${expo}/service/delegates/ExpoSchedulingDelegate.kt`);
    const setup = delegate.slice(delegate.indexOf("private fun setupAlarm("));
    expect(setup).toMatch(
      /if \(Build\.VERSION\.SDK_INT < Build\.VERSION_CODES\.S \|\| alarmManager\.canScheduleExactAlarms\(\)\) \{\s*alarmManager\.cancel\(window\)\s*AlarmManagerCompat\.setExactAndAllowWhileIdle\(/,
    );
    // A near alarm keeps allow-while-idle, whose window is then under 10 minutes and fires in Doze.
    expect(setup).toMatch(
      /\} else if \(triggerAtMillis - System\.currentTimeMillis\(\) <= INEXACT_WINDOW_MS\) \{[^}]*AlarmManagerCompat\.setAndAllowWhileIdle\(/,
    );
    // B3-FIX A: a far one gets both alarms. Allow-while-idle still fires in deep Doze (up to about an
    // hour late) and the 10-minute window keeps it close while the phone is in use.
    const far = setup.slice(setup.lastIndexOf("} else {"));
    expect(far).toMatch(
      /AlarmManagerCompat\.setAndAllowWhileIdle\(\s*alarmManager,\s*AlarmManager\.RTC_WAKEUP,\s*triggerAtMillis,\s*operation\s*\)/,
    );
    expect(far).toContain(
      "alarmManager.setWindow(AlarmManager.RTC_WAKEUP, triggerAtMillis, INEXACT_WINDOW_MS, window)",
    );
    // The window alarm is the same trigger under another request code, so AlarmManager keeps both.
    expect(setup).toContain("private fun setupAlarm(triggerAtMillis: Long, identifier: String)");
    expect(setup).toContain(
      "val window = NotificationsService.createNotificationTrigger(context, identifier, WINDOW_REQUEST_OFFSET)",
    );
    expect(delegate).toContain("private const val WINDOW_REQUEST_OFFSET = 1");
    const service = read(`${expo}/service/NotificationsService.kt`);
    expect(service).toMatch(
      /@JvmOverloads\s*fun createNotificationTrigger\(context: Context, identifier: String, requestCodeOffset: Int = 0\)/,
    );
    expect(service).toContain(
      "(intent.component?.className?.hashCode() ?: NotificationsService::class.java.hashCode()) + requestCodeOffset,",
    );
    // The exact and near branches drop a window alarm an earlier schedule left.
    expect(setup.slice(0, setup.lastIndexOf("} else {")).match(/alarmManager\.cancel\(window\)/g)).toHaveLength(2);
    // Every caller passes the identifier, so no path sets only one of the two.
    expect(delegate).toContain("setupAlarm(next.time, request.identifier)");
    expect(delegate).toContain("setupAlarm(nextTriggerDate.time, request.identifier)");
    expect(delegate).not.toMatch(/setupAlarm\([^)]*createNotificationTrigger/);
  });

  it("posts a reminder with two alarms once: the first claims it and cancels the other (B3-FIX A)", () => {
    const delegate = read(`${expo}/service/delegates/ExpoSchedulingDelegate.kt`);
    const trigger = delegate.slice(
      delegate.indexOf("override fun triggerNotification("),
      delegate.indexOf("override fun removeScheduledNotifications("),
    );
    // The claim reads and removes a one-time request under one process-wide lock, before it posts.
    expect(trigger).toMatch(
      /synchronized\(claimLock\) \{\s*val request = store\.getNotificationRequest\(identifier\) \?: return/,
    );
    expect(trigger).not.toContain("store.getNotificationRequest(identifier)!!");
    expect(trigger).toMatch(
      /if \(trigger is DateTrigger\) \{\s*if \(trigger\.timestamp - System\.currentTimeMillis\(\) > EARLY_SIBLING_MS\) return\s*store\.removeNotificationRequest\(identifier\)\s*\}\s*cancelAlarms\(identifier\)/,
    );
    expect(trigger.indexOf("cancelAlarms(identifier)")).toBeLessThan(
      trigger.indexOf("NotificationsService.receive(context, Notification(notificationRequest))"),
    );
    expect(delegate).toContain("private const val EARLY_SIBLING_MS = 60 * 1000L");
    expect(delegate).toMatch(/companion object \{[\s\S]*private val claimLock = Any\(\)/);
    // Both PendingIntents go when a reminder is claimed or removed.
    const cancel = delegate.slice(delegate.indexOf("private fun cancelAlarms("));
    expect(cancel).toMatch(
      /alarmManager\.cancel\(NotificationsService\.createNotificationTrigger\(context, identifier\)\)\s*alarmManager\.cancel\(NotificationsService\.createNotificationTrigger\(context, identifier, WINDOW_REQUEST_OFFSET\)\)/,
    );
    const removal = delegate.slice(
      delegate.indexOf("override fun removeScheduledNotifications("),
      delegate.indexOf("private fun cancelAlarms("),
    );
    expect(removal.match(/cancelAlarms\(it\)/g)).toHaveLength(2);
    expect(removal).not.toContain("alarmManager.cancel(");
    // The native Later reuses its reminder's id; the stale-sibling guard covers that.
    expect(read(`${app}/HafizLaterReceiver.kt`)).toContain("NotificationRequest(taken.osId, content, DateTrigger(");
    expect(delegate).toContain("private const val INEXACT_WINDOW_MS = 10 * 60 * 1000L");
    expect(read(`${app}/HafizLaterReceiver.kt`)).toContain("ExpoSchedulingDelegate(context)");
    expect(read(`${app}/HafizLaterReceiver.kt`)).not.toMatch(/AlarmManager/);
    // No Play-restricted permission and no prompt: only the user-granted SCHEDULE_EXACT_ALARM.
    const manifest = read("android/app/src/main/AndroidManifest.xml");
    expect(manifest).not.toContain('android:name="android.permission.USE_EXACT_ALARM"');
    expect(JSON.stringify(JSON.parse(read("app.json")))).not.toContain("USE_EXACT_ALARM");
    // The Settings copy says what the window now is, in both languages.
    const { strings } = require("@/lib/i18n/strings") as typeof import("@/lib/i18n/strings");
    expect(strings.en["set.exact.off"]).toContain("10 minutes");
    expect(strings.ar["set.exact.off"]).toContain("عشر دقائق");
    expect(strings.en["set.exact.off"]).toContain("up to about an hour while the phone sits unused");
    expect(strings.ar["set.exact.off"]).toContain("ساعة");
  });

  it("reports force-stops from Android's exit history, leaving out updates (API 30+)", () => {
    const module = read(`${app}/HafizWidgetModule.kt`);
    expect(module).toContain('putArray("stoppedAt", forceStops(context))');
    const stops = module.slice(
      module.indexOf("private fun forceStops("),
      module.indexOf("fun openExactAlarmSettings("),
    );
    expect(stops).toContain("Build.VERSION.SDK_INT < Build.VERSION_CODES.R");
    expect(stops).toContain("exit.reason == ApplicationExitInfo.REASON_USER_REQUESTED");
    expect(stops).toContain("UPDATE_WORDS.none { description.contains(it) }");
    // "kill background" has the same reason and leaves the alarms in place.
    expect(stops).toContain("FORCE_STOP_WORDS.any { description.contains(it) }");
    expect(module).toContain('private val FORCE_STOP_WORDS = listOf("stop ", "force")');
  });

  it("lets the periodic replan run offline, and builds that change from source", () => {
    const scheduler = read(
      "node_modules/expo-background-task/android/src/main/java/expo/modules/backgroundtask/BackgroundTaskScheduler.kt",
    );
    expect(scheduler).toContain(".setRequiredNetworkType(NetworkType.NOT_REQUIRED)");
    expect(scheduler).not.toContain("NetworkType.CONNECTED");
    // A worker an older build enqueued with the network rule is replaced once.
    expect(scheduler).toMatch(/cancelExisting && !waitsForNetwork &&/);
    const pkg = JSON.parse(read("package.json"));
    expect(pkg.dependencies["expo-background-task"]).toBe("~55.0.22");
    expect((JSON.parse(read("node_modules/expo-background-task/package.json")) as { version: string }).version).toBe(
      "55.0.22",
    );
    expect(pkg.expo.autolinking.android.buildFromSource).toContain("expo-background-task");
    expect(fs.existsSync(path.join(root, "patches/expo-background-task+55.0.22.patch"))).toBe(true);
  });
});
