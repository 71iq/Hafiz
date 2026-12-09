import React from "react";
import { Animated, StyleSheet, View } from "react-native";
import { act, cleanup, render, renderHook } from "@testing-library/react-native";
import { useReducedMotionPreference } from "@/lib/ui/reduced-motion";
import { TOAST_INVERSE_COLORS, Toast } from "@/components/ui/Toast";
import { OFFLINE_FADE_MS, OFFLINE_UNREACHABLE_DELAY_MS, OfflineBanner } from "@/components/ui/OfflineBanner";
import { strings } from "@/lib/i18n/strings";
import { warningColors } from "@/lib/ui/theme-icons";
import {
  createReducedMotionHarness,
  mockCompositeAnimation,
  type MockCompositeAnimation,
  type ReducedMotionHarness,
} from "../jest/reduced-motion";
import { makeSettings, type MockSettings } from "../jest/settings";

type NetSnapshot = { isConnected: boolean | null; isInternetReachable?: boolean | null };
let mockSettings: MockSettings = makeSettings({ effectiveTheme: "white" });
let mockNetInfo: NetSnapshot = { isConnected: null, isInternetReachable: null };

jest.mock("react-native-safe-area-context", () => require("react-native-safe-area-context/jest/mock").default);
jest.mock("@react-native-community/netinfo", () => ({ useNetInfo: () => mockNetInfo }));
jest.mock("@/lib/settings/context", () => ({
  ...jest.requireActual("@/lib/settings/context"),
  useSettings: () => mockSettings,
}));

function mockAnimated(spy: { mockImplementation: (fn: () => Animated.CompositeAnimation) => unknown }): MockCompositeAnimation[] {
  const animations: MockCompositeAnimation[] = [];
  spy.mockImplementation(() => {
    const animation = mockCompositeAnimation();
    animations.push(animation);
    return animation;
  });
  return animations;
}

let harness: ReducedMotionHarness;

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  mockSettings = makeSettings({ effectiveTheme: "white" });
  mockNetInfo = { isConnected: null, isInternetReachable: null };
  harness = createReducedMotionHarness();
});

afterEach(() => {
  cleanup();
  jest.clearAllTimers();
  jest.restoreAllMocks();
  jest.useRealTimers();
  harness.restore();
});

