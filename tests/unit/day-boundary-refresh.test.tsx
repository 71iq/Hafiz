import { act, renderHook } from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";
import type { AppDatabase } from "@/lib/database/types";
import type { DhuhrResolver } from "@/lib/habit/cutoff";
import { FIRST_VISIT_PAUSE_MS, firstVisitEndTracker } from "@/lib/engagement/onboarding";
import { holdBackgroundWork, noteSessionEnded } from "@/lib/engagement/session-end-hold";
import { emitReviewActivity } from "@/lib/fsrs/review-events";
import { atLocalTime, localDateOf } from "@/lib/habit/dates";
import { loadHabitOverview, settleHabitDays } from "@/lib/habit/queries";
import { createActiveClock, useActiveClock } from "@/lib/habit/use-active-clock";
import { useLocalToday } from "@/lib/habit/use-day-boundary";
import { useHabitOverview } from "@/lib/habit/use-habit-overview";
import { countMistakeInbox } from "@/lib/hifz/errors";
import { loadTodayWird } from "@/lib/hifz/pages";
import { monthlyCheckDueFor } from "@/lib/hifz/progress";
import { countDueRemediation, nextRemediationAt } from "@/lib/hifz/remediation";
import { countSecondLooks } from "@/lib/hifz/memorize";
import { useTodayWird } from "@/lib/hifz/use-today-wird";
import { readDhuhrResolver } from "@/lib/prayer/settings";

const mockFocus = {
  focused: true,
  effectListeners: new Set<(focused: boolean) => void>(),
  storeListeners: new Set<() => void>(),
};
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
        mockFocus.effectListeners.add(apply);
        return () => {
          mockFocus.effectListeners.delete(apply);
          cleanup?.();
        };
      }, [effect]);
    },
    useIsFocused: () =>
      React.useSyncExternalStore(
        (listener: () => void) => {
          mockFocus.storeListeners.add(listener);
          return () => mockFocus.storeListeners.delete(listener);
        },
        () => mockFocus.focused,
      ),
  };
});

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
const EVENING = new Date(2026, 10, 14, 21, 0);
const at = (day: number, hours: number, minutes = 0) => new Date(2026, 10, day, hours, minutes);
const MINUTE = 60_000;

const appStateListeners = new Set<(state: AppStateStatus) => void>();
let appStateRemovals = 0;
let addListenerSpy: jest.SpyInstance;
const appState = AppState as { currentState: unknown };
const mockedCurrentState = appState.currentState;

function setAppState(state: AppStateStatus) {
  appState.currentState = state;
  for (const listener of [...appStateListeners]) listener(state);
}
function setFocused(focused: boolean) {
  mockFocus.focused = focused;
  for (const listener of [...mockFocus.effectListeners]) listener(focused);
  for (const listener of [...mockFocus.storeListeners]) listener();
}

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

async function resumeAt(time: Date, { timersRun }: { timersRun: boolean }) {
  await act(async () => {
    setAppState("background");
  });
  if (timersRun) await advanceTo(time);
  else jest.setSystemTime(time);
  await act(async () => {
    setAppState("active");
  });
  await flush();
}

function expectNoBoundaryTimer() {
  act(() => {
    jest.advanceTimersByTime(1);
  });
  expect(jest.getTimerCount()).toBe(0);
}

const overviewLoads = () => jest.mocked(loadHabitOverview).mock.calls.length;
const wirdLoads = () => jest.mocked(loadTodayWird).mock.calls.length;
const loadedFor = (value: unknown) => (value as { loadedFor: string } | null | undefined)?.loadedFor;

