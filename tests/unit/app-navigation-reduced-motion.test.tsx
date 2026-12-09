import React from "react";
import * as ReactNative from "react-native";
import { BackHandler, Pressable, StyleSheet, Text, View } from "react-native";
import { act, cleanup, fireEvent, render, renderHook } from "@testing-library/react-native";
import { NavigationContainer, NavigationIndependentTree } from "@react-navigation/native";
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import * as Reanimated from "react-native-reanimated";
import { AppNavigation } from "@/components/ui/AppNavigation";
import { ChromeProvider, useChrome } from "@/lib/ui/chrome";
import { useReducedMotionPreference } from "@/lib/ui/reduced-motion";
import { createReducedMotionHarness, type ReducedMotionHarness } from "../jest/reduced-motion";

let mockValues: { initial: number; shared: { value: number } }[];

// Native scheduling boundary only. Browser gates use the installed real Reanimated runtime.
jest.mock("react-native-reanimated", () => {
  const React = require("react");
  const RN = require("react-native");
  const { ReduceMotion } = jest.requireActual("react-native-reanimated/src/commonTypes");
  return {
    __esModule: true,
    default: { View: RN.View, createAnimatedComponent: (component: React.ComponentType) => component },
    ReduceMotion,
    useSharedValue: (initial: number) => {
      const shared = React.useRef({ value: initial }).current;
      if (!mockValues.some((v) => v.shared === shared)) mockValues.push({ initial, shared });
      return shared;
    },
    useAnimatedStyle: (read: () => object) => read(),
    withTiming: jest.fn((value: number) => value),
    withSpring: jest.fn((value: number) => value),
  };
});
jest.mock("react-native-safe-area-context", () => require("react-native-safe-area-context/jest/mock").default);
jest.mock("@/lib/settings/context", () => ({
  useSettings: () => ({ isDark: false, themeSurface: "#fff" }),
  withThemeOpacity: (color: string) => color,
}));
jest.mock("@/lib/auth/store", () => ({ useAuthStore: () => ({ user: null, profile: null }) }));
jest.mock("expo-router", () => ({ router: { push: jest.fn(), navigate: jest.fn() } }));

const Tabs = createBottomTabNavigator<{ home: undefined; mushaf: undefined }>();
const pressed = jest.fn();
const longPressed = jest.fn();
const Home = () => <Text>Home screen</Text>;
const Mushaf = () => <Text>Mushaf screen</Text>;

type FixtureOptions = { width?: number; isRTL?: boolean; initialRoute?: "home" | "mushaf" };

function Body({ isRTL, initialRoute = "home" }: Omit<FixtureOptions, "width">) {
  const [blocked, setBlocked] = React.useState(true);
  const c = useChrome();
  return (
    <View>
      <Pressable accessibilityRole="button" accessibilityLabel="Hide" onPress={() => c.setVisible(false)} />
      <Pressable accessibilityRole="button" accessibilityLabel="Show" onPress={() => c.setVisible(true)} />
      <Pressable accessibilityRole="button" accessibilityLabel="Immersive on" onPress={() => c.setImmersive(true)} />
      <Pressable accessibilityRole="button" accessibilityLabel="Immersive off" onPress={() => c.setImmersive(false)} />
      <Pressable accessibilityRole="button" accessibilityLabel="Allow navigation" onPress={() => setBlocked(false)} />
      <NavigationIndependentTree>
        <NavigationContainer>
          <Tabs.Navigator
            initialRouteName={initialRoute}
            screenOptions={{ headerShown: false, animation: "none" }}
            tabBar={(props) => <AppNavigation {...props} {...(isRTL !== undefined ? { isRTL } : {})} />}
          >
            <Tabs.Screen name="home" component={Home} options={{ title: "Home" }} />
            <Tabs.Screen
              name="mushaf"
              component={Mushaf}
              options={{ title: "Mushaf" }}
              listeners={{
                tabPress: (event) => {
                  pressed();
                  if (blocked) event.preventDefault();
                },
                tabLongPress: longPressed,
              }}
            />
          </Tabs.Navigator>
        </NavigationContainer>
      </NavigationIndependentTree>
    </View>
  );
}

let harness: ReducedMotionHarness;
let timing: jest.SpyInstance;
let spring: jest.SpyInstance;
let dimensions: jest.SpyInstance;

