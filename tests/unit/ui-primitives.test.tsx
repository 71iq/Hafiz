import React, { useEffect } from "react";
import * as ReactNative from "react-native";
import { Animated, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { act, cleanup, cleanupAsync, fireEvent, render, renderHook, screen } from "@testing-library/react-native";
import { NavigationContainer, NavigationIndependentTree } from "@react-navigation/native";
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import { AppNavigation } from "@/components/ui/AppNavigation";
import { Button } from "@/components/ui/Button";
import { isEditableTextDirty, useDiscardGuard } from "@/components/ui/DiscardChangesDialog";
import { placeDropdownMenu } from "@/components/ui/DropdownMenu";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";
import {
  OperationNoticeOverlay,
  OperationNoticeProvider,
  useInlineOperationNotice,
  useOperationNotice,
  type InlineNoticeAttempt,
} from "@/components/ui/OperationNoticeProvider";
import { OverlayFooter, OverlayFooterLabel, OverlayHeader, ResponsiveSheet } from "@/components/ui/ResponsiveOverlay";
import { ScreenScrollView } from "@/components/ui/ScreenContent";
import { Toast } from "@/components/ui/Toast";
import { strings } from "@/lib/i18n/strings";
import { ChromeProvider, useChrome, useChromeActions } from "@/lib/ui/chrome";
import { DirectionProvider } from "@/lib/ui/direction";
import { makeSettings, type MockSettings } from "../jest/settings";
import { expectSource, readSource } from "../jest/source-contract";

let mockSettings: MockSettings;

jest.mock("react-native-reanimated", () => {
  const RN = require("react-native");
  const { ReduceMotion } = jest.requireActual("react-native-reanimated/src/commonTypes");
  return {
    __esModule: true,
    default: { View: RN.View, createAnimatedComponent: (component: unknown) => component },
    ReduceMotion,
    useSharedValue: (initial: number) => ({ value: initial }),
    useAnimatedStyle: (read: () => object) => read(),
    withTiming: (value: number) => value,
    withSpring: (value: number) => value,
  };
});
jest.mock("react-native-safe-area-context", () => require("react-native-safe-area-context/jest/mock").default);
jest.mock("@/lib/settings/context", () => ({
  ...jest.requireActual("@/lib/settings/context"),
  useSettings: () => mockSettings,
}));
jest.mock("@/lib/auth/store", () => ({ useAuthStore: () => ({ user: null, profile: null }) }));
jest.mock("expo-router", () => ({ router: { push: jest.fn(), replace: jest.fn() } }));
jest.mock("@/lib/ui/reduced-motion", () => ({ useReducedMotionPreference: () => true }));

beforeEach(() => {
  mockSettings = makeSettings();
});
afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

describe("Button accessibility", () => {
  it("gives label, custom children, and RTL Arabic labels a default button role", () => {
    expect(render(<Button label="Save date" />).getByRole("button", { name: "Save date" })).toBeTruthy();
    expect(render(<Button><Text>Save custom date</Text></Button>).getByRole("button", { name: "Save custom date" })).toBeTruthy();

    const rtl = render(
      <DirectionProvider dir="rtl">
        <Button label="حفظ التاريخ" />
      </DirectionProvider>,
    );
    expect(rtl.getByRole("button", { name: "حفظ التاريخ" })).toBeTruthy();
    expect(rtl.getByText("حفظ التاريخ").props.style).toEqual(expect.objectContaining({ writingDirection: "rtl" }));
  });

  it("presses enabled controls, blocks disabled controls, and preserves explicit/native role precedence", () => {
    const onPress = jest.fn();
    fireEvent.press(render(<Button label="Enabled" onPress={onPress} />).getByRole("button", { name: "Enabled", disabled: false }));
    expect(onPress).toHaveBeenCalledTimes(1);

    const disabledPress = jest.fn();
    const disabled = render(<Button label="Disabled" disabled onPress={disabledPress} />).getByRole("button", {
      name: "Disabled", disabled: true,
    });
    fireEvent.press(disabled);
    expect(disabledPress).not.toHaveBeenCalled();
    expect(disabled.props.accessibilityState?.disabled).toBe(true);

    const link = render(<Button label="Read details" accessibilityRole="link" />);
    expect(link.getByRole("link", { name: "Read details" })).toBeTruthy();
    expect(link.queryByRole("button", { name: "Read details" })).toBeNull();

    const none = render(<Button label="Decorative" accessibilityRole="none" testID="none-control" />);
    expect(none.getByTestId("none-control").props.accessibilityRole).toBe("none");
    expect(none.queryByRole("button", { name: "Decorative" })).toBeNull();

    const nativeRole = render(<Button label="Open details" accessibilityRole="button" role="link" />);
    expect(nativeRole.getByRole("link", { name: "Open details" })).toBeTruthy();
    expect(nativeRole.queryByRole("button", { name: "Open details" })).toBeNull();
  });

  it("keeps real Slot child ownership, callback ordering, and asChild role forwarding", () => {
    const calls: string[] = [];
    const view = render(
      <Button asChild accessibilityLabel="Parent label" onPress={() => calls.push("parent")}>
        <Pressable accessibilityRole="link" accessibilityLabel="Child label" testID="child-link" onPress={() => calls.push("child")}>
          <Text>Read details</Text>
        </Pressable>
      </Button>,
    );
    const child = view.getByRole("link", { name: "Child label" });
    expect(child.props.testID).toBe("child-link");
    expect(child.props.accessibilityLabel).toBe("Child label");
    expect(view.queryByRole("button", { name: "Child label" })).toBeNull();
    fireEvent.press(child);
    expect(calls).toEqual(["child", "parent"]);

    const plain = render(<Button asChild><Pressable testID="plain-child"><Text>Plain child</Text></Pressable></Button>);
    expect(plain.queryByRole("button", { name: "Plain child" })).toBeNull();
    expect(plain.getByTestId("plain-child").props.accessibilityRole).toBeUndefined();

    const explicitParent = render(
      <Button asChild accessibilityRole="link" accessibilityLabel="Parent link">
        <Pressable testID="parent-role-child"><Text>Child content</Text></Pressable>
      </Button>,
    );
    expect(explicitParent.getByRole("link", { name: "Parent link" })).toBeTruthy();
    expect(explicitParent.queryByRole("button", { name: "Parent link" })).toBeNull();
  });
});

describe("discard guard (C02)", () => {
  it("normalizes dirty checks, proceeds when clean, and only discards on confirmation", () => {
    expect(isEditableTextDirty("  note\r\n", "note")).toBe(false);
    expect(isEditableTextDirty("note!", "note")).toBe(true);
    expect(isEditableTextDirty("", null)).toBe(false);

    const proceedClean = jest.fn();
    const clean = renderHook(() => useDiscardGuard(false));
    act(() => clean.result.current.guard(proceedClean));
    expect(proceedClean).toHaveBeenCalledTimes(1);
    expect(clean.result.current.confirming).toBe(false);

    const proceed = jest.fn();
    const onDiscard = jest.fn();
    const dirty = renderHook(() => useDiscardGuard(true, onDiscard));
    act(() => dirty.result.current.guard(proceed));
    expect(dirty.result.current.confirming).toBe(true);
    act(() => dirty.result.current.dialogProps.onKeepEditing());
    expect(proceed).not.toHaveBeenCalled();
    expect(onDiscard).not.toHaveBeenCalled();

    act(() => dirty.result.current.guard(proceed));
    act(() => dirty.result.current.dialogProps.onDiscard());
    expect(onDiscard).toHaveBeenCalledTimes(1);
    expect(proceed).toHaveBeenCalledTimes(1);
    expect(dirty.result.current.confirming).toBe(false);
  });
});

describe("ErrorBoundary fallback", () => {
  it("shows the fallback in the app language and recovers on Try again", () => {
    mockSettings = makeSettings({ uiLanguage: "ar", theme: "dark" });
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    let shouldThrow = true;
    function Section() {
      if (shouldThrow) throw new Error("section failed");
      return <Text>Section content</Text>;
    }

    render(<ErrorBoundary section="Test"><Section /></ErrorBoundary>);
    expect(screen.getByText(strings.ar.errorTitle)).toBeTruthy();
    expect(screen.getByText(strings.ar.errorSubtitle)).toBeTruthy();
    shouldThrow = false;
    fireEvent.press(screen.getByText(strings.ar.errorTryAgain));
    expect(screen.getByText("Section content")).toBeTruthy();
  });

  it("renders nothing when fallback={null} is provided for silent background boundaries", () => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    function Crasher(): React.ReactElement {
      throw new Error("background host failed");
    }
    const view = render(
      <>
        <ErrorBoundary section="BackgroundHost" fallback={null}>
          <Crasher />
        </ErrorBoundary>
        <Text>Reader stays alive</Text>
      </>,
    );
    expect(view.getByText("Reader stays alive")).toBeTruthy();
    expect(view.queryByText(strings.en.errorTitle)).toBeNull();
  });
});

