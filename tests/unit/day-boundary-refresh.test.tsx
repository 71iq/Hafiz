import { act, renderHook } from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";
import type { AppDatabase } from "@/lib/database/types";
import type { DhuhrResolver } from "@/lib/habit/cutoff";
import { holdBackgroundWork, noteSessionEnded } from "@/lib/engagement/session-end-hold";
import { emitReviewActivity } from "@/lib/fsrs/review-events";
import { atLocalTime, localDateOf } from "@/lib/habit/dates";
import { loadHabitOverview, settleHabitDays } from "@/lib/habit/queries";
import { useLocalToday } from "@/lib/habit/use-day-boundary";
import { useHabitOverview } from "@/lib/habit/use-habit-overview";
import { countMistakeInbox } from "@/lib/hifz/errors";
import { loadTodayWird } from "@/lib/hifz/pages";
import { monthlyCheckDueFor } from "@/lib/hifz/progress";
import { countDueRemediation, nextRemediationAt } from "@/lib/hifz/remediation";
import { countSecondLooks } from "@/lib/hifz/memorize";
import { useTodayWird } from "@/lib/hifz/use-today-wird";
import { readDhuhrResolver } from "@/lib/prayer/settings";

/** Focus for useFocusEffect, which the test can take away and give back like a screen pushed on top. */
const mockFocus = { focused: true, listeners: new Set<(focused: boolean) => void>() };
jest.mock("@react-navigation/native", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  return {
    useFocusEffect: (effect: () => void | (() => void)) => {
      React.useEffect(() => {
        let cleanup: (() => void) | null = null;
        const apply = (focused: boolean) => {
          if (focused && !cleanup) cleanup = effect() ?? (() => undefined);
          else if (!focused && cleanup) {
            cleanup();
            cleanup = null;
          }
        };
        apply(mockFocus.focused);
        mockFocus.listeners.add(apply);
        return () => {
          mockFocus.listeners.delete(apply);
          cleanup?.();
        };
      }, [effect]);
    },
  };
});
/** The device's zone; a test changes it the way travel or a settings change does. */
let mockZone = "Asia/Amman|-180";
jest.mock("@/lib/habit/dates", () => ({
  ...jest.requireActual<typeof import("@/lib/habit/dates")>("@/lib/habit/dates"),
  deviceZoneKey: () => mockZone,
}));
jest.mock("@/lib/habit/queries", () => ({ settleHabitDays: jest.fn(), loadHabitOverview: jest.fn() }));
jest.mock("@/lib/prayer/settings", () => ({ readDhuhrResolver: jest.fn() }));
jest.mock("@/lib/hifz/pages", () => ({ loadTodayWird: jest.fn() }));
jest.mock("@/lib/hifz/errors", () => ({ countMistakeInbox: jest.fn() }));
jest.mock("@/lib/hifz/remediation", () => ({ countDueRemediation: jest.fn(), nextRemediationAt: jest.fn() }));
jest.mock("@/lib/hifz/progress", () => ({ monthlyCheckDueFor: jest.fn() }));
jest.mock("@/lib/hifz/memorize", () => ({ countSecondLooks: jest.fn() }));

const db = {} as AppDatabase;
const NO_PRAYER_TIMES: DhuhrResolver = () => null;

/** 21:00 on 14 November, local time: today's wird is done and the app is on Home. */
const EVENING = new Date(2026, 10, 14, 21, 0);
const at = (day: number, hours: number, minutes = 0) => new Date(2026, 10, day, hours, minutes);

const appStateListeners = new Set<(state: AppStateStatus) => void>();
let appStateRemovals = 0;
// React Native's Jest mock leaves currentState as a function; the hook reads it as a state.
const appState = AppState as { currentState: unknown };
const mockedCurrentState = appState.currentState;
/** Change AppState as the platform does: the current state first, then the change event. */
function setAppState(state: AppStateStatus) {
  appState.currentState = state;
  for (const listener of [...appStateListeners]) listener(state);
}

function setFocused(focused: boolean) {
  mockFocus.focused = focused;
  for (const listener of [...mockFocus.listeners]) listener(focused);
}

/** Let the hook's chained loads settle. */
async function flush() {
  await act(async () => {
    for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
  });
}

async function advanceTo(time: Date) {
  await act(async () => {
    jest.advanceTimersByTime(time.getTime() - Date.now());
  });
  await flush();
}

