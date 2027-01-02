import fs from "node:fs";
import path from "node:path";
import { Platform } from "react-native";
import { strings } from "@/lib/i18n/strings";
import { reminderPlatform } from "@/lib/notifications/platform";
import type { ReminderData } from "@/lib/notifications/platform-types";
import { configureReminderPlatform } from "@/lib/notifications/schedule";
import { expectSource, readSource } from "@/tests/jest/source-contract";

type Behavior = { shouldShowBanner: boolean; shouldShowList: boolean };
type Handler = { handleNotification: (n: { request: { content: { data: unknown } } }) => Promise<Behavior> };
type OsNotification = { identifier: string; content: { data: unknown } };

const mockHandlers: Handler[] = [];
const mockCategories: unknown[][] = [];
const mockOs: { scheduled: OsNotification[]; presented: OsNotification[] } = { scheduled: [], presented: [] };
const mockRequests: { content: Record<string, unknown>; trigger?: Record<string, unknown> }[] = [];
const mockChannels: [string, Record<string, unknown>][] = [];

jest.mock("expo-notifications", () => ({
  setNotificationHandler: (h: unknown) => mockHandlers.push(h as Handler),
  setNotificationChannelAsync: async (id: string, channel: Record<string, unknown>) => { mockChannels.push([id, channel]); },
  setNotificationCategoryAsync: async (...args: unknown[]) => { mockCategories.push(args); },
  getAllScheduledNotificationsAsync: async () => mockOs.scheduled,
  scheduleNotificationAsync: async (req: { content: Record<string, unknown> }) => { mockRequests.push(req); return `os-${mockRequests.length}`; },
  getPresentedNotificationsAsync: async () => mockOs.presented.map((request) => ({ request, date: Date.UTC(2026, 10, 14, 11, 40) })),
  cancelScheduledNotificationAsync: async (id: string) => { mockOs.scheduled = mockOs.scheduled.filter((i) => i.identifier !== id); },
  dismissNotificationAsync: async (id: string) => { mockOs.presented = mockOs.presented.filter((i) => i.identifier !== id); },
  AndroidImportance: { DEFAULT: 3, LOW: 2 },
  IosAuthorizationStatus: { PROVISIONAL: 3 },
  DEFAULT_ACTION_IDENTIFIER: "expo.modules.notifications.actions.DEFAULT",
  SchedulableTriggerInputTypes: { DATE: "date" },
}));
jest.mock("@/lib/notifications/platform", () => jest.requireActual("@/lib/notifications/platform.native"));

const LABELS = { channelName: "Reminders", extrasChannelName: "Friday and season reminders", remindLaterAction: "Remind me in 1 hour" };
const reminder = (type: ReminderData["type"]): ReminderData => ({
  source: "hafiz-reminder", logId: `notif-${type}`, type, localDate: "2026-11-14", route: "home", at: Date.UTC(2026, 10, 14, 10, 30), contentKey: "synthetic",
});
const retired = { ...reminder("wird_reminder"), logId: "notif-group", type: "group_encouragement", accountId: "00000000-0000-4000-8000-00000000000b" };
const asAndroid = async (work: () => Promise<void>) => {
  const orig = Platform.OS;
  Object.defineProperty(Platform, "OS", { value: "android", configurable: true });
  try { await work(); } finally { Object.defineProperty(Platform, "OS", { value: orig, configurable: true }); }
};

