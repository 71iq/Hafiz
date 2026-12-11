import { lazy, Suspense, type ComponentProps } from "react";
import type { HabitBreakSheet } from "./HabitBreakSheet";
import type { LinksSheet } from "./LinksSheet";

const HabitBreak = lazy(() => import("./HabitBreakSheet").then((m) => ({ default: m.HabitBreakSheet })));
const Links = lazy(() => import("./LinksSheet").then((m) => ({ default: m.LinksSheet })));

export function LazyHabitBreakSheet(props: ComponentProps<typeof HabitBreakSheet>) {
  if (!props.open) return null;
  return (
    <Suspense fallback={null}>
      <HabitBreak {...props} />
    </Suspense>
  );
}

export function LazyLinksSheet(props: ComponentProps<typeof LinksSheet>) {
  if (!props.open) return null;
  return (
    <Suspense fallback={null}>
      <Links {...props} />
    </Suspense>
  );
}
