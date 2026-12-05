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
 * GR2-03: the open request waiting for the app to be ready, kept outside React. While local storage
 * is prepared the app's providers remount this hook (AudioProviderBoundary wraps the tree once the
 * database exists), and a request held in component state was lost with the first mount, so a tap
 * during startup left the tab on Home. `done` acknowledges it to the service worker once it is acted
 * on; until then the worker keeps it and answers the next "ready" with it.
 */
let pendingOpen: Readonly<{ path: string; done: () => void }> | null = null;

/** Clears the waiting request between tests. */
export function resetWebPushOpenForTests(): void {
  pendingOpen = null;
}

/**
 * WP-29 (REMIND-11): a tapped push whose link is not Home (al-Kahf, or a wird reminder's /reminder,
 * GR1-05) brings an open Hafiz tab forward and asks it, through public/web-push-sw.js, to open that
 * link. The app's own navigation opens it, so the tab is not reloaded. A wird reminder follows the
 * same tap rules as a phone's notification or widget tap (openEntryRoute, REMIND-05): onboarding,
 * plan setup and a session with work under way keep their screen, and from another pushed screen
 * the step opens over the tabs so Back lands on Home. A request that arrives while the app is still
 * starting waits until the database and the navigator are ready (GR2-03). Web only; mount once.
 */
export function useWebPushOpenRequests(): void {
  const { db, isReady } = useDatabaseStatus();
  const pathname = usePathname();
  const navigationKey = useRootNavigationState()?.key;
  const container = useNavigationContainerRef();
  const [arrived, setArrived] = useState(0);

  useEffect(() => {
    if (Platform.OS !== "web") return;
    return webPushPlatform.onOpenRequest((path, done) => {
      pendingOpen = { path, done: done ?? (() => {}) };
      setArrived((count) => count + 1);
    });
  }, []);

  useEffect(() => {
    const request = pendingOpen;
    if (!request || !db || !isReady || !navigationKey || pathname === "/") return;
    pendingOpen = null;
    if (request.path === WEB_PUSH_REMINDER_PATH) {
      openEntryRoute(db, "wird", { pathname, getRootState: () => container.getRootState() })
        .catch((error: unknown) => console.warn("[Web push] Could not open the tapped reminder:", error))
        .finally(request.done);
      return;
    }
    if (request.path === "/home") router.navigate("/(tabs)/home");
    else router.push(request.path as Href);
    request.done();
  }, [arrived, db, isReady, navigationKey, pathname, container]);
}
