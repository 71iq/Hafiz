import { presentRewardSound } from "@/lib/zayt/reward-sound";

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