function renderNav({ width, isRTL, initialRoute }: FixtureOptions = {}) {
  if (width !== undefined) dimensions.mockReturnValue({ width, height: 900, scale: 1, fontScale: 1 });
  return render(
    <ChromeProvider>
      <Body isRTL={isRTL} initialRoute={initialRoute} />
    </ChromeProvider>,
  );
}

function sharedZero(label: string) {
  const owner = mockValues.find((v) => v.initial === 0);
  if (!owner) throw Error(`Missing ${label} shared value`);
  return owner.shared.value;
}

const ownTimings = (duration: number) => timing.mock.calls.filter((c) => c[1]?.duration === duration);

function pressButton(view: ReturnType<typeof render>, name: string, stopPropagation = false) {
  fireEvent.press(view.getByRole("button", { name }), stopPropagation ? { stopPropagation: jest.fn() } : undefined);
}

async function assertSharedObserver(
  options: FixtureOptions = {},
  beforeUnmount?: (view: ReturnType<typeof render>) => void,
) {
  const observer = renderHook(() => useReducedMotionPreference());
  const view = renderNav(options);
  await harness.resolve(true);
  expect(harness.listen).toHaveBeenCalledTimes(1);
  beforeUnmount?.(view);
  view.unmount();
  expect(harness.remove).not.toHaveBeenCalled();
  observer.unmount();
  expect(harness.remove).toHaveBeenCalledTimes(1);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockValues = [];
  dimensions = jest
    .spyOn(require("react-native"), "useWindowDimensions")
    .mockReturnValue({ width: 390, height: 900, scale: 1, fontScale: 1 });
  harness = createReducedMotionHarness();
  timing = jest.spyOn(Reanimated, "withTiming");
  spring = jest.spyOn(Reanimated, "withSpring");
});

afterEach(() => {
  cleanup();
  jest.useRealTimers();
  jest.restoreAllMocks();
  harness.restore();
});

describe("bottom bar", () => {
  const hidden = () => sharedZero("bottom bar");

  it("starts visible and snaps hidden under unknown preference without timing", () => {
    const view = renderNav();
    expect(hidden()).toBe(0);
    expect(ownTimings(200)).toHaveLength(0);
    pressButton(view, "Hide");
    expect(hidden()).toBe(1);
    expect(ownTimings(200)).toHaveLength(0);
  });

  it.each(["Hide", "Immersive on"])("snaps %s while reduced", async (action) => {
    const view = renderNav();
    await harness.resolve(true);
    pressButton(view, action);
    expect(hidden()).toBe(1);
    expect(ownTimings(200)).toHaveLength(0);
  });

  it("keeps a hidden bar hidden when show is requested during immersive mode", async () => {
    const view = renderNav();
    await harness.resolve(true);
    pressButton(view, "Hide");
    pressButton(view, "Immersive on");
    pressButton(view, "Show");
    expect(hidden()).toBe(1);
    pressButton(view, "Immersive off");
    expect(hidden()).toBe(0);
    expect(ownTimings(200)).toHaveLength(0);
  });

  it("retains the exact allowed 200ms timing with explicit Never for both targets", async () => {
    const view = renderNav();
    await harness.resolve(false);
    pressButton(view, "Hide");
    expect(ownTimings(200).at(-1)).toEqual([1, { duration: 200, reduceMotion: Reanimated.ReduceMotion.Never }]);
    pressButton(view, "Show");
    expect(ownTimings(200).at(-1)?.[0]).toBe(0);
  });

  it.each([
    [false, 1],
    [true, 0],
  ] as const)("live reduction snaps latest visible=%s target without extra timing or navigation", async (showAgain, expected) => {
    const view = renderNav();
    await harness.resolve(false);
    pressButton(view, "Hide");
    if (showAgain) pressButton(view, "Show");
    const count = ownTimings(200).length;
    act(() => harness.emit(true));
    expect(hidden()).toBe(expected);
    expect(ownTimings(200)).toHaveLength(count);
    expect(pressed).not.toHaveBeenCalled();
  });

  it("live opt-in after reduced startup uses Never for the latest target", async () => {
    const view = renderNav();
    await harness.resolve(true);
    pressButton(view, "Hide");
    act(() => harness.emit(false));
    expect(ownTimings(200)).toEqual([[1, { duration: 200, reduceMotion: Reanimated.ReduceMotion.Never }]]);
  });

  it("preserves prevented tab press, long-press delivery, and 44px growing tab targets", async () => {
    const view = renderNav();
    await harness.resolve(true);
    for (const name of ["Home", "Mushaf"]) {
      const style = StyleSheet.flatten(view.getByRole("button", { name }).props.style);
      expect(style).toMatchObject({ flexGrow: 1, flexBasis: "auto", minHeight: 44, minWidth: 44 });
    }
    pressButton(view, "Mushaf");
    expect(pressed).toHaveBeenCalledTimes(1);
    expect(view.getByRole("button", { name: "Home" }).props.accessibilityState.selected).toBe(true);
    expect(view.getByRole("button", { name: "Mushaf" }).props.accessibilityState.selected).not.toBe(true);
    expect(view.getByText("Home screen")).toBeTruthy();
    fireEvent(view.getByRole("button", { name: "Mushaf" }), "longPress");
    expect(longPressed).toHaveBeenCalledTimes(1);
    expect(view.getByText("Home screen")).toBeTruthy();
  });

  it("shares and releases the real preference observer", () => assertSharedObserver());
});

