import { useEffect } from "react";
import { Platform } from "react-native";
import { useAuthStore } from "@/lib/auth/store";
import { useDatabaseStatus } from "@/lib/database/provider";
import { releaseStaleWebPush, releaseWebPushFor } from "@/lib/notifications/web-push-load";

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
