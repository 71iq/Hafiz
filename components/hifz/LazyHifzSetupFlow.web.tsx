import { lazy, Suspense, type ComponentProps } from "react";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";
import type { HifzSetupFlow } from "./HifzSetupFlow";

const SetupFlow = lazy(() => import("./HifzSetupFlow").then((m) => ({ default: m.HifzSetupFlow })));

export function LazyHifzSetupFlow(props: ComponentProps<typeof HifzSetupFlow>) {
  return (
    <ErrorBoundary section="HifzSetupFlow" variant="section" showHome={false}>
      <Suspense fallback={null}>
        <SetupFlow {...props} />
      </Suspense>
    </ErrorBoundary>
  );
}
