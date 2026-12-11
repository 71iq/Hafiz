import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react-native";
import { Linking } from "react-native";
import { redirectSystemPath } from "@/app/+native-intent";
import { useWidgetOffer, WidgetOfferCard } from "@/components/habit/WidgetOfferCard";
import type { AppDatabase } from "@/lib/database/types";
import { readEngagementLog, readPicks } from "@/lib/engagement/log";
import { readTodayStep } from "@/lib/engagement/today-step";
import { addDays } from "@/lib/habit/dates";
import { PAGE_UNITS } from "@/lib/habit/minimum";
import { readHabitDays, readWirdTally } from "@/lib/habit/queries";
import { readHabitSettings } from "@/lib/habit/settings";
import { loadTodayWird, type TodayWird } from "@/lib/hifz/pages";
import { DEFAULT_HIFZ_PLAN } from "@/lib/hifz/plan";
import { strings } from "@/lib/i18n/strings";
import { openEntryRoute } from "@/lib/navigation/entry-route";
import { readLocalSetting, readReminderPrefs } from "@/lib/notifications/settings";
import { DEFAULT_REMINDER_PREFS } from "@/lib/notifications/types";
import { loadWidgetInput } from "@/lib/widget/load";
import {
  endWidgetOffers,
  markWidgetOfferShown,
  readWidgetShowDeadline,
  widgetOfferRung,
  type WidgetOfferRecord,
} from "@/lib/widget/settings";
import {
  consumePendingWidgetTap,
  parseWidgetTapPath,
  peekPendingWidgetTap,
  redirectWidgetTapPath,
  resetWidgetTapsForTests,
  takeLaunchWidgetTap,
  useWidgetTaps,
} from "@/lib/widget/tap";
import { buildWidgetTimeline } from "@/lib/widget/timeline";
import { CLOCK, D, days, entryAt } from "../jest/widget-input";

const mockDb = { name: "synthetic" } as unknown as AppDatabase;
let mockSupported = true;
let mockCanPin = true;
let mockPlacement = { small: 0, medium: 0 };
const mockRequestPin = jest.fn(async (_kind: string) => true);
let mockPathname = "/";
let mockNavigationKey: string | undefined = "root";
const mockContainer = { getRootState: () => ({ index: 0, routes: [{ key: "expo-root", name: "__root" }] }) };

jest.mock("expo-router", () => ({
  usePathname: () => mockPathname,
  useRootNavigationState: () => (mockNavigationKey ? { key: mockNavigationKey } : undefined),
  useNavigationContainerRef: () => mockContainer,
}));
jest.mock("@/lib/database/provider", () => ({ useDatabaseStatus: () => ({ db: mockDb, isReady: true }) }));
jest.mock("@/lib/navigation/entry-route", () => ({ openEntryRoute: jest.fn(async () => undefined) }));
jest.mock("@/lib/settings/context", () => ({
  ...jest.requireActual("@/lib/settings/context"),
  useSettings: () => ({ isDark: false }),
}));
jest.mock("@/lib/widget/platform", () => ({
  widgetPlatform: {
    get supported() {
      return mockSupported;
    },
    canRequestPin: async () => mockCanPin,
    getPlacement: async () => mockPlacement,
    requestPin: (kind: string) => mockRequestPin(kind),
  },
}));
jest.mock("@/lib/widget/settings", () => ({
  ...jest.requireActual<typeof import("@/lib/widget/settings")>("@/lib/widget/settings"),
  readWidgetShowNumbers: jest.fn(async () => true),
  readWidgetShowDeadline: jest.fn(async () => false),
  markWidgetOfferShown: jest.fn(async () => undefined),
  endWidgetOffers: jest.fn(async () => undefined),
}));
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
jest.mock("@/lib/engagement/log", () => ({ readEngagementLog: jest.fn(), readPicks: jest.fn() }));
jest.mock("@/lib/engagement/today-step", () => ({
  ...jest.requireActual<object>("@/lib/engagement/today-step"),
  readTodayStep: jest.fn(async () => ({
    step: { key: "review", step: { unit: "pages", pages: 0.5 }, fullStep: null, lighterStep: null, surah: null },
    hasMemorized: true,
  })),
}));
jest.mock("@/lib/study/daily-queue", () => ({ countAyahReviewsDue: jest.fn(async () => 0) }));
jest.mock("@/lib/fsrs/queries", () => ({
  getNextEligibleReviewDate: jest.fn(async () => null),
  getMemorizedAyahCardCount: jest.fn(async () => 3),
}));

