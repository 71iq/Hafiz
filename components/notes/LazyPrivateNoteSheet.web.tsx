import { lazy, Suspense, type ComponentProps } from "react";
import type { PrivateNoteSheet } from "./PrivateNoteSheet";

const Sheet = lazy(() => import("./PrivateNoteSheet").then((m) => ({ default: m.PrivateNoteSheet })));

export function LazyPrivateNoteSheet(props: ComponentProps<typeof PrivateNoteSheet>) {
  if (!props.open) return null;
  return (
    <Suspense fallback={null}>
      <Sheet {...props} />
    </Suspense>
  );
}
