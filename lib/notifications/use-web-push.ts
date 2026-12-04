import { useEffect, useRef } from "react";
import { Platform } from "react-native";
import { router, usePathname, type Href } from "expo-router";
import { useAuthStore } from "@/lib/auth/store";
import { useDatabaseStatus } from "@/lib/database/provider";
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

/** Screens where a recitation may be under way; a tapped wird reminder leaves them where they are. */
const SESSION_PATHS = ["/hifz/review", "/hifz/memorize", "/flashcards/session"];

/** Whether a tapped push's link should move an open tab now showing `pathname`. */
export function webPushOpensOver(pathname: string, path: string): boolean {
  if (path !== WEB_PUSH_REMINDER_PATH) return true;
  return !SESSION_PATHS.some((session) => pathname === session || pathname.startsWith(`${session}/`));
}

/**
 * WP-29 (REMIND-11): a tapped push whose link is not Home (al-Kahf, or a wird reminder's /reminder,
 * GR1-05) brings an open Hafiz tab forward and asks it, through public/web-push-sw.js, to open that
 * link. The app's own navigation opens it, so the tab is not reloaded, and a session under way stays
 * where it is. Web only; mount once.
 */
export function useWebPushOpenRequests(): void {
  const pathname = usePathname();
  const current = useRef(pathname);
  current.current = pathname;
  useEffect(() => {
    if (Platform.OS !== "web") return;
    return webPushPlatform.onOpenRequest((path) => {
      if (!webPushOpensOver(current.current, path)) return;
      if (path === "/home") router.navigate("/(tabs)/home");
      else router.push(path as Href);
    });
  }, []);
}
