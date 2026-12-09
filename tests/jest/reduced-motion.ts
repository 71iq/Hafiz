import { AccessibilityInfo, Animated } from "react-native";
import { act } from "@testing-library/react-native";
import { deferred, type Deferred } from "./async";

export type MockCompositeAnimation = Animated.CompositeAnimation & {
  start: jest.Mock;
  stop: jest.Mock;
  reset: jest.Mock;
};

export type ReducedMotionHarness = {
  query: Deferred<boolean>;
  listen: jest.Mock;
  remove: jest.Mock;
  emit: (value: boolean) => void;
  resolve: (value: boolean) => Promise<void>;
  reject: (reason: Error) => Promise<void>;
  restore: () => void;
};

export function createReducedMotionHarness(): ReducedMotionHarness {
  const originalListener = Object.getOwnPropertyDescriptor(AccessibilityInfo, "addEventListener");
  const query = deferred<boolean>();
  const remove = jest.fn();
  let changed: (value: boolean) => void = () => {
    throw new Error("Missing live reduced-motion observer");
  };
  const listen = jest.fn((event: string, handler: (value: boolean) => void) => {
    expect(event).toBe("reduceMotionChanged");
    changed = handler;
    return { remove };
  });
  Object.defineProperty(AccessibilityInfo, "addEventListener", { configurable: true, writable: true, value: listen });
  jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockReturnValue(query.promise);

  return {
    query,
    listen,
    remove,
    emit: (value: boolean) => changed(value),
    resolve: async (value: boolean) => {
      await act(async () => {
        query.resolve(value);
      });
    },
    reject: async (reason: Error) => {
      await act(async () => {
        query.reject(reason);
      });
    },
    restore: () => {
      if (!originalListener) throw new Error("Missing original AccessibilityInfo listener descriptor");
      Object.defineProperty(AccessibilityInfo, "addEventListener", originalListener);
    },
  };
}

export function mockCompositeAnimation(): MockCompositeAnimation {
  return { start: jest.fn(), stop: jest.fn(), reset: jest.fn() };
}
