/**
 * @jest-environment jsdom
 */
import fs from "node:fs";
import path from "node:path";
import React, { act, type ReactNode } from "react";

// Renders through React Native Web into a DOM, as the web export does: focus, Escape, menu keys,
// and switch aria-checked / single tab-stop behavior are browser DOM behavior.
jest.mock("react-native", () => jest.requireActual("react-native-web"));
jest.mock("lucide-react-native", () => new Proxy({}, { get: () => () => null }));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
const mockReduceMotion = jest.fn(() => true);
jest.mock("@/lib/ui/reduced-motion", () => ({ useReducedMotionPreference: () => mockReduceMotion() }));
jest.mock("@/components/ui/ErrorBoundary", () => ({
  ErrorBoundary: ({ children }: { children: ReactNode }) => children,
}));
jest.mock("@/lib/auth/store", () => ({ useAuthStore: (select: (state: { user: null }) => unknown) => select({ user: null }) }));
jest.mock("@/lib/notifications/web-push-load", () => ({
  webPushAvailable: () => false,
  readWebPushState: async () => null,
  enableWebPush: jest.fn(),
  disableWebPush: jest.fn(),
  subscribeWebPushChanged: () => () => {},
}));

const mockSettings = {
  uiLanguage: "en" as const,
  isRTL: false,
  isDark: false,
  effectiveTheme: "white",
  theme: "white",
  systemTheme: "white",
  themeSurface: "#fff",
  themeColors: { surface: "#fff", surfaceLow: "#eee", surfaceHigh: "#ddd" },
  fontSizeIndex: 2,
  quranFontStyle: "v4",
  quranRenderFontStyle: "v4",
  quranMarkerStyle: "auto",
  tafseerSource: "muyassar",
  markSimilarVerses: true,
  setTheme: jest.fn(),
  setFontSizeIndex: jest.fn(),
  setQuranFontStyle: jest.fn(),
  setQuranMarkerStyle: jest.fn(),
  setMarkSimilarVerses: jest.fn(),
  setTafseerSource: jest.fn(),
};
jest.mock("@/lib/settings/context", () => ({
  FONT_SIZE_STEPS: [14, 16, 18, 20, 22],
  useSettings: () => mockSettings,
}));
const mockDb = {};
jest.mock("@/lib/database/provider", () => ({ useDatabase: () => mockDb }));
jest.mock("@/lib/notifications/settings", () => ({
  readLocalSetting: jest.fn(async () => null),
  readReminderPrefs: jest.fn(async () => jest.requireActual("@/lib/notifications/types").DEFAULT_REMINDER_PREFS),
  writeReminderPref: jest.fn(async () => {}),
}));
jest.mock("@/lib/notifications/permission", () => ({
  getNotificationPermission: jest.fn(async () => ({ status: "granted", canAskAgain: true })),
  requestNotificationPermission: jest.fn(),
  openNotificationSystemSettings: jest.fn(),
}));
jest.mock("@/lib/notifications/schedule", () => ({
  previewReminders: jest.fn(async () => ({ next: null })),
  rescheduleReminders: jest.fn(async () => {}),
}));
jest.mock("@/lib/notifications/calendar", () => ({ exportWirdCalendar: jest.fn() }));
jest.mock("@/lib/engagement/timing-load", () => ({
  readTimingState: jest.fn(async () => ({ exact: false, moved: null, fade: null, night: null })),
  setExactReminderTime: jest.fn(async () => {}),
  turnFadeOff: jest.fn(async () => {}),
  writeSleepTime: jest.fn(async () => {}),
}));
jest.mock("@/lib/habit/settings", () => {
  const actual = jest.requireActual("@/lib/habit/settings");
  return { ...actual, readHabitSettings: jest.fn(async () => actual.parseHabitSettings(new Map([["habit_client_min", "1.0.22"]]))) };
});
jest.mock("@/lib/prayer/settings", () => ({ readPrayerLocation: jest.fn(async () => null) }));
jest.mock("@/components/notifications/PrayerTimesSetup", () => ({
  PrayerTimesSetup: () => null,
  CALCULATION_METHOD_LABEL_KEYS: {},
}));
let mockUseStubOverlays = false;
jest.mock("@/components/ui/ResponsiveOverlay", () => {
  const actual = jest.requireActual<typeof import("@/components/ui/ResponsiveOverlay")>("@/components/ui/ResponsiveOverlay");
  const ReactMod = jest.requireActual<typeof import("react")>("react");
  return {
    ...actual,
    ResponsiveOverlay: (props: Record<string, unknown>) =>
      mockUseStubOverlays ? (props.open ? props.children : null) : ReactMod.createElement(actual.ResponsiveOverlay as React.ComponentType<Record<string, unknown>>, props),
    ResponsiveSheet: (props: Record<string, unknown>) =>
      mockUseStubOverlays ? null : ReactMod.createElement(actual.ResponsiveSheet as React.ComponentType<Record<string, unknown>>, props),
    OverlayHeader: (props: Record<string, unknown>) =>
      mockUseStubOverlays ? null : ReactMod.createElement(actual.OverlayHeader as React.ComponentType<Record<string, unknown>>, props),
    OverlayBody: (props: Record<string, unknown>) =>
      mockUseStubOverlays ? props.children : ReactMod.createElement(actual.OverlayBody as React.ComponentType<Record<string, unknown>>, props),
  };
});
jest.mock("@/components/ui/OperationNoticeProvider", () => ({
  useOperationNotice: () => jest.fn(),
  OperationNoticeOverlay: () => null,
}));
jest.mock("@/components/settings/TafsirSourcePicker", () => ({ TafsirSourcePicker: () => null }));
jest.mock("@/components/ui/ThemeColorSwatch", () => ({ ThemeColorSwatch: () => null }));
jest.mock("@/lib/settings/use-tafsir-source-selection", () => ({
  useTafsirSourceSelection: () => ({ importingSource: null, selectSource: jest.fn() }),
}));