describe("chrome context subscriptions", () => {
  it("keeps action-only consumers from re-rendering on visibility toggles and blocks reveal in immersive mode", () => {
    let tokenRenders = 0;
    let chrome: ReturnType<typeof useChrome> | null = null;
    const MemoToken = React.memo(function Token() {
      tokenRenders += 1;
      useChromeActions();
      return <Text>word</Text>;
    });
    function Bar() {
      chrome = useChrome();
      return <Text>{chrome.visible ? "shown" : "hidden"}</Text>;
    }

    const view = render(<ChromeProvider><Bar /><MemoToken /></ChromeProvider>);
    expect(tokenRenders).toBe(1);
    act(() => chrome!.setVisible(false));
    act(() => chrome!.setVisible(true));
    expect(view.getByText("shown")).toBeTruthy();
    expect(tokenRenders).toBe(1);

    act(() => {
      chrome!.setImmersive(true);
      chrome!.setVisible(false);
    });
    act(() => chrome!.markActivity());
    expect(chrome!.visible).toBe(false);
    act(() => chrome!.setImmersive(false));
    act(() => chrome!.markActivity());
    expect(chrome!.visible).toBe(true);
  });
});

describe("tab screens end above the floating bottom bar (PHONE-2 G5)", () => {
  const Tabs = createBottomTabNavigator<{ home: undefined; mushaf: undefined }>();
  const Home = () => <ScreenScrollView testID="home-scroll" clearTabBar><Text>Save your progress to your account</Text></ScreenScrollView>;
  const Mushaf = () => <Text>Mushaf screen</Text>;
  const fixture = () => (
    <ChromeProvider>
      <NavigationIndependentTree>
        <NavigationContainer>
          <Tabs.Navigator screenOptions={{ headerShown: false, animation: "none" }} tabBar={(props) => <AppNavigation {...props} />}>
            <Tabs.Screen name="home" component={Home} options={{ title: "Home" }} />
            <Tabs.Screen name="mushaf" component={Mushaf} options={{ title: "Mushaf" }} />
          </Tabs.Navigator>
        </NavigationContainer>
      </NavigationIndependentTree>
    </ChromeProvider>
  );
  const marginBottom = () => StyleSheet.flatten(screen.UNSAFE_getByType(ScrollView).props.style)?.marginBottom ?? 0;
  const bottomBar = () =>
    screen.UNSAFE_root.findAll(
      (node) => typeof node.props.onLayout === "function" && StyleSheet.flatten(node.props.style)?.borderRadius === 28,
    )[0];

  let width = 390;
  beforeEach(() => {
    width = 390;
    jest.spyOn(ReactNative, "useWindowDimensions").mockImplementation(() => ({ width, height: 900, scale: 1, fontScale: 1 }));
  });

  it("tracks the floating bar height on phones, clears on desktop >=768px, and wires Home", async () => {
    const phone = render(fixture());
    await act(async () => {});
    expect(marginBottom()).toBe(0);
    await act(async () => fireEvent(bottomBar(), "layout", { nativeEvent: { layout: { x: 12, y: 0, width: 366, height: 58 } } }));
    expect(marginBottom()).toBe(68);
    await act(async () => fireEvent(bottomBar(), "layout", { nativeEvent: { layout: { x: 12, y: 0, width: 366, height: 72.4 } } }));
    expect(marginBottom()).toBe(83);

    phone.unmount();
    width = 900;
    render(fixture());
    await act(async () => {});
    expect(marginBottom()).toBe(0);

    expectSource(readSource("app/(tabs)/home.tsx"), { contain: [/<ScreenScrollView[^>]*\bclearTabBar\b/] });
  });
});

