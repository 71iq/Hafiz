import { lazy, Suspense } from "react";

const Host = lazy(() =>
  import("./DeferredBackgroundHost").then((m) => ({ default: m.DeferredBackgroundHost })),
);

export function LazyDeferredBackgroundHost({ appLaunchedAt }: { appLaunchedAt: Date }) {
  return (
    <Suspense fallback={null}>
      <Host appLaunchedAt={appLaunchedAt} />
    </Suspense>
  );
}
