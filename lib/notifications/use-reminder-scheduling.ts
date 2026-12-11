import { useNavigationContainerRef, usePathname, useRootNavigationState } from "expo-router";
import { useEffect, useState } from "react";
import { AppState, Platform } from "react-native";
import { installedAppVersion } from "@/lib/app-update/build-info";
import { refreshCopyPacks } from "@/lib/engagement/copy-packs-load";
import { noteDeviceActive, type DevicePlatform } from "@/lib/engagement/devices";
import { deviceClock } from "@/lib/notifications/clock";
import { engagementStrings } from "@/lib/i18n/features/engagement";
import { useDatabaseStatus } from "@/lib/database/provider";
import { subscribeReviewActivity } from "@/lib/fsrs/review-events";
import { deviceZoneKey } from "@/lib/habit/dates";
import { notificationsStrings } from "@/lib/i18n/features/notifications";
import { useSettings } from "@/lib/settings/context";
import { subscribeSyncCompleted } from "@/lib/sync/events";
import { subscribeHabitChanged } from "@/lib/habit/use-habit-overview";
import { subscribeLinksChanged } from "@/lib/engagement/links-read";
import { runAfterHeldWork } from "@/lib/engagement/session-end-hold";
import { reminderPlatform } from "@/lib/notifications/platform";
import type { ReminderResponse } from "@/lib/notifications/platform-types";
import { openEntryRoute } from "@/lib/navigation/entry-route";
import {
  configureReminderPlatform,
  recordReminderOpened,
  requestRemindLater,
  rescheduleReminders,
} from "@/lib/notifications/schedule";
import type { ReminderRoute } from "@/lib/notifications/types";

const REVIEW_SETTLE_MS = 1500;
const ZONE_CHECK_MS = 60_000;

function warn(error: unknown) {
  console.warn("[Reminders]", error);
}

/**
 * D-59, 2.9.3: the heartbeat that says this install was open today. Written before the replan, so the
 * plan already knows which install is the reminder device. A failure never stops the replan.
 */
function noteActive(db: Parameters<typeof noteDeviceActive>[0]): Promise<void> {
  return noteDeviceActive(db, {
    today: deviceClock.dateOf(new Date()),
    version: installedAppVersion(),
    platform: Platform.OS as DevicePlatform,
  })
    .then(() => undefined)
    .catch((error: unknown) => console.warn("[Reminders] Could not note this device as active:", error));
}

/**
 * NOT-04: replan the next 14 days on app start, on return to the foreground, when the time zone
 * changes, after sync, after review activity (sessions and grades), and when the language changes.
 * Start and each return to the foreground also write this install's heartbeat (D-59). The periodic
 * work registers itself when the entry module loads (lib/engagement/background-task). Mount once,
 * under the database and settings providers.
 */
