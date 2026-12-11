import { lazy, Suspense, type ComponentProps } from "react";
import type { ActivityHeatmap } from "./ActivityHeatmap";
import type { DefaultDeckProgressChart } from "./DefaultDeckProgressChart";
import type { SurahProgressBrowser, SurahProgressList } from "./SurahProgressList";

const Heatmap = lazy(() => import("./ActivityHeatmap").then((m) => ({ default: m.ActivityHeatmap })));
const DeckChart = lazy(() =>
  import("./DefaultDeckProgressChart").then((m) => ({ default: m.DefaultDeckProgressChart })),
);
const SurahList = lazy(() => import("./SurahProgressList").then((m) => ({ default: m.SurahProgressList })));
const SurahBrowser = lazy(() => import("./SurahProgressList").then((m) => ({ default: m.SurahProgressBrowser })));

export function LazyActivityHeatmap(props: ComponentProps<typeof ActivityHeatmap>) {
  return (
    <Suspense fallback={null}>
      <Heatmap {...props} />
    </Suspense>
  );
}

export function LazyDefaultDeckProgressChart(props: ComponentProps<typeof DefaultDeckProgressChart>) {
  return (
    <Suspense fallback={null}>
      <DeckChart {...props} />
    </Suspense>
  );
}

export function LazySurahProgressList(props: ComponentProps<typeof SurahProgressList>) {
  return (
    <Suspense fallback={null}>
      <SurahList {...props} />
    </Suspense>
  );
}

export function LazySurahProgressBrowser(props: ComponentProps<typeof SurahProgressBrowser>) {
  return (
    <Suspense fallback={null}>
      <SurahBrowser {...props} />
    </Suspense>
  );
}
