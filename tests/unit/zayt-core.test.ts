import { act, createElement } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { ZaytRewardSound } from "@/components/habit/ZaytRewardSound";
import { completionPose } from "@/lib/zayt/expressions";
import { MOMENTS, POSTURES, TRICKS, zaytMoment } from "@/lib/zayt/machine";
import { presentRewardSound } from "@/lib/zayt/reward-sound";
import { deferred, flushMicrotasks } from "@/tests/jest/async";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let mockRecitation: { mainActive: boolean; session: object | null } | null = null;
const mockAudio = jest.fn();
const mockPlay = jest.fn<Promise<boolean>, [string, string]>(async () => true);
const mockStop = jest.fn();

jest.mock("@/lib/audio/ayah-audio", () => ({ useOptionalAyahAudio: () => mockRecitation }));
jest.mock("react-native", () => ({
  Platform: { OS: "android" },
  NativeModules: {
    HafizWidget: {
      audioContext: () => mockAudio(),
      playZaytSound: (...args: Parameters<typeof mockPlay>) => mockPlay(...args),
      stopZaytSound: (id: string) => mockStop(id),
    },
  },
}));

describe("Zayt state machine", () => {
  it("keeps each four-day group varied and never rerolls a completed day", () => {
    for (const start of [1, 5, 13, 101, 365, 1001]) {
      const days = [start, start + 1, start + 2, start + 3];
      expect(days.map(completionPose).sort()).toEqual(["beaming", "cherish", "content", "proud"]);
      expect(days.slice().reverse().map(completionPose).reverse()).toEqual(days.map(completionPose));
      expect(completionPose(start + 3)).not.toEqual(completionPose(start + 4));
    }
  });

  it("defines every posture and moment, maps first-week days 1..6, and applies growth beats on A07/A15", () => {
    expect(Object.keys(POSTURES)).toEqual(["rest", "warm", "wave", "eager", "sit", "shimmer", "milestone",
      "attentive", "focused", "sleepy", "content", "worried", "anxious", "panicked", "hopeful", "curious",
      "bashful", "balance", "proud", "cherish", "wistful", "startled", "flustered",
      "playful", "droopy", "peeking", "uneasy", "hourglass", "braced", "jolted", "dashing", "frazzled",
    ]);
    expect(Object.keys(MOMENTS)).toEqual(["A04", "A06", "A06b", "A06c", "A07", "A08", "A08s", "A10", "A11", "A15", "A17", "A20", "A21"]);
    expect(zaytMoment("A07", 7).clip).toBe("A07week");
    expect(zaytMoment("A07", 3).clip).toBe("A07");
    expect(zaytMoment("A11").pose).toBe("sit");
    expect(zaytMoment("A15").ms).toBeGreaterThan(zaytMoment("A07").ms);
    expect(zaytMoment("A07").ms).toBeGreaterThan(zaytMoment("A06").ms);

    expect([NaN, -1, 1, 2, 3, 4, 5, 6, 14].map((d) => zaytMoment("A20", d).trigger)).toEqual([
      "A20_1", "A20_1", "A20_1", "A20_2", "A20_3", "A20_4", "A20_5", "A20_6", "A20_6",
    ]);

    for (const [index, trick] of TRICKS.entries()) {
      for (const moment of ["A07", "A15"] as const) expect(zaytMoment(moment, 0, index + 1).trigger).toBe(`${moment}_${trick}`);
      expect(zaytMoment("A06", 0, index + 1).trigger).toBe("A06");
    }
    expect(zaytMoment("A07", 0, 0)).toMatchObject({ trigger: "A07", sparkle: 0 });
    expect(zaytMoment("A15", 0, 9)).toMatchObject({ trigger: "A15_splashCrown", sparkle: 1 });
    const colors = Array.from({ length: 25 }, (_, i) => zaytMoment("A15", 0, 9 + i).sparkle);
    expect(new Set(colors).size).toBe(colors.length);
    expect(Math.max(...colors)).toBeLessThan(5);
  });
});

describe("Zayt reward sound", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRecitation = null;
    mockAudio.mockResolvedValue({ ringerMode: 2, musicActive: false });
  });

  it("plays once, stops on leave, skips muted/cancelled rewards, and obeys ringer/media state", async () => {
    const stop = presentRewardSound("new milestone", "glint", true);
    await flushMicrotasks();
    expect(mockPlay).toHaveBeenCalledWith("new milestone", "glint");
    stop?.();
    expect(mockStop).toHaveBeenCalledWith("new milestone");
    expect(presentRewardSound("new milestone", "glint", true)).toBeUndefined();

    mockPlay.mockClear();
    for (const [ringerMode, musicActive] of [[0, false], [1, false], [2, true]] as const) {
      mockAudio.mockResolvedValue({ ringerMode, musicActive });
      presentRewardSound(`quiet-${ringerMode}`, "drop", true);
      await flushMicrotasks();
    }
    expect(mockPlay).not.toHaveBeenCalled();

    mockAudio.mockClear();
    presentRewardSound("muted result", "drop", false);
    presentRewardSound("muted result", "drop", true);
    await flushMicrotasks();
    expect(mockAudio).not.toHaveBeenCalled();
    expect(mockPlay).not.toHaveBeenCalled();

    const pending = deferred<{ ringerMode: number; musicActive: boolean }>();
    mockAudio.mockReturnValueOnce(pending.promise);
    const stopPending = presentRewardSound("old route", "drop", true);
    stopPending?.();
    pending.resolve({ ringerMode: 2, musicActive: false });
    await flushMicrotasks();
    expect(mockPlay).not.toHaveBeenCalled();
  });

  it("stays silent while reciting and stops when recitation starts (ZaytRewardSound)", async () => {
    const reward = (id: string) => createElement(ZaytRewardSound, { id, kind: "drop", enabled: true, shown: true });
    // React 19 logs a one-line deprecation notice on react-test-renderer.create(); suppress only that
    // message while letting genuine React errors surface.
    const originalConsoleError = console.error;
    const errorSpy = jest.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      if (typeof args[0] === "string" && args[0].includes("react-test-renderer is deprecated")) return;
      originalConsoleError(...args);
    });
    try {
      for (const [i, state] of [{ mainActive: false, session: {} }, { mainActive: true, session: null }].entries()) {
        mockRecitation = state;
        let view!: ReactTestRenderer;
        await act(async () => { view = create(reward(`reciting-${i}`)); });
        await act(() => flushMicrotasks());
        expect(mockAudio).not.toHaveBeenCalled();
        expect(mockPlay).not.toHaveBeenCalled();
        await act(async () => { view.unmount(); });
      }

      mockRecitation = { mainActive: false, session: null };
      let view!: ReactTestRenderer;
      await act(async () => { view = create(reward("quiet result")); });
      await act(() => flushMicrotasks());
      expect(mockPlay).toHaveBeenCalledWith("quiet result", "drop");
      mockRecitation = { mainActive: false, session: {} };
      await act(async () => { view.update(reward("quiet result")); });
      expect(mockStop).toHaveBeenCalledWith("quiet result");
      expect(mockPlay).toHaveBeenCalledTimes(1);
      await act(async () => { view.unmount(); });
    } finally {
      errorSpy.mockRestore();
    }
  });
});
