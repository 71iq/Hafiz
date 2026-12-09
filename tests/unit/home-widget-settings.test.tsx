import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { DefaultDeckProgressChart } from "@/components/progress/DefaultDeckProgressChart";
import { HomeWidgetSettings } from "@/components/settings/HomeWidgetSettings";
import { SMART_DECK_IDS } from "@/lib/fsrs/smart-decks";
import { strings } from "@/lib/i18n/strings";
import type { DefaultDeckProgressItem } from "@/lib/profile/progress";
import { requestWidgetRefresh } from "@/lib/widget/publish";
import {
  readWidgetShowDeadline,
  readWidgetShowNumbers,
  writeWidgetShowDeadline,
  writeWidgetShowNumbers,
} from "@/lib/widget/settings";
import { makeSettings } from "@/tests/jest/settings";

const mockDb = { name: "synthetic" };
let mockCanPin: Promise<boolean> = Promise.resolve(true);
let mockPlacement: Promise<{ small: number; medium: number }> = Promise.resolve({ small: 0, medium: 0 });
let mockPinAccepted = true;
const mockRequestPin = jest.fn(async (_kind: string) => mockPinAccepted);

const mockSettings = makeSettings({
  effectiveTheme: "white",
  themeColors: { surface: "#FFFFFF", surfaceLow: "#eee", surfaceMid: "#F4F4F5", surfaceHigh: "#ddd", surfaceDim: "#D1D5DB", surfaceBright: "#FFFFFF" },
});
jest.mock("@/lib/settings/context", () => ({ useSettings: () => mockSettings }));
jest.mock("@/lib/ui/reduced-motion", () => ({ useReducedMotionPreference: () => true }));
jest.mock("@/lib/database/provider", () => ({ useDatabase: () => mockDb }));
jest.mock("@/lib/widget/platform", () => ({
  widgetPlatform: {
    supported: true,
    canRequestPin: () => mockCanPin,
    getPlacement: () => mockPlacement,
    requestPin: (kind: string) => mockRequestPin(kind),
    subscribePlacement: () => () => {},
  },
}));
jest.mock("@/lib/widget/settings", () => ({
  readWidgetShowNumbers: jest.fn(async () => true),
  writeWidgetShowNumbers: jest.fn(async () => undefined),
  readWidgetShowDeadline: jest.fn(async () => true),
  writeWidgetShowDeadline: jest.fn(async () => undefined),
}));
jest.mock("@/lib/widget/publish", () => ({ requestWidgetRefresh: jest.fn() }));

const s = strings.en;

beforeEach(() => {
  mockCanPin = Promise.resolve(true);
  mockPlacement = Promise.resolve({ small: 0, medium: 0 });
  mockPinAccepted = true;
  mockRequestPin.mockClear();
  jest.mocked(readWidgetShowNumbers).mockReset().mockResolvedValue(true);
  jest.mocked(writeWidgetShowNumbers).mockClear();
  jest.mocked(readWidgetShowDeadline).mockReset().mockResolvedValue(true);
  jest.mocked(writeWidgetShowDeadline).mockClear();
  jest.mocked(requestWidgetRefresh).mockClear();
});

