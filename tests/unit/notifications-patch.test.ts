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
    expect(builder).toMatch(/optBoolean\("lockHidden", false\)\) \{\s*builder\.setVisibility\(NotificationCompat\.VISIBILITY_SECRET\)/);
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
    expect(presentation).toContain('prefs.getLong(gate, 0L) > now');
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
    const handle = receiver.slice(receiver.indexOf("private fun handle("), receiver.indexOf("private fun dropLaterAction("));
    expect(handle).toContain("ExpoSchedulingDelegate(context)");
    expect(handle).toContain(".scheduleNotification(NotificationRequest(");
    expect(handle).not.toMatch(/NotificationsService\.|WidgetWork\./);
    const onReceive = receiver.slice(receiver.indexOf("override fun onReceive("), receiver.indexOf("private fun handle("));
    expect(onReceive.indexOf("handle(app, intent)")).toBeLessThan(onReceive.indexOf("WidgetWork.refresh(app)"));
    expect(onReceive).toMatch(/work\.execute \{\s*try \{\s*handle\(app, intent\)/);
    expect(read(`${app}/LaterStore.kt`)).toMatch(/@Synchronized\s*fun take\(/);
  });
});
