import { FIRST_VISIT_PAUSE_MS, firstVisitEndTracker } from "@/lib/engagement/onboarding";

describe("the first visit's end (M-13, M-14)", () => {
  let clock = 0;
  const now = () => new Date(clock);
  const advance = (ms: number) => {
    clock += ms;
    jest.advanceTimersByTime(ms);
  };

  beforeEach(() => {
    jest.useFakeTimers();
    clock = Date.parse("2026-12-01T08:00:00.000Z");
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("ignores a permission dialog's short pause during setup", () => {
    const ends: Date[] = [];
    const tracker = firstVisitEndTracker((at) => ends.push(at), now);
    // Android pauses the activity for the location dialog and AppState reports background.
    tracker.onChange("background");
    advance(4_000);
    tracker.onChange("active");
    advance(FIRST_VISIT_PAUSE_MS * 2);
    expect(ends).toEqual([]);
  });

  it("ends the visit at the moment the app left once it stays away", () => {
    const ends: Date[] = [];
    const tracker = firstVisitEndTracker((at) => ends.push(at), now);
    advance(60_000);
    const left = now();
    tracker.onChange("background");
    advance(FIRST_VISIT_PAUSE_MS);
    expect(ends).toEqual([left]);
    // The return after the timer reports nothing more.
    tracker.onChange("active");
    expect(ends).toEqual([left]);
  });

  it("ends it on return when the timer did not run in the background", () => {
    const ends: Date[] = [];
    const tracker = firstVisitEndTracker((at) => ends.push(at), now);
    const left = now();
    tracker.onChange("background");
    // iOS suspends timers: the clock moves on without them firing.
    clock += FIRST_VISIT_PAUSE_MS + 1_000;
    tracker.onChange("active");
    expect(ends).toEqual([left]);
    tracker.stop();
    jest.runOnlyPendingTimers();
    expect(ends).toEqual([left]);
  });

  it("keeps the first moment it left across repeated background events, and stop cancels", () => {
    const ends: Date[] = [];
    const tracker = firstVisitEndTracker((at) => ends.push(at), now);
    const left = now();
    tracker.onChange("background");
    advance(1_000);
    tracker.onChange("background");
    tracker.onChange("inactive");
    advance(FIRST_VISIT_PAUSE_MS);
    expect(ends).toEqual([left]);

    const stopped = firstVisitEndTracker((at) => ends.push(at), now);
    stopped.onChange("background");
    stopped.stop();
    advance(FIRST_VISIT_PAUSE_MS * 2);
    expect(ends).toEqual([left]);
  });
});