describe("native reminder platform (foreground, retired Halaqa, Later, badges & channels)", () => {
  beforeEach(async () => {
    mockOs.scheduled = [];
    mockOs.presented = [];
    await configureReminderPlatform(LABELS);
  });

  const arrives = async (data: unknown) => {
    const behavior = await mockHandlers.at(-1)!.handleNotification({ request: { content: { data } } });
    return behavior.shouldShowBanner || behavior.shouldShowList;
  };

  it("shows Hafiz/unknown reminders, suppresses & clears retired Halaqa reminders, and installs one handler", async () => {
    expect([await arrives(reminder("wird_reminder")), await arrives(reminder("friday_kahf")), await arrives({ title: "not a Hafiz reminder" })]).toEqual([true, true, true]);
    expect([await arrives(retired), await arrives({ source: "hafiz-reminder", type: "group_encouragement" })]).toEqual([false, false]);
    await configureReminderPlatform(LABELS);
    expect(mockHandlers).toHaveLength(1);

    mockOs.scheduled = [{ identifier: "os-wird", content: { data: reminder("wird_reminder") } }, { identifier: "os-group", content: { data: retired } }];
    mockOs.presented = [{ identifier: "os-kahf", content: { data: reminder("friday_kahf") } }, { identifier: "os-group-shown", content: { data: retired } }];
    await configureReminderPlatform(LABELS);
    expect(mockOs.scheduled.map((i) => i.identifier)).toEqual(["os-wird"]);
    expect(mockOs.presented.map((i) => i.identifier)).toEqual(["os-kahf"]);
    expect((await reminderPlatform.listScheduled()).map((i) => i.osId)).toEqual(["os-wird"]);
  });

  it("configures Later foreground behavior, iOS-only delivery badge, Android channels/sounds & postedAt", async () => {
    const lastActions = () => (mockCategories.at(-1) as [string, { identifier: string; options: object }[]])[1];
    expect(Platform.OS).toBe("ios");
    await reminderPlatform.configure(LABELS);
    expect(lastActions()).toEqual([expect.objectContaining({ identifier: "later", options: { opensAppToForeground: true } })]);
    expect(reminderPlatform.badgeOnDelivery).toBe(true);
    expect(reminderPlatform.supportsZaytSender).toBe(false);
    await reminderPlatform.schedule({ title: "Today's wird", body: "1 page", data: reminder("wird_reminder"), remindLaterAction: false, badge: true, channel: "wird" });
    await reminderPlatform.schedule({ title: "Today's wird", body: "1 page", data: reminder("wird_reminder"), remindLaterAction: false, badge: false, channel: "wird" });
    expect(mockRequests.slice(-2).map((r) => r.content.badge)).toEqual([1, undefined]);

    await asAndroid(async () => {
      mockChannels.length = 0;
      await configureReminderPlatform(LABELS);
      expect(lastActions()).toEqual([expect.objectContaining({ identifier: "later", options: { opensAppToForeground: false } })]);
      expect(mockChannels).toEqual([
        ["wird-reminders", { name: "Reminders", importance: 3 }],
        ["extras", { name: "Friday and season reminders", importance: 2, sound: null, enableVibrate: false }],
      ]);
      await reminderPlatform.schedule({ title: "Wird", body: "1 page", data: reminder("wird_reminder"), remindLaterAction: false, badge: true, channel: "wird" });
      expect(mockRequests.at(-1)?.content.badge).toBeUndefined();
      expect(mockRequests.at(-1)?.content.sound).toBe("default");
      expect(mockRequests.at(-1)?.trigger?.channelId).toBe("wird-reminders");
      await reminderPlatform.schedule({ title: "Al-Kahf", body: "Friday", data: reminder("friday_kahf"), remindLaterAction: false, badge: false, channel: "extras" });
      expect(mockRequests.at(-1)?.content.sound).toBe(false);
      expect(mockRequests.at(-1)?.trigger?.channelId).toBe("extras");
    });

    mockOs.presented = [{ identifier: "os-wird", content: { data: reminder("wird_reminder") } }];
    expect(await reminderPlatform.listPresented()).toEqual([{ osId: "os-wird", data: reminder("wird_reminder"), postedAt: Date.UTC(2026, 10, 14, 11, 40) }]);
  });
});

