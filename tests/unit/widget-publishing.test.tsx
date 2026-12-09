import { act, renderHook } from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";
import { storePick } from "@/lib/engagement/log";
import { readStudyStep } from "@/lib/engagement/today-step";
import { emitReviewActivity } from "@/lib/fsrs/review-events";
import { addDays, deviceZoneKey } from "@/lib/habit/dates";
import { emitHabitChanged } from "@/lib/habit/use-habit-overview";
import { deviceClock } from "@/lib/notifications/clock";
import { notifyRemindersRescheduled } from "@/lib/notifications/events";
import type { StudyStep } from "@/lib/study/resolve";
import { emitSyncCompleted } from "@/lib/sync/events";
import { loadWidgetInput } from "@/lib/widget/load";
import { publishWidget, requestWidgetRefresh, setWidgetPublishOptions } from "@/lib/widget/publish";
import { knownStudyStep, WIDGET_STUDY_STEP_KEY } from "@/lib/widget/study-step";
import type { WidgetBuildInput } from "@/lib/widget/timeline";
import { useWidgetPublishing } from "@/lib/widget/use-widget-publishing";
import { deferred } from "@/tests/jest/async";

const mockDb = { name: "synthetic" };
const mockStore = new Map<string, unknown>();
let mockSupported = true;
let mockPlacementListener: (() => void) | null = null;
const mockPublish = jest.fn(async (_json: string, _celebrate?: boolean, _pageJson?: string | null) => ({ small: 1, medium: 0 }));
const mockClear = jest.fn(async () => undefined);
let mockSettings = { uiLanguage: "en", theme: "white", effectiveTheme: "white", isLoaded: true };
let mockUserId: string | null = null;
let mockToday = "2026-11-23";

jest.mock("@/lib/widget/platform", () => ({
  widgetPlatform: {
    get supported() {
      return mockSupported;
    },
    publish: (json: string, celebrate?: boolean, pageJson?: string | null) => mockPublish(json, celebrate, pageJson),
    clear: () => mockClear(),
    subscribePlacement: (listener: () => void) => {
      mockPlacementListener = listener;
      return () => {
        if (mockPlacementListener === listener) mockPlacementListener = null;
      };
    },
  },
}));
jest.mock("@/lib/database/provider", () => ({ useDatabaseStatus: () => ({ db: mockDb, isReady: true }) }));
jest.mock("@/lib/settings/context", () => ({ useSettings: () => mockSettings }));
jest.mock("@/lib/auth/store", () => ({
  useAuthStore: (select: (state: { user: { id: string } | null }) => unknown) =>
    select({ user: mockUserId ? { id: mockUserId } : null }),
}));
jest.mock("@/lib/habit/use-day-boundary", () => ({ useLocalToday: () => mockToday }));
jest.mock("@/lib/habit/dates", () => ({
  ...jest.requireActual<object>("@/lib/habit/dates"),
  deviceZoneKey: jest.fn(() => "Asia/Riyadh|-180"),
}));
jest.mock("@/lib/widget/load", () => ({ loadWidgetInput: jest.fn() }));
jest.mock("@/lib/engagement/log", () => ({ storePick: jest.fn(async () => undefined) }));
jest.mock("@/lib/engagement/today-step", () => ({ readStudyStep: jest.fn(async () => null) }));
jest.mock("@/lib/notifications/settings", () => ({
  readLocalSetting: jest.fn(async (_db: unknown, key: string, schema: { parse: (value: unknown) => unknown }) =>
    mockStore.has(key) ? schema.parse(mockStore.get(key)) : null,
  ),
  writeLocalSetting: jest.fn(async (_db: unknown, key: string, value: unknown) => {
    mockStore.set(key, value);
  }),
}));
jest.mock("@/lib/widget/publish", () => {
  const actual = jest.requireActual<typeof import("@/lib/widget/publish")>("@/lib/widget/publish");
  return {
    ...actual,
    publishWidget: jest.fn(async () => ({ status: "published" })),
    setWidgetPublishOptions: jest.fn(),
  };
});

const actualPublish = jest.requireActual<typeof import("@/lib/widget/publish")>("@/lib/widget/publish");

