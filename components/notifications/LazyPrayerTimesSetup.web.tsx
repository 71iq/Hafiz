import { lazy, Suspense } from "react";
import type { PrayerTimesSetupProps } from "./PrayerTimesSetup";

const Setup = lazy(() => import("./PrayerTimesSetup").then((m) => ({ default: m.PrayerTimesSetup })));

export function LazyPrayerTimesSetup(props: PrayerTimesSetupProps) {
  return (
    <Suspense fallback={null}>
      <Setup {...props} />
    </Suspense>
  );
}
