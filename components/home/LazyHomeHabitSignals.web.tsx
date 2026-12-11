import { lazy, Suspense, type ComponentProps } from "react";
import type { HomeHabitSignals, HomeReturnCards } from "./HomeHabitSignals";

const Signals = lazy(() => import("./HomeHabitSignals").then((m) => ({ default: m.HomeHabitSignals })));
const ReturnCards = lazy(() => import("./HomeHabitSignals").then((m) => ({ default: m.HomeReturnCards })));

export function LazyHomeHabitSignals(props: ComponentProps<typeof HomeHabitSignals>) {
  if (!props.habit && !props.reliability.issue) return null;
  return (
    <Suspense fallback={null}>
      <Signals {...props} />
    </Suspense>
  );
}

export function LazyHomeReturnCards(props: ComponentProps<typeof HomeReturnCards>) {
  if (props.welcomeBack === null && !props.elsewhereBack) return null;
  return (
    <Suspense fallback={null}>
      <ReturnCards {...props} />
    </Suspense>
  );
}
