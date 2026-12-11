import React from "react";
import { act, render } from "@testing-library/react-native";
import {
  AUDIO_LOAD_TIMEOUT_MS,
  AyahAudioProvider,
  RECITER_PREVIEW_LIMIT_MS,
  useAyahAudio,
} from "@/lib/audio/ayah-audio";
import { isDefinitelyOffline } from "@/lib/audio/connectivity";
import { fetchQfAyahAudio } from "@/lib/quran-foundation/content";
import { deferred, flushMicrotasks } from "@/tests/jest/async";

type Status = { playing: boolean; isLoaded: boolean; didJustFinish: boolean };

const mockPlayer = {
  replace: jest.fn(),
  play: jest.fn(),
  pause: jest.fn(),
  seekTo: jest.fn(async () => undefined),
  setActiveForLockScreen: jest.fn(),
};
let mockStatus: Status = { playing: false, isLoaded: false, didJustFinish: false };
let mockRerenderStatus: (() => void) | null = null;

jest.mock("expo-audio", () => {
  const R = jest.requireActual<typeof import("react")>("react");
  return {
    setAudioModeAsync: jest.fn(async () => undefined),
    setIsAudioActiveAsync: jest.fn(async () => undefined),
    useAudioPlayer: () => mockPlayer,
    useAudioPlayerStatus: () => {
      const [, force] = R.useReducer((n: number) => n + 1, 0);
      mockRerenderStatus = force;
      return mockStatus;
    },
  };
});
jest.mock("@/lib/database/provider", () => {
  const db = { getFirstAsync: jest.fn(async () => ({ name_english: "Al-Baqarah", name_arabic: "البقرة" })) };
  return { useDatabase: () => db };
});
jest.mock("@/lib/quran-foundation/cache", () => ({
  readCachedAyahAudio: jest.fn(async () => null),
  writeCachedAyahAudio: jest.fn(async () => undefined),
}));
jest.mock("@/lib/audio/connectivity", () => ({ isDefinitelyOffline: jest.fn(async () => false) }));
jest.mock("@/lib/quran-foundation/content", () => ({
  QF_DEFAULT_RECITATION_ID: 7,
  fetchQfAyahAudio: jest.fn(),
}));

const fetchAudio = fetchQfAyahAudio as jest.Mock;
const offline = isDefinitelyOffline as jest.Mock;
const audioResponse = (surah: number, ayah: number, recitationId: number) => ({
  ok: true,
  recitationId,
  verseKey: `${surah}:${ayah}`,
  audio: { url: `https://audio.test/${recitationId}/${surah}-${ayah}.mp3` },
  fetchedAt: "2026-11-12T00:00:00.000Z",
});

let audio: ReturnType<typeof useAyahAudio>;
function Probe({ onAudio }: { onAudio: (value: ReturnType<typeof useAyahAudio>) => void }) {
  const value = useAyahAudio();
  React.useEffect(() => {
    onAudio(value);
  }, [onAudio, value]);
  return null;
}
const setStatus = (next: Partial<Status>) => {
  mockStatus = { ...mockStatus, ...next };
  act(() => {
    mockRerenderStatus?.();
  });
};
const captureAudio = (value: ReturnType<typeof useAyahAudio>) => {
  audio = value;
};
const renderProvider = () =>
  render(
    <AyahAudioProvider>
      <Probe onAudio={captureAudio} />
    </AyahAudioProvider>,
  );
const flush = async () => {
  await act(async () => {
    await flushMicrotasks(3);
  });
};

