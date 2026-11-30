import React from "react";
import { AppState, Text, type AppStateStatus } from "react-native";
import { act, fireEvent, render } from "@testing-library/react-native";
import { PracticeSettingsGate } from "@/components/habit/PracticeSettingsGate";
import * as credential from "expo-local-authentication";
import { strings } from "@/lib/i18n/strings";

const s = strings.en;
let mockFocused = true;
let mockLocked = true;
const mockDb = {
  getFirstAsync: jest.fn(async () => ({ value: mockLocked ? "true" : "false" })),
  runAsync: jest.fn(async (_sql: string, args: string[]) => {
    mockLocked = args[1] === "true";
  }),
};
jest.mock("@/lib/database/provider", () => ({ useDatabase: () => mockDb }));
jest.mock("@/lib/habit/settings", () => ({ readHabitSettings: async () => ({ profile: "child" }) }));
jest.mock("@/lib/settings/context", () => ({ useSettings: () => ({ isRTL: false }) }));
jest.mock("@/lib/i18n/useStrings", () => ({ useStrings: () => jest.requireActual("@/lib/i18n/strings").strings.en }));
jest.mock("@/lib/habit/use-habit-overview", () => ({
  emitHabitChanged: jest.fn(),
  subscribeHabitChanged: () => () => {},
}));
jest.mock("@/lib/sync/events", () => ({ subscribeSyncCompleted: () => () => {} }));
jest.mock("@react-navigation/native", () => ({
  useFocusEffect: (fn: () => () => void) => {
    const { useEffect } = jest.requireActual<typeof React>("react");
    const focused = mockFocused;
    useEffect(() => (focused ? fn() : undefined), [fn, focused]);
  },
}));
jest.mock("expo-local-authentication", () => ({
  SecurityLevel: { NONE: 0, SECRET: 1 },
  getEnrolledLevelAsync: jest.fn(),
  authenticateAsync: jest.fn(),
}));
const label = "Synthetic practice settings";
const panel = () => (
  <PracticeSettingsGate configure>
    <Text>{label}</Text>
  </PracticeSettingsGate>
);
let changeState: ((state: AppStateStatus) => void) | null = null;
const appState = Object.getOwnPropertyDescriptor(AppState, "currentState");
beforeEach(() => {
  jest.clearAllMocks();
  mockFocused = true;
  mockLocked = true;
  Object.defineProperty(AppState, "currentState", { configurable: true, writable: true, value: "active" });
  jest.spyOn(AppState, "addEventListener").mockImplementation((_, handler) => {
    changeState = handler as (state: AppStateStatus) => void;
    return {
      remove() {
        changeState = null;
      },
    };
  });
  jest.mocked(credential.getEnrolledLevelAsync).mockResolvedValue(credential.SecurityLevel.SECRET);
});
afterEach(() => {
  jest.restoreAllMocks();
  if (appState) Object.defineProperty(AppState, "currentState", appState);
});

it("keeps controls locked on cancellation and locks them again when the visit ends", async () => {
  const view = render(panel());
  const unlock = await view.findByText(s["set.lock.unlock"]);
  expect(view.queryByText(label)).toBeNull();
  jest
    .mocked(credential.authenticateAsync)
    .mockResolvedValueOnce({ success: false, error: "user_cancel" })
    .mockResolvedValueOnce({ success: true });
  await act(async () => fireEvent.press(unlock));
  expect(view.queryByText(label)).toBeNull();
  await act(async () => fireEvent.press(unlock));
  expect(view.getByText(label)).toBeTruthy();
  act(() => changeState?.("background"));
  expect(view.queryByText(label)).toBeNull();
  act(() => changeState?.("active"));
  await view.findByText(s["set.lock.unlock"]);
  expect(mockLocked).toBe(true);
});

it("discards a successful prompt from an earlier screen visit and offers recovery without credentials", async () => {
  const view = render(panel());
  let answer!: (result: { success: true }) => void;
  jest.mocked(credential.authenticateAsync).mockReturnValueOnce(
    new Promise((r) => {
      answer = r;
    }),
  );
  await view.findByText(s["set.lock.unlock"]);
  await act(async () => fireEvent.press(view.getByText(s["set.lock.unlock"])));
  mockFocused = false;
  view.rerender(panel());
  mockFocused = true;
  view.rerender(panel());
  await act(async () => answer({ success: true }));
  expect(view.queryByText(label)).toBeNull();
  jest.mocked(credential.getEnrolledLevelAsync).mockResolvedValue(credential.SecurityLevel.NONE);
  await view.findByText(s["set.lock.unlock"]);
  await act(async () => fireEvent.press(view.getByText(s["set.lock.unlock"])));
  expect(view.getByText(s["set.lock.unavailable"])).toBeTruthy();
  expect(view.queryByText(label)).toBeNull();
});

it("enables the local lock only after a successful device challenge", async () => {
  mockLocked = false;
  const view = render(panel());
  const enable = await view.findByText(s["set.lock"]);
  jest
    .mocked(credential.authenticateAsync)
    .mockResolvedValueOnce({ success: false, error: "user_cancel" })
    .mockResolvedValueOnce({ success: true });
  await act(async () => fireEvent.press(enable));
  expect(mockLocked).toBe(false);
  await act(async () => fireEvent.press(enable));
  expect(mockLocked).toBe(true);
  expect(view.getByText(s["set.lock.disable"])).toBeTruthy();
});
