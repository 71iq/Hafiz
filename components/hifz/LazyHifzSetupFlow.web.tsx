import { lazy, Suspense, type ComponentProps } from "react";
import type { HifzSetupFlow } from "./HifzSetupFlow";

const SetupFlow = lazy(() => import("./HifzSetupFlow").then((m) => ({ default: m.HifzSetupFlow })));

export function LazyHifzSetupFlow(props: ComponentProps<typeof HifzSetupFlow>) {
  return (
    <Suspense fallback={null}>
      <SetupFlow {...props} />
    </Suspense>
  );
}
