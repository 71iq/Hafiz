import type { AppDatabase } from "@/lib/database/types";
import { readEngagementLog, readPicks } from "@/lib/engagement/log";
import { readHabitDays, readWirdTally } from "@/lib/habit/queries";
import { PAGE_UNITS } from "@/lib/habit/minimum";
import { readHabitSettings } from "@/lib/habit/settings";
import { loadTodayWird, type TodayWird } from "@/lib/hifz/pages";
import { DEFAULT_HIFZ_PLAN } from "@/lib/hifz/plan";
import { readLocalSetting, readReminderPrefs } from "@/lib/notifications/settings";
import { DEFAULT_REMINDER_PREFS } from "@/lib/notifications/types";
import { readTodayStep } from "@/lib/engagement/today-step";
import { loadWidgetInput } from "@/lib/widget/load";
import { readWidgetShowDeadline } from "@/lib/widget/settings";
import { buildWidgetTimeline } from "@/lib/widget/timeline";
import { addDays } from "@/lib/habit/dates";
import { CLOCK, D, days, entryAt } from "../jest/widget-input";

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
// Home's step on a make-up morning comes from yesterday's make-up tally: here half a page is left of
// it. The widget must not take that as today's step (GR3 review).
jest.mock("@/lib/engagement/today-step", () => ({
  ...jest.requireActual<object>("@/lib/engagement/today-step"),
  readTodayStep: jest.fn(async () => ({
    step: { key: "review", step: { unit: "pages", pages: 0.5 }, fullStep: null, lighterStep: null, surah: null },
    hasMemorized: true,
  })),
}));
// An ayah plan's facts count the Retention cards due, which these tests do not hold.
jest.mock("@/lib/study/daily-queue", () => ({ countAyahReviewsDue: jest.fn(async () => 0) }));
jest.mock("@/lib/fsrs/queries", () => ({
  getNextEligibleReviewDate: jest.fn(async () => null),
  getMemorizedAyahCardCount: jest.fn(async () => 3),
}));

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

describe("loadWidgetInput's step (GR3 review)", () => {
  it("words the step it is given from today's own tally, never yesterday's make-up tally", async () => {
    // A 1-page minimum; yesterday was missed and half a page went to its make-up this morning.
    jest.mocked(readHabitDays).mockResolvedValueOnce(days("done", addDays(D, -6), addDays(D, -2)));
    jest.mocked(readWirdTally).mockImplementation(async (_db, { makeUp }) => ({
      pageUnits: makeUp ? PAGE_UNITS / 2 : 0,
      countedMs: 0,
      memorizeStep: false,
    }));
    const input = await loadWidgetInput(database(), {
      now: NOW,
      language: "en",
      themeMode: "white",
      effectiveTheme: "white",
      clock: CLOCK,
      studyStep: { kind: "review", href: "/flashcards/session" },
    });
    expect(jest.mocked(readWirdTally).mock.calls.every(([, tallyOptions]) => !tallyOptions.makeUp)).toBe(true);
    expect(input.stepSource?.todayStep?.step).toEqual({ unit: "pages", pages: 1 });
    expect(input.stepSource?.hasMemorized).toBe(true);
    // Nor does the publish wait for the resolver: the load never runs it.
    expect(readTodayStep).not.toHaveBeenCalled();
    // After the make-up cutoff, the entries name today's whole page.
    const timeline = buildWidgetTimeline(input);
    const lines = [14, 19].map((hour) => entryAt(timeline, CLOCK.at(D, hour * 60)).line);
    expect(lines.join(" | ")).not.toMatch(/half|½|less than/);
    expect(lines.every((line) => /1\u00a0page|1 page/.test(line ?? ""))).toBe(true);
  });

  it("names the minimum without a known step, and reads no memorized count", async () => {
    const input = await loadWidgetInput(database(), {
      now: NOW,
      language: "en",
      themeMode: "white",
      effectiveTheme: "white",
      clock: CLOCK,
      studyStep: null,
    });
    expect(input.stepSource?.todayStep).toBeNull();
    expect(input.stepSource?.hasMemorized).toBe(true);
  });
});

