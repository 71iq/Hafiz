import { zaytSoundSupported, type ZaytSound } from "@/lib/zayt/reward-sound";
import {
  Component,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { AppState, Dimensions, Platform, Pressable, StyleSheet, View } from "react-native";
import { StaticImage } from "@/components/ui/StaticImage";
import { NavigationContext } from "@react-navigation/native";
import { useStrings } from "@/lib/i18n/useStrings";
import { useSettings } from "@/lib/settings/context";
import { useReducedMotionPreference } from "@/lib/ui/reduced-motion";
import {
  isZaytPose,
  zaytMotionAllowed,
  zaytPoseStill,
  zaytPoster,
  zaytRestPose,
  zaytTouchOutset,
  zaytWidth,
  type ZaytRequest,
  type ZaytTheme,
} from "@/lib/zayt/animations";
import { type ZaytPose } from "@/lib/zayt/machine";
import { isZaytPresented, markZaytPresented } from "@/lib/zayt/presentation";
import { greetingLimit, zaytPlayback, type Phase } from "@/lib/zayt/playback";
import type { ZaytRigProps } from "@/components/zayt/rig-types";

// Resolve the platform module inside the error boundary so a missing native runtime also falls back.
function Rig(props: ZaytRigProps) {
  const Player = (require("@/components/zayt/ZaytRig") as typeof import("@/components/zayt/ZaytRig")).default;
  return <Player {...props} />;
}
type Props = ZaytRequest & Readonly<{ height: number; presentationId: string | null; onPresented?: () => void; reward?: { kind: ZaytSound; enabled: boolean } }>;
export const hidden = {
  accessible: false,
  accessibilityElementsHidden: true,
  importantForAccessibility: "no-hide-descendants",
  "aria-hidden": true,
} as const;
export function useZaytTheme(): ZaytTheme {
  const { isDark, effectiveTheme } = useSettings();
  return effectiveTheme ?? (isDark ? "dark" : "light");
}

function Poster({ source, testID, onShown }: { source: number; testID?: string; onShown?: () => void }) {
  return (
    <StaticImage
      {...hidden}
      alt=""
      source={source}
      placeholder={
        source === zaytRestPose("S") || source === zaytRestPose("M")
          ? require("@/assets/zayt/rest-placeholder.json")
          : source
      }
      placeholderContentFit="contain"
      contentFit="contain"
      transition={null}
      // RN Web otherwise sizes the poster to the source pixels, overflowing the greeting.
      style={Platform.OS === "web" ? { width: "100%", height: "100%" } : StyleSheet.absoluteFill}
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
 * The poster owns the slot until the matching first Rive frame is ready to composite. A new event or
 * presentation starts a new slot. A change from one held pose to another (Home's open card becoming
 * the done card) keeps the slot and its poster image, which shows the last pose until the new one has
 * drawn, so Zayt never leaves the card for a frame (B3-FIX H1).
 */
export function ZaytAnimation(props: Props) {
  const focused = useScreenFocused();
  const taps = useRef({ count: 0, last: -Infinity });
  useEffect(() => {
    if (!focused) taps.current = { count: 0, last: -Infinity };
  }, [focused]);
  const slot = isZaytPose(props.animation) ? "pose" : props.animation;
  return (
    <ZaytSlot
      key={JSON.stringify([props.tier, slot, props.presentationId])}
      {...props}
      focused={focused}
      taps={taps}
    />
  );
}

type Greetings = RefObject<{ count: number; last: number }>;

function ZaytSlot(props: Props & { focused: boolean; taps: Greetings }) {
  const { tier, height, animation, presentationId, focused, taps } = props;
  const theme = useZaytTheme();
  const reduced = useReducedMotionPreference();
  const active = useAppActive();
  const canMove = zaytMotionAllowed(Platform.OS) && !reduced && active && focused;
  const viewRef = useRef<View>(null);
  const [freshReward] = useState(() => !!presentationId && !isZaytPresented(presentationId));
  const hasReward = zaytSoundSupported && !!props.reward && freshReward;
  // Only reward surfaces on a supporting device need the recitation context.
  const RewardSound = hasReward
    ? (require("@/components/habit/ZaytRewardSound") as typeof import("@/components/habit/ZaytRewardSound")).ZaytRewardSound
    : null;
  const inView = useInView(viewRef, canMove || (hasReward && active && focused));
  const visible = canMove && inView;
  const [failed, setFailed] = useState(false);
  const onError = useCallback(() => setFailed(true), []);
  const [started, setStarted] = useState(false);
  useEffect(() => {
    if (!visible) setStarted(false);
  }, [visible]);
  const event = !isZaytPose(animation);
  const pending = event && presentationId !== null && !isZaytPresented(presentationId);
  const waiting = pending && canMove && !failed;
  const poster =
    waiting || (visible && started && !failed)
      ? zaytPoseStill(tier, "rest", theme)
      : zaytPoster(tier, animation, theme, props.firstWeekDay);
  const [decoded, setDecoded] = useState<number | null>(null);
  const shown = useCallback(() => setDecoded(poster), [poster]);
  const mounted = visible && !failed && (!event || pending || started) && decoded === poster;
  const [painted, setPainted] = useState(false);
  useEffect(() => {
    if (!mounted) setPainted(false);
  }, [mounted]);
  const reveal = () => {
    setPainted(true);
    if (event && presentationId !== null && !isZaytPresented(presentationId)) {
      setStarted(true);
      markZaytPresented(presentationId);
      props.onPresented?.();
    }
  };
  return (
    <View ref={viewRef} collapsable={false} style={{ width: zaytWidth(tier, height), height }}>
      {RewardSound && props.reward && presentationId && (
        <RewardSound id={presentationId} kind={props.reward.kind} enabled={props.reward.enabled}
          shown={active && focused && inView && decoded === poster} />
      )}
      {mounted && (
        <View testID="zayt-surface-layer" style={[StyleSheet.absoluteFill, { opacity: painted ? 1 : 0 }]}>
          <LiveZayt
            request={props}
            reach={zaytTouchOutset(zaytWidth(tier, height), height)}
            theme={theme}
            playing={painted}
            onPaint={reveal}
            onError={onError}
            taps={taps}
          />
        </View>
      )}
      <View
        pointerEvents="none"
        testID="zayt-poster-layer"
        style={[StyleSheet.absoluteFill, { opacity: mounted && painted ? 0 : 1 }]}
      >
        <Poster
          source={poster}
          onShown={shown}
          testID={mounted ? undefined : `zayt-${animation}-${waiting ? "waiting" : "poster"}`}
        />
      </View>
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

function LiveZayt({
  request,
  reach,
  theme,
  playing,
  onPaint,
  onError,
  taps,
}: {
  request: ZaytRequest;
  reach: { x: number; y: number };
  theme: ZaytTheme;
  playing: boolean;
  onPaint: () => void;
  onError: () => void;
  taps: Greetings;
}) {
  const s = useStrings();
  const { tier, animation, firstWeekDay, lifetimeTier } = request;
  const [phase, setPhase] = useState<Phase>(() => (isZaytPose(animation) ? "idle" : "event"));
  const [greeting, setGreeting] = useState(0);
  const scene = useMemo(
    () => zaytPlayback({ tier, animation, firstWeekDay, lifetimeTier }, theme, phase, greeting),
    [tier, animation, firstWeekDay, lifetimeTier, theme, phase, greeting],
  );
  const [cooling, setCooling] = useState(() => Date.now() - taps.current.last < 3000);
  useEffect(() => {
    if (!cooling) return;
    const timer = setTimeout(() => setCooling(false), Math.max(0, taps.current.last + 3000 - Date.now()));
    return () => clearTimeout(timer);
  }, [cooling, taps]);
  const [ready, setReady] = useState<Phase | null>(null);
  const paint = (token: string) => {
    if (token !== phase) return;
    setReady(phase);
    onPaint();
  };
  const end = (token: string) => {
    if (token !== phase) return;
    if (phase === "leave") setPhase("hello");
    else if (phase === "event" && scene.growth) setPhase("growth");
    else if (phase === "arrive" || scene.pose === "rest") setPhase("idle");
    else setPhase("arrive");
  };
  const greet = () => {
    const now = Date.now();
    if (phase !== "idle" || taps.current.count >= greetingLimit || now - taps.current.last < 3000) return;
    setGreeting(taps.current.count);
    taps.current = { count: taps.current.count + 1, last: now };
    setCooling(true);
    setPhase(scene.pose === "rest" ? "hello" : "leave");
  };
  const unavailable = phase !== "idle" || cooling || taps.current.count >= greetingLimit;
  return (
    <>
      <View
        {...hidden}
        pointerEvents="none"
        style={StyleSheet.absoluteFill}
        testID={`zayt-${animation}-${!playing ? "waiting" : phase === "idle" ? "idle" : "playing"}`}
      >
        <RigBoundary onError={onError}>
          <Rig scene={scene} playing={playing && ready === phase} onPaint={paint} onEnd={end} onError={onError} />
        </RigBoundary>
      </View>
      {playing && scene.pose !== "sit" && scene.pose !== "sleepy" && scene.pose !== "milestone" && (
        <Pressable
          disabled={unavailable}
          accessibilityState={{ disabled: unavailable }}
          accessibilityRole="button"
          accessibilityLabel={s.zaytSayHello}
          onPress={greet}
          // Reaches past the art to a 44 pt target without moving the layout. Nothing above clips it.
          style={{ position: "absolute", top: -reach.y, bottom: -reach.y, left: -reach.x, right: -reach.x }}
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
