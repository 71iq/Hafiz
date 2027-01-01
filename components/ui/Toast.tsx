import { useCallback, useEffect, useRef } from "react";
import { AccessibilityInfo, Animated, Platform, Pressable, Text, View } from "react-native";
import { useReducedMotionPreference } from "@/lib/ui/reduced-motion";
import { useSettings, type ThemePalette } from "@/lib/settings/context";

type Props = {
  message: string | null;
  onDismiss: () => void;
  /** Explicit hold time. Omit it to use the shared reading-time rule (C03). */
  duration?: number;
  /** Top of the notice relative to its overlay, in layout units. */
  top?: number;
  /**
   * Notices are announced politely, once. Pass false only when the control that triggered the
   * notice already announces the same text, so it is not read twice.
   */
  announce?: boolean;
  /** One action beside the message, such as Undo. The toast then takes touches on that button. */
  action?: Readonly<{ label: string; onPress: () => void }>;
  /** Reading direction for a toast with an action, so the button sits at the end. */
  dir?: "ltr" | "rtl";
};

/** Inverse-surface pill per theme: dark on the light themes, light on the dark ones (all above 12:1). */
export const TOAST_INVERSE_COLORS: Record<ThemePalette, { surface: string; text: string }> = {
  white: { surface: "#27272A", text: "#FFFFFF" },
  beige: { surface: "#3E342B", text: "#FFF8F1" },
  dark: { surface: "#F5F5F5", text: "#0A0A0A" },
  amoled: { surface: "#E5E5E5", text: "#000000" },
};

const NOTICE_BASE_MS = 2000;
const NOTICE_PER_WORD_MS = 60;
const NOTICE_MAX_MS = 6000;

/** C03: min(6000, 2000 + 60 * visible word count) of the displayed localized text. */
export function noticeDurationMs(message: string): number {
  const words = message.trim().split(/\s+/u).filter(Boolean).length;
  return Math.min(NOTICE_MAX_MS, NOTICE_BASE_MS + NOTICE_PER_WORD_MS * words);
}

type Phase = {
  target: 0 | 1;
  deadline: number;
};

export function Toast({ message, onDismiss, duration: explicitDuration, top = 60, announce = true, action, dir = "ltr" }: Props) {
  const { effectiveTheme } = useSettings();
  const inverse = TOAST_INVERSE_COLORS[effectiveTheme] ?? TOAST_INVERSE_COLORS.white;
  const duration = explicitDuration ?? (message ? noticeDurationMs(message) : NOTICE_BASE_MS);
  const opacity = useRef(new Animated.Value(0)).current;
  const animation = useRef<Animated.CompositeAnimation | null>(null);
  const latestReduceMotion = useRef(true);
  const phase = useRef<Phase | null>(null);
  const reduceMotion = useReducedMotionPreference();

  const updateOpacity = useCallback(
    (target: 0 | 1, remaining: number) => {
      animation.current?.stop();
      animation.current = null;

      if (latestReduceMotion.current || remaining <= 0) {
        opacity.setValue(target);
        return;
      }

      const nextAnimation = Animated.timing(opacity, {
        toValue: target,
        duration: Math.min(200, remaining),
        useNativeDriver: true,
      });
      animation.current = nextAnimation;
      nextAnimation.start();
    },
    [opacity],
  );

  useEffect(() => {
    latestReduceMotion.current = reduceMotion;
    const currentPhase = phase.current;
    if (!currentPhase) return;
    updateOpacity(currentPhase.target, Math.max(0, currentPhase.deadline - Date.now()));
  }, [reduceMotion, updateOpacity]);

  useEffect(() => {
    let active = true;
    let holdTimer: ReturnType<typeof setTimeout> | undefined;
    let tailTimer: ReturnType<typeof setTimeout> | undefined;

    if (message) {
      // Announce once, politely. Android and web use the live region below; iOS needs an explicit
      // announcement.
      if (announce && Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(message);
      phase.current = { target: 1, deadline: Date.now() + 200 };
      updateOpacity(1, 200);

      holdTimer = setTimeout(() => {
        if (!active) return;
        phase.current = { target: 0, deadline: Date.now() + 200 };
        updateOpacity(0, 200);
        tailTimer = setTimeout(() => {
          if (!active) return;
          active = false;
          onDismiss();
        }, 200);
      }, duration);
    } else {
      phase.current = null;
      updateOpacity(0, 0);
    }

    return () => {
      active = false;
      if (holdTimer !== undefined) clearTimeout(holdTimer);
      if (tailTimer !== undefined) clearTimeout(tailTimer);
      phase.current = null;
      animation.current?.stop();
      animation.current = null;
    };
    // announce is read once per message; changing it must not restart the timers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [message, duration, onDismiss, updateOpacity]);

  if (!message) return null;

  if (action) {
    return (
      <Animated.View
        pointerEvents="box-none"
        style={{ position: "absolute", top, left: 0, right: 0, alignItems: "center", zIndex: 9999, opacity }}
      >
        <View
          style={{
            flexDirection: dir === "rtl" ? "row-reverse" : "row",
            direction: "ltr",
            alignItems: "center",
            gap: 4,
            backgroundColor: inverse.surface,
            borderRadius: 999,
            // The row is laid out left to right, so the message side takes the wider padding.
            paddingLeft: dir === "rtl" ? 6 : 20,
            paddingRight: dir === "rtl" ? 20 : 6,
            marginHorizontal: 16,
            maxWidth: 560,
          }}
        >
          <Text
            accessibilityLiveRegion={announce ? "polite" : undefined}
            aria-live={announce ? "polite" : undefined}
            style={{
              flexShrink: 1,
              color: inverse.text,
              fontFamily: "Manrope_600SemiBold",
              fontSize: 13,
              paddingVertical: 10,
              writingDirection: dir,
              textAlign: dir === "rtl" ? "right" : "left",
            }}
          >
            {message}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={action.label}
            onPress={action.onPress}
            hitSlop={4}
            style={{ minHeight: 44, minWidth: 44, justifyContent: "center", alignItems: "center", paddingHorizontal: 12 }}
          >
            <Text style={{ color: inverse.text, fontFamily: "Manrope_700Bold", fontSize: 13, textDecorationLine: "underline" }}>
              {action.label}
            </Text>
          </Pressable>
        </View>
      </Animated.View>
    );
  }

  return (
    <Animated.View
      pointerEvents="none"
      style={{
        position: "absolute",
        top,
        left: 0,
        right: 0,
        alignItems: "center",
        zIndex: 9999,
        opacity,
      }}
    >
      <Text
        accessibilityLiveRegion={announce ? "polite" : undefined}
        aria-live={announce ? "polite" : undefined}
        style={{
          backgroundColor: inverse.surface,
          color: inverse.text,
          fontFamily: "Manrope_600SemiBold",
          fontSize: 13,
          paddingHorizontal: 20,
          paddingVertical: 10,
          marginHorizontal: 16,
          maxWidth: 560,
          textAlign: "center",
          borderRadius: 999,
          overflow: "hidden",
        }}
      >
        {message}
      </Text>
    </Animated.View>
  );
}
