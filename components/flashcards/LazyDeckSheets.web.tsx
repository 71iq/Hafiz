import { lazy, Suspense, type ComponentProps } from "react";
import type { DeckCardsSheet } from "./DeckCardsSheet";
import type { DeckReviewSettingsSheet } from "./DeckReviewSettingsSheet";
import type { SmartDeckFilterSheet } from "./SmartDeckFilterSheet";

const DeckCards = lazy(() => import("./DeckCardsSheet").then((m) => ({ default: m.DeckCardsSheet })));
const DeckReviewSettings = lazy(() =>
  import("./deck-config-sheets").then((m) => ({ default: m.DeckReviewSettingsSheet })),
);
const SmartDeckFilter = lazy(() =>
  import("./deck-config-sheets").then((m) => ({ default: m.SmartDeckFilterSheet })),
);

export function LazyDeckCardsSheet(props: ComponentProps<typeof DeckCardsSheet>) {
  if (!props.visible) return null;
  return (
    <Suspense fallback={null}>
      <DeckCards {...props} />
    </Suspense>
  );
}

export function LazyDeckReviewSettingsSheet(props: ComponentProps<typeof DeckReviewSettingsSheet>) {
  if (!props.visible) return null;
  return (
    <Suspense fallback={null}>
      <DeckReviewSettings {...props} />
    </Suspense>
  );
}

export function LazySmartDeckFilterSheet(props: ComponentProps<typeof SmartDeckFilterSheet>) {
  if (!props.visible) return null;
  return (
    <Suspense fallback={null}>
      <SmartDeckFilter {...props} />
    </Suspense>
  );
}
