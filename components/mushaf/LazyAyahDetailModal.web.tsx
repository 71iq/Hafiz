import { lazy, Suspense, type ComponentProps } from "react";
import type { AyahDetailModal, AyahDetailTabKey } from "./AyahDetailModal";

export type { AyahDetailTabKey };

const Modal = lazy(() => import("./AyahDetailModal").then((m) => ({ default: m.AyahDetailModal })));

export function LazyAyahDetailModal(props: ComponentProps<typeof AyahDetailModal>) {
  if (!props.target) return null;
  return (
    <Suspense fallback={null}>
      <Modal {...props} />
    </Suspense>
  );
}
