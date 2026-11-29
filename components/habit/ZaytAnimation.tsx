import { Component, useCallback, useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Animated, AppState, Dimensions, Platform, Pressable, StyleSheet, View } from "react-native";
import { Image } from "expo-image";
import { NavigationContext } from "@react-navigation/native";
import { useStrings } from "@/lib/i18n/useStrings";
import { useSettings } from "@/lib/settings/context";
import { useReducedMotionPreference } from "@/lib/ui/reduced-motion";
import {
  isZaytPose,
  zaytMotionAllowed,
  zaytPoseStill,
  zaytPoster,
  zaytWidth,
  type ZaytRequest,
  type ZaytTheme,
} from "@/lib/zayt/animations";
import { FIDGETS, POSTURES, zaytMoment, type ZaytPose } from "@/lib/zayt/machine";
import { isZaytPresented, markZaytPresented } from "@/lib/zayt/presentation";
import type { ZaytController, ZaytRigProps } from "@/components/zayt/rig-types";

// Resolve the platform module inside the error boundary so a missing native runtime also falls back.
function Rig(props: ZaytRigProps) {
  const Player = (require("@/components/zayt/ZaytRig") as typeof import("@/components/zayt/ZaytRig")).default;
  return <Player {...props} />;
}
type Props = ZaytRequest & Readonly<{ height: number; presentationId: string | null; onPresented?: () => void }>;
export const hidden = {
  accessible: false,
  accessibilityElementsHidden: true,
  importantForAccessibility: "no-hide-descendants",
  "aria-hidden": true,
} as const;
/** The poster and the surface swap over this long once the surface has painted. */
const CROSS_FADE_MS = 200;

export function useZaytTheme(): ZaytTheme {
  const { isDark, effectiveTheme } = useSettings();
  return effectiveTheme ?? (isDark ? "dark" : "light");
}

function Poster({ source, testID, onShown }: { source: number; testID?: string; onShown?: () => void }) {
  return (
    <Image
      {...hidden}
      alt=""
      source={source}
      placeholder={require("@/assets/zayt/rest-placeholder.json")}
      placeholderContentFit="contain"
      contentFit="contain"
      transition={null}
      style={StyleSheet.absoluteFill}
      testID={testID}
      // Android reports the main image on screen through onDisplay; the web only reports its load.
      onDisplay={Platform.OS === "web" ? undefined : onShown}
      onLoad={Platform.OS === "web" ? onShown : undefined}
      onError={onShown}
    />
  );
}

/** The settings row and the memorization intention explicitly request a still. */
export function ZaytStill({ tier, height, pose = "rest" }: { tier: "S" | "M"; height: number; pose?: ZaytPose }) {
  const theme = useZaytTheme();
  return (
    <View {...hidden} style={{ width: zaytWidth(tier, height), height }}>
      <Poster source={zaytPoseStill(tier, pose, theme)} testID={`zayt-${pose}`} />
    </View>
  );
}

/**
 * Callers own Show Zayt, card selection and the event ID. The same visible artboard receives every input.
 * The matching poster paints first; the Rive surface mounts only after the poster is on screen, so a
 * new card never shows an empty frame while the renderer loads, and the two cross-fade once the
 * surface paints. iOS, reduced motion and a missing player keep the poster.
 */
