import type { AppDatabase } from "@/lib/database/types";
import { readEngagementLog, readPicks } from "@/lib/engagement/log";
import { readHabitSettings } from "@/lib/habit/settings";
import { readLocalSetting, readReminderPrefs } from "@/lib/notifications/settings";
import { DEFAULT_REMINDER_PREFS } from "@/lib/notifications/types";
import { loadWidgetInput } from "@/lib/widget/load";
import { readWidgetShowDeadline } from "@/lib/widget/settings";
import { CLOCK, D } from "../jest/widget-input";

jest.mock("@/lib/habit/queries", () => ({
  readHabitDays: jest.fn(async () => []),
  readWirdTally: jest.fn(async () => ({ pageUnits: 2, countedMs: 0, memorizeStep: false })),
}));
jest.mock("@/lib/habit/settings", () => ({
  ...jest.requireActual<object>("@/lib/habit/settings"),
  readHabitSettings: jest.fn(),
}));
jest.mock("@/lib/prayer/settings", () => ({ readPrayerLocation: jest.fn(async () => null) }));
jest.mock("@/lib/hifz/pages", () => ({ loadTodayWird: jest.fn(async () => null), reviewLeftToday: jest.fn() }));
jest.mock("@/lib/hifz/remediation", () => ({
  countDueRemediation: jest.fn(async () => 0),
  nextRemediationAt: jest.fn(async () => null),
}));
jest.mock("@/lib/notifications/settings", () => ({
  ...jest.requireActual<object>("@/lib/notifications/settings"),
  readReminderPrefs: jest.fn(),
  readLocalSetting: jest.fn(),
}));
jest.mock("@/lib/widget/settings", () => ({
  readWidgetShowNumbers: jest.fn(async () => true),
  readWidgetShowDeadline: jest.fn(async () => false),
}));
jest.mock("@/lib/engagement/log", () => ({ readEngagementLog: jest.fn(), readPicks: jest.fn() }));

const NOW = CLOCK.at(D, 9 * 60);

/** Answers the planned-reminder query; nothing else reaches the database in these tests. */
function database(): AppDatabase {
  return {
    getAllAsync: async (sql: string, params: readonly unknown[]) => {
      if (!sql.includes("FROM notification_log")) throw new Error(`Unexpected query: ${sql}`);
      expect(params).toEqual([NOW.toISOString()]);
      return [{ scheduled_for: CLOCK.at(D, 21 * 60).toISOString() }, { scheduled_for: "not a time" }];
    },
  } as unknown as AppDatabase;
}

beforeEach(() => {
  const actual = jest.requireActual<typeof import("@/lib/habit/settings")>("@/lib/habit/settings");
  jest.mocked(readHabitSettings).mockResolvedValue({
    ...actual.parseHabitSettings(new Map()),
    profile: "child",
    sleepTime: 21 * 60,
    calmEvenings: true,
    showStreak: false,
  });
  jest.mocked(readReminderPrefs).mockResolvedValue({
    ...DEFAULT_REMINDER_PREFS,
    types: { ...DEFAULT_REMINDER_PREFS.types, friday_kahf: true },
  });
  jest.mocked(readLocalSetting).mockResolvedValue({
    at: CLOCK.at(D, 16 * 60).toISOString(),
    local_date: D,
    fingerprint: "12|0|at_risk",
  });
  jest.mocked(readEngagementLog).mockResolvedValue([
    {
      id: "a",
      kind: "evening",
      localDate: "2026-11-21",
      at: "",
      surface: null,
      slot: null,
      key: "graceStake",
      data: {},
    },
    { id: "b", kind: "evening", localDate: D, at: "", surface: null, slot: null, key: "streakStake", data: {} },
    {
      id: "c",
      kind: "evening",
      localDate: "2026-11-22",
      at: "",
      surface: null,
      slot: null,
      key: "no-such-kind",
      data: {},
    },
  ]);
  jest
    .mocked(readPicks)
    .mockResolvedValue([
      { id: "p", kind: "pick", localDate: D, at: "", surface: "widget", slot: "calm", key: "w.calm.z3", data: {} },
    ]);
});

describe("loadWidgetInput (engagement 4)", () => {
  it("reads the clock, profile, evening kinds, stored lines, reminders, Later and the widget settings", async () => {
    const input = await loadWidgetInput(database(), {
      now: NOW,
      language: "en",
      themeMode: "white",
      effectiveTheme: "white",
      clock: CLOCK,
    });
    expect(input.clockInput).toMatchObject({
      clock: CLOCK,
      sleepMinutes: 21 * 60,
      anchor: DEFAULT_REMINDER_PREFS.anchor,
    });
    expect(input).toMatchObject({
      profile: "child",
      calmEvenings: true,
      showStreak: false,
      showDeadline: false,
      kahf: true,
      storedEvening: "streakStake",
      notificationTimes: [CLOCK.at(D, 21 * 60).getTime()],
      later: { at: CLOCK.at(D, 16 * 60), localDate: D },
    });
    expect([...input.pastEvenings!]).toEqual([["2026-11-21", "graceStake"]]);
    expect([...input.picks!]).toEqual([[`${D}|calm`, "w.calm.z3"]]);
    // Today's own progress, for the line that says what is left (8.7 w.left).
    expect(input.plan.tally).toEqual({ pageUnits: 2, countedMs: 0, memorizeStep: false });
    expect(readWidgetShowDeadline).toHaveBeenCalled();
  });

  it("still builds when the engagement log cannot be read", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    jest.mocked(readEngagementLog).mockRejectedValue(new Error("synthetic"));
    jest.mocked(readPicks).mockRejectedValue(new Error("synthetic"));
    const input = await loadWidgetInput(database(), {
      now: NOW,
      language: "ar",
      themeMode: "system",
      effectiveTheme: "dark",
      clock: CLOCK,
    });
    expect(input.storedEvening).toBeNull();
    expect(input.pastEvenings!.size).toBe(0);
    expect(input.picks!.size).toBe(0);
    warn.mockRestore();
  });
});
