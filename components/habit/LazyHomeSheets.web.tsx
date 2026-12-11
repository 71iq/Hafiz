import { lazy, Suspense, type ComponentProps } from "react";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";
import type { LinksSheet } from "./LinksSheet";

export { HabitBreakSheet as LazyHabitBreakSheet } from "./HabitBreakSheet";

const Links = lazy(() => import("./LinksSheet").then((m) => ({ default: m.LinksSheet })));

export function LazyLinksSheet(props: ComponentProps<typeof LinksSheet>) {
  if (!props.open) return null;
  return (
    <ErrorBoundary section="LinksSheet" variant="section" showHome={false}>
      <Suspense fallback={null}>
        <Links {...props} />
      </Suspense>
    </ErrorBoundary>
  );
}
