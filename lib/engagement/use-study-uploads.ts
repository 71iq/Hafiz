import { useEffect } from "react";
import { AppState } from "react-native";
import { useDatabaseStatus } from "@/lib/database/provider";
import { uploadStudyDays } from "@/lib/engagement/report-load";
import { useSettings } from "@/lib/settings/context";

/** A foreground try at most this often; the background task runs once a day as well. */
const STUDY_UPLOAD_MIN_MS = 60 * 60_000;

/**
 * Engagement spec v4, 9.4: a study participant's records for finished days go when the app starts
 * or returns to the foreground, at most hourly. For everyone else this reads one setting and stops.
 * Offline, nothing visible happens and the next try catches up (P-01).
 */
export function useStudyUploads(): void {
  const { db, isReady } = useDatabaseStatus();
  const { uiLanguage, isLoaded } = useSettings();

  useEffect(() => {
    if (!db || !isReady || !isLoaded) return;
    let last = 0;
    const run = () => {
      if (Date.now() - last < STUDY_UPLOAD_MIN_MS) return;
      last = Date.now();
      uploadStudyDays(db, { language: uiLanguage }).catch((error: unknown) =>
        console.warn("[Study] Upload failed:", error),
      );
    };
    run();
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") run();
    });
    return () => appState.remove();
  }, [db, isReady, isLoaded, uiLanguage]);
}
