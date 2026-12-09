import React from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  Keyboard,
  Modal,
  Platform,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { act, cleanup, fireEvent, render, renderHook } from "@testing-library/react-native";
import { LoaderCircle } from "lucide-react-native";
import { useReducedMotionPreference } from "@/lib/ui/reduced-motion";
import { Skeleton, SkeletonText, SearchResultsSkeleton } from "@/components/ui/Skeleton";
import { Sheet, SheetContent } from "@/components/ui/Sheet";
import { ResponsiveOverlay } from "@/components/ui/ResponsiveOverlay";
import { DropdownMenu } from "@/components/ui/DropdownMenu";
import { Switch } from "@/components/ui/Switch";
import { SyncIndicator } from "@/components/ui/SyncIndicator";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { deferred } from "../jest/async";
import {
  createReducedMotionHarness,
  mockCompositeAnimation,
  type MockCompositeAnimation,
  type ReducedMotionHarness,
} from "../jest/reduced-motion";
import { makeSettings, type MockSettings } from "../jest/settings";

function defaultSettings(): MockSettings {
  return makeSettings({
    effectiveTheme: "white",
    themeSurface: "#fdf8f1",
    themeColors: {
      surface: "#fdf8f1",
      surfaceLow: "#eee",
      surfaceMid: "#F4F4F5",
      surfaceHigh: "#ddd",
      surfaceDim: "#D1D5DB",
      surfaceBright: "#FFFFFF",
    },
  });
}

let mockSettings: MockSettings = defaultSettings();

jest.mock("react-native-safe-area-context", () => require("react-native-safe-area-context/jest/mock").default);
jest.mock("@/lib/ui/direction", () => ({
  ...jest.requireActual("@/lib/ui/direction"),
  useUIDirection: (dir?: "rtl" | "ltr") => dir ?? "ltr",
}));
jest.mock("@/lib/settings/context", () => ({
  useSettings: () => mockSettings,
}));

let harness: ReducedMotionHarness;
let readPreference: jest.SpyInstance<Promise<boolean>, []>;

function mockAnimated(
  spy: { mockImplementation: (fn: () => Animated.CompositeAnimation) => unknown },
): MockCompositeAnimation[] {
  const animations: MockCompositeAnimation[] = [];
  spy.mockImplementation(() => {
    const animation = mockCompositeAnimation();
    animations.push(animation);
    return animation;
  });
  return animations;
}

async function assertSharesObserver(renderConsumer: () => ReturnType<typeof render>) {
  const observer = renderHook(() => useReducedMotionPreference());
  const view = renderConsumer();
  await harness.resolve(true);
  expect(harness.listen).toHaveBeenCalledTimes(1);
  expect(AccessibilityInfo.isReduceMotionEnabled).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(harness.remove).not.toHaveBeenCalled();
  observer.unmount();
  expect(harness.remove).toHaveBeenCalledTimes(1);
}

const sheet = (open: boolean, onClose = jest.fn()) => (
  <Sheet open={open} onClose={onClose}>
    <SheetContent>
      <Text>Selection actions</Text>
    </SheetContent>
  </Sheet>
);

const overlay = (
  open: boolean,
  onClose = jest.fn(),
  extra: Partial<React.ComponentProps<typeof ResponsiveOverlay>> = {},
) => (
  <ResponsiveOverlay open={open} onClose={onClose} phonePresentation="sheet" {...extra}>
    <Text>Original content</Text>
  </ResponsiveOverlay>
);

beforeEach(() => {
  jest.clearAllMocks();
  mockSettings = defaultSettings();
  harness = createReducedMotionHarness();
  readPreference = jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled");
});

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
  harness.restore();
});