describe("Settings > Home screen widget (spec 8.1) and default deck progress chart", () => {
  it("renders nothing while loading, and falls back to manual instructions when pinning is unavailable or refused", async () => {
    mockCanPin = new Promise(() => {});
    mockPlacement = new Promise(() => {});
    jest.mocked(readWidgetShowNumbers).mockReturnValue(new Promise(() => {}));
    jest.mocked(readWidgetShowDeadline).mockReturnValue(new Promise(() => {}));
    const vLoad = render(<HomeWidgetSettings />);
    expect(screen.queryByText(s.widgetAddTitle)).toBeNull();
    expect(screen.queryByText(s.widgetManualTitle)).toBeNull();
    expect(screen.queryByText(s.widgetShowNumbers)).toBeNull();
    vLoad.unmount();

    jest.mocked(readWidgetShowNumbers).mockResolvedValue(true);
    jest.mocked(readWidgetShowDeadline).mockResolvedValue(true);
    mockPlacement = Promise.resolve({ small: 0, medium: 0 });
    mockCanPin = Promise.resolve(false);
    const vMan = render(<HomeWidgetSettings />);
    fireEvent.press(await screen.findByText(s.widgetManualTitle));
    expect(screen.getByText(s.widgetManualDesc)).toBeTruthy();
    expect(mockRequestPin).not.toHaveBeenCalled();
    vMan.unmount();

    mockCanPin = Promise.resolve(true);
    mockPinAccepted = false;
    render(<HomeWidgetSettings />);
    fireEvent.press(await screen.findByText(s.widgetAddTitle));
    expect(await screen.findByText(s.widgetManualTitle)).toBeTruthy();
  });

  it.each([
    [{ small: 0, medium: 0 }, s.widgetAddTitle, s.widgetAddDesc, "small"],
    [{ small: 1, medium: 0 }, s.widgetAddLargerDesc, s.widgetPlacedTitle, "medium"],
    [{ small: 0, medium: 2 }, s.widgetAddSmallerDesc, null, "small"],
    [{ small: 1, medium: 1 }, s.widgetPlacedBothDesc, null, null],
  ] as const)("offers the right pin action for placement %j", async (placement, tapText, extraText, expectedPin) => {
    mockPlacement = Promise.resolve(placement);
    render(<HomeWidgetSettings />);
    if (extraText) expect(await screen.findByText(extraText)).toBeTruthy();
    fireEvent.press(await screen.findByText(tapText));
    if (expectedPin) expect(mockRequestPin).toHaveBeenCalledWith(expectedPin);
    else expect(mockRequestPin).not.toHaveBeenCalled();
  });

  it("toggles Show numbers and Show today's deadline independently and refreshes the widget (engagement 4.8)", async () => {
    render(<HomeWidgetSettings />);
    expect(await screen.findByText(s["w.set.timeLeft"])).toBeTruthy();
    expect(screen.getByText(s["w.set.timeLeftHint"])).toBeTruthy();

    const switches = screen.getAllByRole("switch");
    expect(switches[0].props.accessibilityState).toMatchObject({ checked: true });
    expect(switches[1].props.accessibilityState).toMatchObject({ checked: true });

    fireEvent.press(switches[0]);
    await waitFor(() => expect(requestWidgetRefresh).toHaveBeenCalledTimes(1));
    expect(writeWidgetShowNumbers).toHaveBeenCalledWith(mockDb, false);
    expect(writeWidgetShowDeadline).not.toHaveBeenCalled();
    expect(screen.getAllByRole("switch")[0].props.accessibilityState).toMatchObject({ checked: false });

    fireEvent.press(screen.getAllByRole("switch")[1]);
    await waitFor(() => expect(requestWidgetRefresh).toHaveBeenCalledTimes(2));
    expect(writeWidgetShowDeadline).toHaveBeenCalledWith(mockDb, false);
    expect(screen.getAllByRole("switch")[1].props.accessibilityState).toMatchObject({ checked: false });
  });

  it("DefaultDeckProgressChart omits due count for a deck outside daily study (SPEC 3.3)", () => {
    const item = (key: DefaultDeckProgressItem["key"], daily: boolean): DefaultDeckProgressItem => ({
      key, deckId: key === "qiraat" ? SMART_DECK_IDS.qiraat : SMART_DECK_IDS.mutashabihat,
      isSmartDeck: true, color: "#0d9488", total: 10, startedCount: 4, newCount: 6, dueCount: 3, daily,
    });
    const view = render(<DefaultDeckProgressChart items={[item("mutashabihat", true), item("qiraat", false)]} isDark={false} isRTL={false} s={s} />);
    expect(view.getAllByText(s.deckCardsFilterDue)).toHaveLength(1);
    expect(view.getByText(s.progressDeckNotDaily)).toBeTruthy();
  });
});
