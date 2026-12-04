import { useEffect, useState } from "react";
import { Platform } from "react-native";
import { router, useNavigationContainerRef, usePathname, useRootNavigationState, type Href } from "expo-router";
import { useAuthStore } from "@/lib/auth/store";
import { useDatabaseStatus } from "@/lib/database/provider";
import { openEntryRoute } from "@/lib/navigation/entry-route";
import { releaseStaleWebPush, releaseWebPushFor } from "@/lib/notifications/web-push-load";
import { webPushPlatform } from "@/lib/notifications/web-push-platform";
import { WEB_PUSH_REMINDER_PATH } from "@/lib/notifications/web-push";

/**
 * WP-29 (3.15): web push belongs to the account that turned it on in this browser. When that account
 * leaves (sign-out, an ended session, or another account signing in), its plan is deleted with the
 * token it held and the browser's subscription ends, so no reminder for it reaches this browser. At
 * start, a state left for an account that is no longer here is released the same way. Web only;
 * mount once, under the database provider.
 */
export function useWebPushAccount(): void {
  const { db, isReady } = useDatabaseStatus();

  useEffect(() => {
    if (Platform.OS !== "web" || !db || !isReady) return;
    const warn = (error: unknown) => console.warn("[Web push] Could not release the plan:", error);
    const settle = () => {
      const { isInitialized, user } = useAuthStore.getState();
      if (isInitialized) releaseStaleWebPush(db, user?.id ?? null).catch(warn);
    };
    settle();
    return useAuthStore.subscribe((state, previous) => {
      if (previous.user && state.user?.id !== previous.user.id) {
        releaseWebPushFor(db, previous.user.id, previous.session?.access_token ?? null).catch(warn);
      } else if (state.isInitialized && !previous.isInitialized) {
        settle();
      }
    });
  }, [db, isReady]);
}

/**
 * WP-29 (REMIND-11): a tapped push whose link is not Home (al-Kahf, or a wird reminder's /reminder,
 * GR1-05) brings an open Hafiz tab forward and asks it, through public/web-push-sw.js, to open that
 * link. The app's own navigation opens it, so the tab is not reloaded. A wird reminder follows the
 * same tap rules as a phone's notification or widget tap (openEntryRoute, REMIND-05): onboarding,
 * plan setup and a session with work under way keep their screen, and from another pushed screen
 * the step opens over the tabs so Back lands on Home. Web only; mount once.
 */
export function useWebPushOpenRequests(): void {
  const { db, isReady } = useDatabaseStatus();
  const pathname = usePathname();
  const navigationKey = useRootNavigationState()?.key;
  const container = useNavigationContainerRef();
  const [reminderPending, setReminderPending] = useState(false);

  useEffect(() => {
    if (Platform.OS !== "web") return;
    return webPushPlatform.onOpenRequest((path) => {
      if (path === WEB_PUSH_REMINDER_PATH) setReminderPending(true);
      else if (path === "/home") router.navigate("/(tabs)/home");
      else router.push(path as Href);
    });
  }, []);

  useEffect(() => {
    if (!reminderPending || !db || !isReady || !navigationKey || pathname === "/") return;
    setReminderPending(false);
    openEntryRoute(db, "wird", { pathname, getRootState: () => container.getRootState() }).catch((error: unknown) =>
      console.warn("[Web push] Could not open the tapped reminder:", error),
    );
  }, [reminderPending, db, isReady, navigationKey, pathname, container]);
}
