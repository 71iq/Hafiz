import { lazy, Suspense, type ComponentProps } from "react";
import type { MeaningsLevelCheck } from "./MeaningsLevelCheck";

const LevelCheck = lazy(() => import("./MeaningsLevelCheck").then((m) => ({ default: m.MeaningsLevelCheck })));

export function LazyMeaningsLevelCheck(props: ComponentProps<typeof MeaningsLevelCheck>) {
  return (
    <Suspense fallback={null}>
      <LevelCheck {...props} />
    </Suspense>
  );
}