export function ZaytAnimation(props: Props) {
  const { tier, height, animation } = props;
  const { isDark } = useSettings();
  const theme = useZaytTheme();
  const reduced = useReducedMotionPreference();
  const focused = useScreenFocused();
  const active = useAppActive();
  const canMove = zaytMotionAllowed(Platform.OS) && !reduced && active && focused;
  const viewRef = useRef<View>(null);
  const visible = useInView(viewRef, canMove);
  const [failed, setFailed] = useState(false);
  const onError = useCallback(() => setFailed(true), []);
  const [posterShown, setPosterShown] = useState(false);
  const onPosterShown = useCallback(() => setPosterShown(true), []);
  const taps = useRef({ count: 0, last: -Infinity });
  useEffect(() => {
    if (!focused) taps.current = { count: 0, last: -Infinity };
  }, [focused]);
  const startedHere = useRef<string | null>(null);
  useEffect(() => {
    if (!visible) startedHere.current = null;
  }, [visible]);
  const action = isZaytPose(animation) ? null : zaytMoment(animation, props.firstWeekDay, props.lifetimeTier);
  const pose = action?.pose ?? (isZaytPose(animation) ? animation : "rest");
  const pending = action !== null && props.presentationId !== null && !isZaytPresented(props.presentationId);
  const live = !action || pending || (props.presentationId !== null && startedHere.current === props.presentationId);
  const remember = () => {
    startedHere.current = props.presentationId;
    props.onPresented?.();
  };
  const waiting = pending && canMove && !failed;
  const mounted = visible && !failed && live && posterShown;
  const [advanced, setAdvanced] = useState(false);
  const onAdvance = useCallback(() => setAdvanced(true), []);
  useEffect(() => {
    if (!mounted) setAdvanced(false);
  }, [mounted]);
  // 1 shows the poster, 0 the surface; the surface layer takes the inverse, so they cross-fade.
  const [poster] = useState(() => new Animated.Value(1));
  const [surface] = useState(() => poster.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }));
  const playingSurface = mounted && advanced;
  useEffect(() => {
    if (!playingSurface) {
      poster.setValue(1);
      return;
    }
    const fade = Animated.timing(poster, {
      toValue: 0,
      duration: CROSS_FADE_MS,
      useNativeDriver: Platform.OS !== "web",
    });
    fade.start();
    return () => fade.stop();
  }, [playingSurface, poster]);
  const eventOnSurface = mounted && props.presentationId !== null && startedHere.current === props.presentationId;
  // A pending moment starts from the rest pose; a pose, or a moment already shown, has its own still.
  const posterSource =
    waiting || eventOnSurface ? zaytPoseStill(tier, "rest", theme) : zaytPoster(tier, animation, theme);
  return (
    <View ref={viewRef} collapsable={false} style={{ width: zaytWidth(tier, height), height }}>
      {mounted && (
        <Animated.View style={[StyleSheet.absoluteFill, { opacity: surface }]}>
          <LiveZayt
            animation={animation}
            pose={pose}
            trigger={action?.trigger}
            duration={action?.ms ?? 0}
            sparkle={action?.sparkle ?? 0}
            isDark={isDark}
            presentationId={props.presentationId}
            onPresented={remember}
            onAdvance={onAdvance}
            onError={onError}
            taps={taps}
          />
        </Animated.View>
      )}
      {/* Keep this specific image mounted from first layout through the renderer's first frame. */}
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { opacity: playingSurface ? poster : 1 }]}>
        <Poster
          source={posterSource}
          onShown={onPosterShown}
          testID={mounted ? undefined : `zayt-${animation}-${waiting ? "waiting" : "poster"}`}
        />
      </Animated.View>
    </View>
  );
}