describe("operation notice", () => {
  let createInlineAttempt: () => InlineNoticeAttempt;
  let showNotice: (message: string) => void;
  function Probe() {
    const report = useOperationNotice();
    const createAttempt = useInlineOperationNotice();
    useEffect(() => {
      showNotice = report;
      createInlineAttempt = createAttempt;
    }, [report, createAttempt]);
    return null;
  }
  const tree = (ready = true, firstOpen = false, secondOpen = false) => (
    <OperationNoticeProvider ready={ready}>
      <Probe />
      <OperationNoticeOverlay overlayId="first" open={firstOpen} />
      <OperationNoticeOverlay overlayId="second" open={secondOpen} />
    </OperationNoticeProvider>
  );

  beforeEach(() => jest.useFakeTimers());
  afterEach(async () => {
    await cleanupAsync();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it("computes notice durations, holds across readiness gaps, refreshes repeated notices, caps at 6000ms, and honors explicit duration", () => {
    const view = render(tree());
    act(() => showNotice("Synthetic failure"));
    expect(view.getByText("Synthetic failure").props.accessibilityLiveRegion).toBe("polite");
    act(() => jest.advanceTimersByTime(2119));
    expect(view.getByText("Synthetic failure")).toBeTruthy();
    act(() => jest.advanceTimersByTime(201));
    expect(view.queryByText("Synthetic failure")).toBeNull();

    // Identical later failure gets fresh duration and rejects stale dismissal.
    act(() => showNotice("Repeated failure"));
    const oldDismiss: unknown = view.UNSAFE_getByType(Toast).props.onDismiss;
    if (typeof oldDismiss !== "function") throw new Error("Missing first dismissal");
    act(() => jest.advanceTimersByTime(1500));
    act(() => showNotice("Repeated failure"));
    act(() => oldDismiss());
    act(() => jest.advanceTimersByTime(2119));
    expect(view.getByText("Repeated failure")).toBeTruthy();
    act(() => jest.advanceTimersByTime(201));
    expect(view.queryByText("Repeated failure")).toBeNull();

    // Long notice caps at 6000ms.
    const long = Array.from({ length: 80 }, (_, index) => `word${index}`).join(" ");
    act(() => showNotice(long));
    act(() => jest.advanceTimersByTime(5999));
    expect(view.getByText(long)).toBeTruthy();
    act(() => jest.advanceTimersByTime(201));
    expect(view.queryByText(long)).toBeNull();

    // Preserves a notice when readiness disappears mid-display.
    act(() => showNotice("Synthetic retirement failure"));
    act(() => jest.advanceTimersByTime(1000));
    view.rerender(tree(false));
    act(() => jest.advanceTimersByTime(5000));
    expect(view.queryByText("Synthetic retirement failure")).toBeNull();
    view.rerender(tree());
    expect(view.getByText("Synthetic retirement failure")).toBeTruthy();
    act(() => jest.advanceTimersByTime(2179));
    expect(view.getByText("Synthetic retirement failure")).toBeTruthy();
    act(() => jest.advanceTimersByTime(201));
    expect(view.queryByText("Synthetic retirement failure")).toBeNull();

    // Explicit duration on standalone Toast.
    const explicit = render(<Toast message="Focus ended" duration={3000} onDismiss={() => {}} />);
    act(() => jest.advanceTimersByTime(2999));
    expect(explicit.getByText("Focus ended")).toBeTruthy();
  });

  it("holds unavailable notices with stable reporter, routes to topmost overlay, allows standalone overlay, and cancels timers on unmount", () => {
    const view = render(tree(false));
    const stableReporter = showNotice;
    act(() => showNotice("تعذر تحميل مصدر التفسير"));
    act(() => jest.advanceTimersByTime(5000));
    expect(view.queryByText("تعذر تحميل مصدر التفسير")).toBeNull();
    view.rerender(tree(true));
    expect(showNotice).toBe(stableReporter);
    expect(view.getByText("تعذر تحميل مصدر التفسير")).toBeTruthy();
    act(() => jest.advanceTimersByTime(2239));
    expect(view.getByText("تعذر تحميل مصدر التفسير")).toBeTruthy();
    act(() => jest.advanceTimersByTime(201));
    expect(view.queryByText("تعذر تحميل مصدر التفسير")).toBeNull();

    // Topmost overlay ownership, then previous overlay, then root.
    view.rerender(tree(true, true, false));
    act(() => showNotice("Nested overlay failure"));
    let slots = view.UNSAFE_getAllByType(OperationNoticeOverlay);
    expect(slots[0].findAllByType(Toast)).toHaveLength(1);
    expect(slots[1].findAllByType(Toast)).toHaveLength(0);
    expect(view.UNSAFE_getAllByType(Toast)).toHaveLength(1);
    view.rerender(tree(true, true, true));
    slots = view.UNSAFE_getAllByType(OperationNoticeOverlay);
    expect(slots[0].findAllByType(Toast)).toHaveLength(0);
    expect(slots[1].findAllByType(Toast)).toHaveLength(1);
    expect(view.UNSAFE_getAllByType(Toast)).toHaveLength(1);
    view.rerender(tree(true, true, false));
    expect(view.UNSAFE_getAllByType(OperationNoticeOverlay)[0].findAllByType(Toast)).toHaveLength(1);
    view.rerender(tree());
    expect(view.UNSAFE_getAllByType(Toast)).toHaveLength(1);
    expect(view.UNSAFE_getAllByType(OperationNoticeOverlay).every((s) => s.findAllByType(Toast).length === 0)).toBe(true);

    // Standalone overlay without provider.
    view.unmount();
    expect(render(<OperationNoticeOverlay overlayId="standalone" open />).toJSON()).toBeNull();

    // Cancels active notice timers on unmount.
    const schedule = jest.spyOn(globalThis, "setTimeout");
    const cancel = jest.spyOn(globalThis, "clearTimeout");
    const owned = render(tree());
    act(() => showNotice("Unmounted owner"));
    const index = schedule.mock.calls.findIndex((call) => call[1] === 2120);
    if (index < 0) throw new Error("Missing notice display timer");
    const timer = schedule.mock.results[index];
    if (timer.type !== "return") throw new Error("Notice timer was not scheduled");
    owned.unmount();
    expect(cancel).toHaveBeenCalledWith(timer.value);
    act(() => jest.advanceTimersByTime(5000));
  });

  it("handles inline attempt lifecycle: private retention, recovery gap, single promotion, late recovery, normal/finished retirement, and unmounted owner", () => {
    const view = render(tree());

    // Ordinary inline text & normal retirement.
    const normal = createInlineAttempt();
    expect(normal.isCurrent()).toBe(true);
    expect(normal.report("Inline only")).toBe("inline");
    expect(view.queryByText("Inline only")).toBeNull();
    act(() => normal.retire("normal"));
    expect(normal.isCurrent()).toBe(false);
    expect(normal.report("Obsolete")).toBe("discarded");
    expect(view.queryByText("Obsolete")).toBeNull();

    // Recovery gap between readiness loss and automatic retirement.
    const gap = createInlineAttempt();
    view.rerender(tree(false));
    expect(gap.isCurrent()).toBe(false);
    act(() => expect(gap.report("Recovery gap")).toBe("retained"));
    expect(view.queryByText("Recovery gap")).toBeNull();
    act(() => gap.retire());
    act(() => jest.advanceTimersByTime(5000));
    view.rerender(tree());
    expect(view.getByText("Recovery gap")).toBeTruthy();
    act(() => jest.advanceTimersByTime(1999));
    expect(view.getByText("Recovery gap")).toBeTruthy();
    act(() => jest.advanceTimersByTime(500));

    // Promotes an earlier inline failure once without restarting on late reports.
    const promoted = createInlineAttempt();
    expect(promoted.report("Retained inline failure")).toBe("inline");
    view.rerender(tree(false));
    act(() => promoted.retire());
    view.rerender(tree());
    expect(view.UNSAFE_getAllByType(Toast)).toHaveLength(1);
    act(() => jest.advanceTimersByTime(1500));
    act(() => expect(promoted.report("Retained inline failure")).toBe("retained"));
    act(() => jest.advanceTimersByTime(880));
    expect(view.queryByText("Retained inline failure")).toBeNull();

    // Late recovery failure after readiness returned.
    const late = createInlineAttempt();
    view.rerender(tree(false));
    act(() => late.retire());
    view.rerender(tree());
    act(() => expect(late.report("Late recovery failure")).toBe("retained"));
    expect(late.isCurrent()).toBe(false);
    expect(view.getByText("Late recovery failure")).toBeTruthy();

    // Explicit normal retirement during unavailable period & finished attempts.
    const closed = createInlineAttempt();
    const finished = createInlineAttempt();
    finished.finish();
    view.rerender(tree(false));
    act(() => {
      closed.retire("normal");
      finished.retire();
    });
    view.rerender(tree());
    act(() => expect(closed.report("Closed normally")).toBe("discarded"));
    expect(view.queryByText("Closed normally")).toBeNull();
    expect(finished.report("Finished work")).toBe("discarded");
    expect(view.queryByText("Finished work")).toBeNull();

    // Suppresses retained reporters after provider lifetime ends.
    const departed = createInlineAttempt();
    view.rerender(tree(false));
    act(() => departed.retire());
    view.unmount();
    const next = render(tree());
    expect(departed.report("Departed owner")).toBe("discarded");
    expect(next.queryByText("Departed owner")).toBeNull();
  });
});

describe("responsive overlay and dropdown placement contract", () => {
  const surfaceStyle = (view: ReturnType<typeof render>) => {
    const surfaces = view.UNSAFE_getAllByType(Animated.View);
    return StyleSheet.flatten(surfaces[surfaces.length - 1].props.style);
  };

  it("sizes content vs max phone sheets and renders 44px header close without grab handle", () => {
    const content = surfaceStyle(render(<ResponsiveSheet open onClose={jest.fn()} maxHeight={600}><Text>Short</Text></ResponsiveSheet>));
    expect(content.maxHeight).toBe(600);
    expect(content.height).toBeUndefined();

    const max = surfaceStyle(render(<ResponsiveSheet open onClose={jest.fn()} maxHeight={600} phoneSheetHeight="max"><Text>Tabs</Text></ResponsiveSheet>));
    expect(max.height).toBe(600);

    const close = jest.fn();
    const header = render(<OverlayHeader title="Notes" onClose={close} showHandle />);
    expect(header.UNSAFE_queryAllByProps({ className: "items-center pb-3" })).toHaveLength(0);
    const button = header.getByRole("button");
    expect(button.props.className).toContain("h-11 w-11");
    expect(header.getByRole("header")).toBeTruthy();
    fireEvent.press(button);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it.each([
    [480, undefined, false],
    [320, undefined, true],
    [480, 44, true],
  ] as const)("footer at width=%i labelHeight=%s stacked=%s", (width, labelHeight, expectStacked) => {
    const view = render(
      <OverlayFooter>
        <Text>Cancel</Text>
        <OverlayFooterLabel>Confirm</OverlayFooterLabel>
      </OverlayFooter>,
    );
    const actionsRow = () =>
      view.UNSAFE_getAllByType(View).find((n) => typeof n.props.onLayout === "function" && n.props.className?.includes("w-full gap-3"))!;
    act(() => actionsRow().props.onLayout({ nativeEvent: { layout: { width, height: 44 } } }));
    if (labelHeight != null) {
      act(() => view.getByText("Confirm").props.onLayout({ nativeEvent: { layout: { width: 100, height: labelHeight } } }));
    }
    const direction = StyleSheet.flatten(actionsRow().props.style).flexDirection;
    if (expectStacked) expect(direction).toBe("column-reverse");
    else expect(direction).not.toBe("column-reverse");
  });

  it("places dropdown menus below, flips above when tight, and clamps tall menus on screen", () => {
    const anchor = { x: 300, y: 100, width: 32, height: 32 };
    const base = { anchor, menuWidth: 220, viewportWidth: 390, viewportHeight: 800, align: "end" as const };
    expect(placeDropdownMenu({ ...base, menuHeight: 300 })).toEqual({ left: 112, top: 140 });
    expect(placeDropdownMenu({ ...base, anchor: { ...anchor, y: 600 }, menuHeight: 300 }).top).toBe(292);
    const { top } = placeDropdownMenu({ ...base, anchor: { ...anchor, y: 380 }, menuHeight: 700 });
    expect(top).toBeGreaterThanOrEqual(12);
    expect(top + 700).toBeLessThanOrEqual(788);
  });
});
