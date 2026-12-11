import { lazy, Suspense, type ComponentProps } from "react";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";
import type { MeaningsLevelCheck } from "./MeaningsLevelCheck";

const LevelCheck = lazy(() => import("./MeaningsLevelCheck").then((m) => ({ default: m.MeaningsLevelCheck })));

export function LazyMeaningsLevelCheck(props: ComponentProps<typeof MeaningsLevelCheck>) {
  return (
    <ErrorBoundary section="MeaningsLevelCheck" variant="section" showHome={false}>
      <Suspense fallback={null}>
        <LevelCheck {...props} />
      </Suspense>
    </ErrorBoundary>
  );
}