type Root = { render: (node: ReactNode) => void; unmount: () => void };
const { createRoot } = jest.requireActual<{ createRoot: (container: Element) => Root }>("react-dom/client");
const { Text } = jest.requireActual<typeof import("react-native")>("react-native-web");
const { OverlayBody, OverlayHeader, ResponsiveSheet, hasOpenOverlay } =
  require("@/components/ui/ResponsiveOverlay") as typeof import("@/components/ui/ResponsiveOverlay");
const { DropdownMenu } = require("@/components/ui/DropdownMenu") as typeof import("@/components/ui/DropdownMenu");
const { Switch } = require("@/components/ui/Switch") as typeof import("@/components/ui/Switch");
const { ReminderSettingsSection } =
  require("@/components/notifications/ReminderSettingsSection") as typeof import("@/components/notifications/ReminderSettingsSection");
const { SocialToggleRow } =
  require("@/components/social/SocialControls") as typeof import("@/components/social/SocialControls");
const { ReadingSettingsSheet } =
  require("@/components/mushaf/ReadingSettingsSheet") as typeof import("@/components/mushaf/ReadingSettingsSheet");
const { DEFAULT_REMINDER_PREFS, TOGGLEABLE_NOTIFICATION_TYPES } =
  jest.requireActual<typeof import("@/lib/notifications/types")>("@/lib/notifications/types");
const { writeReminderPref, readReminderPrefs } = jest.requireMock<{ writeReminderPref: jest.Mock; readReminderPrefs: jest.Mock }>(
  "@/lib/notifications/settings",
);
const { previewReminders, rescheduleReminders } = jest.requireMock<{ previewReminders: jest.Mock; rescheduleReminders: jest.Mock }>(
  "@/lib/notifications/schedule",
);
const timing = jest.requireMock<{
  readTimingState: jest.Mock;
  setExactReminderTime: jest.Mock;
  turnFadeOff: jest.Mock;
  writeSleepTime: jest.Mock;
}>("@/lib/engagement/timing-load");
const { strings } = jest.requireActual<typeof import("@/lib/i18n/strings")>("@/lib/i18n/strings");
const en = strings.en;
const { interpolate } = jest.requireActual<typeof import("@/lib/i18n/useStrings")>("@/lib/i18n/useStrings");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  jest.restoreAllMocks();
});