function stubInput(language: "en" | "ar", now: Date, picks?: ReadonlyMap<string, string>): WidgetBuildInput {
  const clock = {
    at: (date: string, minutes: number) => new Date(Date.parse(`${date}T00:00:00Z`) + minutes * 60_000),
    dateOf: (at: Date) => at.toISOString().slice(0, 10),
    minutesOf: (at: Date) => at.getUTCHours() * 60 + at.getUTCMinutes(),
    weekdayOf: (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay(),
  };
  return {
    now,
    clockInput: {
      clock,
      prayers: () => null,
      anchor: { kind: "clock", minutes: 6 * 60 },
      reviewAnchor: null,
      ramadanAnchor: null,
      isRamadan: () => false,
      sleepMinutes: 23 * 60,
    },
    timeZone: "UTC",
    habit: { days: [], pause: null },
    plan: { date: clock.dateOf(now), plan: "none", reviewLeft: false, pagesLeft: 0, minutesLeft: 0, moreDueAt: null },
    language,
    appearance: { colorMode: "system" },
    showZayt: true,
    showNumbers: true,
    picks,
  };
}

let appStateListener: ((state: AppStateStatus) => void) | null = null;

beforeEach(() => {
  mockStore.clear();
  mockSupported = true;
  mockSettings = { uiLanguage: "en", theme: "white", effectiveTheme: "white", isLoaded: true };
  mockUserId = null;
  mockToday = "2026-11-23";
  jest.mocked(publishWidget).mockClear();
  jest.mocked(setWidgetPublishOptions).mockClear();
  jest.mocked(loadWidgetInput).mockReset();
  jest.mocked(storePick).mockClear();
  jest.mocked(readStudyStep).mockReset().mockResolvedValue(null);
  mockPublish.mockClear();
  mockClear.mockClear();
});

describe("useWidgetPublishing triggers (spec 6.5)", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
      appStateListener = listener as (state: AppStateStatus) => void;
      return { remove: () => (appStateListener = null) } as ReturnType<typeof AppState.addEventListener>;
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  function mount() {
    const hook = renderHook(() => useWidgetPublishing());
    jest.mocked(publishWidget).mockClear();
    return hook;
  }

  it("publishes on start and on language, theme, account, day, foreground/background, refresh, placement, and zone changes", () => {
    const hook = renderHook(() => useWidgetPublishing());
    expect(setWidgetPublishOptions).toHaveBeenCalledWith({ language: "en", themeMode: "white", effectiveTheme: "white" });
    expect(publishWidget).toHaveBeenCalledTimes(1);

    for (const change of [
      () => (mockSettings = { ...mockSettings, uiLanguage: "ar" }),
      () => (mockSettings = { ...mockSettings, theme: "system", effectiveTheme: "dark" }),
      () => (mockUserId = "synthetic-user"),
      () => (mockToday = "2026-11-24"),
    ]) {
      jest.mocked(publishWidget).mockClear();
      change();
      hook.rerender({});
      expect(publishWidget).toHaveBeenCalledTimes(1);
    }
    expect(setWidgetPublishOptions).toHaveBeenLastCalledWith({ language: "ar", themeMode: "system", effectiveTheme: "dark" });

    jest.mocked(publishWidget).mockClear();
    act(() => {
      appStateListener!("active");
    });
    expect(publishWidget).toHaveBeenCalledTimes(1);
    act(() => {
      appStateListener!("background");
    });
    expect(publishWidget).toHaveBeenCalledTimes(2);

    jest.mocked(publishWidget).mockClear();
    act(() => {
      requestWidgetRefresh();
    });
    expect(publishWidget).toHaveBeenCalledTimes(1);
    act(() => {
      mockPlacementListener!();
    });
    expect(publishWidget).toHaveBeenCalledTimes(2);

    jest.mocked(publishWidget).mockClear();
    act(() => {
      jest.advanceTimersByTime(60_000);
    });
    expect(publishWidget).not.toHaveBeenCalled();
    jest.mocked(deviceZoneKey).mockReturnValue("Europe/London|0");
    act(() => {
      jest.advanceTimersByTime(60_000);
    });
    expect(publishWidget).toHaveBeenCalledTimes(1);
    jest.mocked(deviceZoneKey).mockReturnValue("Asia/Riyadh|-180");
  });

  it("debounces review/habit/reminder events by 1500 ms and flushes pending debounce on background", () => {
    mount();
    act(() => {
      emitReviewActivity();
      emitHabitChanged();
    });
    act(() => {
      jest.advanceTimersByTime(1499);
    });
    expect(publishWidget).not.toHaveBeenCalled();
    act(() => {
      jest.advanceTimersByTime(1);
    });
    expect(publishWidget).toHaveBeenCalledTimes(1);

    jest.mocked(publishWidget).mockClear();
    act(() => {
      notifyRemindersRescheduled();
    });
    act(() => {
      jest.advanceTimersByTime(1500);
    });
    expect(publishWidget).toHaveBeenCalledTimes(1);

    jest.mocked(publishWidget).mockClear();
    act(() => {
      emitReviewActivity();
    });
    act(() => {
      appStateListener!("background");
    });
    expect(publishWidget).toHaveBeenCalledTimes(1);
    act(() => {
      jest.advanceTimersByTime(2000);
    });
    expect(publishWidget).toHaveBeenCalledTimes(1);
  });

  it("celebrates earned days once on background, drops milestones on restore/owner switch, and reacts to data-bearing syncs", () => {
    const hook = mount();
    act(() => {
      emitReviewActivity({ kind: "none" });
    });
    act(() => {
      appStateListener!("background");
    });
    expect(publishWidget).toHaveBeenLastCalledWith(mockDb, undefined);

    for (const wird of [
      { kind: "minimum_met", length: 5 },
      { kind: "made_up", madeUpDay: "2026-11-22", length: 6 },
      { kind: "earned_back", length: 13, restoredDays: 2 },
    ] as const) {
      act(() => {
        emitReviewActivity(wird);
      });
      act(() => {
        appStateListener!("background");
      });
      expect(publishWidget).toHaveBeenLastCalledWith(mockDb, expect.objectContaining({ aborted: false }));
    }

    act(() => {
      emitReviewActivity({ kind: "minimum_met", length: 7 });
    });
    act(() => {
      jest.advanceTimersByTime(1500);
    });
    expect(publishWidget).toHaveBeenLastCalledWith(mockDb);
    act(() => {
      appStateListener!("background");
    });
    expect(publishWidget).toHaveBeenLastCalledWith(mockDb, expect.objectContaining({ aborted: false }));
    act(() => {
      appStateListener!("background");
    });
    expect(publishWidget).toHaveBeenLastCalledWith(mockDb, undefined);

    act(() => {
      emitReviewActivity({ kind: "minimum_met", length: 7 });
    });
    act(() => {
      emitSyncCompleted({ pushed: 0, pulled: 1, accountRestored: true });
    });
    act(() => {
      appStateListener!("background");
    });
    expect(publishWidget).toHaveBeenLastCalledWith(mockDb, undefined);

    act(() => {
      emitReviewActivity({ kind: "minimum_met", length: 7 });
    });
    mockUserId = "second-synthetic-user";
    hook.rerender({});
    act(() => {
      appStateListener!("background");
    });
    expect(publishWidget).toHaveBeenLastCalledWith(mockDb, undefined);

    jest.mocked(publishWidget).mockClear();
    act(() => {
      emitSyncCompleted({ pushed: 3, pulled: 0 });
    });
    expect(publishWidget).not.toHaveBeenCalled();
    for (const summary of [
      { pushed: 0, pulled: 2 },
      { pushed: 0, pulled: 0, localDataReplaced: true },
      { pushed: 0, pulled: 0, accountRestored: true },
      { pushed: 0, pulled: 0, restoreCompleted: true },
    ]) {
      jest.mocked(publishWidget).mockClear();
      act(() => {
        emitSyncCompleted(summary);
      });
      expect(publishWidget).toHaveBeenCalledTimes(1);
    }
  });

  it("does nothing where the widget is unsupported", () => {
    mockSupported = false;
    renderHook(() => useWidgetPublishing());
    act(() => {
      emitReviewActivity();
      requestWidgetRefresh();
      jest.advanceTimersByTime(5000);
    });
    expect(publishWidget).not.toHaveBeenCalled();
    expect(mockPlacementListener).toBeNull();
  });
});

