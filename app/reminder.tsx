import { useEffect } from "react";
import { useRouter } from "expo-router";
import { DatabaseErrorState } from "@/components/ui/DatabaseErrorState";
import { LoadingScreen } from "@/components/LoadingScreen";
import { useDatabaseStatus } from "@/lib/database/provider";
import { useStrings } from "@/lib/i18n/useStrings";
import { resolveReminderHref } from "@/lib/notifications/reminder-route";

/**
 * GR1-05 (3.15): where a tapped web push wird reminder opens. The step is resolved here, on this
 * device, at the moment of the tap, through the same helper a phone's notification tap, the in-app
 * banner and the widget use (lib/notifications/reminder-route.ts), so it opens today's review step,
 * or Home when nothing is left or no plan is set up. This screen replaces itself with that step.
 */
export default function ReminderRoute() {
  const { db, isReady, progress, error } = useDatabaseStatus();
  const router = useRouter();
  const s = useStrings();

  useEffect(() => {
    if (!db || !isReady) return;
    let live = true;
    void resolveReminderHref(db, "wird")
      .catch((cause: unknown) => {
        console.warn("[Reminders] Could not resolve the tapped reminder:", cause);
        return "/(tabs)/home" as const;
      })
      .then((href) => {
        if (live) router.replace(href);
      });
    return () => {
      live = false;
    };
  }, [db, isReady, router]);

  if (error) return <DatabaseErrorState title={s.databaseError} message={error} />;
  return <LoadingScreen progress={isReady ? null : progress} showProgress={!isReady} />;
}