describe("RF-199 web style callbacks with className", () => {
  type Interop = { render: (props: Record<string, unknown>, ref: unknown) => unknown };
  const { cssInterop } = require("react-native-css-interop/dist/runtime/web/api") as {
    cssInterop: (component: React.ComponentType<any>, mapping: Record<string, unknown>) => Interop;
  };
  const received: { style?: unknown }[] = [];
  function Probe(props: { style?: unknown }) {
    received.push(props);
    return null;
  }
  const WebPressableLike = cssInterop(Probe, { className: "style" });
  const renderWith = (props: Record<string, unknown>) => {
    received.length = 0;
    WebPressableLike.render(props, null);
    return received[0];
  };

  it("merges style callbacks and objects with className and leaves callbacks without className untouched", () => {
    const callback = ({ pressed }: { pressed: boolean }) => ({ direction: "ltr", backgroundColor: pressed ? "red" : "blue" });
    const { style } = renderWith({ className: "w-full flex-row-reverse", style: callback });
    expect(typeof style).toBe("function");
    expect((style as (state: { pressed: boolean }) => unknown)({ pressed: true })).toEqual([
      { direction: "ltr", backgroundColor: "red" },
      { $$css: true, "w-full flex-row-reverse": "w-full flex-row-reverse" },
    ]);

    expect(renderWith({ className: "p-2", style: { opacity: 0.5 } }).style).toEqual([
      { opacity: 0.5 },
      { $$css: true, "p-2": "p-2" },
    ]);

    const plain = () => ({ opacity: 1 });
    expect(renderWith({ style: plain }).style).toBe(plain);
  });
});

