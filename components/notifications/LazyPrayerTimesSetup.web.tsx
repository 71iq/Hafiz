import { lazy, Suspense } from "react";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";
import type { PrayerTimesSetupProps } from "./PrayerTimesSetup";

const Setup = lazy(() => import("./PrayerTimesSetup").then((m) => ({ default: m.PrayerTimesSetup })));

export function LazyPrayerTimesSetup(props: PrayerTimesSetupProps) {
  return (
    <ErrorBoundary section="PrayerTimesSetup" variant="section" showHome={false}>
      <Suspense fallback={null}>
        <Setup {...props} />
      </Suspense>
    </ErrorBoundary>
  );
}
