import { AppState, type AppStateStatus } from "react-native";
import {
  holdBackgroundWork,
  holdSessionSettle,
  noteSessionEnded,
  runAfterHeldWork,
  settledFreshness,
  subscribeSessionSettled,
} from "@/lib/engagement/session-end-hold";

/**
 * GR2-03: the replan the last grade starts waits while the session end's card loads. Leaving the
 * foreground releases the hold at once, since the OS can freeze JS before the 20 s cap fires and a
 * replan that never ran leaves today's wird reminder in place.
 */
let listeners: ((state: AppStateStatus) => void)[] = [];

beforeEach(() => {
  jest.useFakeTimers();
  listeners = [];
  jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
    const entry = listener as (state: AppStateStatus) => void;
    listeners.push(entry);
    return {
      remove: () => (listeners = listeners.filter((other) => other !== entry)),
    } as ReturnType<typeof AppState.addEventListener>;
  });
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const emit = (state: AppStateStatus) => {
  for (const listener of [...listeners]) listener(state);
};

describe("session end hold", () => {
  it.each(["background", "inactive"] as const)("runs the queued replan when the app goes %s", (state) => {
    const rescheduleReminders = jest.fn();
    const releaseCard = holdBackgroundWork();
    const releaseOther = holdBackgroundWork();
    runAfterHeldWork(rescheduleReminders);
    emit("active");
    expect(rescheduleReminders).not.toHaveBeenCalled();

    emit(state);
    expect(rescheduleReminders).toHaveBeenCalledTimes(1);
    // Nothing is watched once no hold is left, and a late release from the card changes nothing.
    expect(listeners).toHaveLength(0);
    releaseCard();
    releaseOther();
    jest.advanceTimersByTime(20_000);
    expect(rescheduleReminders).toHaveBeenCalledTimes(1);
    const next = jest.fn();
    runAfterHeldWork(next);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("still waits for the card in the foreground and stops watching after the release", () => {
    const rescheduleReminders = jest.fn();
    const release = holdBackgroundWork();
    runAfterHeldWork(rescheduleReminders);
    jest.advanceTimersByTime(19_999);
    expect(rescheduleReminders).not.toHaveBeenCalled();
    release();
    expect(rescheduleReminders).toHaveBeenCalledTimes(1);
    expect(listeners).toHaveLength(0);
  });

  it("holds only the post-session refresh for the end screen's later reads (B3-FIX D)", () => {
    const replan = jest.fn();
    const refreshHome = jest.fn();
    const stop = subscribeSessionSettled(refreshHome);
    const releaseCard = holdBackgroundWork();
    const releaseReads = holdSessionSettle();
    runAfterHeldWork(replan);
    noteSessionEnded();
    releaseCard();
    // The card rendered: the replan starts, but Home's refresh waits for the end screen's reads.
    expect(replan).toHaveBeenCalledTimes(1);
    expect(refreshHome).not.toHaveBeenCalled();
    releaseReads();
    expect(refreshHome).toHaveBeenCalledTimes(1);
    // A settle hold also lets go when the app leaves the foreground.
    const releaseAgain = holdSessionSettle();
    noteSessionEnded();
    emit("background");
    expect(refreshHome).toHaveBeenCalledTimes(2);
    releaseAgain();
    stop();
  });

  it("lets one focus skip its reload, on the same day and within a minute of the refresh (B3-FIX D)", () => {
    jest.setSystemTime(new Date(2026, 11, 6, 23, 59, 0));
    const fresh = settledFreshness();
    expect(fresh.take()).toBe(false);
    fresh.mark();
    expect(fresh.take()).toBe(true);
    // Once only.
    expect(fresh.take()).toBe(false);
    fresh.mark();
    fresh.clear();
    expect(fresh.take()).toBe(false);
    // Past midnight the counts roll over, even within the minute.
    fresh.mark();
    jest.setSystemTime(new Date(2026, 11, 7, 0, 0, 10));
    expect(fresh.take()).toBe(false);
  });
});
