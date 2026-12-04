import { useEffect } from "react";
import { AppState } from "react-native";
import { useAuthStore } from "@/lib/auth/store";
import { useDatabaseStatus } from "@/lib/database/provider";
import { refreshLinks } from "@/lib/engagement/links-load";
import { subscribeSyncPulled } from "@/lib/sync/events";

/**
 * Engagement spec v4, 6.9 and 3.13: pulls links when the app starts, comes to the foreground or the
 * signed-in account changes (at most every 5 minutes), and asks for the 2-hour background interval
 * while any link exists. Offline or with links off, this does nothing visible (P-01).
 *
 * A signed-in device posts its days only after this run's first sync pull, once no restore consent
 * waits (links-load). Only a pull that posts starts the 5-minute wait, and a pull still running that
 * does not post is followed by one more, so the pull after the run's first finished sync posts at
 * once, even when that sync moved nothing (GR1-04: a reload after a buddy joined otherwise never
 * posted the day already kept, and the buddy never saw it).
 */
export function useLinkPulls(): void {
  const { db, isReady } = useDatabaseStatus();
  const userId = useAuthStore((state) => state.user?.id ?? null);

  useEffect(() => {
    if (!db || !isReady) return;
    let active = true;
    const pull = (force: boolean) => {
      refreshLinks(db, { force })
        .then((cache) => (active ? ensureLinkInterval(cache?.links.length ?? 0) : undefined))
        .catch((error: unknown) => console.warn("[Links] Pull failed:", error));
    };
    // A changed account pulls at once, so the previous account's links never stay on screen.
    pull(true);
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") pull(false);
    });
    const unsubscribeSync = subscribeSyncPulled(() => pull(false));
    return () => {
      active = false;
      appState.remove();
      unsubscribeSync();
    };
  }, [db, isReady, userId]);
}

/**
 * 3.13: the 2-hour interval while a link exists. The task module is loaded here, not at the top, so
 * the root layout does not pull the periodic work's imports (the widget publisher) into every screen
 * test; on a device the entry module has already loaded it.
 */
async function ensureLinkInterval(linkCount: number): Promise<void> {
  const { ensureEngagementBackgroundTask } =
    require("@/lib/engagement/background-task") as typeof import("@/lib/engagement/background-task");
  await ensureEngagementBackgroundTask(linkCount);
}