describe("useReducedMotionPreference", () => {
  it.each([true, false])("starts conservatively and reads initial preference %s", async (value) => {
    const view = renderHook(useReducedMotionPreference);
    expect(view.result.current).toBe(true);
    await harness.resolve(value);
    expect(view.result.current).toBe(value);
    expect(harness.listen.mock.invocationCallOrder[0]).toBeLessThan(readPreference.mock.invocationCallOrder[0]);
  });

  it("updates existing consumers when the preference changes in either direction", async () => {
    const view = renderHook(useReducedMotionPreference);
    await harness.resolve(false);
    act(() => harness.emit(true));
    expect(view.result.current).toBe(true);
    act(() => harness.emit(false));
    expect(view.result.current).toBe(false);
  });

  it.each([true, false])("keeps newer event %s ahead of the stale initial query", async (event) => {
    const view = renderHook(useReducedMotionPreference);
    act(() => harness.emit(event));
    await harness.resolve(!event);
    expect(view.result.current).toBe(event);
  });

  it("shares one subscription and query until the final consumer unmounts", async () => {
    const first = renderHook(useReducedMotionPreference);
    const second = renderHook(useReducedMotionPreference);
    await harness.resolve(false);
    expect(first.result.current).toBe(false);
    expect(second.result.current).toBe(false);
    expect(harness.listen).toHaveBeenCalledTimes(1);
    expect(readPreference).toHaveBeenCalledTimes(1);
    first.unmount();
    expect(harness.remove).not.toHaveBeenCalled();
    act(() => harness.emit(true));
    expect(second.result.current).toBe(true);
    second.unmount();
    expect(harness.remove).toHaveBeenCalledTimes(1);
  });

  it("ignores old events/reads after remount and resets to conservative snapshot when last leaves", async () => {
    const first = renderHook(useReducedMotionPreference);
    const oldEvent = harness.listen.mock.calls[0][1] as (value: boolean) => void;
    const oldQuery = harness.query;
    first.unmount();
    const secondQuery = deferred<boolean>();
    readPreference.mockReturnValue(secondQuery.promise);
    const second = renderHook(useReducedMotionPreference);
    expect(second.result.current).toBe(true);
    await act(async () => {
      oldEvent(false);
      oldQuery.resolve(false);
    });
    expect(second.result.current).toBe(true);
    await act(async () => {
      secondQuery.resolve(false);
    });
    expect(second.result.current).toBe(false);
    expect(readPreference).toHaveBeenCalledTimes(2);

    second.unmount();
    const thirdQuery = deferred<boolean>();
    readPreference.mockReturnValue(thirdQuery.promise);
    const third = renderHook(useReducedMotionPreference);
    expect(third.result.current).toBe(true);
    await act(async () => {
      thirdQuery.resolve(true);
    });
    expect(third.result.current).toBe(true);
  });

  it("keeps static fallback when query rejects, accepts later events, and preserves prior live events", async () => {
    const first = renderHook(useReducedMotionPreference);
    await harness.reject(new Error("System API unavailable"));
    expect(first.result.current).toBe(true);
    act(() => harness.emit(false));
    expect(first.result.current).toBe(false);
    first.unmount();

    const nextQuery = deferred<boolean>();
    readPreference.mockReturnValue(nextQuery.promise);
    const second = renderHook(useReducedMotionPreference);
    act(() => harness.emit(false));
    await act(async () => {
      nextQuery.reject(new Error("System API unavailable"));
    });
    expect(second.result.current).toBe(false);
  });

  it("handles throwing or missing platform subscription/query APIs cleanly", async () => {
    harness.listen.mockImplementationOnce(() => {
      throw new Error("Events unsupported");
    });
    const queryOnly = renderHook(useReducedMotionPreference);
    await harness.resolve(false);
    expect(queryOnly.result.current).toBe(false);
    queryOnly.unmount();
    expect(harness.remove).not.toHaveBeenCalled();

    harness.listen.mockImplementationOnce(() => {
      throw new Error("Events unsupported");
    });
    readPreference.mockImplementationOnce(() => {
      throw new Error("Query unsupported");
    });
    const bothThrow = renderHook(useReducedMotionPreference);
    expect(bothThrow.result.current).toBe(true);
    bothThrow.unmount();

    const thirdQuery = deferred<boolean>();
    readPreference.mockReturnValue(thirdQuery.promise);
    harness.listen.mockReturnValueOnce(undefined);
    const noSub = renderHook(useReducedMotionPreference);
    await act(async () => {
      thirdQuery.resolve(true);
    });
    expect(noSub.result.current).toBe(true);
    noSub.unmount();
    expect(harness.remove).not.toHaveBeenCalled();
  });

  it("server-renders the conservative snapshot without reading platform APIs", () => {
    const { renderToString } = jest.requireActual<{ renderToString: (element: React.ReactNode) => string }>(
      "react-dom/server",
    );
    const Preference = () => String(useReducedMotionPreference());
    expect(renderToString(<Preference />)).toBe("true");
    expect(harness.listen).not.toHaveBeenCalled();
    expect(readPreference).not.toHaveBeenCalled();
  });
});

