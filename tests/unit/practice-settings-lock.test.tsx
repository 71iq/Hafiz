import React from "react";
import { AppState, Text, type AppStateStatus } from "react-native";
import { act, fireEvent, render } from "@testing-library/react-native";
import { PracticeSettingsGate } from "@/components/habit/PracticeSettingsGate";
import * as credential from "expo-local-authentication";
import { strings } from "@/lib/i18n/strings";
import { SETTINGS_GRANT_HANDOFF_MS, endSettingsGrant } from "@/lib/engagement/settings-lock";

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
const listeners = new Set<(state: AppStateStatus) => void>();
const changeState = (state: AppStateStatus) => {
  Object.defineProperty(AppState, "currentState", { configurable: true, writable: true, value: state });
  for (const listener of [...listeners]) listener(state);
};
const appState = Object.getOwnPropertyDescriptor(AppState, "currentState");
beforeEach(() => {
  jest.clearAllMocks();
  endSettingsGrant();
  listeners.clear();
  mockFocused = true;
  mockLocked = true;
  Object.defineProperty(AppState, "currentState", { configurable: true, writable: true, value: "active" });
  jest.spyOn(AppState, "addEventListener").mockImplementation((_, handler) => {
    const listener = handler as (state: AppStateStatus) => void;
    listeners.add(listener);
    return {
      remove() {
        listeners.delete(listener);
      },
    };
  });
  jest.mocked(credential.getEnrolledLevelAsync).mockResolvedValue(credential.SecurityLevel.SECRET);
});
afterEach(() => {
  jest.useRealTimers();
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
  act(() => changeState("background"));
  expect(view.queryByText(label)).toBeNull();
  act(() => changeState("active"));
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

it("applies a PIN confirmed in a separate activity once the app is active again", async () => {
  // Android 10 and older: the credential activity backgrounds Hafiz and the result arrives before resume.
  const view = render(panel());
  let answer!: (result: { success: true }) => void;
  jest.mocked(credential.authenticateAsync).mockReturnValueOnce(
    new Promise((r) => {
      answer = r;
    }),
  );
  const unlock = await view.findByText(s["set.lock.unlock"]);
  await act(async () => fireEvent.press(unlock));
  act(() => changeState("background"));
  await act(async () => answer({ success: true }));
  expect(view.queryByText(label)).toBeNull();
  await act(async () => changeState("active"));
  expect(view.getByText(label)).toBeTruthy();
});

it("keeps an unlock across the hop to plan setup and back, and ends it after leaving", async () => {
  jest.mocked(credential.authenticateAsync).mockResolvedValue({ success: true });
  const settings = render(panel());
  const unlock = await settings.findByText(s["set.lock.unlock"]);
  await act(async () => fireEvent.press(unlock));
  expect(settings.getByText(label)).toBeTruthy();
  mockFocused = false;
  settings.rerender(panel());
  mockFocused = true;
  const setup = render(
    <PracticeSettingsGate>
      <Text>Synthetic plan editor</Text>
    </PracticeSettingsGate>,
  );
  expect(await setup.findByText("Synthetic plan editor")).toBeTruthy();
  setup.unmount();
  settings.rerender(panel());
  expect(await settings.findByText(label)).toBeTruthy();
  expect(credential.authenticateAsync).toHaveBeenCalledTimes(1);

  jest.useFakeTimers();
  mockFocused = false;
  settings.rerender(panel());
  act(() => jest.advanceTimersByTime(SETTINGS_GRANT_HANDOFF_MS + 1));
  jest.useRealTimers();
  mockFocused = true;
  settings.rerender(panel());
  expect(await settings.findByText(s["set.lock.unlock"])).toBeTruthy();
  expect(settings.queryByText(label)).toBeNull();
});

it("keeps an unlocked block mounted while the screen is away", async () => {
  mockLocked = false;
  const view = render(panel());
  expect(await view.findByText(label)).toBeTruthy();
  mockFocused = false;
  view.rerender(panel());
  expect(view.getByText(label)).toBeTruthy();
});

it("turns the lock off only after a successful device challenge", async () => {
  const view = render(panel());
  jest.mocked(credential.authenticateAsync).mockResolvedValue({ success: true });
  const unlock = await view.findByText(s["set.lock.unlock"]);
  await act(async () => fireEvent.press(unlock));
  const disable = view.getByText(s["set.lock.disable"]);
  jest.mocked(credential.authenticateAsync).mockResolvedValueOnce({ success: false, error: "user_cancel" });
  await act(async () => fireEvent.press(disable));
  expect(mockLocked).toBe(true);
  await act(async () => fireEvent.press(view.getByText(s["set.lock.disable"])));
  expect(mockLocked).toBe(false);
  expect(view.getByText(s["set.lock"])).toBeTruthy();
  expect(view.getByText(label)).toBeTruthy();
});
