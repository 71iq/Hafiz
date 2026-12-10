import { View, type ViewProps } from "react-native";
import { cn } from "@/lib/utils";
import { forwardRef } from "react";

const CARD_ELEVATIONS = {
  surface: "bg-surface dark:bg-surface-dark",
  low: "bg-surface-low dark:bg-surface-dark-low",
  mid: "bg-surface-mid dark:bg-surface-dark-mid",
  high: "bg-surface-high dark:bg-surface-dark-high",
  bright: "bg-surface-bright dark:bg-surface-dark-bright",
} as const;

type CardElevation = keyof typeof CARD_ELEVATIONS;
type CardProps = ViewProps & { elevation?: CardElevation | null };

export const Card = forwardRef<View, CardProps>(({ elevation, className, ...props }, ref) => (
  <View
    ref={ref}
    className={cn("rounded-4xl overflow-hidden", CARD_ELEVATIONS[elevation ?? "low"], className)}
    {...props}
  />
));

Card.displayName = "Card";