describe("Skeleton", () => {
  let loops: MockCompositeAnimation[];
  let timing: jest.SpyInstance;
  let setValue: jest.SpyInstance;

  beforeEach(() => {
    loops = mockAnimated(jest.spyOn(Animated, "loop"));
    timing = jest.spyOn(Animated, "timing");
    setValue = jest.spyOn(Animated.Value.prototype, "setValue");
  });

  const subject = () => <Skeleton testID="loading" width={160} height={24} borderRadius={12} />;

  it("shows a visible static placeholder before the preference resolves and for initial reduced motion", async () => {
    const Value = Animated.Value;
    const construct = jest.spyOn(Animated, "Value").mockImplementation((value, config) => new Value(value, config));
    const view = render(subject());
    expect(construct.mock.calls[0][0]).toBe(0.5);
    expect(loops).toHaveLength(0);
    expect(setValue).toHaveBeenLastCalledWith(0.5);
    expect(StyleSheet.flatten(view.getByTestId("loading").props.style)).toEqual(
      expect.objectContaining({ width: 160, height: 24, borderRadius: 12, backgroundColor: "#ddd" }),
    );
    await harness.resolve(true);
    expect(loops).toHaveLength(0);
    expect(timing).not.toHaveBeenCalled();
    expect(setValue).toHaveBeenLastCalledWith(0.5);
  });

  it("keeps pulse range/duration when allowed, settles static on reduction, and resumes on opt-in", async () => {
    const view = render(subject());
    await harness.resolve(false);
    expect(loops).toHaveLength(1);
    expect(loops[0].start).toHaveBeenCalledTimes(1);
    expect(timing.mock.calls.map(([, config]) => config)).toEqual([
      { toValue: 0.7, duration: 1200, useNativeDriver: true },
      { toValue: 0.3, duration: 1200, useNativeDriver: true },
    ]);
    expect(setValue).toHaveBeenLastCalledWith(0.3);
    act(() => harness.emit(true));
    expect(loops[0].stop).toHaveBeenCalledTimes(1);
    expect(setValue).toHaveBeenLastCalledWith(0.5);
    act(() => harness.emit(false));
    expect(loops).toHaveLength(2);
    expect(loops[1].start).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(loops[1].stop).toHaveBeenCalledTimes(1);
    expect(harness.remove).toHaveBeenCalledTimes(1);
  });

  it("shares the preference across composed placeholders and preserves cleanup", async () => {
    const view = render(
      <View>
        <SkeletonText testID="line" />
        <SearchResultsSkeleton />
      </View>,
    );
    expect(harness.listen).toHaveBeenCalledTimes(1);
    expect(loops).toHaveLength(0);
    await harness.resolve(false);
    expect(loops).toHaveLength(19);
    act(() => harness.emit(true));
    expect(loops.every((loop) => loop.stop.mock.calls.length === 1)).toBe(true);
    expect(view.getByTestId("line")).toBeTruthy();
    view.unmount();
    expect(harness.remove).toHaveBeenCalledTimes(1);
  });
});
type ControlledSpec = {
  name: string;
  method: "spring" | "timing";
  target: (on: boolean) => number;
  config: (on: boolean) => Record<string, unknown>;
  render: (on: boolean, cb: jest.Mock) => React.ReactElement;
  checkInitial?: (view: ReturnType<typeof render>, on: boolean) => void;
  checkRerender?: (view: ReturnType<typeof render>, on: boolean) => void;
  checkLiveReduced?: (view: ReturnType<typeof render>) => void;
  checkConstruct?: boolean;
};

const CONTROLLED_SPECS: ControlledSpec[] = [
  {
    name: "Sheet",
    method: "spring",
    target: (open) => (open ? 1 : 0),
    config: (open) => ({ toValue: open ? 1 : 0, useNativeDriver: true, damping: 25, stiffness: 200 }),
    render: (open, onClose) => sheet(open, onClose),
    checkInitial: (view, open) => expect(view.UNSAFE_getByType(Modal).props.visible).toBe(open),
  },
  {
    name: "ResponsiveOverlay",
    method: "timing",
    target: (open) => (open ? 1 : 0),
    config: (open) => ({ toValue: open ? 1 : 0, duration: open ? 220 : 180, useNativeDriver: true }),
    render: (open, onClose) => overlay(open, onClose),
    checkInitial: (view, open) => expect(view.UNSAFE_getByType(Modal).props.visible).toBe(open),
    checkLiveReduced: (view) => expect(view.UNSAFE_getByType(Modal).props.visible).toBe(true),
  },
  {
    name: "Switch",
    method: "spring",
    target: (value) => (value ? 22 : 2),
    config: (value) => ({ toValue: value ? 22 : 2, useNativeDriver: false, bounciness: 4 }),
    render: (value, onValueChange) => <Switch value={value} onValueChange={onValueChange} />,
    checkConstruct: true,
    checkInitial: (view, value) =>
      expect(view.getByRole("switch").props.accessibilityState).toEqual({ checked: value, disabled: undefined }),
    checkRerender: (view, value) => expect(view.getByRole("switch").props.accessibilityState.checked).toBe(value),
  },
];