describe("loadWidgetInput (engagement 4, 4.10, GR3)", () => {
  const NOW = CLOCK.at(D, 9 * 60);
  const SURAHS: Record<number, { name_arabic: string; name_english: string }> = {
    562: { name_arabic: "الملك", name_english: "Al-Mulk" },
    604: { name_arabic: "الإخلاص", name_english: "Al-Ikhlas" },
  };
  const database = (): AppDatabase =>
    ({
      getAllAsync: async (sql: string, params: readonly unknown[]) => {
        if (sql.includes("FROM user_settings")) return [];
        if (sql.includes("FROM study_cards")) return [];
        if (sql.includes("review_sessions")) return [];
        if (!sql.includes("FROM notification_log")) throw new Error(`Unexpected query: ${sql}`);
        expect(params).toEqual([NOW.toISOString()]);
        return [{ scheduled_for: CLOCK.at(D, 21 * 60).toISOString() }, { scheduled_for: "not a time" }];
      },
      getFirstAsync: async () => null,
    }) as unknown as AppDatabase;
  const pageDatabase = (pages: number[] = []): AppDatabase =>
    ({
      ...database(),
      getFirstAsync: async (sql: string, params: readonly number[]) => {
        if (!sql.includes("FROM quran_text")) return null;
        expect(sql).toMatch(
          /FROM quran_text AS q JOIN surahs AS s ON s\.number = q\.surah\s+WHERE q\.v2_page = \? ORDER BY q\.surah, q\.ayah LIMIT 1/,
        );
        pages.push(params[0]);
        return SURAHS[params[0]] ?? null;
      },
    }) as unknown as AppDatabase;
  const wird = (todo: number[], cards: number, plan: Partial<TodayWird["plan"]> = {}): TodayWird =>
    ({
      plan: { ...DEFAULT_HIFZ_PLAN, ...plan },
      todo: todo.map((page) => ({ page })),
      cards: Array.from({ length: cards }, () => ({})),
      newLines: 3,
      remainingMinutes: todo.length * 5,
      nextStepAt: null,
    }) as unknown as TodayWird;
  const load = (db: AppDatabase, language: "en" | "ar" = "en") =>
    loadWidgetInput(db, { now: NOW, language, themeMode: "white", effectiveTheme: "white", clock: CLOCK });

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
      { id: "a", kind: "evening", localDate: "2026-11-21", at: "", surface: null, slot: null, key: "graceStake", data: {} },
      { id: "b", kind: "evening", localDate: D, at: "", surface: null, slot: null, key: "streakStake", data: {} },
      { id: "c", kind: "evening", localDate: "2026-11-22", at: "", surface: null, slot: null, key: "no-such-kind", data: {} },
    ]);
    jest.mocked(readPicks).mockResolvedValue([
      { id: "p", kind: "pick", localDate: D, at: "", surface: "widget", slot: "calm", key: "w.calm.z3", data: {} },
    ]);
    jest.mocked(readWirdTally).mockReset().mockResolvedValue({ pageUnits: 2, countedMs: 0, memorizeStep: false });
    jest.mocked(readTodayStep).mockClear();
  });

  it("reads clock, profile, evenings, picks, reminders, Later, widget settings, and survives log failure", async () => {
    const input = await load(database());
    expect(input.clockInput).toMatchObject({ clock: CLOCK, sleepMinutes: 21 * 60, anchor: DEFAULT_REMINDER_PREFS.anchor });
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
    expect(input.plan.tally).toEqual({ pageUnits: 2, countedMs: 0, memorizeStep: false });
    expect(readWidgetShowDeadline).toHaveBeenCalled();

    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    jest.mocked(readEngagementLog).mockRejectedValue(new Error("synthetic"));
    jest.mocked(readPicks).mockRejectedValue(new Error("synthetic"));
    const degraded = await loadWidgetInput(database(), {
      now: NOW,
      language: "ar",
      themeMode: "system",
      effectiveTheme: "dark",
      clock: CLOCK,
    });
    expect(degraded.storedEvening).toBeNull();
    expect(degraded.pastEvenings!.size).toBe(0);
    expect(degraded.picks!.size).toBe(0);
    warn.mockRestore();
  });

  it("words today's step from today's tally only (never yesterday's make-up) and handles null studyStep", async () => {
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
    expect(jest.mocked(readWirdTally).mock.calls.every(([, o]) => !o.makeUp)).toBe(true);
    expect(input.stepSource?.todayStep?.step).toEqual({ unit: "pages", pages: 1 });
    expect(input.stepSource?.hasMemorized).toBe(true);
    expect(readTodayStep).not.toHaveBeenCalled();
    const timeline = buildWidgetTimeline(input);
    const lines = [14, 19].map((hour) => entryAt(timeline, CLOCK.at(D, hour * 60)).line);
    expect(lines.join(" | ")).not.toMatch(/half|½|less than/);
    expect(lines.every((line) => /1\u00a0page|1 page/.test(line ?? ""))).toBe(true);

    const noStep = await loadWidgetInput(database(), {
      now: NOW,
      language: "en",
      themeMode: "white",
      effectiveTheme: "white",
      clock: CLOCK,
      studyStep: null,
    });
    expect(noStep.stepSource?.todayStep).toBeNull();
    expect(noStep.stepSource?.hasMemorized).toBe(true);
  });

  it("loads Today's page widget facts for due pages, beginners, review-only, ayah/no plans, and read failures", async () => {
    jest.mocked(loadTodayWird).mockResolvedValueOnce(wird([562, 563], 40));
    const asked: number[] = [];
    expect((await load(pageDatabase(asked))).page).toEqual({ first: { page: 562, surah: "Surah Al-Mulk" }, start: null, later: new Map() });
    expect(asked).toEqual([562]);
    jest.mocked(loadTodayWird).mockResolvedValueOnce(wird([562], 40));
    expect((await load(pageDatabase(), "ar")).page?.first).toEqual({ page: 562, surah: "سورة الملك" });

    jest.mocked(loadTodayWird).mockResolvedValueOnce(wird([], 0));
    const startAsked: number[] = [];
    expect((await load(pageDatabase(startAsked), "ar")).page).toEqual({
      first: null,
      start: { surah: "سورة الإخلاص", newLines: 3 },
      later: new Map(),
    });
    expect(startAsked).toEqual([604]);
    jest.mocked(loadTodayWird).mockResolvedValueOnce(wird([], 0, { method: "review_only" }));
    expect((await load(pageDatabase())).page).toEqual({ first: null, start: null, later: new Map() });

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

describe("widget offer ladder, hook, and card (4.9)", () => {
  beforeEach(() => {
    mockSupported = true;
    mockCanPin = true;
    mockPlacement = { small: 0, medium: 0 };
    mockRequestPin.mockClear();
    jest.mocked(markWidgetOfferShown).mockClear();
    jest.mocked(endWidgetOffers).mockClear();
  });

  it("computes the offer ladder rungs, spacing, cap of 3, and ended flag", () => {
    const empty: WidgetOfferRecord = { shown: [], ended: false };
    const rung = (record: WidgetOfferRecord, lifetime: number, today: string, notificationsDeclined = false) =>
      widgetOfferRung({ record, lifetime, today, notificationsDeclined });
    expect(rung(empty, 3, "2026-12-01")).toBeNull();
    expect(rung(empty, 4, "2026-12-01")).toBe("day4");
    const afterDay4: WidgetOfferRecord = { shown: [{ date: "2026-12-01", rung: "day4" }], ended: false };
    expect(rung(afterDay4, 11, "2026-12-07")).toBeNull();
    expect(rung(afterDay4, 11, "2026-12-08")).toBe("day11");
    expect(rung(afterDay4, 6, "2026-12-08", true)).toBe("declined");
    const afterDay11: WidgetOfferRecord = { shown: [...afterDay4.shown, { date: "2026-12-08", rung: "day11" }], ended: false };
    expect(rung(afterDay11, 20, "2026-12-20")).toBeNull();
    expect(rung(afterDay11, 20, "2026-12-20", true)).toBe("declined");
    const three: WidgetOfferRecord = {
      shown: [...afterDay11.shown, { date: "2026-12-15", rung: "declined" }],
      ended: false,
    };
    expect(rung(three, 40, "2027-01-30", true)).toBeNull();
    expect(rung({ shown: [], ended: true }, 11, "2026-12-01", true)).toBeNull();
  });

  it("useWidgetOffer answers true when eligible and false when unsupported, unpinnable, or already placed", async () => {
    const { result } = renderHook(() => useWidgetOffer());
    await waitFor(() => expect(result.current).toBe(true));
  });

  it.each([
    ["unsupported", () => (mockSupported = false)],
    ["the launcher cannot pin", () => (mockCanPin = false)],
    ["a small widget is placed", () => (mockPlacement = { small: 1, medium: 0 })],
    ["a medium widget is placed", () => (mockPlacement = { small: 0, medium: 1 })],
  ])("useWidgetOffer answers false when %s", async (_name, change) => {
    change();
    const { result } = renderHook(() => useWidgetOffer());
    await new Promise((resolve) => setTimeout(resolve, 0));
    await Promise.resolve();
    expect(result.current).toBe(false);
  });

  it("WidgetOfferCard records shown and requests small pin on Add", async () => {
    render(<WidgetOfferCard db={mockDb} rung="day4" today="2026-12-01" language="en" isDark={false} s={strings.en} />);
    expect(screen.getByText(strings.en.widgetOfferTitle)).toBeTruthy();
    await waitFor(() => expect(markWidgetOfferShown).toHaveBeenCalledWith(mockDb, "day4", "2026-12-01"));
    fireEvent.press(screen.getByText(strings.en.widgetOfferAdd));
    expect(mockRequestPin).toHaveBeenCalledWith("small");
    expect(endWidgetOffers).not.toHaveBeenCalled();
    expect(screen.queryByText(strings.en.widgetOfferTitle)).toBeNull();
  });

  it("WidgetOfferCard ends ladder on Not now without pinning", () => {
    render(<WidgetOfferCard db={mockDb} rung="day11" today="2026-12-08" language="ar" isDark={false} s={strings.ar} />);
    fireEvent.press(screen.getByText(strings.ar.notifSkip));
    expect(mockRequestPin).not.toHaveBeenCalled();
    expect(endWidgetOffers).toHaveBeenCalledWith(mockDb);
    expect(screen.queryByText(strings.ar.widgetOfferTitle)).toBeNull();
    expect(markWidgetOfferShown).toHaveBeenCalledTimes(1);
  });
});

describe("widget tap parsing, redirection, and useWidgetTaps", () => {
  let mockLaunchUrl: string | null = null;

  beforeEach(() => {
    mockSupported = true;
    resetWidgetTapsForTests();
    mockLaunchUrl = null;
    jest.spyOn(Linking, "getInitialURL").mockImplementation(async () => mockLaunchUrl);
    jest.mocked(openEntryRoute).mockClear();
    mockPathname = "/";
    mockNavigationKey = "root";
  });

  afterEach(() => jest.restoreAllMocks());

  it("parses widget paths, handles cold/warm/numbered/deduped launches, and integrates with redirectSystemPath", () => {
    for (const [p, tap] of [
      ["hafiz://widget?to=wird", "wird"],
      ["hafiz://widget?to=kahf", "kahf"],
      ["hafiz://widget?to=kahf&launch=7", "kahf"],
      ["hafiz://widget?to=home", "home"],
      ["hafiz://widget/?to=wird", "wird"],
      ["/widget?to=wird", "wird"],
      ["widget?to=wird", "wird"],
      ["/widget/?to=home", "home"],
      ["hafiz://widget?to=settings", "home"],
      ["hafiz://widget", "home"],
      ["/widget?from=launcher&to=wird", "wird"],
    ] as const) {
      expect(parseWidgetTapPath(p)).toBe(tap);
    }
    for (const p of [
      "hafiz://auth/callback",
      "/widgets?to=wird",
      "/hifz/review",
      "hafiz://widget/extra?to=wird",
      "https://hafizquran.app/widget?to=wird",
    ]) {
      expect(parseWidgetTapPath(p)).toBeNull();
    }

    expect(redirectWidgetTapPath("hafiz://widget?to=wird", true)).toBe("/");
    expect(peekPendingWidgetTap()).toBe("wird");
    expect(redirectWidgetTapPath("hafiz://widget?to=home", false)).toBeNull();
    expect(peekPendingWidgetTap()).toBe("home");

    resetWidgetTapsForTests();
    takeLaunchWidgetTap("hafiz://widget?to=wird");
    expect(peekPendingWidgetTap()).toBe("wird");
    resetWidgetTapsForTests();
    expect(redirectWidgetTapPath("hafiz://widget?to=wird", true)).toBe("/");
    takeLaunchWidgetTap("hafiz://widget?to=home");
    expect(peekPendingWidgetTap()).toBe("wird");
    takeLaunchWidgetTap(null);
    takeLaunchWidgetTap("hafiz://open?surah=18");
    expect(peekPendingWidgetTap()).toBe("wird");

    resetWidgetTapsForTests();
    expect(redirectWidgetTapPath("hafiz://widget?to=wird&launch=101", true)).toBe("/");
    takeLaunchWidgetTap("hafiz://widget?to=wird&launch=101");
    expect(peekPendingWidgetTap()).toBe("wird");
    consumePendingWidgetTap();
    takeLaunchWidgetTap("hafiz://widget?to=wird&launch=101");
    expect(peekPendingWidgetTap()).toBeNull();
    takeLaunchWidgetTap("hafiz://widget?to=home&launch=202");
    expect(peekPendingWidgetTap()).toBe("home");

    resetWidgetTapsForTests();
    expect(redirectWidgetTapPath("hafiz://widget?to=wird&launch=303", false)).toBeNull();
    expect(peekPendingWidgetTap()).toBe("wird");
    consumePendingWidgetTap();
    takeLaunchWidgetTap("hafiz://widget?to=wird&launch=303");
    expect(peekPendingWidgetTap()).toBeNull();
    redirectWidgetTapPath("hafiz://widget?to=home", false);
    expect(peekPendingWidgetTap()).toBe("home");

    resetWidgetTapsForTests();
    takeLaunchWidgetTap(null);
    expect(peekPendingWidgetTap()).toBeNull();
    expect(redirectWidgetTapPath("/hifz/review", true)).toBeUndefined();
    expect(peekPendingWidgetTap()).toBeNull();

    expect(redirectSystemPath({ path: "hafiz://widget?to=wird", initial: true })).toBe("/");
    expect(redirectSystemPath({ path: "hafiz://auth/callback#access_token=x", initial: true })).toBe("/(tabs)/home");
    expect(redirectSystemPath({ path: "hafiz://auth/callback", initial: false })).toBeNull();
    expect(redirectSystemPath({ path: "/open?surah=18", initial: true })).toBe("/open?surah=18");
  });

  it("opens target after cold root redirect", async () => {
    redirectWidgetTapPath("hafiz://widget?to=wird", true);
    const hook = renderHook(() => useWidgetTaps());
    expect(openEntryRoute).not.toHaveBeenCalled();
    mockPathname = "/home";
    hook.rerender({});
    await waitFor(() =>
      expect(openEntryRoute).toHaveBeenCalledWith(mockDb, "wird", { pathname: "/home", getRootState: expect.any(Function) }),
    );
    expect(peekPendingWidgetTap()).toBeNull();
  });

  it("opens fallback initial URL when Expo Router skipped it", async () => {
    mockLaunchUrl = "hafiz://widget?to=wird";
    const hook = renderHook(() => useWidgetTaps());
    await waitFor(() => expect(peekPendingWidgetTap()).toBe("wird"));
    mockPathname = "/home";
    hook.rerender({});
    await waitFor(() => expect(openEntryRoute).toHaveBeenCalledWith(mockDb, "wird", expect.anything()));
    expect(openEntryRoute).toHaveBeenCalledTimes(1);
  });

  it("does not double-open a launch link Expo Router already handled", async () => {
    mockLaunchUrl = "hafiz://widget?to=wird";
    redirectWidgetTapPath("hafiz://widget?to=wird", true);
    mockPathname = "/home";
    renderHook(() => useWidgetTaps());
    await waitFor(() => expect(openEntryRoute).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(openEntryRoute).toHaveBeenCalledTimes(1);
    expect(peekPendingWidgetTap()).toBeNull();
  });

  it("opens warm tap in place, waits for nav state, and delegates active-session taps to entry rules", async () => {
    mockPathname = "/settings";
    renderHook(() => useWidgetTaps());
    act(() => {
      redirectWidgetTapPath("hafiz://widget?to=home", false);
    });
    await waitFor(() =>
      expect(openEntryRoute).toHaveBeenCalledWith(mockDb, "home", { pathname: "/settings", getRootState: expect.any(Function) }),
    );

    jest.mocked(openEntryRoute).mockClear();
    mockPathname = "/flashcards/session";
    act(() => {
      redirectWidgetTapPath("hafiz://widget?to=wird", false);
    });
    await waitFor(() =>
      expect(openEntryRoute).toHaveBeenCalledWith(mockDb, "wird", {
        pathname: "/flashcards/session",
        getRootState: expect.any(Function),
      }),
    );
    expect(peekPendingWidgetTap()).toBeNull();
  });

  it("waits until navigation state is ready", () => {
    mockPathname = "/home";
    mockNavigationKey = undefined;
    redirectWidgetTapPath("hafiz://widget?to=wird", true);
    renderHook(() => useWidgetTaps());
    expect(openEntryRoute).not.toHaveBeenCalled();
    expect(peekPendingWidgetTap()).toBe("wird");
  });
});