beforeEach(() => {
  mockZone = "Asia/Amman|-180";
  jest.useFakeTimers();
  jest.setSystemTime(EVENING);
  jest.clearAllMocks();
  mockFocus.focused = true;
  mockFocus.effectListeners.clear();
  mockFocus.storeListeners.clear();
  appStateListeners.clear();
  appStateRemovals = 0;
  appState.currentState = "active";
  addListenerSpy = jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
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

describe("useHabitOverview across a day boundary", () => {
  it.each([false, true])("reloads once on next-day foreground resume (timersRun=%s)", async (timersRun) => {
    const { result } = renderHook(() => useHabitOverview(db));
    await flush();
    expect(loadedFor(result.current.overview)).toBe("2026-11-14");
    await resumeAt(at(15, 7), { timersRun });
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

  it("leaves a blurred screen to reload on focus, reloads on time-zone change, and cleans up on unmount", async () => {
    const { result, unmount } = renderHook(() => useHabitOverview(db));
    await flush();
    await act(async () => {
      setFocused(false);
    });
    await resumeAt(at(15, 7), { timersRun: false });
    expect(overviewLoads()).toBe(1);
    await act(async () => {
      setFocused(true);
    });
    await flush();
    expect(overviewLoads()).toBe(2);
    expect(loadedFor(result.current.overview)).toBe("2026-11-15");

    const beforeZone = overviewLoads();
    await advanceTo(new Date(Date.now() + MINUTE));
    expect(overviewLoads()).toBe(beforeZone);
    mockZone = "Asia/Tokyo|-540";
    await advanceTo(new Date(Date.now() + MINUTE));
    expect(overviewLoads()).toBe(beforeZone + 1);

    const loadsBeforeUnmount = overviewLoads();
    expect(appStateListeners.size).toBe(1);
    unmount();
    expect(appStateListeners.size).toBe(0);
    expect(appStateRemovals).toBeGreaterThan(0);
    expectNoBoundaryTimer();
    await advanceTo(at(16, 13));
    expect(overviewLoads()).toBe(loadsBeforeUnmount);
  });
});

describe("useTodayWird and useLocalToday across boundaries", () => {
  it("reloads on next-day foreground resume, at local midnight (not cutoff), and cleans up on unmount", async () => {
    const { result, unmount } = renderHook(() => useTodayWird(db));
    await flush();
    expect(loadedFor(result.current.wird)).toBe("2026-11-14");
    await resumeAt(at(15, 7), { timersRun: true });
    expect(loadedFor(result.current.wird)).toBe("2026-11-15");
    expect(wirdLoads()).toBe(2);
    await advanceTo(at(15, 23, 59));
    expect(wirdLoads()).toBe(2);
    await advanceTo(at(16, 0));
    expect(wirdLoads()).toBe(3);
    unmount();
    expect(appStateListeners.size).toBe(0);
    expectNoBoundaryTimer();
    await advanceTo(at(17, 1));
    expect(wirdLoads()).toBe(3);
  });

  it("reloads when a second look (SBQ-03) or 10-minute remediation comes due, invokes onBoundary (SPEC 3.1), and tolerates count errors", async () => {
    jest
      .mocked(countSecondLooks)
      .mockResolvedValueOnce({ due: 0, nextAt: at(14, 22, 20), offeredAt: at(14, 22) })
      .mockResolvedValue({ due: 1, nextAt: null, offeredAt: null });
    const sl = renderHook(() => useTodayWird(db));
    await flush();
    expect(sl.result.current.secondLooksDue).toBe(0);
    await advanceTo(at(14, 21, 59));
    expect(wirdLoads()).toBe(1);
    await advanceTo(at(14, 22));
    expect(wirdLoads()).toBe(2);
    expect(sl.result.current.secondLooksDue).toBe(1);
    sl.unmount();

    jest.setSystemTime(EVENING);
    jest.mocked(loadTodayWird).mockClear();
    jest.mocked(nextRemediationAt).mockResolvedValueOnce(at(14, 21, 10)).mockResolvedValue(null);
    jest.mocked(countDueRemediation).mockResolvedValueOnce(0).mockResolvedValue(1);
    const onBoundary = jest.fn();
    const rem = renderHook(() => useTodayWird(db, { onBoundary }));
    await flush();
    expect(rem.result.current.remediationDue).toBe(0);
    expect(onBoundary).not.toHaveBeenCalled();
    await advanceTo(at(14, 21, 9));
    expect(wirdLoads()).toBe(1);
    await advanceTo(at(14, 21, 10));
    expect(wirdLoads()).toBe(2);
    expect(rem.result.current.remediationDue).toBe(1);
    expect(onBoundary).toHaveBeenCalledTimes(1);
    rem.unmount();

    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    jest.mocked(countSecondLooks).mockRejectedValue(new Error("synthetic count failure"));
    const failed = renderHook(() => useTodayWird(db));
    await flush();
    expect(loadedFor(failed.result.current.wird)).toBe("2026-11-14");
    expect(failed.result.current.secondLooksDue).toBe(0);
    failed.unmount();
  });

  it("useLocalToday updates at local midnight and foreground resume, and cleans up on unmount", async () => {
    jest.setSystemTime(at(15, 23, 59));
    const mid = renderHook(() => useLocalToday());
    expect(mid.result.current).toBe(localDateOf(at(15, 12)));
    await advanceTo(at(16, 0, 1));
    expect(mid.result.current).toBe(localDateOf(at(16, 12)));
    mid.unmount();

    jest.setSystemTime(EVENING);
    const res = renderHook(() => useLocalToday());
    await resumeAt(at(15, 9), { timersRun: false });
    expect(res.result.current).toBe(localDateOf(at(15, 12)));
    res.unmount();
    expect(appStateListeners.size).toBe(0);
    expectNoBoundaryTimer();
  });
});

describe("a screen behind a session at the session end (B3-FIX H1/D)", () => {
  it("coalesces reloads after held work and skips redundant focus reload unless activity or >1m intervened", async () => {
    renderHook(() => useHabitOverview(db));
    renderHook(() => useTodayWird(db));
    await flush();
    expect(overviewLoads()).toBe(1);
    expect(wirdLoads()).toBe(1);

    await act(async () => {
      setFocused(false);
    });
    await act(async () => {
      emitReviewActivity();
      emitReviewActivity();
    });
    await flush();
    expect(overviewLoads()).toBe(1);
    expect(wirdLoads()).toBe(1);

    const releaseCard = holdBackgroundWork();
    await act(async () => {
      noteSessionEnded();
      noteSessionEnded();
    });
    await flush();
    expect(overviewLoads()).toBe(1);
    await act(async () => {
      releaseCard();
    });
    await flush();
    expect(overviewLoads()).toBe(2);
    expect(wirdLoads()).toBe(2);

    await act(async () => {
      setFocused(true);
    });
    await flush();
    expect(overviewLoads()).toBe(2);
    expect(wirdLoads()).toBe(2);

    const behindSessionEnd = async () => {
      await act(async () => {
        setFocused(false);
      });
      await act(async () => {
        noteSessionEnded();
      });
      await flush();
    };
    await behindSessionEnd();
    expect(overviewLoads()).toBe(3);
    await act(async () => {
      emitReviewActivity();
    });
    await act(async () => {
      setFocused(true);
    });
    await flush();
    expect(overviewLoads()).toBe(4);
    expect(wirdLoads()).toBe(4);

    await behindSessionEnd();
    expect(overviewLoads()).toBe(5);
    await act(async () => {
      jest.advanceTimersByTime(61_000);
    });
    await act(async () => {
      setFocused(true);
    });
    await flush();
    expect(overviewLoads()).toBe(6);
    expect(wirdLoads()).toBe(6);
  });
});

describe("createActiveClock and useActiveClock", () => {
  it("tracks running, paused, duplicate transitions, starts-paused, resets, explicit instants, and Date.now default", () => {
    let time = 1_000_000;
    const now = () => time;

    const c = createActiveClock({ now });
    time += 2 * MINUTE;
    expect(c.elapsedMs()).toBe(2 * MINUTE);
    c.pause();
    time += 6 * MINUTE;
    c.pause();
    expect(c.elapsedMs()).toBe(2 * MINUTE);
    c.resume();
    time += MINUTE;
    c.resume();
    time += MINUTE;
    expect(c.elapsedMs()).toBe(4 * MINUTE);

    const paused = createActiveClock({ now, running: false });
    time += 5 * MINUTE;
    expect(paused.elapsedMs()).toBe(0);
    paused.resume();
    time += MINUTE;
    expect(paused.elapsedMs()).toBe(MINUTE);

    const r1 = createActiveClock({ now });
    time += 4 * MINUTE;
    r1.reset();
    expect(r1.elapsedMs()).toBe(0);
    time += MINUTE;
    expect(r1.elapsedMs()).toBe(MINUTE);

    const r2 = createActiveClock({ now });
    time += 4 * MINUTE;
    r2.pause();
    time += MINUTE;
    r2.reset();
    time += 6 * MINUTE;
    expect(r2.elapsedMs()).toBe(0);
    r2.resume();
    time += MINUTE;
    expect(r2.elapsedMs()).toBe(MINUTE);

    const explicit = createActiveClock({ now });
    time += MINUTE;
    explicit.pause();
    time += 6 * MINUTE;
    explicit.resume();
    const reviewedAt = time + 2 * MINUTE;
    time = reviewedAt + 500;
    expect(explicit.elapsedMs(reviewedAt)).toBe(3 * MINUTE);
    expect(explicit.elapsedMs(reviewedAt - 10 * MINUTE)).toBe(MINUTE);

    const scripted = createActiveClock({ now, running: false });
    scripted.resume(time - 2 * MINUTE);
    scripted.pause(time - MINUTE);
    expect(scripted.elapsedMs()).toBe(MINUTE);
    scripted.reset(time);
    scripted.resume(time);
    expect(scripted.elapsedMs(time + MINUTE)).toBe(MINUTE);

    const spy = jest.spyOn(Date, "now").mockReturnValue(5_000);
    try {
      const def = createActiveClock();
      spy.mockReturnValue(9_000);
      expect(def.elapsedMs()).toBe(4_000);
    } finally {
      spy.mockRestore();
    }
  });

  const step = (ms: number) => jest.setSystemTime(Date.now() + ms);

  it("pauses on background/inactive/blur, respects initial state, keeps identity, and tolerates missing AppState subscription", () => {
    const a = renderHook(() => useActiveClock());
    step(MINUTE);
    act(() => {
      setAppState("background");
    });
    step(6 * MINUTE);
    act(() => {
      setAppState("active");
    });
    step(2 * MINUTE);
    expect(a.result.current.elapsedMs()).toBe(3 * MINUTE);
    act(() => {
      setAppState("inactive");
    });
    step(6 * MINUTE);
    act(() => {
      setAppState("active");
    });
    step(MINUTE);
    expect(a.result.current.elapsedMs()).toBe(4 * MINUTE);

    act(() => {
      setFocused(false);
    });
    step(2 * MINUTE);
    act(() => {
      setAppState("background");
    });
    act(() => {
      setAppState("active");
    });
    step(4 * MINUTE);
    act(() => {
      setFocused(true);
    });
    step(2 * MINUTE);
    expect(a.result.current.elapsedMs()).toBe(6 * MINUTE);
    const clock = a.result.current;
    a.rerender({});
    expect(a.result.current).toBe(clock);
    a.unmount();
    expect(appStateListeners.size).toBe(0);
    expect(appStateRemovals).toBeGreaterThan(0);

    appState.currentState = "background";
    const bg = renderHook(() => useActiveClock());
    step(6 * MINUTE);
    expect(bg.result.current.elapsedMs()).toBe(0);
    act(() => {
      setAppState("active");
    });
    step(MINUTE);
    expect(bg.result.current.elapsedMs()).toBe(MINUTE);
    bg.unmount();

    mockFocus.focused = false;
    const blurred = renderHook(() => useActiveClock());
    step(6 * MINUTE);
    expect(blurred.result.current.elapsedMs()).toBe(0);
    act(() => {
      setFocused(true);
    });
    step(MINUTE);
    expect(blurred.result.current.elapsedMs()).toBe(MINUTE);
    blurred.unmount();

    addListenerSpy.mockReturnValueOnce(undefined as never);
    const web = renderHook(() => useActiveClock());
    step(MINUTE);
    expect(web.result.current.elapsedMs()).toBe(MINUTE);
    expect(() => web.unmount()).not.toThrow();
  });
});

describe("the first visit's end (M-13, M-14)", () => {
  it("ignores short pauses, records leave time on timeout or suspended return, deduplicates background events, and cancels on stop", () => {
    let clock = Date.parse("2026-12-01T08:00:00.000Z");
    const now = () => new Date(clock);
    const advance = (ms: number) => {
      clock += ms;
      jest.advanceTimersByTime(ms);
    };

    const shortEnds: Date[] = [];
    const t1 = firstVisitEndTracker((t) => shortEnds.push(t), now);
    t1.onChange("background");
    advance(4_000);
    t1.onChange("active");
    advance(FIRST_VISIT_PAUSE_MS * 2);
    expect(shortEnds).toEqual([]);

    const stayEnds: Date[] = [];
    const t2 = firstVisitEndTracker((t) => stayEnds.push(t), now);
    advance(MINUTE);
    const left2 = now();
    t2.onChange("background");
    advance(FIRST_VISIT_PAUSE_MS);
    expect(stayEnds).toEqual([left2]);
    t2.onChange("active");
    expect(stayEnds).toEqual([left2]);

    const iosEnds: Date[] = [];
    const t3 = firstVisitEndTracker((t) => iosEnds.push(t), now);
    const left3 = now();
    t3.onChange("background");
    clock += FIRST_VISIT_PAUSE_MS + 1_000;
    t3.onChange("active");
    expect(iosEnds).toEqual([left3]);
    t3.stop();
    jest.runOnlyPendingTimers();
    expect(iosEnds).toEqual([left3]);

    const repeatEnds: Date[] = [];
    const t4 = firstVisitEndTracker((t) => repeatEnds.push(t), now);
    const left4 = now();
    t4.onChange("background");
    advance(1_000);
    t4.onChange("background");
    t4.onChange("inactive");
    advance(FIRST_VISIT_PAUSE_MS);
    expect(repeatEnds).toEqual([left4]);

    const stopped = firstVisitEndTracker((t) => repeatEnds.push(t), now);
    stopped.onChange("background");
    stopped.stop();
    advance(FIRST_VISIT_PAUSE_MS * 2);
    expect(repeatEnds).toEqual([left4]);
  });
});