/** The app goes to the background, the device sleeps until `time`, and the app comes back. */
async function resumeAt(time: Date, { timersRun }: { timersRun: boolean }) {
  await act(async () => setAppState("background"));
  // Native suspends JS timers in the background; a web tab keeps them running, throttled.
  if (timersRun) await advanceTo(time);
  else jest.setSystemTime(time);
  await act(async () => setAppState("active"));
  await flush();
}

/** The renderer leaves an immediate timer behind; past it, any timer left is the hook's boundary timer. */
function expectNoBoundaryTimer() {
  act(() => {
    jest.advanceTimersByTime(1);
  });
  expect(jest.getTimerCount()).toBe(0);
}

const overviewLoads = () => jest.mocked(loadHabitOverview).mock.calls.length;
const wirdLoads = () => jest.mocked(loadTodayWird).mock.calls.length;

beforeEach(() => {
  mockZone = "Asia/Amman|-180";
  jest.useFakeTimers();
  jest.setSystemTime(EVENING);
  jest.clearAllMocks();
  mockFocus.focused = true;
  mockFocus.listeners.clear();
  appStateListeners.clear();
  appStateRemovals = 0;
  appState.currentState = "active";
  jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
    appStateListeners.add(listener as (state: AppStateStatus) => void);
    return {
      remove: () => {
        appStateRemovals += 1;
        appStateListeners.delete(listener as (state: AppStateStatus) => void);
      },
    } as ReturnType<typeof AppState.addEventListener>;
  });
  jest.mocked(readDhuhrResolver).mockResolvedValue(NO_PRAYER_TIMES);
  jest.mocked(settleHabitDays).mockResolvedValue([]);
  // The overview stands in for "done today": it names the local day it was loaded for.
  jest
    .mocked(loadHabitOverview)
    .mockImplementation(async (_db, options) => ({ loadedFor: localDateOf(options?.now ?? new Date()) }) as never);
  jest
    .mocked(loadTodayWird)
    .mockImplementation(async (_db, now = new Date()) => ({ loadedFor: localDateOf(now), cards: [] }) as never);
  jest.mocked(countMistakeInbox).mockResolvedValue(0);
  jest.mocked(countDueRemediation).mockResolvedValue(0);
  jest.mocked(nextRemediationAt).mockResolvedValue(null);
  jest.mocked(monthlyCheckDueFor).mockResolvedValue(false);
  jest.mocked(countSecondLooks).mockResolvedValue({ due: 0, nextAt: null, offeredAt: null });
});

