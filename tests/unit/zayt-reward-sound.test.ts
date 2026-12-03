import { act, createElement } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { ZaytRewardSound } from "@/components/habit/ZaytRewardSound";
import { presentRewardSound } from "@/lib/zayt/reward-sound";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let mockRecitation: { mainActive: boolean; session: object | null } | null = null;
jest.mock("@/lib/audio/ayah-audio", () => ({ useOptionalAyahAudio: () => mockRecitation }));

const mockAudio = jest.fn();
const mockPlay = jest.fn<Promise<boolean>, [string, string]>(async () => true);
const mockStop = jest.fn();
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

beforeEach(() => {
  jest.clearAllMocks();
  mockRecitation = null;
  mockAudio.mockResolvedValue({ ringerMode: 2, musicActive: false });
});
const flush = () => Promise.resolve();

it("plays a visible reward once and stops its own stream on leaving", async () => {
  const stop = presentRewardSound("new milestone", "glint", true);
  await flush();
  expect(mockPlay).toHaveBeenCalledWith("new milestone", "glint");
  stop?.();
  expect(mockStop).toHaveBeenCalledWith("new milestone");
  expect(presentRewardSound("new milestone", "glint", true)).toBeUndefined();
});

it.each([
  [0, false],
  [1, false],
  [2, true],
])("skips a reward in ringer mode %s with media active %s", async (ringerMode, musicActive) => {
  mockAudio.mockResolvedValue({ ringerMode, musicActive });
  presentRewardSound(`quiet-${ringerMode}`, "drop", true);
  await flush();
  expect(mockPlay).not.toHaveBeenCalled();
});

it("does not replay a muted reward when sounds or recitation state change", async () => {
  presentRewardSound("muted result", "drop", false);
  presentRewardSound("muted result", "drop", true);
  await flush();
  expect(mockAudio).not.toHaveBeenCalled();
  expect(mockPlay).not.toHaveBeenCalled();
});

it("drops a sound if the screen leaves before the native audio check returns", async () => {
  let answer!: (v: { ringerMode: number; musicActive: boolean }) => void;
  mockAudio.mockReturnValueOnce(
    new Promise((r) => {
      answer = r;
    }),
  );
  const stop = presentRewardSound("old route", "drop", true);
  stop?.();
  answer({ ringerMode: 2, musicActive: false });
  await flush();
  expect(mockPlay).not.toHaveBeenCalled();
});

describe("the reward on a result screen (ZaytRewardSound)", () => {
  const reward = (id: string) => createElement(ZaytRewardSound, { id, kind: "drop", enabled: true, shown: true });

  it("stays silent while recitation has a session or the main player is active", async () => {
    for (const [i, state] of [
      { mainActive: false, session: {} },
      { mainActive: true, session: null },
    ].entries()) {
      mockRecitation = state;
      let view!: ReactTestRenderer;
      await act(async () => {
        view = create(reward(`reciting-${i}`));
      });
      await act(flush);
      expect(mockAudio).not.toHaveBeenCalled();
      expect(mockPlay).not.toHaveBeenCalled();
      await act(async () => view.unmount());
    }
  });

  it("plays when nothing is reciting, and stops its own sound when recitation starts", async () => {
    mockRecitation = { mainActive: false, session: null };
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(reward("quiet result"));
    });
    await act(flush);
    expect(mockPlay).toHaveBeenCalledWith("quiet result", "drop");
    mockRecitation = { mainActive: false, session: {} };
    await act(async () => view.update(reward("quiet result")));
    expect(mockStop).toHaveBeenCalledWith("quiet result");
    expect(mockPlay).toHaveBeenCalledTimes(1);
    await act(async () => view.unmount());
  });
});