describe("publishWidget & background study step (spec 6.4, 4.10, D-10, GR3)", () => {
  const db = mockDb as never;
  const MEMORIZE: StudyStep = { kind: "memorize", href: "/hifz/memorize" };
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  };
  afterEach(async () => {
    await settle();
  });

  it("coalesces overlapping publishes using latest options", async () => {
    const loads: { language: string; resolve: () => void }[] = [];
    jest.mocked(loadWidgetInput).mockImplementation(
      (_db, options) =>
        new Promise((resolve) => {
          loads.push({ language: options.language, resolve: () => resolve(stubInput(options.language, options.now)) });
        }),
    );
    actualPublish.setWidgetPublishOptions({ language: "en", themeMode: "system", effectiveTheme: "white" });
    const first = actualPublish.publishWidget(db);
    expect(actualPublish.publishWidget(db)).toBe(first);
    await Promise.resolve();
    await Promise.resolve();
    expect(loads).toHaveLength(1);

    const second = actualPublish.publishWidget(db);
    expect(actualPublish.publishWidget(db)).toBe(second);
    actualPublish.setWidgetPublishOptions({ language: "ar", themeMode: "system", effectiveTheme: "dark" });

    loads[0].resolve();
    await expect(first).resolves.toEqual({ status: "published", placement: { small: 1, medium: 0 } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(loads).toHaveLength(2);
    expect(loads[1].language).toBe("ar");
    loads[1].resolve();
    await expect(second).resolves.toMatchObject({ status: "published" });
    expect(loads).toHaveLength(2);
    expect(mockPublish).toHaveBeenCalledTimes(2);
    expect(JSON.parse(mockPublish.mock.calls[1][0]).language).toBe("ar");
  });

  it("handles aborted celebrations, load failure clearing, pick storage/dedup, page timeline, native rejection, and unsupported platforms", async () => {
    const owner = new AbortController();
    jest.mocked(loadWidgetInput).mockImplementation(async (_db, options) => {
      owner.abort();
      return stubInput(options.language, options.now);
    });
    actualPublish.setWidgetPublishOptions({ language: "en", themeMode: "white", effectiveTheme: "white" });
    await expect(actualPublish.publishWidget(db, owner.signal)).resolves.toEqual({ status: "waiting" });
    expect(mockPublish).not.toHaveBeenCalled();
    expect(mockClear).not.toHaveBeenCalled();

    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    jest.mocked(loadWidgetInput).mockRejectedValueOnce(new Error("synthetic failure"));
    await expect(actualPublish.publishWidget(db)).resolves.toEqual({ status: "failed" });
    expect(mockClear).toHaveBeenCalledTimes(1);
    expect(mockPublish).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith("[Widget] Could not publish:", expect.any(Error));

    const now = new Date();
    jest.mocked(loadWidgetInput).mockImplementation(async (_db, options) => stubInput(options.language, options.now));
    await expect(actualPublish.publishWidget(db)).resolves.toMatchObject({ status: "published" });
    const stored = jest.mocked(storePick).mock.calls.map(([, pick]) => pick);
    expect(stored.length).toBeGreaterThan(0);
    expect(stored[0]).toMatchObject({ surface: "widget", date: now.toISOString().slice(0, 10), slot: expect.any(String) });

    jest.mocked(storePick).mockClear();
    const picks = new Map(stored.map((pick) => [`${pick.date}|${pick.slot}`, pick.key]));
    jest.mocked(loadWidgetInput).mockImplementation(async (_db, options) => stubInput(options.language, options.now, picks));
    await actualPublish.publishWidget(db);
    expect(storePick).not.toHaveBeenCalled();

    jest.mocked(loadWidgetInput).mockImplementation(async (_db, options) => ({
      ...stubInput(options.language, options.now),
      plan: { date: options.now.toISOString().slice(0, 10), plan: "pages", reviewLeft: true, pagesLeft: 2, minutesLeft: 10, moreDueAt: null },
      page: { first: { page: 562, surah: "Surah Al-Mulk" }, start: null },
    }));
    await expect(actualPublish.publishWidget(db)).resolves.toMatchObject({ status: "published" });
    const [json, , pageJson] = mockPublish.mock.calls.at(-1)!;
    const page = JSON.parse(pageJson!) as { version: number; generatedAt: number; entries: { title: string }[] };
    expect(page.version).toBe(1);
    expect(page.generatedAt).toBe((JSON.parse(json) as { generatedAt: number }).generatedAt);
    expect(page.entries[0].title).toBe("Surah Al-Mulk, page\u00a0562");

    jest.mocked(loadWidgetInput).mockImplementation(async (_db, options) => stubInput(options.language, options.now));
    await actualPublish.publishWidget(db);
    expect(mockPublish.mock.calls.at(-1)![2]).toBeNull();

    jest.mocked(storePick).mockClear();
    mockPublish.mockRejectedValueOnce(new Error("E_WIDGET_INVALID"));
    await expect(actualPublish.publishWidget(db)).resolves.toEqual({ status: "failed" });
    expect(storePick).not.toHaveBeenCalled();
    warn.mockRestore();

    mockSupported = false;
    jest.mocked(loadWidgetInput).mockClear();
    mockPublish.mockClear();
    await expect(actualPublish.publishWidget(db)).resolves.toEqual({ status: "unsupported" });
    expect(loadWidgetInput).not.toHaveBeenCalled();
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it("publishes without waiting for study-step resolver, republishes once, ignores stale date, and re-reads on overlap", async () => {
    let loaded: (StudyStep | null)[] = [];
    const wireLoad = () => {
      loaded = [];
      jest.mocked(loadWidgetInput).mockImplementation(async (database, options) => {
        loaded.push(await knownStudyStep(database, deviceClock.dateOf(options.now)));
        return stubInput("en", options.now);
      });
    };
    actualPublish.setWidgetPublishOptions({ language: "en", themeMode: "white", effectiveTheme: "white" });

    wireLoad();
    const read = deferred<StudyStep | null>();
    jest.mocked(readStudyStep).mockReturnValueOnce(read.promise).mockResolvedValue(MEMORIZE);
    await expect(actualPublish.publishWidget(db)).resolves.toMatchObject({ status: "published" });
    expect(mockPublish).toHaveBeenCalledTimes(1);
    expect(loaded).toEqual([null]);
    expect(readStudyStep).toHaveBeenCalledTimes(1);
    read.resolve(MEMORIZE);
    await settle();
    expect(mockStore.get(WIDGET_STUDY_STEP_KEY)).toEqual({ date: deviceClock.dateOf(new Date()), kind: "memorize" });
    expect(mockPublish).toHaveBeenCalledTimes(2);
    expect(loaded[1]).toMatchObject({ kind: "memorize" });
    expect(readStudyStep).toHaveBeenCalledTimes(2);
    await actualPublish.publishWidget(db);
    expect(loaded[2]).toMatchObject({ kind: "memorize" });
    await settle();
    expect(mockPublish).toHaveBeenCalledTimes(3);

    mockStore.clear();
    mockPublish.mockClear();
    jest.mocked(readStudyStep).mockReset().mockResolvedValue(null);
    wireLoad();
    mockStore.set(WIDGET_STUDY_STEP_KEY, { date: addDays(deviceClock.dateOf(new Date()), -1), kind: "memorize" });
    await actualPublish.publishWidget(db);
    await settle();
    expect(loaded).toEqual([null]);
    expect(mockPublish).toHaveBeenCalledTimes(1);
    expect(mockStore.get(WIDGET_STUDY_STEP_KEY)).toMatchObject({ kind: "memorize" });

    mockStore.clear();
    mockPublish.mockClear();
    jest.mocked(readStudyStep).mockReset();
    wireLoad();
    const first = deferred<StudyStep | null>();
    jest.mocked(readStudyStep).mockReturnValueOnce(first.promise).mockResolvedValue({ kind: "review", href: "/" });
    await actualPublish.publishWidget(db);
    await actualPublish.publishWidget(db);
    expect(readStudyStep).toHaveBeenCalledTimes(1);
    first.resolve(MEMORIZE);
    await settle();
    expect(jest.mocked(readStudyStep).mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(mockStore.get(WIDGET_STUDY_STEP_KEY)).toMatchObject({ kind: "review" });
    expect(loaded.at(-1)).toMatchObject({ kind: "review" });
  });
});