describe("floating panel", () => {
  const hidden = () => sharedZero("floating panel");
  const trigger = (view: ReturnType<typeof render>) => view.getByRole("button", { name: "Navigation menu" });
  const outside = (view: ReturnType<typeof render>) =>
    view.queryByTestId("navigation-outside-layer", { includeHiddenElements: true });
  const panel = (view: ReturnType<typeof render>) => {
    const node = view.UNSAFE_root.findAll((n) => StyleSheet.flatten(n.props.style)?.width === 248)[0];
    if (!node) throw Error("Missing floating panel");
    return node;
  };
  const renderPanel = (options: FixtureOptions = {}) => renderNav({ width: 800, isRTL: false, ...options });

  it("starts closed with a 44px trigger, opens only by press, and has no hover edge", () => {
    const view = renderPanel();
    const node = trigger(view);
    expect(hidden()).toBe(0);
    expect(panel(view).props.pointerEvents).toBe("none");
    expect(outside(view)).toBeNull();
    expect(StyleSheet.flatten(node.props.style).width).toBeGreaterThanOrEqual(44);
    expect(node.props.onHoverIn).toBeUndefined();
    expect(view.UNSAFE_root.findAll((n) => n.props.onHoverIn && n.props.style?.width === 16)).toHaveLength(0);
    fireEvent(node, "focus");
    expect(hidden()).toBe(0);
    fireEvent.press(node);
    expect(hidden()).toBe(1);
    expect(panel(view).props.pointerEvents).toBe("auto");
    expect(trigger(view).props.accessibilityState).toEqual({ expanded: true });
    expect(ownTimings(180)).toHaveLength(0);
  });

  it("the first outside press only dismisses through a capturing layer above the content", async () => {
    const view = renderPanel();
    await harness.resolve(true);
    fireEvent.press(trigger(view));
    const layer = outside(view);
    expect(layer).not.toBeNull();
    expect(StyleSheet.flatten(layer!.props.style)).toEqual(
      expect.objectContaining({ top: 0, bottom: 0, left: 0, right: 0, zIndex: 50 }),
    );
    fireEvent.press(layer!);
    expect(hidden()).toBe(0);
    expect(outside(view)).toBeNull();
    expect(view.getByText("Home screen")).toBeTruthy();
  });

  it("the labeled Close button and Android Back dismiss it", async () => {
    const handlers: (() => boolean)[] = [];
    const removeBack = jest.fn();
    jest.spyOn(BackHandler, "addEventListener").mockImplementation((_event, handler) => {
      handlers.push(handler as () => boolean);
      return { remove: removeBack };
    });
    const view = renderPanel();
    await harness.resolve(true);
    fireEvent.press(trigger(view));
    pressButton(view, "Close navigation", true);
    expect(hidden()).toBe(0);
    fireEvent.press(trigger(view));
    let handled = false;
    act(() => {
      handled = handlers.at(-1)!();
    });
    expect(handled).toBe(true);
    expect(hidden()).toBe(0);
    expect(removeBack).toHaveBeenCalled();
  });

  it("reduced click toggles immediate feedback in both directions", async () => {
    const view = renderPanel();
    await harness.resolve(true);
    fireEvent.press(trigger(view));
    expect(hidden()).toBe(1);
    fireEvent.press(trigger(view));
    expect(hidden()).toBe(0);
    expect(ownTimings(180)).toHaveLength(0);
  });

  it("allowed timing keeps both endpoints, 180ms and explicit Never", async () => {
    const view = renderPanel();
    await harness.resolve(false);
    fireEvent.press(trigger(view));
    expect(ownTimings(180).at(-1)).toEqual([1, { duration: 180, reduceMotion: Reanimated.ReduceMotion.Never }]);
    fireEvent.press(trigger(view));
    expect(ownTimings(180).at(-1)).toEqual([0, { duration: 180, reduceMotion: Reanimated.ReduceMotion.Never }]);
  });

  it.each([true, false])("live reduction snaps the latest open=%s endpoint", async (open) => {
    const view = renderPanel();
    await harness.resolve(false);
    fireEvent.press(trigger(view));
    if (!open) fireEvent.press(trigger(view));
    const count = ownTimings(180).length;
    act(() => harness.emit(true));
    expect(hidden()).toBe(open ? 1 : 0);
    expect(ownTimings(180)).toHaveLength(count);
  });

  it.each([false, true])("preserves RTL=%s offset, Search listing, prevented press and close on destination", async (isRTL) => {
    const view = renderPanel({ isRTL });
    await harness.resolve(true);
    expect(StyleSheet.flatten(panel(view).props.style).transform).toEqual([{ translateX: isRTL ? 24 : -24 }]);
    fireEvent.press(trigger(view));
    expect(view.getByRole("button", { name: "Search" })).toBeTruthy();
    expect(view.getByRole("button", { name: "Home" }).props.accessibilityState.selected).toBe(true);
    pressButton(view, "Mushaf", true);
    expect(pressed).toHaveBeenCalledTimes(1);
    expect(hidden()).toBe(0);
    expect(view.getByText("Home screen")).toBeTruthy();
  });

  it("immersive mode removes the panel and returns closed; hidden chrome hides and restores trigger", async () => {
    const view = renderPanel();
    await harness.resolve(true);
    fireEvent.press(trigger(view));
    pressButton(view, "Immersive on", true);
    expect(hidden()).toBe(0);
    expect(view.queryByRole("button", { name: "Navigation menu" })).toBeNull();
    pressButton(view, "Immersive off", true);
    expect(panel(view).props.pointerEvents).toBe("none");
    pressButton(view, "Hide", true);
    expect(view.queryByRole("button", { name: "Navigation menu" })).toBeNull();
    pressButton(view, "Show", true);
    expect(trigger(view)).toBeTruthy();
  });

  it("unmount releases the shared observer", () => assertSharedObserver({ width: 800, isRTL: false }));

  it("1024px uses the nonmodal persistent sidebar without an outside layer", async () => {
    const view = renderPanel({ width: 1024 });
    await harness.resolve(false);
    expect(view.queryByRole("button", { name: "Navigation menu" })).toBeNull();
    expect(outside(view)).toBeNull();
    expect(view.getByRole("button", { name: "Search" })).toBeTruthy();
    expect(ownTimings(180)).toHaveLength(0);
  });

  it("wide Mushaf keeps the edge trigger instead of hiding navigation", async () => {
    const view = renderPanel({ width: 1440, initialRoute: "mushaf" });
    await harness.resolve(true);
    expect(view.getByText("Mushaf screen")).toBeTruthy();
    fireEvent.press(trigger(view));
    expect(outside(view)).not.toBeNull();
  });
});