describe("Toast", () => {
  type ScheduledTiming = {
    animation: MockCompositeAnimation;
    config: Parameters<typeof Animated.timing>[1];
  };

  let timings: ScheduledTiming[];
  let setValue: jest.SpyInstance;
  let schedule: jest.SpyInstance;

  beforeEach(() => {
    timings = [];
    schedule = jest.spyOn(globalThis, "setTimeout");
    setValue = jest.spyOn(Animated.Value.prototype, "setValue");
    jest.spyOn(Animated, "timing").mockImplementation((_value, config) => {
      const animation = mockCompositeAnimation();
      timings.push({ animation, config });
      return animation;
    });
  });

  async function renderWithInitialPreference(value: boolean, onDismiss = jest.fn()) {
    const preference = renderHook(useReducedMotionPreference);
    await harness.resolve(value);
    const view = render(<Toast message="Saved" onDismiss={onDismiss} />);
    return { preference, view };
  }

  function timerCallback(delay: number): () => void {
    const timer = schedule.mock.calls.find(([, timerDelay]) => timerDelay === delay);
    if (!timer || typeof timer[0] !== "function") throw new Error(`Missing ${delay}ms timer callback`);
    return timer[0];
  }

  it("keeps the existing text, pointer behavior, and styles", () => {
    const view = render(<Toast message="Saved" onDismiss={jest.fn()} />);
    const text = view.getByText("Saved");
    const container = text.parent?.parent ?? text.parent;
    if (!container) throw new Error("Toast container was not rendered");

    expect(container.props.pointerEvents).toBe("none");
    expect(StyleSheet.flatten(container.props.style)).toEqual(
      expect.objectContaining({
        position: "absolute",
        top: 60,
        left: 0,
        right: 0,
        alignItems: "center",
        zIndex: 9999,
      }),
    );
    expect(StyleSheet.flatten(text.props.style)).toEqual({
      // The inverse-surface pill of the active theme (White outside a settings provider).
      backgroundColor: TOAST_INVERSE_COLORS.white.surface,
      color: TOAST_INVERSE_COLORS.white.text,
      fontFamily: "Manrope_600SemiBold",
      fontSize: 13,
      paddingHorizontal: 20,
      paddingVertical: 10,
      marginHorizontal: 16,
      maxWidth: 560,
      textAlign: "center",
      borderRadius: 999,
      overflow: "hidden",
    });
  });

  it.each([
    // One word: 2000 + 60ms per word (C03).
    [undefined, 2060],
    [3500, 3500],
  ] as const)("uses the %s hold and a separate 200ms dismissal tail", (duration, hold) => {
    const onDismiss = jest.fn();
    render(<Toast message="Saved" onDismiss={onDismiss} duration={duration} />);
    expect(jest.getTimerCount()).toBe(1);
    act(() => jest.advanceTimersByTime(hold - 1));
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(1));
    expect(onDismiss).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(1);
    act(() => jest.advanceTimersByTime(199));
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(1));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it.each([0, -50])("keeps zero and negative durations as immediate holds with a full 200ms tail", (duration) => {
    const onDismiss = jest.fn();
    render(<Toast message="Saved" onDismiss={onDismiss} duration={duration} />);
    act(() => jest.advanceTimersByTime(0));
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(199));
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(1));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it.each(["unknown", "reduced", "allowed"] as const)("handles initial %s motion preference", async (mode) => {
    const mounted =
      mode === "unknown"
        ? { view: render(<Toast message="Saved" onDismiss={jest.fn()} />), preference: null }
        : await renderWithInitialPreference(mode === "reduced");

    if (mode === "allowed") {
      expect(timings).toHaveLength(1);
      expect(timings[0].config).toEqual({ toValue: 1, duration: 200, useNativeDriver: true });
      expect(timings[0].animation.start).toHaveBeenCalledWith();
      expect(timings[0].animation.start.mock.calls[0]).toHaveLength(0);
    } else {
      expect(timings).toHaveLength(0);
      expect(setValue).toHaveBeenLastCalledWith(1);
    }
    mounted.view.unmount();
    mounted.preference?.unmount();
  });

  it("does not restart the lifetime when preference changes during entry, hold, or exit", async () => {
    const onDismiss = jest.fn();
    const preference = renderHook(useReducedMotionPreference);
    await harness.resolve(false);
    const view = render(<Toast message="Saved" onDismiss={onDismiss} duration={1000} />);

    act(() => harness.emit(true));
    expect(timings[0].animation.stop).toHaveBeenCalledTimes(1);
    expect(schedule.mock.calls.filter(([, d]) => d === 1000)).toHaveLength(1);
    act(() => jest.advanceTimersByTime(400));
    act(() => harness.emit(false));
    act(() => harness.emit(true));
    expect(timings).toHaveLength(1);
    expect(setValue).toHaveBeenLastCalledWith(1);
    expect(schedule.mock.calls.filter(([, d]) => d === 1000)).toHaveLength(1);
    act(() => jest.advanceTimersByTime(600));
    expect(timings).toHaveLength(1);
    expect(schedule.mock.calls.filter(([, d]) => d === 1000)).toHaveLength(1);
    act(() => harness.emit(false));
    expect(timings).toHaveLength(2);
    expect(timings[1].config).toEqual({ toValue: 0, duration: 200, useNativeDriver: true });
    act(() => jest.advanceTimersByTime(75));
    act(() => harness.emit(true));
    expect(timings[1].animation.stop).toHaveBeenCalledTimes(1);
    act(() => jest.advanceTimersByTime(124));
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(1));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    view.unmount();
    preference.unmount();
  });

  it.each([
    [75, 125],
    [200, null],
  ] as const)("live opt-in at %sms clamps remaining entry fade (%s)", async (elapsed, expectedDuration) => {
    const { preference, view } = await renderWithInitialPreference(true);
    act(() => jest.advanceTimersByTime(elapsed));
    act(() => harness.emit(false));
    if (expectedDuration === null) {
      expect(timings).toHaveLength(0);
      expect(setValue).toHaveBeenLastCalledWith(1);
    } else {
      expect(timings).toHaveLength(1);
      expect(timings[0].config).toEqual({ toValue: 1, duration: expectedDuration, useNativeDriver: true });
    }
    view.unmount();
    preference.unmount();
  });

  it("resets message, duration, and dismissal callback without flashing hidden", async () => {
    const oldDismiss = jest.fn();
    const newDismiss = jest.fn();
    const { preference, view } = await renderWithInitialPreference(false);
    view.rerender(<Toast message="First" onDismiss={oldDismiss} duration={1000} />);
    act(() => jest.advanceTimersByTime(400));
    view.rerender(<Toast message="Second" onDismiss={newDismiss} duration={500} />);
    expect(timings.at(-1)?.config).toEqual({ toValue: 1, duration: 200, useNativeDriver: true });
    expect(setValue).not.toHaveBeenCalledWith(0);
    act(() => jest.advanceTimersByTime(500));
    act(() => jest.advanceTimersByTime(200));
    expect(oldDismiss).not.toHaveBeenCalled();
    expect(newDismiss).toHaveBeenCalledTimes(1);
    view.unmount();
    preference.unmount();
  });

  it("keeps only the current session callback after old timers are invoked", () => {
    const oldDismiss = jest.fn();
    const newDismiss = jest.fn();
    const view = render(<Toast message="First" onDismiss={oldDismiss} duration={100} />);
    const oldHold = timerCallback(100);
    act(() => oldHold());
    const oldTail = timerCallback(200);
    view.rerender(<Toast message="Second" onDismiss={newDismiss} duration={100} />);
    act(() => {
      oldHold();
      oldTail();
    });
    expect(oldDismiss).not.toHaveBeenCalled();
    expect(newDismiss).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(100));
    act(() => jest.advanceTimersByTime(200));
    expect(oldDismiss).not.toHaveBeenCalled();
    expect(newDismiss).toHaveBeenCalledTimes(1);
  });

  it("does not dismiss on animation cancellation and stops the owned animation on cleanup", async () => {
    const onDismiss = jest.fn();
    const { preference, view } = await renderWithInitialPreference(false, onDismiss);
    act(() => harness.emit(true));
    expect(timings[0].animation.stop).toHaveBeenCalledTimes(1);
    expect(onDismiss).not.toHaveBeenCalled();
    view.unmount();
    preference.unmount();
    expect(harness.remove).toHaveBeenCalled();
  });

  it("guards captured hold and tail callbacks after unmount", () => {
    const onDismiss = jest.fn();
    const view = render(<Toast message="Saved" onDismiss={onDismiss} duration={100} />);
    const hold = timerCallback(100);
    act(() => hold());
    const tail = timerCallback(200);
    view.unmount();
    act(() => {
      hold();
      tail();
    });
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it.each([null, ""])("renders no node and resets opacity for falsy message %s", (message) => {
    const view = render(<Toast message={message} onDismiss={jest.fn()} />);
    expect(view.toJSON()).toBeNull();
    expect(view.queryByText("Saved")).toBeNull();
    expect(jest.getTimerCount()).toBe(0);
    expect(setValue).toHaveBeenLastCalledWith(0);
  });

  it.each(["message", "duration", "callback"] as const)("resets the session when only %s changes", (changedField) => {
    const oldDismiss = jest.fn();
    const newDismiss = jest.fn();
    const view = render(<Toast message="Saved" duration={1000} onDismiss={oldDismiss} />);
    act(() => jest.advanceTimersByTime(400));
    const nextMessage = changedField === "message" ? "Changed" : "Saved";
    const nextDuration = changedField === "duration" ? 500 : 1000;
    const nextDismiss = changedField === "callback" ? newDismiss : oldDismiss;
    view.rerender(<Toast message={nextMessage} duration={nextDuration} onDismiss={nextDismiss} />);
    act(() => jest.advanceTimersByTime(nextDuration + 199));
    expect(oldDismiss).not.toHaveBeenCalled();
    expect(newDismiss).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(1));
    expect(nextDismiss).toHaveBeenCalledTimes(1);
    if (changedField === "callback") expect(oldDismiss).not.toHaveBeenCalled();
    else expect(newDismiss).not.toHaveBeenCalled();
  });

  it("uses only the remaining exit time on a late opt-in and keeps the dismissal deadline", async () => {
    const preference = renderHook(useReducedMotionPreference);
    await harness.resolve(true);
    const onDismiss = jest.fn();
    const view = render(<Toast message="Saved" duration={1000} onDismiss={onDismiss} />);
    act(() => jest.advanceTimersByTime(1075));
    act(() => harness.emit(false));
    expect(timings).toHaveLength(1);
    expect(timings[0].config).toEqual({ toValue: 0, duration: 125, useNativeDriver: true });
    act(() => jest.advanceTimersByTime(124));
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(1));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    act(() => timerCallback(200)());
    expect(onDismiss).toHaveBeenCalledTimes(1);
    view.unmount();
    preference.unmount();
  });

  it.each([0, 1000])("stops an active animation on unmount at %sms without dismissing", async (elapsed) => {
    const preference = renderHook(useReducedMotionPreference);
    await harness.resolve(false);
    const onDismiss = jest.fn();
    const view = render(<Toast message="Saved" duration={1000} onDismiss={onDismiss} />);
    act(() => jest.advanceTimersByTime(elapsed));
    const owned = timings.at(-1);
    if (!owned) throw new Error("Missing current animation");
    expect(owned.animation.stop).not.toHaveBeenCalled();
    view.unmount();
    expect(owned.animation.stop).toHaveBeenCalledTimes(1);
    act(() => jest.advanceTimersByTime(5000));
    expect(onDismiss).not.toHaveBeenCalled();
    expect(harness.remove).not.toHaveBeenCalled();
    preference.unmount();
    expect(harness.remove).toHaveBeenCalledTimes(1);
  });
});