describe.each(CONTROLLED_SPECS)("$name reduced-motion lifecycle", (spec) => {
  let animSpy: jest.SpyInstance;
  let setValue: jest.SpyInstance;
  let stopValue: jest.SpyInstance;
  let animations: MockCompositeAnimation[];

  beforeEach(() => {
    animSpy = spec.method === "spring" ? jest.spyOn(Animated, "spring") : jest.spyOn(Animated, "timing");
    animations = mockAnimated(animSpy);
    setValue = jest.spyOn(Animated.Value.prototype, "setValue");
    stopValue = jest.spyOn(Animated.Value.prototype, "stopAnimation");
  });

  it.each([false, true])("snaps initial state=%s while unknown and when reduced resolves", async (on) => {
    const Value = Animated.Value;
    const construct = spec.checkConstruct
      ? jest.spyOn(Animated, "Value").mockImplementation((initial, config) => new Value(initial, config))
      : null;
    const view = render(spec.render(on, jest.fn()));
    if (construct) expect(construct.mock.calls[0][0]).toBe(spec.target(on));
    expect(animSpy).not.toHaveBeenCalled();
    expect(setValue).toHaveBeenLastCalledWith(spec.target(on));
    spec.checkInitial?.(view, on);
    await harness.resolve(true);
    expect(animSpy).not.toHaveBeenCalled();
    expect(setValue).toHaveBeenLastCalledWith(spec.target(on));
  });

  it.each([false, true])("preserves original allowed animation for state=%s", async (on) => {
    render(spec.render(on, jest.fn()));
    await harness.resolve(false);
    expect(animSpy).toHaveBeenCalledTimes(1);
    expect(animSpy.mock.calls[0][1]).toEqual(spec.config(on));
    expect(animations[0].start).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("snaps controlled rerender to state=%s while reduced without callback", async (on) => {
    const cb = jest.fn();
    const view = render(spec.render(!on, cb));
    await harness.resolve(true);
    view.rerender(spec.render(on, cb));
    expect(setValue).toHaveBeenLastCalledWith(spec.target(on));
    expect(animSpy).not.toHaveBeenCalled();
    expect(cb).not.toHaveBeenCalled();
    spec.checkRerender?.(view, on);
  });

  it("preserves allowed handoff and snaps latest target on live reduction", async () => {
    const cb = jest.fn();
    const view = render(spec.render(false, cb));
    await harness.resolve(false);
    view.rerender(spec.render(true, cb));
    expect(animSpy).toHaveBeenCalledTimes(2);
    expect(animations[0].stop).not.toHaveBeenCalled();
    expect(stopValue).not.toHaveBeenCalled();
    expect(animSpy.mock.calls[1][1].toValue).toBe(spec.target(true));
    act(() => harness.emit(true));
    expect(setValue).toHaveBeenLastCalledWith(spec.target(true));
    expect(animSpy).toHaveBeenCalledTimes(2);
    expect(cb).not.toHaveBeenCalled();
    spec.checkLiveReduced?.(view);
  });

  it("starts original animation at latest controlled target after live opt-in", async () => {
    const cb = jest.fn();
    const view = render(spec.render(false, cb));
    await harness.resolve(true);
    view.rerender(spec.render(true, cb));
    act(() => harness.emit(false));
    expect(animSpy).toHaveBeenCalledTimes(1);
    expect(animSpy.mock.calls[0][1]).toEqual(spec.config(true));
    expect(animations[0].start).toHaveBeenCalledTimes(1);
    expect(cb).not.toHaveBeenCalled();
  });
});

describe("Sheet behavior", () => {
  beforeEach(() => {
    mockAnimated(jest.spyOn(Animated, "spring"));
  });

  it("calls onClose once per actual backdrop and Modal request without mutating controlled state", async () => {
    const close = jest.fn();
    const view = render(sheet(true, close));
    await harness.resolve(true);
    fireEvent.press(view.UNSAFE_getAllByProps({ onPress: close })[0]);
    expect(close).toHaveBeenCalledTimes(1);
    act(() => view.UNSAFE_getByType(Modal).props.onRequestClose());
    expect(close).toHaveBeenCalledTimes(2);
    expect(view.UNSAFE_getByType(Modal).props.visible).toBe(true);
    expect(view.UNSAFE_getByType(Modal).props.animationType).toBe("none");
    expect(view.UNSAFE_getByType(Modal).props.transparent).toBe(true);
  });

  it("preserves Modal override spread order and SheetContent classes/children", () => {
    const close = jest.fn();
    const override = jest.fn();
    const modalView = render(
      <Sheet
        open
        onClose={close}
        visible={false}
        transparent={false}
        onRequestClose={override}
        presentationStyle="overFullScreen"
        hardwareAccelerated
      >
        <Text>Content</Text>
      </Sheet>,
    );
    const props = modalView.UNSAFE_getByType(Modal).props;
    expect(props.visible).toBe(false);
    expect(props.transparent).toBe(false);
    expect(props.presentationStyle).toBe("overFullScreen");
    expect(props.hardwareAccelerated).toBe(true);
    act(() => props.onRequestClose());
    expect(override).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();

    const contentView = render(
      <SheetContent className="custom">
        <Text>Original child</Text>
      </SheetContent>,
    );
    expect(contentView.getByText("Original child")).toBeTruthy();
    expect(contentView.UNSAFE_getByType(View).props.className).toBe("px-6 pb-8 custom");
  });

  it("keeps the shared native listener until its final consumer leaves", () =>
    assertSharesObserver(() => render(sheet(true))));
});

describe("ResponsiveOverlay behavior", () => {
  beforeEach(() => {
    mockAnimated(jest.spyOn(Animated, "timing"));
  });

  it("actual backdrop and Modal request each call close once; Android keyboard intercepts Back first", async () => {
    const close = jest.fn();
    const view = render(overlay(true, close));
    await harness.resolve(true);
    fireEvent.press(view.UNSAFE_getAllByProps({ onPress: close })[0]);
    expect(close).toHaveBeenCalledTimes(1);
    act(() => view.UNSAFE_getByType(Modal).props.onRequestClose());
    expect(close).toHaveBeenCalledTimes(2);
    const platform = jest.replaceProperty(Platform, "OS", "android");
    const visible = jest.spyOn(Keyboard, "isVisible").mockReturnValue(true);
    const dismiss = jest.spyOn(Keyboard, "dismiss").mockImplementation(() => {});
    act(() => view.UNSAFE_getByType(Modal).props.onRequestClose());
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(2);
    visible.mockRestore();
    dismiss.mockRestore();
    platform.restore();
    expect(view.UNSAFE_getByType(Modal).props.animationType).toBe("none");
    expect(view.UNSAFE_getByType(Modal).props.statusBarTranslucent).toBe(true);
  });

  it("disabled backdrop cannot dismiss", async () => {
    const close = jest.fn();
    const view = render(overlay(true, close, { dismissOnBackdrop: false }));
    await harness.resolve(true);
    fireEvent.press(view.UNSAFE_getAllByProps({ className: "absolute inset-0" })[0]);
    expect(close).not.toHaveBeenCalled();
  });

  it.each(["sheet", "dialog", "fullscreen"] as const)(
    "retains children and Modal visibility for %s",
    async (phonePresentation) => {
      const view = render(overlay(true, jest.fn(), { phonePresentation }));
      await harness.resolve(true);
      expect(view.getByText("Original content")).toBeTruthy();
      expect(view.UNSAFE_getByType(Modal).props.visible).toBe(true);
    },
  );

  it("shares its observer until the final consumer leaves", () => assertSharesObserver(() => render(overlay(true))));
});

describe("DropdownMenu", () => {
  const select = jest.fn();
  const disabledSelect = jest.fn();
  const items = [
    { key: "one", label: "Select", onPress: select },
    { key: "disabled", label: "Disabled", disabled: true, onPress: disabledSelect },
  ];
  let measure: jest.Mock;

  function setup(props: Partial<React.ComponentProps<typeof DropdownMenu>> = {}) {
    measure = jest.fn((cb: (x: number, y: number, w: number, h: number) => void) => cb(100, 120, 32, 32));
    const view = render(<DropdownMenu triggerLabel="Card actions" items={items} {...props} />);
    jest.spyOn(view.UNSAFE_getByProps({ collapsable: false }).instance, "measureInWindow").mockImplementation(measure);
    return view;
  }

  const modal = (view: ReturnType<typeof setup>) => view.UNSAFE_queryByType(Modal);
  const open = (view: ReturnType<typeof setup>) => fireEvent.press(view.getByRole("button", { name: "Card actions" }));

  it("keeps an unknown menu static while closed and when opened", () => {
    const view = setup();
    expect(modal(view)?.props.visible).toBe(false);
    expect(modal(view)?.props.animationType).toBe("none");
    expect(measure).not.toHaveBeenCalled();
    open(view);
    expect(modal(view)?.props.visible).toBe(true);
    expect(modal(view)?.props.animationType).toBe("none");
    expect(measure).toHaveBeenCalledTimes(1);
    expect(view.getByRole("menuitem", { name: "Select" })).toBeTruthy();
  });

  it("renders checked and unchecked Android menu choices as native radio buttons", () => {
    jest.replaceProperty(Platform, "OS", "android");
    const view = setup({
      items: [
        { key: "scroll", label: "Scroll", checked: true, onPress: jest.fn() },
        { key: "swipe", label: "Swipe", checked: false, onPress: jest.fn() },
      ],
    });
    open(view);
    expect(view.getByRole("radio", { name: "Scroll", checked: true })).toBeTruthy();
    expect(view.getByRole("radio", { name: "Swipe", checked: false })).toBeTruthy();
  });

  it.each([
    [true, "none"],
    [false, "fade"],
  ] as const)("keeps Modal lifecycle with reduced=%s using animationType=%s", async (reduced, animationType) => {
    const view = setup();
    await harness.resolve(reduced);
    expect(modal(view)?.props.visible).toBe(false);
    expect(modal(view)?.props.animationType).toBe(animationType);
    open(view);
    expect(modal(view)?.props.visible).toBe(true);
    expect(modal(view)?.props.animationType).toBe(animationType);
    expect(modal(view)?.props.transparent).toBe(true);
    expect(modal(view)?.props.statusBarTranslucent).toBe(true);
    act(() => modal(view)?.props.onRequestClose());
    expect(modal(view)?.props.visible).toBe(false);
    expect(modal(view)?.props.animationType).toBe(animationType);
    expect(select).not.toHaveBeenCalled();
  });

  it("cancels a live opening fade and keeps a closed Modal hidden when reduction interrupts fade-out", async () => {
    const view = setup();
    await harness.resolve(false);
    open(view);
    const firstLabel = view.getByRole("menuitem", { name: "Select" }).props.accessibilityLabel;
    act(() => harness.emit(true));
    expect(modal(view)?.props.visible).toBe(true);
    expect(modal(view)?.props.animationType).toBe("none");
    expect(view.getByRole("menuitem", { name: "Select" }).props.accessibilityLabel).toBe(firstLabel);
    expect(measure).toHaveBeenCalledTimes(1);
    expect(select).not.toHaveBeenCalled();

    act(() => harness.emit(false));
    expect(modal(view)?.props.visible).toBe(true);
    expect(modal(view)?.props.animationType).toBe("fade");
    expect(measure).toHaveBeenCalledTimes(1);
    act(() => modal(view)?.props.onRequestClose());
    expect(modal(view)?.props.visible).toBe(false);
    act(() => harness.emit(true));
    expect(modal(view)?.props.visible).toBe(false);
    expect(select).not.toHaveBeenCalled();
  });

  it("restores allowed motion on a live opt-in without remeasuring or selecting", async () => {
    const view = setup();
    await harness.resolve(true);
    open(view);
    act(() => harness.emit(false));
    expect(modal(view)?.props.visible).toBe(true);
    expect(modal(view)?.props.animationType).toBe("fade");
    expect(measure).toHaveBeenCalledTimes(1);
    expect(select).not.toHaveBeenCalled();
  });

  it.each([true, false])("closes before scheduling selection with reduced=%s", async (reduced) => {
    const view = setup();
    await harness.resolve(reduced);
    open(view);
    const frames: FrameRequestCallback[] = [];
    jest.spyOn(global, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return 1;
    });
    fireEvent.press(view.getByRole("menuitem", { name: "Select" }));
    expect(modal(view)?.props.visible ?? false).toBe(false);
    expect(select).not.toHaveBeenCalled();
    expect(frames).toHaveLength(1);
    act(() => frames[0](0));
    expect(select).toHaveBeenCalledTimes(1);
  });

  it("disabled items do not close or schedule selection, and actual backdrop dismisses without selecting", async () => {
    const view = setup();
    await harness.resolve(true);
    open(view);
    const raf = jest.spyOn(global, "requestAnimationFrame");
    fireEvent.press(view.getByRole("menuitem", { name: "Disabled" }));
    expect(modal(view)?.props.visible).toBe(true);
    expect(disabledSelect).not.toHaveBeenCalled();
    expect(raf).not.toHaveBeenCalled();
    const close = modal(view)?.props.onRequestClose;
    expect(typeof close).toBe("function");
    fireEvent.press(view.UNSAFE_getAllByProps({ onPress: close })[0]);
    expect(modal(view)?.props.visible).toBe(false);
    expect(select).not.toHaveBeenCalled();
  });

  it.each([{ disabled: true }, { items: [] }])("does not measure or open unavailable trigger %j", (props) => {
    const view = setup(props);
    open(view);
    expect(measure).not.toHaveBeenCalled();
    expect(modal(view)?.props.visible).toBe(false);
  });

  it.each([true, false])("preserves item direction for explicit RTL=%s", async (isRTL) => {
    const view = setup({ isRTL });
    await harness.resolve(true);
    open(view);
    const style = StyleSheet.flatten(view.getByRole("menuitem", { name: "Select" }).props.style);
    expect(style.direction).toBe("ltr");
    expect(style.flexDirection).toBe(isRTL ? "row-reverse" : "row");
  });

  it("shares the preference observer until the final consumer unmounts", () => assertSharesObserver(() => setup()));
});

describe("Switch behavior", () => {
  let spring: jest.SpyInstance;
  let setValue: jest.SpyInstance;

  beforeEach(() => {
    spring = jest.spyOn(Animated, "spring");
    mockAnimated(spring);
    setValue = jest.spyOn(Animated.Value.prototype, "setValue");
  });

  it("removes its final preference listener on unmount", async () => {
    const view = render(<Switch value={false} onValueChange={jest.fn()} />);
    await harness.resolve(false);
    view.unmount();
    expect(harness.remove).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("emits only the proposed value from controlled state %s", (value) => {
    const callback = jest.fn();
    const view = render(<Switch value={value} onValueChange={callback} />);
    fireEvent.press(view.getByRole("switch"));
    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith(!value);
    expect(view.getByRole("switch").props.accessibilityState.checked).toBe(value);
  });

  it.each([false, true])("preserves disabled feedback and prevents writes for state %s", (value) => {
    const callback = jest.fn();
    const view = render(<Switch value={value} disabled onValueChange={callback} />);
    const control = view.getByRole("switch", { disabled: true });
    fireEvent.press(control);
    expect(callback).not.toHaveBeenCalled();
    // A 44 px target around the 24 px track, with no shift of the layout around it.
    expect(StyleSheet.flatten(control.props.style)).toEqual({
      paddingVertical: 10,
      paddingHorizontal: 4,
      marginVertical: -10,
      marginHorizontal: -4,
    });
    const track = control.children[0];
    if (!track || typeof track === "string") throw new Error("Missing switch track");
    expect(StyleSheet.flatten(track.props.style)).toEqual({
      width: 44,
      height: 24,
      borderRadius: 12,
      backgroundColor: value ? "#0d9488" : "#ddd",
      opacity: 0.4,
      position: "relative",
      overflow: "hidden",
    });
    expect(control.props.accessibilityState).toEqual({ checked: value, disabled: true });
    // The round thumb inside the track.
    const thumb = track.findAll((node) => StyleSheet.flatten(node.props.style)?.borderRadius === 10)[0];
    if (!thumb) throw new Error("Missing switch thumb");
    const { left, ...thumbStyle } = StyleSheet.flatten(thumb.props.style);
    if (left instanceof Animated.Value) {
      const read = jest.fn();
      left.stopAnimation(read);
      expect(read).toHaveBeenCalledWith(value ? 22 : 2);
    } else {
      expect(left).toBe(value ? 22 : 2);
    }
    expect(thumbStyle).toEqual({
      position: "absolute",
      top: 2,
      width: 20,
      height: 20,
      borderRadius: 10,
      backgroundColor: "#ffffff",
      shadowColor: "#003638",
      shadowOffset: { width: 0, height: 1 },
      shadowOpacity: 0.04,
      shadowRadius: 8,
      elevation: 1,
    });
  });

  it("shares one real preference observer with Skeleton and keeps it until the last consumer leaves", async () => {
    const pair = render(
      <View>
        <Switch key="switch" value={false} onValueChange={jest.fn()} />
        <Skeleton key="loading" width={20} height={10} />
      </View>,
    );
    await harness.resolve(true);
    expect(harness.listen).toHaveBeenCalledTimes(1);
    expect(AccessibilityInfo.isReduceMotionEnabled).toHaveBeenCalledTimes(1);
    pair.rerender(
      <View>
        <Skeleton key="loading" width={20} height={10} />
      </View>,
    );
    expect(harness.remove).not.toHaveBeenCalled();
    pair.unmount();
    expect(harness.remove).toHaveBeenCalledTimes(1);
  });

  it("keeps a rejected initial preference static and can still accept live changes", async () => {
    render(<Switch value onValueChange={jest.fn()} />);
    await harness.reject(new Error("Preference unavailable"));
    expect(spring).not.toHaveBeenCalled();
    expect(setValue).toHaveBeenLastCalledWith(22);
    act(() => harness.emit(false));
    expect(spring).toHaveBeenCalledTimes(1);
  });
});

describe("BusyIndicator owners (SyncIndicator & ConfirmDialog)", () => {
  beforeEach(() => {
    mockAnimated(jest.spyOn(Animated, "timing"));
  });

  function expectStatic(view: ReturnType<typeof render>, size: number, color: string) {
    expect(view.UNSAFE_queryAllByType(ActivityIndicator)).toHaveLength(0);
    const glyph = view.UNSAFE_getByType(LoaderCircle);
    expect(glyph.props.size).toBe(size);
    expect(glyph.props.color).toBe(color);
    // A busy glyph inside an accessible button is grouped with that button.
    const progress = view.UNSAFE_getAllByType(View).find((node) => node.props.accessibilityRole === "progressbar");
    if (!progress) throw Error("Missing static busy role");
    expect(StyleSheet.flatten(progress.props.style)).toEqual({
      width: size,
      height: size,
      alignItems: "center",
      justifyContent: "center",
    });
  }

  function expectAnimated(view: ReturnType<typeof render>, size: number | "small", color: string) {
    expect(view.UNSAFE_queryAllByType(LoaderCircle)).toHaveLength(0);
    const spinner = view.UNSAFE_getByType(ActivityIndicator);
    expect(spinner.props.size).toBe(size);
    expect(spinner.props.color).toBe(color);
    expect(spinner.props.animating).not.toBe(false);
  }

  const dialog = (loading: boolean, onCancel = jest.fn(), onConfirm = jest.fn(), disabled = false) => (
    <ConfirmDialog
      visible
      title="Delete"
      message="Confirm action"
      cancelLabel="Cancel"
      confirmLabel="Confirm"
      isDark={false}
      confirmLoading={loading}
      confirmDisabled={disabled}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );

  it.each<readonly [string, () => React.ReactElement, number, number | "small", string]>([
    ["SyncIndicator light", () => <SyncIndicator status="syncing" isDark={false} />, 8, 8, "#0d9488"],
    ["SyncIndicator dark", () => <SyncIndicator status="syncing" isDark />, 8, 8, "#2dd4bf"],
    ["ConfirmDialog loading", () => dialog(true), 20, "small", "#FFFFFF"],
  ])(
    "%s keeps unknown/reduced static and switches on allowed/live reduction/opt-in",
    async (_label, element, staticSize, animatedSize, color) => {
      const reducedView = render(element());
      expectStatic(reducedView, staticSize, color);
      await harness.resolve(true);
      expectStatic(reducedView, staticSize, color);
      reducedView.unmount();

      const nextQuery = deferred<boolean>();
      readPreference.mockReturnValue(nextQuery.promise);
      const liveView = render(element());
      await act(async () => {
        nextQuery.resolve(false);
      });
      expectAnimated(liveView, animatedSize, color);
      act(() => harness.emit(true));
      expectStatic(liveView, staticSize, color);
      act(() => harness.emit(false));
      expectAnimated(liveView, animatedSize, color);
    },
  );

  it("late initial query cannot restart motion after live reduction", async () => {
    const view = render(<SyncIndicator status="syncing" />);
    act(() => harness.emit(true));
    await harness.resolve(false);
    expectStatic(view, 8, "#0d9488");
  });

  it.each(["idle", "synced", "offline", "error"] as const)(
    "sync status %s retains original non-busy owner",
    (status) => {
      const view = render(<SyncIndicator status={status} />);
      expect(view.UNSAFE_queryAllByType(ActivityIndicator)).toHaveLength(0);
      expect(view.UNSAFE_queryAllByType(LoaderCircle)).toHaveLength(0);
      expect(harness.listen).not.toHaveBeenCalled();
      if (status === "idle") expect(view.toJSON()).toBeNull();
      else expect(view.toJSON()).not.toBeNull();
    },
  );

  it("sync transitions release and reacquire the shared preference without stale state", async () => {
    const view = render(<SyncIndicator status="syncing" />);
    await harness.resolve(false);
    expectAnimated(view, 8, "#0d9488");
    view.rerender(<SyncIndicator status="synced" />);
    expect(harness.remove).toHaveBeenCalledTimes(1);
    readPreference.mockReturnValue(deferred<boolean>().promise);
    view.rerender(<SyncIndicator status="syncing" />);
    expectStatic(view, 8, "#0d9488");
    expect(harness.listen).toHaveBeenCalledTimes(2);
  });

  it("ConfirmDialog loading blocks cancel/confirm/Modal dismiss across preference changes; confirmDisabled still blocks", async () => {
    const cancel = jest.fn();
    const confirm = jest.fn();
    const view = render(dialog(true, cancel, confirm));
    await harness.resolve(false);
    act(() => harness.emit(true));
    expect(view.getByRole("button", { name: "Cancel" }).props.accessibilityState.disabled).toBe(true);
    for (const button of view.getAllByRole("button")) fireEvent.press(button);
    fireEvent(view.UNSAFE_getByType(Modal), "requestClose");
    expect(cancel).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    view.rerender(dialog(false, cancel, confirm));
    fireEvent.press(view.getByRole("button", { name: "Cancel" }));
    fireEvent.press(view.getByRole("button", { name: "Confirm" }));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(view.UNSAFE_queryAllByType(LoaderCircle)).toHaveLength(0);

    view.rerender(dialog(false, cancel, confirm, true));
    fireEvent.press(view.getByRole("button", { name: "Confirm" }));
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("both real owners share one listener and release it after the last unmount", async () => {
    const sync = render(<SyncIndicator status="syncing" />);
    const confirm = render(dialog(true));
    await harness.resolve(false);
    expect(harness.listen).toHaveBeenCalledTimes(1);
    sync.unmount();
    expect(harness.remove).not.toHaveBeenCalled();
    confirm.unmount();
    expect(harness.remove).toHaveBeenCalledTimes(1);
  });
});