describe("loadWidgetInput for the Today's page widget (engagement 4.10)", () => {
  /** A page plan's wird with these pages left and these page cards; nothing else is read. */
  function wird(todo: number[], cards: number, plan: Partial<TodayWird["plan"]> = {}): TodayWird {
    return {
      plan: { ...DEFAULT_HIFZ_PLAN, ...plan },
      todo: todo.map((page) => ({ page })),
      cards: Array.from({ length: cards }, () => ({})),
      newLines: 3,
      remainingMinutes: todo.length * 5,
      nextStepAt: null,
    } as unknown as TodayWird;
  }

  const SURAHS: Record<number, { name_arabic: string; name_english: string }> = {
    562: { name_arabic: "الملك", name_english: "Al-Mulk" },
    604: { name_arabic: "الإخلاص", name_english: "Al-Ikhlas" },
  };

  function pageDatabase(pages: number[] = []): AppDatabase {
    return {
      ...database(),
      getFirstAsync: async (sql: string, params: readonly number[]) => {
        expect(sql).toMatch(
          /FROM quran_text AS q JOIN surahs AS s ON s\.number = q\.surah\s+WHERE q\.v2_page = \? ORDER BY q\.surah, q\.ayah LIMIT 1/,
        );
        pages.push(params[0]);
        return SURAHS[params[0]] ?? null;
      },
    } as unknown as AppDatabase;
  }

  const load = (db: AppDatabase, language: "en" | "ar" = "en") =>
    loadWidgetInput(db, { now: NOW, language, themeMode: "white", effectiveTheme: "white", clock: CLOCK });

  it("reads today's first due page and names its surah as the reminders do", async () => {
    jest.mocked(loadTodayWird).mockResolvedValueOnce(wird([562, 563], 40));
    const asked: number[] = [];
    expect((await load(pageDatabase(asked))).page).toEqual({
      first: { page: 562, surah: "Surah Al-Mulk" },
      start: null,
      // No plan in this fixture's database, so no later date has a known page (GR1-05).
      later: new Map(),
    });
    expect(asked).toEqual([562]);
    jest.mocked(loadTodayWird).mockResolvedValueOnce(wird([562], 40));
    expect((await load(pageDatabase(), "ar")).page?.first).toEqual({ page: 562, surah: "سورة الملك" });
  });

  it("names a beginner's first lines from the first page in the plan's order", async () => {
    jest.mocked(loadTodayWird).mockResolvedValueOnce(wird([], 0));
    const asked: number[] = [];
    // Juz 'Amma first starts at the last page of the Mushaf.
    expect((await load(pageDatabase(asked), "ar")).page).toEqual({
      first: null,
      start: { surah: "سورة الإخلاص", newLines: 3 },
      later: new Map(),
    });
    expect(asked).toEqual([604]);
    // Review only, or a page already memorized, is not a first-lines day.
    jest.mocked(loadTodayWird).mockResolvedValueOnce(wird([], 0, { method: "review_only" }));
    expect((await load(pageDatabase())).page).toEqual({ first: null, start: null, later: new Map() });
  });

  it("reads no page for an ayah plan or without a plan, and survives a failed read", async () => {
    jest.mocked(loadTodayWird).mockResolvedValueOnce(wird([], 0, { unit: "ayah" }));
    expect((await load(pageDatabase())).page).toBeNull();
    jest.mocked(loadTodayWird).mockResolvedValueOnce(null);
    expect((await load(pageDatabase())).page).toBeNull();
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    jest.mocked(loadTodayWird).mockResolvedValueOnce(wird([562], 40));
    const failing = {
      ...database(),
      getFirstAsync: async () => {
        throw new Error("synthetic");
      },
    } as unknown as AppDatabase;
    expect((await load(failing)).page).toBeNull();
    warn.mockRestore();
  });
});