describe("tab press feedback", () => {
  const tabOwners = () => mockValues.filter((v) => v.initial === 1);
  function scales() {
    const values = tabOwners();
    expect(values).toHaveLength(2);
    return values.map((v) => v.shared.value);
  }
  function inFlight(index: number, value: number) {
    const owner = tabOwners()[index];
    if (!owner) throw Error("Missing tab shared value");
    owner.shared.value = value;
  }
  const pressPhase = (view: ReturnType<typeof render>, name: string, phase: "pressIn" | "pressOut") =>
    fireEvent(view.getByRole("button", { name }), phase);

  it("starts at rest and keeps immediate press feedback without springs when unknown or reduced", async () => {
    const view = renderNav();
    expect(scales()).toEqual([1, 1]);
    expect(spring).not.toHaveBeenCalled();
    pressPhase(view, "Mushaf", "pressIn");
    expect(scales()).toEqual([1, 0.98]);
    pressPhase(view, "Mushaf", "pressOut");
    expect(scales()).toEqual([1, 1]);
    await harness.resolve(true);
    pressPhase(view, "Mushaf", "pressIn");
    expect(scales()).toEqual([1, 0.98]);
    pressPhase(view, "Mushaf", "pressOut");
    expect(scales()).toEqual([1, 1]);
    expect(spring).not.toHaveBeenCalled();
  });

  it("allowed keeps exact spring parameters and Never for both targets", async () => {
    const view = renderNav();
    await harness.resolve(false);
    pressPhase(view, "Mushaf", "pressIn");
    pressPhase(view, "Mushaf", "pressOut");
    expect(spring.mock.calls).toEqual([
      [0.98, { damping: 15, stiffness: 400, reduceMotion: Reanimated.ReduceMotion.Never }],
      [1, { damping: 15, stiffness: 400, reduceMotion: Reanimated.ReduceMotion.Never }],
    ]);
  });

  it.each(["pressIn", "pressOut"] as const)(
    "live reduction retains latest %s target without new spring",
    async (phase) => {
      const view = renderNav();
      await harness.resolve(false);
      pressPhase(view, "Mushaf", "pressIn");
      if (phase === "pressOut") pressPhase(view, "Mushaf", "pressOut");
      const count = spring.mock.calls.length;
      inFlight(1, 0.99);
      act(() => harness.emit(true));
      expect(scales()[1]).toBe(phase === "pressIn" ? 0.98 : 1);
      expect(spring).toHaveBeenCalledTimes(count);
    },
  );

  it("rapid allowed reversals and independent tabs preserve targets through live reduction", async () => {
    const view = renderNav();
    await harness.resolve(false);
    pressPhase(view, "Mushaf", "pressIn");
    pressPhase(view, "Mushaf", "pressOut");
    pressPhase(view, "Mushaf", "pressIn");
    inFlight(1, 0.99);
    act(() => harness.emit(true));
    expect(scales()).toEqual([1, 0.98]);
    expect(spring).toHaveBeenCalledTimes(3);

    act(() => harness.emit(false));
    pressPhase(view, "Home", "pressIn");
    pressPhase(view, "Mushaf", "pressIn");
    pressPhase(view, "Home", "pressOut");
    inFlight(0, 0.995);
    inFlight(1, 0.99);
    act(() => harness.emit(true));
    expect(scales()).toEqual([1, 0.98]);
  });

  it("opt-in while held does not restart feedback, release uses Never, and rest toggles schedule no spring", async () => {
    const view = renderNav();
    await harness.resolve(true);
    act(() => harness.emit(false));
    act(() => harness.emit(true));
    expect(scales()).toEqual([1, 1]);
    expect(spring).not.toHaveBeenCalled();

    pressPhase(view, "Mushaf", "pressIn");
    act(() => harness.emit(false));
    expect(scales()[1]).toBe(0.98);
    expect(spring).not.toHaveBeenCalled();
    pressPhase(view, "Mushaf", "pressOut");
    expect(spring.mock.calls).toEqual([
      [1, { damping: 15, stiffness: 400, reduceMotion: Reanimated.ReduceMotion.Never }],
    ]);
  });

  it("feedback preserves prevented tabPress, longPress, and accepted real navigation", async () => {
    const view = renderNav();
    await harness.resolve(true);
    pressPhase(view, "Mushaf", "pressIn");
    pressPhase(view, "Mushaf", "pressOut");
    expect(pressed).not.toHaveBeenCalled();
    expect(longPressed).not.toHaveBeenCalled();
    pressButton(view, "Mushaf");
    expect(pressed).toHaveBeenCalledTimes(1);
    expect(view.getByRole("button", { name: "Home" }).props.accessibilityState.selected).toBe(true);
    fireEvent(view.getByRole("button", { name: "Mushaf" }), "longPress");
    expect(longPressed).toHaveBeenCalledTimes(1);
    expect(pressed).toHaveBeenCalledTimes(1);

    pressButton(view, "Allow navigation");
    pressButton(view, "Mushaf");
    expect(pressed).toHaveBeenCalledTimes(2);
    expect(view.getByRole("button", { name: "Mushaf" }).props.accessibilityState.selected).toBe(true);
    expect(view.getByRole("button", { name: "Home" }).props.accessibilityState.selected).not.toBe(true);
  });

  it("bar and both tabs share one observer and release after unmount", () =>
    assertSharedObserver({}, (view) => pressPhase(view, "Mushaf", "pressIn")));
});
