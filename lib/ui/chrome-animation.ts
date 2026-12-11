import { useEffect, useRef } from "react";
import { Pressable } from "react-native";
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";

export const ChromeAnimatedView = Animated.View;
export const ChromeAnimatedPressable =
  typeof Animated.createAnimatedComponent === "function" ? Animated.createAnimatedComponent(Pressable) : Pressable;

export function usePressScaleAnimation(reduceMotion: boolean) {
  const scale = useSharedValue(1);
  const scaleTarget = useRef(1);

  useEffect(() => {
    if (reduceMotion) scale.value = scaleTarget.current;
  }, [reduceMotion, scale]);

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  const setPressed = (pressed: boolean) => {
    const target = pressed ? 0.98 : 1;
    scaleTarget.current = target;
    scale.value = reduceMotion
      ? target
      : withSpring(target, { damping: 15, stiffness: 400, reduceMotion: ReduceMotion.Never });
  };

  return { animatedStyle, setPressed };
}

export function useBottomBarSlideAnimation(chromeVisible: boolean, reduceMotion: boolean) {
  const hidden = useSharedValue(0);

  useEffect(() => {
    const target = chromeVisible ? 0 : 1;
    hidden.value = reduceMotion ? target : withTiming(target, { duration: 200, reduceMotion: ReduceMotion.Never });
  }, [chromeVisible, hidden, reduceMotion]);

  return useAnimatedStyle(() => ({
    transform: [{ translateY: hidden.value * 120 }],
    opacity: 1 - hidden.value,
  }));
}

export function useFloatingPanelAnimation(open: boolean, isRTL: boolean, reduceMotion: boolean) {
  const progress = useSharedValue(0);

  useEffect(() => {
    const target = open ? 1 : 0;
    progress.value = reduceMotion ? target : withTiming(target, { duration: 180, reduceMotion: ReduceMotion.Never });
  }, [open, progress, reduceMotion]);

  return useAnimatedStyle(() => {
    const hiddenOffset = isRTL ? 24 : -24;
    return {
      opacity: progress.value,
      transform: [{ translateX: hiddenOffset * (1 - progress.value) }],
    };
  });
}

export function useMushafChromeAnimation(chromeVisible: boolean, measuredHeaderH: number | null) {
  const headerHidden = useSharedValue(0);

  useEffect(() => {
    headerHidden.value = withTiming(chromeVisible ? 0 : 1, { duration: 200 });
  }, [chromeVisible, headerHidden]);

  const headerAnimStyle = useAnimatedStyle(() => {
    if (measuredHeaderH == null) {
      return { opacity: 1, overflow: "hidden" };
    }
    return {
      height: measuredHeaderH * (1 - headerHidden.value),
      opacity: 1 - headerHidden.value,
      overflow: "hidden",
    };
  });

  const sliderAnimStyle = useAnimatedStyle(() => ({
    opacity: 1 - headerHidden.value,
  }));

  return { headerAnimStyle, sliderAnimStyle };
}