export function useReminderScheduling(): void {
  const { db, isReady } = useDatabaseStatus();
  const { uiLanguage, isLoaded } = useSettings();

  useEffect(() => {
    if (!db || !isReady || !isLoaded) return;
    let active = true;
    // GR2-03: a replan set off while the session end's card loads waits until it has filled.
    const run = () => {
      runAfterHeldWork(() => {
        if (active) rescheduleReminders(db, { language: uiLanguage }).catch(warn);
      });
    };
    // D-38: at most a weekly check for new copy packs; the next replan or Home load uses them.
    const checkCopyPacks = () => {
      refreshCopyPacks(db).catch((error: unknown) => console.warn("[Engagement] Copy pack check failed:", error));
    };
    checkCopyPacks();
    const strings = notificationsStrings[uiLanguage];
    configureReminderPlatform({
      channelName: strings.notifChannelName,
      extrasChannelName: engagementStrings[uiLanguage]["set.channel.extras"],
      remindLaterAction: strings.notifActionRemindLater,
    })
      .catch(warn)
      .then(() => noteActive(db))
      .finally(run);

    let zone = deviceZoneKey();
    let zoneTimer: ReturnType<typeof setInterval> | null = null;
    const startZoneWatch = () => {
      if (zoneTimer !== null) return;
      zoneTimer = setInterval(() => {
        const next = deviceZoneKey();
        if (next === zone) return;
        zone = next;
        run();
      }, ZONE_CHECK_MS);
    };
    const stopZoneWatch = () => {
      if (zoneTimer !== null) clearInterval(zoneTimer);
      zoneTimer = null;
    };
    if (AppState.currentState !== "background") startZoneWatch();
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "background") {
        stopZoneWatch();
        return;
      }
      if (state !== "active") return;
      zone = deviceZoneKey();
      startZoneWatch();
      checkCopyPacks();
      void noteActive(db).finally(run);
    });
    const unsubscribeSync = subscribeSyncCompleted(run);
    let reviewTimer: ReturnType<typeof setTimeout> | null = null;
    const settleThenRun = () => {
      if (reviewTimer) clearTimeout(reviewTimer);
      reviewTimer = setTimeout(run, REVIEW_SETTLE_MS);
    };
    const unsubscribeReview = subscribeReviewActivity(settleThenRun);
    // Excuses, pauses, onboarding and plan changes (including its reminder time) emit a habit change.
    const unsubscribeHabit = subscribeHabitChanged(settleThenRun);
    // 3.17, D-51: a link pull that brought a cheer or a buddy's kept day replans today.
    const unsubscribeLinks = subscribeLinksChanged(settleThenRun);
    return () => {
      active = false;
      appState.remove();
      stopZoneWatch();
      unsubscribeSync();
      unsubscribeReview();
      unsubscribeHabit();
      unsubscribeLinks();
      if (reviewTimer) clearTimeout(reviewTimer);
    };
  }, [db, isReady, isLoaded, uiLanguage]);
}

/**
 * Notification taps open the wird review for the user's plan, al-Kahf or Home, and "Remind me in 1
 * hour" sets the follow-up. A cold-start tap waits until the start route has redirected, and is not
 * routed while onboarding is open.
 */
/**
 * Responses already handled in this app process, by notification and action. A notification is acted
 * on once; the same response can arrive twice, live and again as the launch response the OS keeps, or
 * again when the listener subscribes anew, and must not schedule a follow-up or navigate twice.
 */
const MAX_HANDLED_RESPONSES = 256;
const handledResponses = new Set<string>();

/** Records the response and says whether it is new. */
function firstDelivery(response: ReminderResponse): boolean {
  const key = `${response.data.logId}:${response.action}`;
  if (handledResponses.has(key)) return false;
  if (handledResponses.size >= MAX_HANDLED_RESPONSES) {
    const oldest = handledResponses.values().next().value;
    if (oldest !== undefined) handledResponses.delete(oldest);
  }
  handledResponses.add(key);
  return true;
}

export function useReminderResponses(): void {
  const { db, isReady } = useDatabaseStatus();
  const pathname = usePathname();
  const navigationKey = useRootNavigationState()?.key;
  const container = useNavigationContainerRef();
  const [pendingRoute, setPendingRoute] = useState<ReminderRoute | null>(null);

  useEffect(() => {
    if (!db || !isReady) return;
    let active = true;
    const handle = (response: ReminderResponse) => {
      if (!active || !firstDelivery(response)) return;
      if (response.action === "remind_later") {
        requestRemindLater(db, response).catch(warn);
        return;
      }
      recordReminderOpened(db, response).catch(warn);
      setPendingRoute(response.data.route);
    };
    reminderPlatform
      .takeLaunchResponse()
      .then((response) => {
        if (response) handle(response);
      })
      .catch(warn);
    const unsubscribe = reminderPlatform.subscribeResponses(handle);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [db, isReady]);

  // The same entry rules as a widget tap (SPEC 3.9): onboarding, setup and a session with work under
  // way keep their screen; elsewhere the tap leaves the screen it lands on and opens the step.
  useEffect(() => {
    if (!db || !pendingRoute || !navigationKey || pathname === "/") return;
    openEntryRoute(db, pendingRoute, { pathname, getRootState: () => container.getRootState() }).catch(warn);
    setPendingRoute(null);
  }, [db, pendingRoute, navigationKey, pathname, container]);
}
