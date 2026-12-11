import { useCallback, useMemo, useState } from "react";
import { Pressable, View, type ViewStyle } from "react-native";

/**
 * Web implementation of the four chrome/navigation animations using GPU-composited CSS
 * transitions instead of bundling react-native-reanimated (~722 KB source) on web.
 */
export const ChromeAnimatedView = View;
export const ChromeAnimatedPressable = Pressable;

type WebTransitionStyle = ViewStyle & {
  transitionProperty?: string;
  transitionDuration?: string;
  transitionTimingFunction?: string;
};

export function usePressScaleAnimation(reduceMotion: boolean) {
  const [pressed, setPressedState] = useState(false);

  const setPressed = useCallback((next: boolean) => {
    setPressedState(next);
  }, []);

  const animatedStyle = useMemo<WebTransitionStyle>(
    () => ({
      transform: [{ scale: pressed ? 0.98 : 1 }],
      transitionProperty: "transform",
      transitionDuration: reduceMotion ? "0ms" : "120ms",
      transitionTimingFunction: "cubic-bezier(0.2, 0.8, 0.2, 1)",
    }),
    [pressed, reduceMotion],
  );

  return { animatedStyle, setPressed };
}

export function useBottomBarSlideAnimation(chromeVisible: boolean, reduceMotion: boolean) {
  return useMemo<WebTransitionStyle>(
    () => ({
      transform: [{ translateY: chromeVisible ? 0 : 120 }],
      opacity: chromeVisible ? 1 : 0,
      transitionProperty: "transform, opacity",
      transitionDuration: reduceMotion ? "0ms" : "200ms",
      transitionTimingFunction: "ease",
    }),
    [chromeVisible, reduceMotion],
  );
}

export function useFloatingPanelAnimation(open: boolean, isRTL: boolean, reduceMotion: boolean) {
  return useMemo<WebTransitionStyle>(() => {
    const hiddenOffset = isRTL ? 24 : -24;
    return {
      opacity: open ? 1 : 0,
      transform: [{ translateX: open ? 0 : hiddenOffset }],
      transitionProperty: "transform, opacity",
      transitionDuration: reduceMotion ? "0ms" : "180ms",
      transitionTimingFunction: "ease",
    };
  }, [isRTL, open, reduceMotion]);
}

export function useMushafChromeAnimation(chromeVisible: boolean, measuredHeaderH: number | null) {
  const headerAnimStyle = useMemo<WebTransitionStyle>(() => {
    if (measuredHeaderH == null) {
      return { opacity: 1, overflow: "hidden" };
    }
    return {
      height: chromeVisible ? measuredHeaderH : 0,
      opacity: chromeVisible ? 1 : 0,
      overflow: "hidden",
      transitionProperty: "height, opacity",
      transitionDuration: "200ms",
      transitionTimingFunction: "ease",
    };
  }, [chromeVisible, measuredHeaderH]);

  const sliderAnimStyle = useMemo<WebTransitionStyle>(
    () => ({
      opacity: chromeVisible ? 1 : 0,
      transitionProperty: "opacity",
      transitionDuration: "200ms",
      transitionTimingFunction: "ease",
    }),
    [chromeVisible],
  );

  return { headerAnimStyle, sliderAnimStyle };
}
