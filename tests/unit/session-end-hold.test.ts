import { AppState, type AppStateStatus } from "react-native";
import { holdBackgroundWork, runAfterHeldWork } from "@/lib/engagement/session-end-hold";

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
});
