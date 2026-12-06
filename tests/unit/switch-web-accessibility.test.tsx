/**
 * @jest-environment jsdom
 */
import fs from "node:fs";
import path from "node:path";
import React, { act, type ReactNode } from "react";

// Renders through React Native Web into a DOM, as the web export does, because React Native Web
// 0.21 ignores accessibilityState and gives every Pressable its own tab stop.
jest.mock("react-native", () => jest.requireActual("react-native-web"));
// jsdom resolves the icon package's browser build, which is ESM; none of these rows draw icons.
jest.mock("lucide-react-native", () => new Proxy({}, { get: () => () => null }));
jest.mock("@/lib/ui/reduced-motion", () => ({ useReducedMotionPreference: () => true }));
// The reminder section reads the signed-in account for web push (WP-29). Signed out here, so no
// web push row; web-push-settings.test.tsx covers it.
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
  themeColors: { surfaceHigh: "#ddd" },
  theme: "white",
  systemTheme: "white",
  themeSurface: "#fff",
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
  // An account where a 1.0.22 Android app has run, so web shows the sleep row (P-13).
  return { ...actual, readHabitSettings: jest.fn(async () => actual.parseHabitSettings(new Map([["habit_client_min", "1.0.22"]]))) };
});
jest.mock("@/lib/prayer/settings", () => ({ readPrayerLocation: jest.fn(async () => null) }));
jest.mock("@/components/notifications/PrayerTimesSetup", () => ({
  PrayerTimesSetup: () => null,
  CALCULATION_METHOD_LABEL_KEYS: {},
}));
jest.mock("@/components/ui/ResponsiveOverlay", () => ({
  ResponsiveOverlay: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? children : null),
  ResponsiveSheet: () => null,
  OverlayHeader: () => null,
  OverlayBody: ({ children }: { children: ReactNode }) => children,
}));
jest.mock("@/components/ui/OperationNoticeProvider", () => ({ useOperationNotice: () => jest.fn() }));
jest.mock("@/components/settings/TafsirSourcePicker", () => ({ TafsirSourcePicker: () => null }));
jest.mock("@/components/ui/ThemeColorSwatch", () => ({ ThemeColorSwatch: () => null }));
jest.mock("@/lib/settings/use-tafsir-source-selection", () => ({
  useTafsirSourceSelection: () => ({ importingSource: null, selectSource: jest.fn() }),
}));

type Root = { render: (node: ReactNode) => void; unmount: () => void };
// The installed DOM client has no declaration package in this React Native workspace.
const { createRoot } = jest.requireActual<{ createRoot: (container: Element) => Root }>("react-dom/client");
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
const { strings } = jest.requireActual<typeof import("@/lib/i18n/strings")>("@/lib/i18n/strings");
const en = strings.en;
const { interpolate } = jest.requireActual<typeof import("@/lib/i18n/useStrings")>("@/lib/i18n/useStrings");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  jest.clearAllMocks();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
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

/** Sends a key the way a browser does and reports whether the page's default (scrolling) was cancelled. */
function press(target: HTMLElement, key: string): boolean {
  let prevented = false;
  act(() => {
    prevented = !target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    target.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true }));
  });
  return prevented;
}

/** The row is the only tab stop, and its decorative track has no role, name, focus or touch. */
function expectOneTabStop(row: HTMLElement) {
  expect(row.getAttribute("tabindex")).toBe("0");
  expect(row.querySelectorAll("[role], [aria-label], [tabindex]")).toHaveLength(0);
  const tracks = row.querySelectorAll<HTMLElement>('[aria-hidden="true"]');
  expect(tracks).toHaveLength(1);
  expect(getComputedStyle(tracks[0]).pointerEvents).toBe("none");
}