describe("audio session owner and range pause", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockStatus = { playing: false, isLoaded: false, didJustFinish: false };
    offline.mockResolvedValue(false);
    fetchAudio.mockImplementation(async (surah: number, ayah: number, recitationId: number) =>
      audioResponse(surah, ayah, recitationId),
    );
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("times out a slow source after 15 seconds and never starts the late answer", async () => {
    const late = deferred<unknown>();
    fetchAudio.mockImplementationOnce(() => late.promise);
    renderProvider();

    let result: unknown;
    act(() => {
      void audio.toggleAyah(2, 255, 7).then((v) => {
        result = v;
      });
    });
    await flush();
    expect(audio.session).toMatchObject({ kind: "single", status: "loading" });
    expect(audio.getAyahState(2, 255, 7).loading).toBe(true);

    await act(async () => {
      jest.advanceTimersByTime(AUDIO_LOAD_TIMEOUT_MS);
    });
    await flush();
    expect(result).toEqual({ ok: false, failure: "playback", code: undefined });
    expect(audio.session).toMatchObject({ status: "error", failure: "playback" });
    expect(audio.getAyahState(2, 255, 7).loading).toBe(false);

    await act(async () => {
      late.resolve(audioResponse(2, 255, 7));
    });
    await flush();
    expect(mockPlayer.replace).not.toHaveBeenCalled();
  });

  it("times out a player that never loads the file and offers Retry", async () => {
    renderProvider();
    act(() => {
      void audio.toggleAyah(2, 255, 7);
    });
    await flush();
    expect(mockPlayer.replace).toHaveBeenCalledTimes(1);

    await act(async () => {
      jest.advanceTimersByTime(AUDIO_LOAD_TIMEOUT_MS);
    });
    await flush();
    expect(audio.session?.status).toBe("error");

    setStatus({ isLoaded: true, playing: true });
    expect(audio.session?.status).toBe("error");
    setStatus({ isLoaded: false, playing: false });

    act(() => {
      void audio.retry();
    });
    await flush();
    expect(mockPlayer.replace).toHaveBeenCalledTimes(2);
    expect(audio.session?.status).toBe("loading");
    setStatus({ isLoaded: true, playing: true });
    expect(audio.session?.status).toBe("playing");
  });

  it("tells offline, unavailable source, and player failures apart", async () => {
    renderProvider();
    let result: unknown;

    offline.mockResolvedValueOnce(true);
    await act(async () => {
      result = await audio.toggleAyah(1, 1, 7);
    });
    expect(result).toMatchObject({ ok: false, failure: "offline" });
    expect(fetchAudio).not.toHaveBeenCalled();

    fetchAudio.mockResolvedValueOnce({ ok: false, code: "not_configured", message: "" });
    await act(async () => {
      result = await audio.toggleAyah(1, 2, 99);
    });
    expect(result).toMatchObject({ ok: false, failure: "unavailable" });

    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    fetchAudio.mockRejectedValueOnce(new Error("boom"));
    await act(async () => {
      result = await audio.toggleAyah(1, 3, 7);
    });
    warnSpy.mockRestore();
    expect(result).toMatchObject({ ok: false, failure: "playback" });
    expect(mockPlayer.replace).not.toHaveBeenCalled();
  });

  it("stopping while a file loads keeps it from starting", async () => {
    const late = deferred<unknown>();
    fetchAudio.mockImplementationOnce(() => late.promise);
    renderProvider();
    act(() => {
      void audio.toggleAyah(2, 255, 7);
    });
    await flush();
    act(() => {
      audio.stop();
    });
    expect(audio.session).toBeNull();
    await act(async () => {
      late.resolve(audioResponse(2, 255, 7));
    });
    await flush();
    expect(mockPlayer.replace).not.toHaveBeenCalled();
  });

  it("keeps one playback: single ayah replaces range and range replaces single ayah", async () => {
    renderProvider();
    await act(async () => {
      await audio.playRange({ ayahs: [{ surah: 1, ayah: 1 }, { surah: 1, ayah: 2 }], recitationId: 7 });
    });
    setStatus({ isLoaded: true, playing: true });
    expect(audio.session).toMatchObject({ kind: "range", status: "playing" });
    expect(audio.rangeState.active).toBe(true);
    expect(audio.mainActive).toBe(true);

    act(() => {
      void audio.toggleAyah(2, 255, 7);
    });
    await flush();
    expect(audio.rangeState.active).toBe(false);
    expect(audio.session).toMatchObject({ kind: "single", target: { surah: 2, ayah: 255 } });
    expect(mockPlayer.replace).toHaveBeenLastCalledWith({ uri: "https://audio.test/7/2-255.mp3" });

    await act(async () => {
      await audio.playRange({ ayahs: [{ surah: 3, ayah: 1 }], recitationId: 7 });
    });
    expect(audio.session).toMatchObject({ kind: "range", target: { surah: 3, ayah: 1 } });
    expect(audio.getAyahState(2, 255, 7).active).toBe(false);
    expect(mockPlayer.replace).toHaveBeenCalledTimes(3);
  });

  it("titles lock screen controls with the surah name, reciter, and Hafiz", async () => {
    renderProvider();
    act(() => {
      void audio.toggleAyah(2, 255, 6);
    });
    await flush();
    expect(mockPlayer.setActiveForLockScreen).toHaveBeenCalledWith(true, {
      title: "Al-Baqarah 2:255",
      artist: "Mahmoud Khalil Al-Husary",
      albumTitle: "Hafiz",
    });
  });

  it("refuses a reciter preview while a recitation runs and caps a preview at ten seconds", async () => {
    renderProvider();
    await act(async () => {
      await audio.playRange({ ayahs: [{ surah: 1, ayah: 1 }], recitationId: 7 });
    });
    let result: unknown;
    await act(async () => {
      result = await audio.previewReciter(3);
    });
    expect(result).toEqual({ ok: false, failure: "busy" });
    expect(mockPlayer.replace).toHaveBeenCalledTimes(1);

    act(() => {
      audio.stop();
    });
    act(() => {
      void audio.previewReciter(3);
    });
    await flush();
    expect(mockPlayer.replace).toHaveBeenLastCalledWith({ uri: "https://audio.test/3/1-1.mp3" });
    expect(audio.session).toMatchObject({ kind: "preview" });
    expect(audio.mainActive).toBe(false);
    expect(audio.getAyahState(1, 1, 3).active).toBe(false);
    expect(mockPlayer.setActiveForLockScreen.mock.calls.filter(([active]) => active === true)).toHaveLength(1);

    setStatus({ isLoaded: true, playing: true });
    await act(async () => {
      jest.advanceTimersByTime(RECITER_PREVIEW_LIMIT_MS);
    });
    expect(audio.session).toBeNull();
    expect(mockPlayer.pause).toHaveBeenCalled();
  });

  it("marks a range paused when the player stops outside the app and resumes in place", async () => {
    renderProvider();
    await act(async () => {
      await audio.playRange({ ayahs: [{ surah: 1, ayah: 1 }, { surah: 1, ayah: 2 }], recitationId: 7 });
    });
    setStatus({ isLoaded: true, playing: true });
    setStatus({ playing: false });
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    expect(audio.rangeState.paused).toBe(true);
    expect(audio.session?.status).toBe("paused");

    mockPlayer.play.mockClear();
    act(() => {
      audio.togglePause();
    });
    expect(mockPlayer.play).toHaveBeenCalledTimes(1);
    expect(mockPlayer.replace).toHaveBeenCalledTimes(1);
  });

  it("pausing in the gap between ayahs holds the next ayah until resume", async () => {
    renderProvider();
    await act(async () => {
      await audio.playRange({ ayahs: [{ surah: 1, ayah: 1 }, { surah: 1, ayah: 2 }], delayMs: 1000 });
    });
    expect(mockPlayer.replace).toHaveBeenLastCalledWith({ uri: "https://audio.test/7/1-1.mp3" });

    setStatus({ playing: false, isLoaded: true, didJustFinish: true });
    setStatus({ didJustFinish: false });
    act(() => {
      audio.togglePause();
    });
    expect(audio.rangeState.paused).toBe(true);

    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    expect(mockPlayer.replace).toHaveBeenCalledTimes(1);

    await act(async () => {
      audio.togglePause();
    });
    expect(audio.rangeState.paused).toBe(false);
    expect(mockPlayer.replace).toHaveBeenLastCalledWith({ uri: "https://audio.test/7/1-2.mp3" });
  });

  it("pausing mid-ayah resumes the same ayah in place", async () => {
    renderProvider();
    await act(async () => {
      await audio.playRange({ ayahs: [{ surah: 1, ayah: 1 }, { surah: 1, ayah: 2 }] });
    });
    setStatus({ playing: true, isLoaded: true });

    act(() => {
      audio.togglePause();
    });
    expect(mockPlayer.pause).toHaveBeenCalled();
    setStatus({ playing: false });

    mockPlayer.play.mockClear();
    act(() => {
      audio.togglePause();
    });
    expect(mockPlayer.play).toHaveBeenCalledTimes(1);
    expect(mockPlayer.replace).toHaveBeenCalledTimes(1);
  });

  it("does not resume playback when stopped while seekTo(0) is in flight after finishing", async () => {
    renderProvider();
    await act(async () => {
      await audio.playRange({ ayahs: [{ surah: 1, ayah: 1 }, { surah: 1, ayah: 2 }], delayMs: 1000 });
    });
    setStatus({ playing: false, isLoaded: true, didJustFinish: true });

    let finishSeek!: () => void;
    mockPlayer.seekTo.mockImplementationOnce(
      () => new Promise<undefined>((resolve) => (finishSeek = () => resolve(undefined))),
    );
    mockPlayer.play.mockClear();

    let togglePromise!: Promise<unknown>;
    act(() => {
      togglePromise = audio.toggleAyah(1, 1);
    });
    act(() => {
      audio.stop();
    });
    await act(async () => {
      finishSeek();
      await togglePromise;
    });
    expect(mockPlayer.play).not.toHaveBeenCalled();
  });
});