afterEach(() => {
  appState.currentState = mockedCurrentState;
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const loadedFor = (value: unknown) => (value as { loadedFor: string } | null | undefined)?.loadedFor;

describe("useHabitOverview across a day boundary", () => {
  it("reloads when the app returns to the foreground the next day, so yesterday's done state does not stay", async () => {
    const { result } = renderHook(() => useHabitOverview(db));
    await flush();
    expect(loadedFor(result.current.overview)).toBe("2026-11-14");
    await resumeAt(at(15, 7), { timersRun: false });
    expect(loadedFor(result.current.overview)).toBe("2026-11-15");
    expect(overviewLoads()).toBe(2);
  });

  it("reloads once when a boundary passed in the background, not for the boundary and the resume both", async () => {
    const { result } = renderHook(() => useHabitOverview(db));
    await flush();
    await resumeAt(at(15, 7), { timersRun: true });
    expect(loadedFor(result.current.overview)).toBe("2026-11-15");
    expect(overviewLoads()).toBe(2);
    expect(settleHabitDays).toHaveBeenCalledTimes(2);
  });

  it("reloads at local midnight while open, then at the 12:30 make-up cutoff without prayer times", async () => {
    const { result } = renderHook(() => useHabitOverview(db));
    await flush();
    await advanceTo(new Date(at(15, 0).getTime() - 1));
    expect(overviewLoads()).toBe(1);
    await advanceTo(at(15, 0));
    expect(overviewLoads()).toBe(2);
    expect(loadedFor(result.current.overview)).toBe("2026-11-15");
    await advanceTo(at(15, 12, 29));
    expect(overviewLoads()).toBe(2);
    await advanceTo(at(15, 12, 30));
    expect(overviewLoads()).toBe(3);
  });

  it("reloads at Dhuhr, read once per load from the saved prayer location", async () => {
    const dhuhr: DhuhrResolver = (date) => atLocalTime(date, 12 * 60 + 5);
    jest.mocked(readDhuhrResolver).mockResolvedValue(dhuhr);
    renderHook(() => useHabitOverview(db));
    await flush();
    await advanceTo(at(15, 0));
    expect(overviewLoads()).toBe(2);
    await advanceTo(at(15, 12, 5));
    expect(overviewLoads()).toBe(3);
    expect(readDhuhrResolver).toHaveBeenCalledTimes(3);
    expect(settleHabitDays).toHaveBeenLastCalledWith(db, expect.objectContaining({ dhuhr }));
    expect(loadHabitOverview).toHaveBeenLastCalledWith(db, expect.objectContaining({ dhuhr }));
  });

  it("leaves a screen behind another to reload on focus, not on resume", async () => {
    const { result } = renderHook(() => useHabitOverview(db));
    await flush();
    await act(async () => setFocused(false));
    await resumeAt(at(15, 7), { timersRun: false });
    expect(overviewLoads()).toBe(1);
    await act(async () => setFocused(true));
    await flush();
    expect(overviewLoads()).toBe(2);
    expect(loadedFor(result.current.overview)).toBe("2026-11-15");
  });

  it("reloads within a minute when the device changes time zone while the screen stays open", async () => {
    renderHook(() => useHabitOverview(db));
    await flush();
    const before = overviewLoads();
    // A minute with the same zone reloads nothing.
    await advanceTo(new Date(EVENING.getTime() + 60_000));
    expect(overviewLoads()).toBe(before);
    mockZone = "Asia/Tokyo|-540";
    await advanceTo(new Date(EVENING.getTime() + 120_000));
    expect(overviewLoads()).toBe(before + 1);
  });

  it("clears its timer and AppState listener on unmount", async () => {
    const { unmount } = renderHook(() => useHabitOverview(db));
    await flush();
    expect(appStateListeners.size).toBe(1);
    unmount();
    expect(appStateListeners.size).toBe(0);
    expect(appStateRemovals).toBeGreaterThan(0);
    expectNoBoundaryTimer();
    await advanceTo(at(15, 13));
    expect(overviewLoads()).toBe(1);
  });
});

describe("useTodayWird across a day boundary", () => {
  it("reloads when the app returns to the foreground the next day, so yesterday's empty list does not hide today's review", async () => {
    const { result } = renderHook(() => useTodayWird(db));
    await flush();
    expect(loadedFor(result.current.wird)).toBe("2026-11-14");
    await resumeAt(at(15, 7), { timersRun: true });
    expect(loadedFor(result.current.wird)).toBe("2026-11-15");
    expect(wirdLoads()).toBe(2);
  });

  it("reloads at local midnight while open, and not at the make-up cutoff", async () => {
    const { result } = renderHook(() => useTodayWird(db));
    await flush();
    await advanceTo(at(15, 0));
    expect(wirdLoads()).toBe(2);
    expect(loadedFor(result.current.wird)).toBe("2026-11-15");
    await advanceTo(at(15, 23, 59));
    expect(wirdLoads()).toBe(2);
    await advanceTo(at(16, 0));
    expect(wirdLoads()).toBe(3);
  });

  it("reloads when the next second look is offered, so Home's cue appears without a focus change (SBQ-03)", async () => {
    jest
      .mocked(countSecondLooks)
      .mockResolvedValueOnce({ due: 0, nextAt: at(14, 22, 20), offeredAt: at(14, 22) })
      .mockResolvedValue({ due: 1, nextAt: null, offeredAt: null });
    const { result } = renderHook(() => useTodayWird(db));
    await flush();
    expect(result.current.secondLooksDue).toBe(0);
    await advanceTo(at(14, 21, 59));
    expect(wirdLoads()).toBe(1);
    await advanceTo(at(14, 22));
    expect(wirdLoads()).toBe(2);
    expect(result.current.secondLooksDue).toBe(1);
  });

  it("reloads when a half page or seam on its 10-minute step comes due, and counts it as work left", async () => {
    jest.mocked(nextRemediationAt).mockResolvedValueOnce(at(14, 21, 10)).mockResolvedValue(null);
    jest.mocked(countDueRemediation).mockResolvedValueOnce(0).mockResolvedValue(1);
    const { result } = renderHook(() => useTodayWird(db));
    await flush();
    expect(result.current.remediationDue).toBe(0);
    await advanceTo(at(14, 21, 9));
    expect(wirdLoads()).toBe(1);
    await advanceTo(at(14, 21, 10));
    expect(wirdLoads()).toBe(2);
    expect(result.current.remediationDue).toBe(1);
  });

  it("tells the screen when a timer brings plan work due, so Home's Study button follows it (SPEC 3.1)", async () => {
    jest.mocked(nextRemediationAt).mockResolvedValueOnce(at(14, 21, 10)).mockResolvedValue(null);
    const onBoundary = jest.fn();
    renderHook(() => useTodayWird(db, { onBoundary }));
    await flush();
    expect(onBoundary).not.toHaveBeenCalled();
    await advanceTo(at(14, 21, 10));
    expect(onBoundary).toHaveBeenCalledTimes(1);
  });

  it("keeps the wird when the second-look count fails, with no cue", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    jest.mocked(countSecondLooks).mockRejectedValue(new Error("synthetic count failure"));
    const { result } = renderHook(() => useTodayWird(db));
    await flush();
    expect(loadedFor(result.current.wird)).toBe("2026-11-14");
    expect(result.current.secondLooksDue).toBe(0);
  });

  it("clears its timer and AppState listener on unmount", async () => {
    const { unmount } = renderHook(() => useTodayWird(db));
    await flush();
    unmount();
    expect(appStateListeners.size).toBe(0);
    expectNoBoundaryTimer();
    await advanceTo(at(16, 1));
    expect(wirdLoads()).toBe(1);
  });
});

describe("useLocalToday across a day boundary (Board)", () => {
  it("moves on to the new day at local midnight while the screen stays open", async () => {
    jest.setSystemTime(at(15, 23, 59));
    const { result } = renderHook(() => useLocalToday());
    expect(result.current).toBe(localDateOf(at(15, 12)));
    await advanceTo(at(16, 0, 1));
    expect(result.current).toBe(localDateOf(at(16, 12)));
  });

  it("moves on when the app returns from the background on another day", async () => {
    const { result } = renderHook(() => useLocalToday());
    await resumeAt(at(15, 9), { timersRun: false });
    expect(result.current).toBe(localDateOf(at(15, 12)));
  });

  it("clears its timer and AppState listener on unmount", async () => {
    const { unmount } = renderHook(() => useLocalToday());
    unmount();
    expect(appStateListeners.size).toBe(0);
    expectNoBoundaryTimer();
  });
});

/**
 * B3-FIX H1 (A54 b3): after "Done for now", Home showed the card and counts from before the session
 * for about 0.33 s, because Home stays mounted behind a session and only reloaded on focus. The
 * session end now reloads it once while it is still behind, after the end screen's held work.
 */
describe("a screen behind a session at the session end", () => {
  it("reloads the overview and today's wird once at the session end, not once per grade", async () => {
    renderHook(() => useHabitOverview(db));
    renderHook(() => useTodayWird(db));
    await flush();
    expect(overviewLoads()).toBe(1);
    expect(wirdLoads()).toBe(1);
    // A session is pushed over Home. Each grade is skipped while Home is behind it.
    await act(async () => setFocused(false));
    await act(async () => {
      emitReviewActivity();
      emitReviewActivity();
    });
    await flush();
    expect(overviewLoads()).toBe(1);
    expect(wirdLoads()).toBe(1);
    // The end screen shows. Its card holds background work; two end states coalesce into one reload.
    const releaseCard = holdBackgroundWork();
    await act(async () => {
      noteSessionEnded();
      noteSessionEnded();
    });
    await flush();
    expect(overviewLoads()).toBe(1);
    await act(async () => releaseCard());
    await flush();
    expect(overviewLoads()).toBe(2);
    expect(wirdLoads()).toBe(2);
    // B3-FIX D: Done brings Home back right after that reload, so its focus does not read again.
    await act(async () => setFocused(true));
    await flush();
    expect(overviewLoads()).toBe(2);
    expect(wirdLoads()).toBe(2);
  });

  it("reloads on focus after the session end when a change arrived behind it, or a minute passed (B3-FIX D)", async () => {
    renderHook(() => useHabitOverview(db));
    renderHook(() => useTodayWird(db));
    await flush();
    const behindSessionEnd = async () => {
      await act(async () => setFocused(false));
      await act(async () => noteSessionEnded());
      await flush();
    };
    // A grade after the session end's reload (Study more on the end screen) is a change it missed.
    await behindSessionEnd();
    expect(overviewLoads()).toBe(2);
    await act(async () => emitReviewActivity());
    await act(async () => setFocused(true));
    await flush();
    expect(overviewLoads()).toBe(3);
    expect(wirdLoads()).toBe(3);
    // Back more than a minute later: the user may have changed something elsewhere meanwhile.
    await behindSessionEnd();
    expect(overviewLoads()).toBe(4);
    await act(async () => {
      jest.advanceTimersByTime(61_000);
    });
    await act(async () => setFocused(true));
    await flush();
    expect(overviewLoads()).toBe(5);
    expect(wirdLoads()).toBe(5);
  });
});