describe("OfflineBanner", () => {
  let timing: jest.SpyInstance;
  let setValue: jest.SpyInstance;

  beforeEach(() => {
    mockSettings = makeSettings({ effectiveTheme: "beige" });
    setValue = jest.spyOn(Animated.Value.prototype, "setValue");
    timing = jest.spyOn(Animated, "timing");
    mockAnimated(timing);
  });

  function renderBanner(net: NetSnapshot, uiLanguage: "en" | "ar" = "en") {
    mockNetInfo = net;
    return render(<OfflineBanner uiLanguage={uiLanguage} />);
  }

  function update(view: ReturnType<typeof render>, net: NetSnapshot) {
    mockNetInfo = net;
    view.rerender(<OfflineBanner uiLanguage="en" />);
  }

  it.each([
    { isConnected: null, isInternetReachable: null },
    { isConnected: true, isInternetReachable: null },
    { isConnected: true, isInternetReachable: undefined },
    { isConnected: true, isInternetReachable: true },
  ])("treats %o as not offline, even after waiting", (net) => {
    const view = renderBanner(net);
    act(() => jest.advanceTimersByTime(OFFLINE_UNREACHABLE_DELAY_MS * 2));
    expect(view.queryByText(strings.en.offlineBanner)).toBeNull();
  });

  it("shows at once when disconnected, waits 3s for captive portal, and restarts on reachability flap", () => {
    const disconnected = renderBanner({ isConnected: false, isInternetReachable: null });
    expect(disconnected.getByText(strings.en.offlineBanner)).toBeTruthy();
    disconnected.unmount();

    const captive = renderBanner({ isConnected: true, isInternetReachable: false });
    act(() => jest.advanceTimersByTime(OFFLINE_UNREACHABLE_DELAY_MS - 1));
    expect(captive.queryByText(strings.en.offlineBanner)).toBeNull();
    act(() => jest.advanceTimersByTime(1));
    expect(captive.getByText(strings.en.offlineBanner)).toBeTruthy();
    update(captive, { isConnected: true, isInternetReachable: true });
    expect(captive.queryByText(strings.en.offlineBanner)).toBeNull();

    update(captive, { isConnected: true, isInternetReachable: false });
    act(() => jest.advanceTimersByTime(2000));
    update(captive, { isConnected: true, isInternetReachable: null });
    update(captive, { isConnected: true, isInternetReachable: false });
    act(() => jest.advanceTimersByTime(2000));
    expect(captive.queryByText(strings.en.offlineBanner)).toBeNull();
    act(() => jest.advanceTimersByTime(1000));
    expect(captive.getByText(strings.en.offlineBanner)).toBeTruthy();
  });

  it("snaps visible while reduced motion is unknown or on, and fades over 200ms when allowed", async () => {
    const reduced = renderBanner({ isConnected: false });
    expect(timing).not.toHaveBeenCalled();
    expect(setValue).toHaveBeenLastCalledWith(1);
    reduced.unmount();

    const view = renderBanner({ isConnected: false });
    await harness.resolve(false);
    expect(timing).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ toValue: 1, duration: OFFLINE_FADE_MS, useNativeDriver: true }),
    );
    view.unmount();
  });

  it.each([
    ["en", "row", "ltr"],
    ["ar", "row-reverse", "rtl"],
  ] as const)(
    "%s banner takes layout space with warning tokens and direction",
    (uiLanguage, flexDirection, writingDirection) => {
      const view = renderBanner({ isConnected: false }, uiLanguage);
      const banner = view.UNSAFE_getByType(Animated.View);
      const style = StyleSheet.flatten(banner.props.style);
      expect(style.position).toBeUndefined();
      expect(banner.props.pointerEvents).toBe("none");
      const colors = warningColors("beige");
      const row = view
        .UNSAFE_getAllByType(View)
        .find((node) => node.props.className === "mx-4 mt-2 rounded-xl px-3 py-2.5");
      expect(row?.props.style).toEqual(expect.objectContaining({ backgroundColor: colors.surface, flexDirection }));
      expect(view.getByText(strings[uiLanguage].offlineBanner).props.style).toEqual(
        expect.objectContaining({ color: colors.text, writingDirection }),
      );
    },
  );
});