describe("switch rows on web", () => {
  it("gives each of the ten web reminder rows its state and a single tab stop", async () => {
    await show(<ReminderSettingsSection />);
    const rows = [...host.querySelectorAll<HTMLElement>('[role="switch"]')];
    // The master switch, the second sitting, and every type except remind_later, which web cannot offer.
    expect(rows).toHaveLength(10);

    expect(switchNamed(en.notifMasterLabel).getAttribute("aria-checked")).toBe("true");
    expect(switchNamed(en.notifTypeWird).getAttribute("aria-checked")).toBe(
      String(DEFAULT_REMINDER_PREFS.types.wird_reminder),
    );
    expect(switchNamed(en.notifTypeKahf).getAttribute("aria-checked")).toBe("false");
    const values = rows.map((row) => row.getAttribute("aria-checked"));
    expect(values).toEqual([
      "true",
      "false",
      ...TOGGLEABLE_NOTIFICATION_TYPES.filter((type) => type !== "remind_later").map((type) =>
        String(DEFAULT_REMINDER_PREFS.types[type]),
      ),
    ]);
    expect(values).toContain("false");
    rows.forEach(expectOneTabStop);
  });

  it("shows the sleep time, the learned time with its exact-time switch, and the fallback slot (3.8, WP-11)", async () => {
    const { previewReminders, rescheduleReminders } = jest.requireMock<{ previewReminders: jest.Mock; rescheduleReminders: jest.Mock }>(
      "@/lib/notifications/schedule",
    );
    const timing = jest.requireMock<{ readTimingState: jest.Mock; setExactReminderTime: jest.Mock; turnFadeOff: jest.Mock; writeSleepTime: jest.Mock }>(
      "@/lib/engagement/timing-load",
    );
    const at = (minutes: number) => new Date(2026, 10, 12, Math.floor(minutes / 60), minutes % 60);
    previewReminders.mockResolvedValue({
      next: null,
      prayerTimesSet: false,
      bedtimeMinutes: 22 * 60 + 30,
      sleepMinutes: 23 * 60,
      chosenSleepMinutes: 23 * 60,
      nightPlan: false,
      learnedOffset: 45,
      learnedAnchorAt: at(6 * 60 + 5),
      fadeAt: at(21 * 60),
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
    const later = [...host.querySelectorAll<HTMLElement>('[aria-label="15 minutes later"]')].at(-1)!;
    await act(async () => {
      later.click();
    });
    expect(timing.writeSleepTime).toHaveBeenCalledWith(mockDb, 23 * 60 + 15);
    expect(rescheduleReminders).toHaveBeenCalledTimes(3);
    previewReminders.mockResolvedValue({ next: null });
    timing.readTimingState.mockResolvedValue({ exact: false, moved: null, fade: null, night: null });
  });

  it("steps the stored sleep time, not Ramadan's later R after Taraweeh, which shows as a hint (2.3)", async () => {
    const { previewReminders } = jest.requireMock<{ previewReminders: jest.Mock }>("@/lib/notifications/schedule");
    const timing = jest.requireMock<{ writeSleepTime: jest.Mock }>("@/lib/engagement/timing-load");
    // Stored 22:00; in Ramadan R is Taraweeh + 60 = 23:30.
    previewReminders.mockResolvedValue({
      next: null,
      prayerTimesSet: true,
      bedtimeMinutes: 23 * 60,
      sleepMinutes: 23 * 60 + 30,
      chosenSleepMinutes: 22 * 60,
      nightPlan: false,
      learnedOffset: 0,
      learnedAnchorAt: null,
      fadeAt: null,
    });
    await show(<ReminderSettingsSection />);
    expect(host.textContent).toContain("10:00 PM");
    expect(host.textContent).toContain(interpolate(en["set.sleep.ramadan"], { time: "11:30 PM" }));
    const earlier = [...host.querySelectorAll<HTMLElement>('[aria-label="15 minutes earlier"]')].at(-1)!;
    await act(async () => {
      earlier.click();
    });
    expect(timing.writeSleepTime).toHaveBeenLastCalledWith(mockDb, 21 * 60 + 45);
    previewReminders.mockResolvedValue({ next: null });
  });

  it("steps the night plan's R while the plan is on (D-31)", async () => {
    const { previewReminders } = jest.requireMock<{ previewReminders: jest.Mock }>("@/lib/notifications/schedule");
    const timing = jest.requireMock<{ writeSleepTime: jest.Mock }>("@/lib/engagement/timing-load");
    previewReminders.mockResolvedValue({
      next: null,
      prayerTimesSet: true,
      bedtimeMinutes: 30,
      sleepMinutes: 60,
      chosenSleepMinutes: 22 * 60,
      nightPlan: true,
      learnedOffset: 0,
      learnedAnchorAt: null,
      fadeAt: null,
    });
    await show(<ReminderSettingsSection />);
    expect(host.textContent).toContain("1:00 AM");
    expect(host.textContent).not.toContain("after Taraweeh");
    const later = [...host.querySelectorAll<HTMLElement>('[aria-label="15 minutes later"]')].at(-1)!;
    await act(async () => {
      later.click();
    });
    expect(timing.writeSleepTime).toHaveBeenLastCalledWith(mockDb, 75);
    previewReminders.mockResolvedValue({ next: null });
  });

  it("edits the second sitting with its own switch and no separate review-reminder type row (REMIND-07)", async () => {
    await show(<ReminderSettingsSection />);
    const labels = [...host.querySelectorAll<HTMLElement>('[role="switch"]')].map((row) => row.getAttribute("aria-label"));
    expect(labels.filter((label) => label === en.notifReviewTitle)).toHaveLength(1);
    expect(host.textContent).toContain(en.notifReviewHint);
    // The main sitting is after Fajr, so the switch turns on after Maghrib.
    press(switchNamed(en.notifReviewTitle), " ");
    await act(async () => {});
    expect(writeReminderPref).toHaveBeenLastCalledWith(mockDb, {
      kind: "reviewAnchor",
      value: { kind: "prayer", prayer: "maghrib", offsetMinutes: 20 },
    });
  });

  it("keeps a saved second sitting shown with the skip note when no time is later today, and lets it be turned off", async () => {
    const prefs = {
      ...DEFAULT_REMINDER_PREFS,
      anchor: { kind: "prayer", prayer: "isha", offsetMinutes: 20 },
      reviewAnchor: { kind: "prayer", prayer: "maghrib", offsetMinutes: 20 },
    };
    readReminderPrefs.mockResolvedValue(prefs);
    try {
      await show(<ReminderSettingsSection />);
      const row = switchNamed(en.notifReviewTitle);
      expect(row.getAttribute("aria-checked")).toBe("true");
      expect(host.textContent).toContain(en.notifReviewSkipNote);
      press(row, " ");
      await act(async () => {});
      expect(writeReminderPref).toHaveBeenLastCalledWith(mockDb, { kind: "reviewAnchor", value: null });

      // With nothing saved and no later time, the switch stays off and says why.
      readReminderPrefs.mockResolvedValue({ ...prefs, reviewAnchor: null });
      act(() => root.unmount());
      root = createRoot(host);
      await show(<ReminderSettingsSection />);
      expect(switchNamed(en.notifReviewTitle).getAttribute("aria-disabled")).toBe("true");
      expect(host.textContent).toContain(en.notifReviewNeedsEarlier);
    } finally {
      readReminderPrefs.mockImplementation(async () => DEFAULT_REMINDER_PREFS);
    }
  });

  it("offers only chips later than the main sitting for the second sitting (REMIND-07)", async () => {
    readReminderPrefs.mockResolvedValue({
      ...DEFAULT_REMINDER_PREFS,
      anchor: { kind: "prayer", prayer: "maghrib", offsetMinutes: 20 },
      reviewAnchor: { kind: "prayer", prayer: "isha", offsetMinutes: 20 },
    });
    try {
      await show(<ReminderSettingsSection />);
      const radio = (name: string) => {
        const found = [...host.querySelectorAll<HTMLElement>('[role="radio"]')].filter(
          (node) => (node.getAttribute("aria-label") ?? node.textContent) === name,
        );
        expect(found).toHaveLength(1);
        return found[0];
      };
      const evening = en.hifzWhenEvening.replace("{{time}}", "8:00 PM");
      // No free prayer, offset or clock editor for the second sitting: only the grouped chips.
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
        kind: "reviewAnchor",
        value: { kind: "prayer", prayer: "isha", offsetMinutes: 20 },
      });
    } finally {
      readReminderPrefs.mockImplementation(async () => DEFAULT_REMINDER_PREFS);
    }
  });

  it("turns a reminder type on with Space without scrolling, and Enter still works", async () => {
    await show(<ReminderSettingsSection />);
    const kahf = switchNamed(en.notifTypeKahf);

    expect(press(kahf, " ")).toBe(true);
    await act(async () => {});
    expect(writeReminderPref).toHaveBeenCalledTimes(1);
    expect(writeReminderPref).toHaveBeenLastCalledWith(mockDb, { kind: "type", type: "friday_kahf", value: true });

    press(switchNamed(en.notifTypeKahf), "Enter");
    await act(async () => {});
    expect(writeReminderPref).toHaveBeenCalledTimes(2);
    expect(writeReminderPref).toHaveBeenLastCalledWith(mockDb, { kind: "type", type: "friday_kahf", value: true });
  });

  it.each([true, false])("keeps the social row state %s in aria-checked and toggles it with Space", async (value) => {
    const onValueChange = jest.fn();
    await show(<SocialToggleRow label="Share streak" value={value} onValueChange={onValueChange} />);
    const row = switchNamed("Share streak");
    expect(row.getAttribute("aria-checked")).toBe(String(value));
    expectOneTabStop(row);

    expect(press(row, " ")).toBe(true);
    expect(onValueChange).toHaveBeenCalledTimes(1);
    expect(onValueChange).toHaveBeenCalledWith(!value);
  });

  it("marks a disabled row as disabled and ignores Space and Enter", async () => {
    const onValueChange = jest.fn();
    await show(<SocialToggleRow label="Share streak" value={false} onValueChange={onValueChange} disabled />);
    const row = switchNamed("Share streak");
    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(row.getAttribute("aria-checked")).toBe("false");

    expect(press(row, " ")).toBe(false);
    press(row, "Enter");
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "gives the reader's Mark similar verses row state %s and toggles it with Space",
    async (value) => {
      mockSettings.markSimilarVerses = value;
      await show(<ReadingSettingsSheet visible onClose={jest.fn()} />);
      const row = switchNamed(en.hifzSimilarMarkSetting);
      expect(row.getAttribute("aria-checked")).toBe(String(value));
      expectOneTabStop(row);

      expect(press(row, " ")).toBe(true);
      expect(mockSettings.setMarkSimilarVerses).toHaveBeenCalledTimes(1);
      expect(mockSettings.setMarkSimilarVerses).toHaveBeenCalledWith(!value);
    },
  );

  it.each([true, false])("keeps a standalone switch's own role, name and state %s", async (value) => {
    const onValueChange = jest.fn();
    await show(<Switch value={value} onValueChange={onValueChange} accessibilityLabel="Tajweed colours" />);
    const control = switchNamed("Tajweed colours");
    expect(control.getAttribute("aria-checked")).toBe(String(value));
    expect(control.getAttribute("tabindex")).toBe("0");

    expect(press(control, " ")).toBe(true);
    expect(onValueChange).toHaveBeenCalledWith(!value);
  });
});

describe("switch row ownership", () => {
  const root = process.cwd();
  function sourceFiles(directory: string): string[] {
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) return sourceFiles(absolute);
      return entry.name.endsWith(".tsx") ? [path.relative(root, absolute).split(path.sep).join("/")] : [];
    });
  }

  // A hand-built switch row loses aria-checked, Space and the single tab stop on web.
  // A CSS attribute selector such as [role="switch"] only reads roles, so it is not a switch row.
  it("builds every switch row with the shared SwitchRow", () => {
    const owners = ["app", "components"]
      .flatMap((directory) => sourceFiles(path.join(root, directory)))
      .filter((file) =>
        /(?<!\[)(?:accessibilityRole|role)\s*[=:]\s*\{?\s*["']switch["']/.test(
          fs.readFileSync(path.join(root, file), "utf8"),
        ),
      );
    expect(owners).toEqual(["components/ui/Switch.tsx"]);
  });

  // A standalone Switch beside its label text is read as "switch, off" with no name unless it has one.
  it("names every standalone switch", () => {
    const unnamed = ["app", "components"]
      .flatMap((directory) => sourceFiles(path.join(root, directory)))
      .flatMap((file) =>
        [...fs.readFileSync(path.join(root, file), "utf8").matchAll(/<Switch(?![A-Za-z])([\s\S]*?)\/>/g)]
          .filter((match) => !/accessibilityLabel=/.test(match[1]))
          .map(() => file),
      );
    expect(unnamed).toEqual([]);
  });
});