class RigBoundary extends Component<{ onError: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onError();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

type LiveProps = Pick<Props, "animation" | "presentationId" | "onPresented"> & {
  pose: ZaytPose;
  onAdvance: () => void;
  isDark: boolean;
  trigger?: string;
  duration: number;
  sparkle: number;
  onError: () => void;
  taps: RefObject<{ count: number; last: number }>;
};
function LiveZayt({
  animation,
  pose,
  onAdvance,
  isDark,
  trigger,
  duration,
  sparkle,
  presentationId,
  onPresented,
  onError,
  taps,
}: LiveProps) {
  const s = useStrings();
  const [controller, ready] = useState<ZaytController | null>(null);
  const [playing, setPlaying] = useState(false);
  const [cooling, setCooling] = useState(() => Date.now() - taps.current.last < 3000);
  useEffect(() => {
    if (!cooling) return;
    const timeout = setTimeout(() => setCooling(false), Math.max(0, taps.current.last + 3000 - Date.now()));
    return () => clearTimeout(timeout);
  }, [cooling, taps]);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    if (controller) onAdvance();
  }, [controller, onAdvance]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const fire = useCallback(
    (name: string, ms: number) => {
      if (!controller) return false;
      try {
        controller.fire(name);
      } catch {
        onError();
        return false;
      }
      clearTimeout(timer.current);
      setPlaying(true);
      timer.current = setTimeout(() => setPlaying(false), ms);
      return true;
    },
    [controller, onError],
  );
  useEffect(() => {
    if (!controller) return;
    try {
      controller.setLook(POSTURES[pose], isDark, sparkle);
    } catch {
      onError();
    }
  }, [controller, pose, isDark, sparkle, onError]);
  useEffect(() => {
    if (!trigger || presentationId === null || isZaytPresented(presentationId)) return;
    if (fire(trigger, duration)) {
      markZaytPresented(presentationId);
      onPresented?.();
    }
  }, [fire, trigger, duration, presentationId, onPresented]);
  useEffect(() => {
    if (!controller || playing) return;
    let blink = true;
    let next: ReturnType<typeof setTimeout>;
    const schedule = () => {
      next = setTimeout(
        () => {
          const name =
            pose === "sit"
              ? "leafRustle"
              : blink
                ? "blink"
                : FIDGETS[1 + Math.floor(Math.random() * (FIDGETS.length - 1))];
          try {
            controller.fire(name);
          } catch {
            onError();
            return;
          }
          blink = !blink;
          schedule();
        },
        2400 + Math.random() * 3100,
      );
    };
    schedule();
    return () => clearTimeout(next);
  }, [controller, playing, pose, onError]);
  const greeting = controller && pose !== "sit" && pose !== "milestone";
  const unavailable = playing || cooling || taps.current.count >= 3;
  const greet = () => {
    const now = Date.now();
    if (taps.current.count >= 3 || now - taps.current.last < 3000 || !fire("A17", 1000)) return;
    taps.current = { count: taps.current.count + 1, last: now };
    setCooling(true);
  };
  return (
    <>
      <View
        {...hidden}
        pointerEvents="none"
        testID={`zayt-${animation}-${playing ? "playing" : controller ? "idle" : "waiting"}`}
        style={StyleSheet.absoluteFill}
      >
        <RigBoundary onError={onError}>
          <Rig onReady={ready} onError={onError} />
        </RigBoundary>
      </View>
      {greeting && (
        <Pressable
          disabled={unavailable}
          accessibilityState={{ disabled: unavailable }}
          accessibilityRole="button"
          accessibilityLabel={s.zaytSayHello}
          onPress={greet}
          style={StyleSheet.absoluteFill}
        />
      )}
    </>
  );
}
/** Focus of the enclosing screen. Outside a navigator, such as in isolated tests, it counts as focused. */
function useScreenFocused(): boolean {
  const navigation = useContext(NavigationContext);
  const [focused, setFocused] = useState(() => navigation?.isFocused() ?? true);
  useEffect(() => {
    if (!navigation) return;
    setFocused(navigation.isFocused());
    const offFocus = navigation.addListener("focus", () => setFocused(true));
    const offBlur = navigation.addListener("blur", () => setFocused(false));
    return () => {
      offFocus();
      offBlur();
    };
  }, [navigation]);
  return focused;
}

/** The app is in front. On the web AppState follows page visibility. */
function useAppActive(): boolean {
  const [active, setActive] = useState(
    () => AppState.currentState !== "background" && AppState.currentState !== "inactive",
  );
  useEffect(() => {
    // react-native-web returns nothing when the page has no visibility API.
    const subscription: { remove: () => void } | undefined = AppState.addEventListener("change", (state) =>
      setActive(state === "active"),
    );
    return () => subscription?.remove();
  }, []);
  return active;
}

/** Keep dormant screens and off-screen cards from running a rig. */
function useInView(ref: RefObject<View | null>, enabled: boolean): boolean {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    if (!enabled) {
      setInView(false);
      return;
    }
    if (Platform.OS === "web") {
      const node = ref.current as unknown;
      if (typeof IntersectionObserver === "undefined" || !(node instanceof Element)) {
        setInView(true);
        return;
      }
      const observer = new IntersectionObserver(
        (entries) => setInView(entries.some((entry) => entry.isIntersecting && entry.intersectionRatio >= 0.6)),
        { threshold: [0, 0.6, 1] },
      );
      observer.observe(node);
      return () => observer.disconnect();
    }
    let cancelled = false;
    const check = () =>
      ref.current?.measureInWindow((x, y, width, height) => {
        if (cancelled) return;
        if (width <= 0 || height <= 0) {
          setInView(false);
          return;
        }
        const window = Dimensions.get("window");
        const visibleHeight = Math.min(y + height, window.height) - Math.max(y, 0);
        const visibleWidth = Math.min(x + width, window.width) - Math.max(x, 0);
        setInView(visibleHeight >= height * 0.6 && visibleWidth >= width * 0.6);
      });
    check();
    // Native has no visibility callback for a view inside a scroll view, so measure while its screen is active.
    const timer = setInterval(check, 400);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [enabled, ref]);
  return enabled && inView;
}
