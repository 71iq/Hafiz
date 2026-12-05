import { useRef, type ReactNode } from "react";
import { Platform, View, type GestureResponderEvent, type LayoutChangeEvent, type ViewProps } from "react-native";
import type { DatabaseExecutor } from "@/lib/database/types";
import { localDateOf } from "@/lib/habit/dates";
import { recordHomeCardShown, recordHomeCardTap, type HomeCardId } from "@/lib/engagement/summary-signals";

/** A touch that moves less than this and ends within TAP_MS is a tap, not a scroll. */
const TAP_SLOP = 10;
const TAP_MS = 700;
const CONTROL_SELECTOR =
  'button, a, [role="button"], [role="link"], [role="switch"], [role="radio"], [role="checkbox"]';

/**
 * 9.5 (GR2-04): counts a Home card's showing and the taps on it for the opt-in summary, on this
 * device only. Wraps the card without changing it: the card shows when this box has height (a card
 * that renders nothing leaves it empty), at most one row a day. On web a tap is a click on a control
 * inside the card; on native, a short touch that did not scroll. Logging never blocks the card.
 */
export function HomeCardSignal({
  db,
  card,
  children,
}: {
  db: DatabaseExecutor;
  card: HomeCardId;
  children: ReactNode;
}) {
  const shownOn = useRef<string | null>(null);
  const touch = useRef<{ x: number; y: number; at: number } | null>(null);

  const onLayout = (event: LayoutChangeEvent) => {
    if (event.nativeEvent.layout.height <= 0) return;
    const today = localDateOf(new Date());
    if (shownOn.current === today) return;
    shownOn.current = today;
    recordHomeCardShown(db, card).catch((error: unknown) => console.warn("[Home] Card log failed:", error));
  };
  const tap = () =>
    recordHomeCardTap(db, card).catch((error: unknown) => console.warn("[Home] Card log failed:", error));

  const input: Partial<ViewProps> & { onClick?: (event: { target: unknown }) => void } =
    Platform.OS === "web"
      ? {
          onClick: (event) => {
            const target = event.target as { closest?: (selector: string) => unknown } | null;
            if (target?.closest?.(CONTROL_SELECTOR)) tap();
          },
        }
      : {
          onTouchStart: (event: GestureResponderEvent) => {
            const { pageX, pageY } = event.nativeEvent;
            touch.current = { x: pageX, y: pageY, at: Date.now() };
          },
          onTouchEnd: (event: GestureResponderEvent) => {
            const start = touch.current;
            touch.current = null;
            if (!start) return;
            const { pageX, pageY } = event.nativeEvent;
            const still = Math.abs(pageX - start.x) < TAP_SLOP && Math.abs(pageY - start.y) < TAP_SLOP;
            if (still && Date.now() - start.at < TAP_MS) tap();
          },
        };

  return (
    <View onLayout={onLayout} testID={`home-card-${card}`} {...(input as ViewProps)}>
      {children}
    </View>
  );
}
