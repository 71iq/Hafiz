import { useEffect, useRef } from "react";
import { AppState } from "react-native";
import { ErrorBoundary as ScopedErrorBoundary } from "@/components/ui/ErrorBoundary";
import { useBoardBandRefresh } from "@/lib/board/refresh";
import { useDatabaseStatus } from "@/lib/database/provider";
import type { AppDatabase } from "@/lib/database/types";
import { firstVisitEndTracker, recordFirstVisit, recordFirstVisitEnd } from "@/lib/engagement/onboarding";
import { useLinkPulls } from "@/lib/engagement/use-link-pulls";
import { useStudyUploads } from "@/lib/engagement/use-study-uploads";
import { useReminderScheduling } from "@/lib/notifications/use-reminder-scheduling";
import { useWebPushAccount } from "@/lib/notifications/use-web-push";
import { useWidgetPublishing } from "@/lib/widget/use-widget-publishing";

function EngagementBackgroundLifecycle({ appLaunchedAt }: { appLaunchedAt: Date }) {
  const { db, isReady } = useDatabaseStatus();
  const firstVisitRef = useRef<{
    db: AppDatabase | null;
    recorded: Promise<void> | null;
    backgroundAt: Date | null;
    backgroundSaved: boolean;
  }>({ db: null, recorded: null, backgroundAt: null, backgroundSaved: false });

  useEffect(() => {
    // A short pause (a permission dialog during setup) does not end the first visit.
    const tracker = firstVisitEndTracker((at) => {
      const state = firstVisitRef.current;
      if (state.backgroundAt) return;
      state.backgroundAt = at;
      if (state.db && state.recorded && !state.backgroundSaved) {
        state.backgroundSaved = true;
        const activeDb = state.db;
        void state.recorded
          .then(() => recordFirstVisitEnd(activeDb, at))
          .catch((error: unknown) => console.warn("[Engagement] Could not record the first visit:", error));
      }
    });
    const sub = AppState.addEventListener("change", tracker.onChange);
    return () => {
      sub.remove();
      tracker.stop();
    };
  }, []);

  useEffect(() => {
    if (!db || !isReady) return;
    const state = firstVisitRef.current;
    state.db = db;
    if (!state.recorded) {
      state.recorded = recordFirstVisit(db, appLaunchedAt);
    }
    const pendingBg = !state.backgroundSaved ? state.backgroundAt : null;
    if (pendingBg) state.backgroundSaved = true;
    void state.recorded
      .then(() => pendingBg && recordFirstVisitEnd(db, pendingBg))
      .catch((error: unknown) => console.warn("[Engagement] Could not record the first visit:", error));
  }, [appLaunchedAt, db, isReady]);

  useReminderScheduling();
  useLinkPulls();
  useStudyUploads();
  useWebPushAccount();
  return null;
}

function WidgetPublishingLifecycle() {
  useWidgetPublishing();
  return null;
}

function BoardBandRefreshRunner() {
  useBoardBandRefresh();
  return null;
}

function BoardBandRefresh() {
  const { isReady } = useDatabaseStatus();
  return isReady ? <BoardBandRefreshRunner /> : null;
}

export function DeferredBackgroundHost({ appLaunchedAt }: { appLaunchedAt: Date }) {
  return (
    <>
      <ScopedErrorBoundary section="background:engagement" fallback={null}>
        <EngagementBackgroundLifecycle appLaunchedAt={appLaunchedAt} />
      </ScopedErrorBoundary>
      <ScopedErrorBoundary section="background:widget-publishing" fallback={null}>
        <WidgetPublishingLifecycle />
      </ScopedErrorBoundary>
      <ScopedErrorBoundary section="background:board-refresh" fallback={null}>
        <BoardBandRefresh />
      </ScopedErrorBoundary>
    </>
  );
}
