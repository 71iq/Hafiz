import React from "react";
import { AppState, Text, type AppStateStatus } from "react-native";
import { act, fireEvent, render } from "@testing-library/react-native";
import * as credential from "expo-local-authentication";
import { PracticeSettingsGate } from "@/components/habit/PracticeSettingsGate";
import { endSettingsGrant, SETTINGS_GRANT_HANDOFF_MS } from "@/lib/engagement/settings-lock";
import { strings } from "@/lib/i18n/strings";
import { deferred } from "@/tests/jest/async";

const s = strings.en;
let mockFocused = true;
let mockLocked = true;
const mockDb = {
  getFirstAsync: jest.fn(async () => ({ value: mockLocked ? "true" : "false" })),
  runAsync: jest.fn(async (_sql: string, args: string[]) => { mockLocked = args[1] === "true"; }),
};
jest.mock("@/lib/database/provider", () => ({ useDatabase: () => mockDb }));
jest.mock("@/lib/habit/settings", () => ({ readHabitSettings: async () => ({ profile: "child" }) }));
jest.mock("@/lib/settings/context", () => ({ useSettings: () => ({ isRTL: false }) }));
jest.mock("@/lib/i18n/useStrings", () => ({ useStrings: () => jest.requireActual("@/lib/i18n/strings").strings.en }));
jest.mock("@/lib/habit/use-habit-overview", () => ({ emitHabitChanged: jest.fn(), subscribeHabitChanged: () => () => {} }));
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
const panel = () => <PracticeSettingsGate configure><Text>{label}</Text></PracticeSettingsGate>;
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
    return { remove: () => { listeners.delete(listener); } };
  });
  jest.mocked(credential.getEnrolledLevelAsync).mockResolvedValue(credential.SecurityLevel.SECRET);
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  if (appState) Object.defineProperty(AppState, "currentState", appState);
});

it("keeps controls locked on cancel, relocks on background, and toggles lock on/off only after auth", async () => {
  const v1 = render(panel());
  const unlock = await v1.findByText(s["set.lock.unlock"]);
  expect(v1.queryByText(label)).toBeNull();
  jest.mocked(credential.authenticateAsync).mockResolvedValueOnce({ success: false, error: "user_cancel" }).mockResolvedValueOnce({ success: true });
  await act(async () => fireEvent.press(unlock));
  expect(v1.queryByText(label)).toBeNull();
  await act(async () => fireEvent.press(unlock));
  expect(v1.getByText(label)).toBeTruthy();

  // Disable requires auth
  jest.mocked(credential.authenticateAsync).mockResolvedValueOnce({ success: false, error: "user_cancel" }).mockResolvedValueOnce({ success: true });
  await act(async () => fireEvent.press(v1.getByText(s["set.lock.disable"])));
  expect(mockLocked).toBe(true);
  // Background relocks
  act(() => changeState("background"));
  expect(v1.queryByText(label)).toBeNull();
  act(() => changeState("active"));
  await v1.findByText(s["set.lock.unlock"]);
  expect(mockLocked).toBe(true);
  // Unlock again and disable
  jest.mocked(credential.authenticateAsync).mockResolvedValue({ success: true });
  await act(async () => fireEvent.press(v1.getByText(s["set.lock.unlock"])));
  await act(async () => fireEvent.press(v1.getByText(s["set.lock.disable"])));
  expect(mockLocked).toBe(false);
  expect(v1.getByText(s["set.lock"])).toBeTruthy();
  expect(v1.getByText(label)).toBeTruthy();

  // Enable requires auth; unlocked block stays mounted while unfocused
  mockFocused = false;
  v1.rerender(panel());
  expect(v1.getByText(label)).toBeTruthy();
  mockFocused = true;
  v1.rerender(panel());
  jest.mocked(credential.authenticateAsync).mockResolvedValueOnce({ success: false, error: "user_cancel" }).mockResolvedValueOnce({ success: true });
  await act(async () => { fireEvent.press(v1.getByText(s["set.lock"])); });
  expect(mockLocked).toBe(false);
  await act(async () => { fireEvent.press(v1.getByText(s["set.lock"])); });
  expect(mockLocked).toBe(true);
  expect(v1.getByText(s["set.lock.disable"])).toBeTruthy();
});

it("discards stale prompt from earlier visit, handles unavailable credentials, and applies background PIN on resume", async () => {
  const v1 = render(panel());
  const d1 = deferred<{ success: true }>();
  jest.mocked(credential.authenticateAsync).mockReturnValueOnce(d1.promise);
  const u1 = await v1.findByText(s["set.lock.unlock"]);
  await act(async () => { fireEvent.press(u1); });
  mockFocused = false;
  v1.rerender(panel());
  mockFocused = true;
  v1.rerender(panel());
  await act(async () => { d1.resolve({ success: true }); });
  expect(v1.queryByText(label)).toBeNull();

  jest.mocked(credential.getEnrolledLevelAsync).mockResolvedValue(credential.SecurityLevel.NONE);
  const u1b = await v1.findByText(s["set.lock.unlock"]);
  await act(async () => { fireEvent.press(u1b); });
  expect(v1.getByText(s["set.lock.unavailable"])).toBeTruthy();
  expect(v1.queryByText(label)).toBeNull();
  v1.unmount();

  jest.mocked(credential.getEnrolledLevelAsync).mockResolvedValue(credential.SecurityLevel.SECRET);
  const v2 = render(panel());
  const d2 = deferred<{ success: true }>();
  jest.mocked(credential.authenticateAsync).mockReturnValueOnce(d2.promise);
  const u2 = await v2.findByText(s["set.lock.unlock"]);
  await act(async () => { fireEvent.press(u2); });
  act(() => changeState("background"));
  await act(async () => { d2.resolve({ success: true }); });
  expect(v2.queryByText(label)).toBeNull();
  await act(async () => changeState("active"));
  expect(v2.getByText(label)).toBeTruthy();
});

it("keeps an unlock across the hop to plan setup and back, and ends it after leaving", async () => {
  jest.mocked(credential.authenticateAsync).mockResolvedValue({ success: true });
  const settings = render(panel());
  const u3 = await settings.findByText(s["set.lock.unlock"]);
  await act(async () => { fireEvent.press(u3); });
  expect(settings.getByText(label)).toBeTruthy();
  mockFocused = false;
  settings.rerender(panel());
  mockFocused = true;
  const setup = render(<PracticeSettingsGate><Text>Synthetic plan editor</Text></PracticeSettingsGate>);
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