describe("Android expo-notifications & background-task patches (D-40, GR1-02, B3-FIX)", () => {
  const root = process.cwd();
  const expo = "node_modules/expo-notifications/android/src/main/java/expo/modules/notifications";
  const app = "android/app/src/main/java/com/anonymous/hafiz/widget";

  it("pins patched versions, builds from source, and aligns patch, manifest, Kotlin receiver & JS contracts", () => {
    const pkg = JSON.parse(readSource("package.json"));
    expect(pkg.dependencies["expo-notifications"]).toBe("55.0.27");
    expect(JSON.parse(readSource("node_modules/expo-notifications/package.json")).version).toBe("55.0.27");
    expect(fs.existsSync(path.join(root, "patches/expo-notifications+55.0.27.patch"))).toBe(true);
    expect(pkg.expo.autolinking.android.buildFromSource).toContain("expo-notifications");

    expectSource(readSource(`${expo}/notifications/model/NotificationContent.java`), { contain: ['mBody.optString("largeIcon", "")'] });
    const presentation = readSource(`${expo}/service/delegates/ExpoPresentationDelegate.kt`);
    expectSource(presentation, {
      contain: [
        'getSharedPreferences("hafiz_notif_gate", Context.MODE_PRIVATE)',
        '"com.anonymous.hafiz.action.NOTIFICATION_PRESENTED"',
        'val coverage = if (type == "makeup_window") "coveredMakeUp:$date" else "covered:$date"',
        "prefs.getLong(gate, 0L) > now",
      ],
    });
    expectSource(readSource(`${expo}/notifications/presentation/builders/ExpoNotificationBuilder.kt`), {
      contain: [
        'action.identifier == "later"',
        'hafizBody?.optString("source") == "hafiz-reminder"',
        'optString("zaytLanguage")',
        "NotificationCompat.MessagingStyle(",
        ".setBot(true)",
        "NotificationCompat.CATEGORY_REMINDER",
        '"com.anonymous.hafiz.action.LATER"',
        "VISIBILITY_PRIVATE",
        'optString("publicTitle", "")',
        /optBoolean\("lockHidden", false\)\) \{\s*builder\.setVisibility\(NotificationCompat\.VISIBILITY_SECRET\)/,
      ],
    });

    expect(readSource(`${app}/LaterStore.kt`)).toContain('choice.zaytLanguage?.let { put("zaytLanguage", it) }');

    const manifest = readSource("android/app/src/main/AndroidManifest.xml");
    expectSource(manifest, {
      contain: [
        /<receiver android:name="\.widget\.HafizLaterReceiver" android:exported="false">\s*<intent-filter>\s*<action android:name="com\.anonymous\.hafiz\.action\.LATER"\/>/,
        '<action android:name="com.anonymous.hafiz.action.NOTIFICATION_PRESENTED"/>',
      ],
      notContain: ['android:name="android.permission.USE_EXACT_ALARM"'],
    });
    expect(JSON.stringify(JSON.parse(readSource("app.json")))).not.toContain("USE_EXACT_ALARM");

    const receiver = readSource(`${app}/HafizLaterReceiver.kt`);
    const store = readSource(`${app}/LaterStore.kt`);
    const offer = readSource("lib/notifications/later-offer.ts");
    expectSource(receiver, {
      contain: [
        'const val ACTION_LATER = "com.anonymous.hafiz.action.LATER"',
        /if \(taken == null\) \{[\s\S]*?dropLaterAction\(context, identifier/,
        "notification.actions = null",
        "Notification.FLAG_ONLY_ALERT_ONCE",
        "LaterStore.notePosted(context, logId, active.postTime)",
        "NotificationRequest(taken.osId, content, DateTrigger(",
        "ExpoSchedulingDelegate(context)",
      ],
      notContain: [/AlarmManager/],
    });
    const handle = receiver.slice(receiver.indexOf("private fun handle("), receiver.indexOf("private fun dropLaterAction("));
    expectSource(handle, { contain: ["ExpoSchedulingDelegate(context)", ".scheduleNotification(NotificationRequest("], notContain: [/NotificationsService\.|WidgetWork\./] });
    const onReceive = receiver.slice(receiver.indexOf("override fun onReceive("), receiver.indexOf("private fun handle("));
    expect(onReceive.indexOf("handle(app, intent)")).toBeLessThan(onReceive.indexOf("WidgetWork.refresh(app)"));
    expect(onReceive).toMatch(/work\.execute \{\s*try \{\s*handle\(app, intent\)/);

    expectSource(readSource(`${app}/HafizWidgetSystemReceiver.kt`), { contain: ['"com.anonymous.hafiz.action.NOTIFICATION_PRESENTED"'] });
    expectSource(store, {
      contain: [
        'GATE_PREFS = "hafiz_notif_gate"',
        'editor.putLong("covered:$date", until)',
        'editor.remove("covered:$date")',
        'editor.putLong("coveredMakeUp:$date", until)',
        'editor.remove("coveredMakeUp:$date")',
        'raiseGate(context, "wird:$date"',
        'val key = "wird:$date"',
        /if \(!unacknowledged\) \{[\s\S]*?settleGate\(context, offer, waiting\)/,
        /@Synchronized\s*fun take\(/,
        'put("kind", "posted")',
      ],
    });
    expectSource(readSource("lib/notifications/planner.ts"), { contain: ["gate: `wird:${candidate.localDate}`"] });
    expectSource(readSource("lib/notifications/platform.native.ts"), { contain: ['const LATER_ACTION = "later";', "getAllScheduledNotificationsAsync"] });
    expectSource(offer, { contain: ['kind: z.literal("posted")'] });

    for (const f of ["points", "fallback", "marks", "drops", "waiting", "gateMs", "fingerprint", "templateId", "label", "publicTitle", "largeIcon", "makeUp", "latest", "lockHidden"]) {
      expect([f, store.includes(`"${f}"`)]).toEqual([f, true]);
    }
    for (const f of ["logId", "osId", "date", "templateId", "fingerprint", "prayer", "source", "tappedAt", "fromLogId", "postedAt", "drops", "kind"]) {
      expect([f, store.includes(`put("${f}"`), offer.includes(`${f}:`)]).toEqual([f, true, true]);
    }
  });

  it("rearms after force-stop, pairs inexact+window alarms safely, filters force-stops, and runs periodic replan offline", () => {
    const delegate = readSource(`${expo}/service/delegates/ExpoSchedulingDelegate.kt`);
    const listing = delegate.slice(delegate.indexOf("override fun getAllScheduledNotifications()"), delegate.indexOf("override fun getScheduledNotification("));
    expectSource(listing, { contain: [/if \(!rearmed\) \{\s*rearmed = true\s*rearm\(requests\)/, "return requests", "setupAlarm(next.time, request.identifier)", "if (next.time <= after) return@forEach"] });
    expectSource(delegate, {
      contain: [
        "private const val REARM_AFTER_MS = 2 * 60 * 1000L",
        /@Volatile\s*private var rearmed = false/,
        "private const val WINDOW_REQUEST_OFFSET = 1",
        "private const val EARLY_SIBLING_MS = 60 * 1000L",
        "private const val INEXACT_WINDOW_MS = 10 * 60 * 1000L",
        /companion object \{[\s\S]*private val claimLock = Any\(\)/,
        "setupAlarm(next.time, request.identifier)",
        "setupAlarm(nextTriggerDate.time, request.identifier)",
      ],
      notContain: [/setupAlarm\([^)]*createNotificationTrigger/],
    });
    const service = readSource(`${expo}/service/NotificationsService.kt`);
    expectSource(service, {
      contain: [
        /@JvmOverloads\s*fun createNotificationTrigger\(context: Context, identifier: String, requestCodeOffset: Int = 0\)/,
        "(intent.component?.className?.hashCode() ?: NotificationsService::class.java.hashCode()) + requestCodeOffset,",
      ],
      notContain: ["FLAG_NO_CREATE"],
    });
    const scheduleSrc = readSource("lib/notifications/schedule.ts");
    expect(scheduleSrc.indexOf("await reminderPlatform.listScheduled();")).toBeLessThan(scheduleSrc.indexOf("recordForceStops(db, signals.stoppedAt)"));

    const setup = delegate.slice(delegate.indexOf("private fun setupAlarm("));
    const far = setup.slice(setup.lastIndexOf("} else {"));
    expectSource(setup, {
      contain: [
        /if \(Build\.VERSION\.SDK_INT < Build\.VERSION_CODES\.S \|\| alarmManager\.canScheduleExactAlarms\(\)\) \{\s*alarmManager\.cancel\(window\)\s*AlarmManagerCompat\.setExactAndAllowWhileIdle\(/,
        /\} else if \(triggerAtMillis - System\.currentTimeMillis\(\) <= INEXACT_WINDOW_MS\) \{[^}]*AlarmManagerCompat\.setAndAllowWhileIdle\(/,
        "private fun setupAlarm(triggerAtMillis: Long, identifier: String)",
        "val window = NotificationsService.createNotificationTrigger(context, identifier, WINDOW_REQUEST_OFFSET)",
      ],
    });
    expect(setup.slice(0, setup.lastIndexOf("} else {")).match(/alarmManager\.cancel\(window\)/g)).toHaveLength(2);
    expectSource(far, {
      contain: [
        /AlarmManagerCompat\.setAndAllowWhileIdle\(\s*alarmManager,\s*AlarmManager\.RTC_WAKEUP,\s*triggerAtMillis,\s*operation\s*\)/,
        "alarmManager.setWindow(AlarmManager.RTC_WAKEUP, triggerAtMillis, INEXACT_WINDOW_MS, window)",
      ],
    });

    const trigger = delegate.slice(delegate.indexOf("override fun triggerNotification("), delegate.indexOf("override fun removeScheduledNotifications("));
    expectSource(trigger, {
      contain: [
        /synchronized\(claimLock\) \{\s*val request = store\.getNotificationRequest\(identifier\) \?: return/,
        /if \(trigger is DateTrigger\) \{\s*if \(trigger\.timestamp - System\.currentTimeMillis\(\) > EARLY_SIBLING_MS\) return\s*store\.removeNotificationRequest\(identifier\)\s*\}\s*cancelAlarms\(identifier\)/,
      ],
      notContain: ["store.getNotificationRequest(identifier)!!"],
    });
    expect(trigger.indexOf("cancelAlarms(identifier)")).toBeLessThan(trigger.indexOf("NotificationsService.receive(context, Notification(notificationRequest))"));
    const cancel = delegate.slice(delegate.indexOf("private fun cancelAlarms("));
    expect(cancel).toMatch(/alarmManager\.cancel\(NotificationsService\.createNotificationTrigger\(context, identifier\)\)\s*alarmManager\.cancel\(NotificationsService\.createNotificationTrigger\(context, identifier, WINDOW_REQUEST_OFFSET\)\)/);
    const removal = delegate.slice(delegate.indexOf("override fun removeScheduledNotifications("), delegate.indexOf("private fun cancelAlarms("));
    expect(removal.match(/cancelAlarms\(it\)/g)).toHaveLength(2);
    expect(removal).not.toContain("alarmManager.cancel(");

    expect(strings.en["set.exact.off"]).toContain("10 minutes");
    expect(strings.en["set.exact.off"]).toContain("up to about an hour while the phone sits unused");
    expect(strings.ar["set.exact.off"]).toContain("عشر دقائق");
    expect(strings.ar["set.exact.off"]).toContain("ساعة");

    const widgetMod = readSource(`${app}/HafizWidgetModule.kt`);
    const stops = widgetMod.slice(widgetMod.indexOf("private fun forceStops("), widgetMod.indexOf("fun openExactAlarmSettings("));
    expectSource(widgetMod, { contain: ['putArray("stoppedAt", forceStops(context))', 'private val FORCE_STOP_WORDS = listOf("stop ", "force")'] });
    expectSource(stops, { contain: ["Build.VERSION.SDK_INT < Build.VERSION_CODES.R", "exit.reason == ApplicationExitInfo.REASON_USER_REQUESTED", "UPDATE_WORDS.none { description.contains(it) }", "FORCE_STOP_WORDS.any { description.contains(it) }"] });

    expectSource(readSource("node_modules/expo-background-task/android/src/main/java/expo/modules/backgroundtask/BackgroundTaskScheduler.kt"), {
      contain: [".setRequiredNetworkType(NetworkType.NOT_REQUIRED)", /cancelExisting && !waitsForNetwork &&/],
      notContain: ["NetworkType.CONNECTED"],
    });
    const pkg = JSON.parse(readSource("package.json"));
    expect(pkg.dependencies["expo-background-task"]).toBe("~55.0.22");
    expect(JSON.parse(readSource("node_modules/expo-background-task/package.json")).version).toBe("55.0.22");
    expect(pkg.expo.autolinking.android.buildFromSource).toContain("expo-background-task");
    expect(fs.existsSync(path.join(root, "patches/expo-background-task+55.0.22.patch"))).toBe(true);
  });
});
