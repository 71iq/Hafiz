import { lazy, Suspense, type ComponentProps } from "react";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";
import type { CommentsSheet } from "./CommentsSheet";
import type { WriteReflectionSheet } from "./WriteReflectionSheet";

const Comments = lazy(() => import("./CommentsSheet").then((m) => ({ default: m.CommentsSheet })));
const WriteReflection = lazy(() => import("./WriteReflectionSheet").then((m) => ({ default: m.WriteReflectionSheet })));

export function LazyCommentsSheet(props: ComponentProps<typeof CommentsSheet>) {
  if (!props.reflectionId) return null;
  return (
    <ErrorBoundary section="CommentsSheet" variant="section" showHome={false}>
      <Suspense fallback={null}>
        <Comments {...props} />
      </Suspense>
    </ErrorBoundary>
  );
}

export function LazyWriteReflectionSheet(props: ComponentProps<typeof WriteReflectionSheet>) {
  if (!props.open) return null;
  return (
    <ErrorBoundary section="WriteReflectionSheet" variant="section" showHome={false}>
      <Suspense fallback={null}>
        <WriteReflection {...props} />
      </Suspense>
    </ErrorBoundary>
  );
}