describe("overlay web keyboard, focus, and scroll lock", () => {
  let frames: FrameRequestCallback[];
  let deliverLayout: (target: Element) => void;
  const originalResizeObserver = window.ResizeObserver;

  beforeAll(() => {
    window.ResizeObserver = class implements ResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        deliverLayout = (target) => callback([{ target } as ResizeObserverEntry], this);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  });
  afterAll(() => {
    window.ResizeObserver = originalResizeObserver;
  });
  beforeEach(() => {
    mockUseStubOverlays = false;
    mockReduceMotion.mockReturnValue(true);
    frames = [];
    jest.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    jest.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  });

  function flushFrames() {
    for (let round = 0; round < 3 && frames.length > 0; round += 1) {
      act(() => frames.splice(0).forEach((frame) => frame(0)));
    }
  }
  function show(node: ReactNode) {
    act(() => root.render(node));
    flushFrames();
  }
  function key(name: string, type = "keydown") {
    const target = document.activeElement ?? document.body;
    const event = new KeyboardEvent(type, { key: name, bubbles: true, cancelable: true });
    act(() => { target.dispatchEvent(event); });
    flushFrames();
    return event;
  }
  function sheet(
    title: string,
    onClose: () => void,
    extra: Partial<React.ComponentProps<typeof ResponsiveSheet>> = {},
    body?: ReactNode,
  ) {
    return (
      <ResponsiveSheet open onClose={onClose} {...extra}>
        <OverlayHeader title={title} onClose={onClose} />
        <OverlayBody>{body ?? <Text>{`${title} body`}</Text>}</OverlayBody>
      </ResponsiveSheet>
    );
  }
  async function openMenu(trigger: HTMLElement) {
    act(() => {
      trigger.focus();
      trigger.click();
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    const menu = document.querySelector('[role="menu"]')!;
    await act(async () => {
      deliverLayout(menu);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    flushFrames();
  }

  it("moves focus to title on open, restores opener on close, and handles nested initial/restore focus", () => {
    const opener = document.createElement("button");
    document.body.appendChild(opener);
    opener.focus();
    show(sheet("Private note", jest.fn()));
    expect(document.activeElement?.textContent).toBe("Private note");
    show(<ResponsiveSheet open={false} onClose={jest.fn()}><Text>closed</Text></ResponsiveSheet>);
    expect(document.activeElement).toBe(opener);
    opener.remove();

    const inputRef = React.createRef<HTMLInputElement>();
    const triggerRef = React.createRef<HTMLButtonElement>();
    const tree = (open: boolean, confirmDelete = false) =>
      sheet("Profile", jest.fn(), {}, (
        <>
          <button ref={triggerRef}>Search notes</button>
          <ResponsiveSheet open={open} onClose={jest.fn()} initialFocusRef={inputRef} restoreFocusRef={triggerRef}>
            <OverlayHeader title="My Notes" />
            <input ref={inputRef} aria-label="Search notes" />
          </ResponsiveSheet>
          {confirmDelete && sheet("Delete note?", jest.fn())}
        </>
      ));
    show(tree(false));
    const trigger = triggerRef.current!;
    act(() => trigger.focus());
    jest.mocked(window.requestAnimationFrame).mockImplementation((cb) => {
      cb(0);
      return 1;
    });
    show(tree(true));
    expect(document.activeElement).toBe(inputRef.current);
    show(tree(false, true));
    expect(document.activeElement?.textContent).toBe("Delete note?");
    show(tree(true));
    expect(document.activeElement).toBe(inputRef.current);
    show(tree(false));
    expect(document.activeElement).toBe(trigger);
  });

  it("routes Escape only to topmost overlay, keeps it from reader, and pads scrollbar while locked", () => {
    const outer = jest.fn();
    const inner = jest.fn();
    const reader = jest.fn();
    window.addEventListener("keydown", reader);
    const tree = (innerDismisses: boolean) => (
      <>
        {sheet("Outer", outer)}
        {sheet("Inner", inner, { dismissOnEscape: innerDismisses })}
      </>
    );
    show(tree(false));
    expect(hasOpenOverlay()).toBe(true);
    expect(key("Escape").defaultPrevented).toBe(true);
    expect(outer).not.toHaveBeenCalled();
    expect(inner).not.toHaveBeenCalled();
    show(tree(true));
    key("Escape");
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
    expect(reader).not.toHaveBeenCalled();
    window.removeEventListener("keydown", reader);
    show(null);
    expect(hasOpenOverlay()).toBe(false);

    jest.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(1009);
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 });
    document.body.style.paddingRight = "";
    show(sheet("Locked", jest.fn()));
    expect(document.body.style.overflow).toBe("hidden");
    expect(document.body.style.paddingRight).toBe("15px");
    show(null);
    expect(document.body.style.overflow).toBe("");
    expect(document.body.style.paddingRight).toBe("");
  });

  it.each([false, true])("drives a nested menu by keyboard with reduced motion=%s", async (reduceMotion) => {
    mockReduceMotion.mockReturnValue(reduceMotion);
    const sheetClose = jest.fn();
    const reader = jest.fn();
    const mark = jest.fn();
    const suspend = jest.fn();
    window.addEventListener("keydown", reader);
    const menu = (
      <DropdownMenu
        triggerLabel="Card actions"
        items={[
          { key: "mark", label: "Mark", onPress: mark },
          { key: "suspend", label: "Suspend", onPress: suspend },
          { key: "disabled", label: "Bury", onPress: jest.fn(), disabled: true },
          { key: "delete", label: "Delete", onPress: jest.fn(), destructive: true },
        ]}
      />
    );
    show(sheet("Deck cards", sheetClose, {}, menu));
    const trigger = document.querySelector<HTMLElement>('[aria-label="Card actions"]')!;
    await openMenu(trigger);
    const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect(items().map((item) => item.getAttribute("aria-label"))).toEqual(["Mark", "Suspend", "Bury", "Delete"]);
    expect(getComputedStyle(items()[3]).borderTopWidth).toBe("1px");

    expect(document.activeElement?.getAttribute("aria-label")).toBe("Mark");
    key("ArrowDown");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Suspend");
    key("End");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Delete");
    key("ArrowUp");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Suspend");
    key("Home");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Mark");
    key("PageDown");
    expect(reader).not.toHaveBeenCalled();

    key("Escape");
    key("Escape", "keyup");
    expect(items()).toHaveLength(0);
    expect(document.activeElement).toBe(trigger);
    expect(sheetClose).not.toHaveBeenCalled();

    await openMenu(trigger);
    key("ArrowDown");
    key("Enter");
    expect(items()).toHaveLength(0);
    expect(suspend).toHaveBeenCalledTimes(1);
    expect(mark).not.toHaveBeenCalled();
    expect(reader).not.toHaveBeenCalled();

    key("Escape");
    expect(sheetClose).toHaveBeenCalledTimes(1);
    window.removeEventListener("keydown", reader);
  });
});

describe("switch rows on web", () => {
  beforeEach(() => {
    mockUseStubOverlays = true;
    jest.clearAllMocks();
    previewReminders.mockResolvedValue({ next: null });
    timing.readTimingState.mockResolvedValue({ exact: false, moved: null, fade: null, night: null });
    readReminderPrefs.mockImplementation(async () => DEFAULT_REMINDER_PREFS);
  });

  async function show(node: ReactNode) {
    await act(async () => root.render(node));
  }
  function switchNamed(name: string): HTMLElement {
    const found = [...host.querySelectorAll<HTMLElement>('[role="switch"]')].filter(
      (node) => node.getAttribute("aria-label") === name,
    );
    expect(found).toHaveLength(1);
    return found[0];
  }
  function press(target: HTMLElement, key: string): boolean {
    let prevented = false;
    act(() => {
      prevented = !target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      target.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true }));
    });
    return prevented;
  }
  function expectOneTabStop(row: HTMLElement) {
    expect(row.getAttribute("tabindex")).toBe("0");
    expect(row.querySelectorAll("[role], [aria-label], [tabindex]")).toHaveLength(0);
    const tracks = row.querySelectorAll<HTMLElement>('[aria-hidden="true"]');
    expect(tracks).toHaveLength(1);
    expect(getComputedStyle(tracks[0]).pointerEvents).toBe("none");
  }

  it("renders all web reminder switches with single tab stops and toggles with Space/Enter", async () => {
    await show(<ReminderSettingsSection />);
    const rows = [...host.querySelectorAll<HTMLElement>('[role="switch"]')];
    expect(rows).toHaveLength(11);
    expect(switchNamed(en.notifMasterLabel).getAttribute("aria-checked")).toBe("true");
    expect(switchNamed(en.notifTypeWird).getAttribute("aria-checked")).toBe(String(DEFAULT_REMINDER_PREFS.types.wird_reminder));
    expect(switchNamed(en.notifTypeKahf).getAttribute("aria-checked")).toBe("false");
    const values = rows.map((row) => row.getAttribute("aria-checked"));
    expect(switchNamed(en.routineUse).getAttribute("aria-checked")).toBe("true");
    expect(values).toEqual([
      "true",
      "true",
      "false",
      ...TOGGLEABLE_NOTIFICATION_TYPES.filter((type) => type !== "remind_later").map((type) => String(DEFAULT_REMINDER_PREFS.types[type])),
    ]);
    expect(values).toContain("false");
    rows.forEach(expectOneTabStop);

    expect(press(switchNamed(en.notifTypeKahf), " ")).toBe(true);
    await act(async () => {});
    expect(writeReminderPref).toHaveBeenCalledTimes(1);
    expect(writeReminderPref).toHaveBeenLastCalledWith(mockDb, { kind: "type", type: "friday_kahf", value: true });

    press(switchNamed(en.notifTypeKahf), "Enter");
    await act(async () => {});
    expect(writeReminderPref).toHaveBeenCalledTimes(2);
    expect(writeReminderPref).toHaveBeenLastCalledWith(mockDb, { kind: "type", type: "friday_kahf", value: true });
  });

  it("handles sleep time, learned exact-time switch, fallback slot, Ramadan hint, and night plan stepping", async () => {
    const at = (minutes: number) => new Date(2026, 10, 12, Math.floor(minutes / 60), minutes % 60);
    previewReminders.mockResolvedValue({
      next: null, prayerTimesSet: false, bedtimeMinutes: 22 * 60 + 30, sleepMinutes: 23 * 60,
      chosenSleepMinutes: 23 * 60, nightPlan: false, learnedOffset: 45, learnedAnchorAt: at(6 * 60 + 5), fadeAt: at(21 * 60),
    });
    timing.readTimingState.mockResolvedValue({ exact: false, moved: null, fade: { usual: 20 * 60 }, night: null });
    await show(<ReminderSettingsSection />);
    const exact = switchNamed(en["set.learned.off"]);
    expect(exact.getAttribute("aria-checked")).toBe("false");
    expect(host.textContent).toContain("Around 6:05 AM, from when you usually begin");
    const fade = switchNamed("Only if I haven't started before 9:00 PM");
    expect(fade.getAttribute("aria-checked")).toBe("true");
    expect(host.textContent).toContain(en["set.sleep"]);
    expect(host.textContent).toContain("11:00 PM");

    press(exact, " ");
    await act(async () => {});
    expect(timing.setExactReminderTime).toHaveBeenCalledWith(mockDb, true);
    press(fade, " ");
    await act(async () => {});
    expect(timing.turnFadeOff).toHaveBeenCalledWith(mockDb);
    await act(async () => { [...host.querySelectorAll<HTMLElement>('[aria-label="15 minutes later"]')].at(-1)!.click(); });
    expect(timing.writeSleepTime).toHaveBeenCalledWith(mockDb, 23 * 60 + 15);
    expect(rescheduleReminders).toHaveBeenCalledTimes(3);

    // Ramadan R after Taraweeh shows as hint while stepping stored sleep time (2.3).
    act(() => root.unmount());
    root = createRoot(host);
    timing.readTimingState.mockResolvedValue({ exact: false, moved: null, fade: null, night: null });
    previewReminders.mockResolvedValue({
      next: null, prayerTimesSet: true, bedtimeMinutes: 23 * 60, sleepMinutes: 23 * 60 + 30,
      chosenSleepMinutes: 22 * 60, nightPlan: false, learnedOffset: 0, learnedAnchorAt: null, fadeAt: null,
    });
    await show(<ReminderSettingsSection />);
    expect(host.textContent).toContain("10:00 PM");
    expect(host.textContent).toContain(interpolate(en["set.sleep.ramadan"], { time: "11:30 PM" }));
    await act(async () => { [...host.querySelectorAll<HTMLElement>('[aria-label="15 minutes earlier"]')].at(-1)!.click(); });
    expect(timing.writeSleepTime).toHaveBeenLastCalledWith(mockDb, 21 * 60 + 45);

    // Night plan steps night plan's R directly without Taraweeh hint (D-31).
    act(() => root.unmount());
    root = createRoot(host);
    previewReminders.mockResolvedValue({
      next: null, prayerTimesSet: true, bedtimeMinutes: 30, sleepMinutes: 60,
      chosenSleepMinutes: 22 * 60, nightPlan: true, learnedOffset: 0, learnedAnchorAt: null, fadeAt: null,
    });
    await show(<ReminderSettingsSection />);
    expect(host.textContent).toContain("1:00 AM");
    expect(host.textContent).not.toContain("after Taraweeh");
    await act(async () => { [...host.querySelectorAll<HTMLElement>('[aria-label="15 minutes later"]')].at(-1)!.click(); });
    expect(timing.writeSleepTime).toHaveBeenLastCalledWith(mockDb, 75);
  });

  it("edits the second sitting switch, handles skip/disabled notes, and restricts chips to later times (REMIND-07)", async () => {
    await show(<ReminderSettingsSection />);
    const labels = [...host.querySelectorAll<HTMLElement>('[role="switch"]')].map((r) => r.getAttribute("aria-label"));
    expect(labels.filter((l) => l === en.notifReviewTitle)).toHaveLength(1);
    expect(host.textContent).toContain(en.notifReviewHint);
    press(switchNamed(en.notifReviewTitle), " ");
    await act(async () => {});
    expect(writeReminderPref).toHaveBeenLastCalledWith(mockDb, {
      kind: "reviewAnchor", value: { kind: "prayer", prayer: "maghrib", offsetMinutes: 20 },
    });

    // Saved second sitting with no later time shows skip note and can be turned off; unsaved stays disabled.
    const ishaPrefs = {
      ...DEFAULT_REMINDER_PREFS,
      anchor: { kind: "prayer", prayer: "isha", offsetMinutes: 20 },
      reviewAnchor: { kind: "prayer", prayer: "maghrib", offsetMinutes: 20 },
    };
    readReminderPrefs.mockResolvedValue(ishaPrefs);
    act(() => root.unmount());
    root = createRoot(host);
    await show(<ReminderSettingsSection />);
    const row = switchNamed(en.notifReviewTitle);
    expect(row.getAttribute("aria-checked")).toBe("true");
    expect(host.textContent).toContain(en.notifReviewSkipNote);
    press(row, " ");
    await act(async () => {});
    expect(writeReminderPref).toHaveBeenLastCalledWith(mockDb, { kind: "reviewAnchor", value: null });

    readReminderPrefs.mockResolvedValue({ ...ishaPrefs, reviewAnchor: null });
    act(() => root.unmount());
    root = createRoot(host);
    await show(<ReminderSettingsSection />);
    expect(switchNamed(en.notifReviewTitle).getAttribute("aria-disabled")).toBe("true");
    expect(host.textContent).toContain(en.notifReviewNeedsEarlier);

    // Only chips later than main sitting are enabled.
    writeReminderPref.mockClear();
    readReminderPrefs.mockResolvedValue({
      ...DEFAULT_REMINDER_PREFS,
      anchor: { kind: "prayer", prayer: "maghrib", offsetMinutes: 20 },
      reviewAnchor: { kind: "prayer", prayer: "isha", offsetMinutes: 20 },
    });
    act(() => root.unmount());
    root = createRoot(host);
    await show(<ReminderSettingsSection />);
    const radio = (name: string) => {
      const found = [...host.querySelectorAll<HTMLElement>('[role="radio"]')].filter(
        (node) => (node.getAttribute("aria-label") ?? node.textContent) === name,
      );
      expect(found).toHaveLength(1);
      return found[0];
    };
    const evening = en.hifzWhenEvening.replace("{{time}}", "8:00 PM");
    expect(host.querySelectorAll(`[aria-label="${en.notifOffsetLater}"]`)).toHaveLength(1);
    expect(radio("After Isha").getAttribute("aria-checked")).toBe("true");
    expect(radio("After Fajr").getAttribute("aria-disabled")).toBe("true");
    expect(radio(evening).getAttribute("aria-disabled")).toBe("true");
    expect(radio("After Isha").getAttribute("aria-disabled")).not.toBe("true");
    press(radio("After Fajr"), "Enter");
    press(radio(evening), "Enter");
    await act(async () => {});
    expect(writeReminderPref).not.toHaveBeenCalled();
    press(radio("After Isha"), "Enter");
    await act(async () => {});
    expect(writeReminderPref).toHaveBeenLastCalledWith(mockDb, {
      kind: "reviewAnchor", value: { kind: "prayer", prayer: "isha", offsetMinutes: 20 },
    });
  });

  it.each([true, false])("toggles SocialToggleRow, ReadingSettingsSheet switch, and standalone Switch for state=%s", async (value) => {
    const onSocial = jest.fn();
    await show(<SocialToggleRow label="Share streak" value={value} onValueChange={onSocial} />);
    const social = switchNamed("Share streak");
    expect(social.getAttribute("aria-checked")).toBe(String(value));
    expectOneTabStop(social);
    expect(press(social, " ")).toBe(true);
    expect(onSocial).toHaveBeenCalledTimes(1);
    expect(onSocial).toHaveBeenCalledWith(!value);

    mockSettings.markSimilarVerses = value;
    await show(<ReadingSettingsSheet visible onClose={jest.fn()} />);
    const similar = switchNamed(en.hifzSimilarMarkSetting);
    expect(similar.getAttribute("aria-checked")).toBe(String(value));
    expectOneTabStop(similar);
    expect(press(similar, " ")).toBe(true);
    expect(mockSettings.setMarkSimilarVerses).toHaveBeenCalledTimes(1);
    expect(mockSettings.setMarkSimilarVerses).toHaveBeenCalledWith(!value);

    const onStandalone = jest.fn();
    await show(<Switch value={value} onValueChange={onStandalone} accessibilityLabel="Tajweed colours" />);
    const standalone = switchNamed("Tajweed colours");
    expect(standalone.getAttribute("aria-checked")).toBe(String(value));
    expect(standalone.getAttribute("tabindex")).toBe("0");
    expect(press(standalone, " ")).toBe(true);
    expect(onStandalone).toHaveBeenCalledWith(!value);
  });

  it("marks a disabled SocialToggleRow as disabled and ignores Space and Enter", async () => {
    const onValueChange = jest.fn();
    await show(<SocialToggleRow label="Share streak" value={false} onValueChange={onValueChange} disabled />);
    const row = switchNamed("Share streak");
    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(row.getAttribute("aria-checked")).toBe("false");
    expect(press(row, " ")).toBe(false);
    press(row, "Enter");
    expect(onValueChange).not.toHaveBeenCalled();
  });
});

describe("switch row ownership", () => {
  const cwd = process.cwd();
  function sourceFiles(directory: string): string[] {
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) return sourceFiles(absolute);
      return entry.name.endsWith(".tsx") ? [path.relative(cwd, absolute).split(path.sep).join("/")] : [];
    });
  }

  it("builds every switch row with shared SwitchRow and names every standalone Switch", () => {
    const files = ["app", "components"].flatMap((dir) => sourceFiles(path.join(cwd, dir)));
    const owners = files.filter((file) =>
      /(?<!\[)(?:accessibilityRole|role)\s*[=:]\s*\{?\s*["']switch["']/.test(fs.readFileSync(path.join(cwd, file), "utf8")),
    );
    expect(owners).toEqual(["components/ui/Switch.tsx"]);

    const unnamed = files.flatMap((file) =>
      [...fs.readFileSync(path.join(cwd, file), "utf8").matchAll(/<Switch(?![A-Za-z])([\s\S]*?)\/>/g)]
        .filter((match) => !/accessibilityLabel=/.test(match[1]))
        .map(() => file),
    );
    expect(unnamed).toEqual([]);
  });
});
