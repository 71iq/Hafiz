import React from "react";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react-native";
import { Image } from "expo-image";
import { AppState, StyleSheet } from "react-native";
import { SessionHabitCards, sessionZayt } from "@/components/habit/SessionHabitCards";
import { ZaytAnimation } from "@/components/habit/ZaytAnimation";
import { ZaytSettingsSection } from "@/components/habit/ZaytSettingsSection";
import { avatarInitial } from "@/components/profile/ProfileAvatar";
import type { AppDatabase } from "@/lib/database/types";
import { readEngagementLog } from "@/lib/engagement/log";
import { addDays, localDateOf } from "@/lib/habit/dates";
import * as habitQueries from "@/lib/habit/queries";
import { parseHabitSettings, readHabitSettings } from "@/lib/habit/settings";
import { emitHabitChanged } from "@/lib/habit/use-habit-overview";
import { strings } from "@/lib/i18n/strings";
import { isZaytPresented, resetZaytPresentationsForTests, useZaytLifetimeTier } from "@/lib/zayt/presentation";
import { openOutboxDatabase } from "@/tests/jest/outbox-sqlite";
import { SE_TODAY, seContext, seOverview, seResult, seRun } from "@/tests/jest/session-end-fixture";

let mockDark = false;
let mockReduceMotion = false;
let mockMotionAllowed = true;
let mockLoadFailure = false;
let mockDelayFrame = false;
let mockHoldPoster = false;
let mockAdvanceFrame: (() => void) | undefined;
let mockEnd: (() => void) | undefined;
let mockPrefs = parseHabitSettings(new Map());
const mockScene = jest.fn<void, [import("@/components/zayt/rig-types").ZaytScene]>();
const mockRewardSound = jest.fn<null, [{ id: string; kind: string; enabled: boolean; shown: boolean }]>(() => null);

jest.mock("@/components/zayt/ZaytRig", () => ({
  __esModule: true,
  default: function MockRig(props: import("@/components/zayt/rig-types").ZaytRigProps) {
    const ReactMod = require("react") as typeof import("react");
    const { scene, onError } = props;
    const ref = ReactMod.useRef(props);
    ref.current = props;
    ReactMod.useEffect(() => {
      let mounted = true;
      if (mockLoadFailure) onError();
      else {
        mockScene(scene);
        mockEnd = () => { if (mounted) ref.current.onEnd(scene.token); };
        mockAdvanceFrame = () => { if (mounted) ref.current.onPaint(scene.token); };
        if (!mockDelayFrame) mockAdvanceFrame();
      }
      return () => { mounted = false; };
    }, [scene, onError]);
    return null;
  },
}));
jest.mock("expo-image", () => {
  const ReactMod = require("react") as typeof import("react");
  const actual = jest.requireActual<typeof import("expo-image")>("expo-image");
  function MockImage(props: import("expo-image").ImageProps) {
    const { onDisplay, onLoad } = props;
    ReactMod.useEffect(() => {
      if (!mockHoldPoster) (onDisplay ?? (onLoad as (() => void) | undefined))?.();
    }, [onDisplay, onLoad]);
    return ReactMod.createElement(actual.Image, props);
  }
  return { ...actual, Image: MockImage };
});
jest.mock("@/lib/settings/context", () => ({
  useSettings: () => ({ isDark: mockDark, isRTL: false, themeColors: { surfaceHigh: "#eee" } }),
}));
jest.mock("@/lib/ui/reduced-motion", () => ({ useReducedMotionPreference: () => mockReduceMotion }));
jest.mock("@/lib/zayt/animations", () => ({
  ...jest.requireActual<typeof import("@/lib/zayt/animations")>("@/lib/zayt/animations"),
  zaytMotionAllowed: () => mockMotionAllowed,
}));
jest.mock("@/lib/zayt/presentation", () => ({
  ...jest.requireActual<typeof import("@/lib/zayt/presentation")>("@/lib/zayt/presentation"),
  useZaytSettings: () => mockPrefs,
}));
jest.mock("@/components/notifications/ReminderPromptCard", () => ({ ReminderPromptCard: () => null }));
jest.mock("@/components/habit/WidgetOfferCard", () => ({ WidgetOfferCard: () => null }));
jest.mock("@/lib/zayt/reward-sound", () => ({ zaytSoundSupported: true, presentRewardSound: () => undefined }));
jest.mock("@/components/habit/ZaytRewardSound", () => ({
  ZaytRewardSound: (props: { id: string; kind: string; enabled: boolean; shown: boolean }) => mockRewardSound(props),
}));
jest.mock("@/lib/engagement/session-end-load", () => ({
  loadSessionEndContext: jest.fn(async () => null),
  rememberSessionSpeech: jest.fn(async () => undefined),
  rememberSessionPoolClip: jest.fn(async () => undefined),
  recordCelebrations: jest.fn(async () => undefined),
  rememberSessionNotes: jest.fn(async () => undefined),
  recordSessionOffer: jest.fn(async () => undefined),
  recordIntention: jest.fn(async () => undefined),
  postponeGoalOffer: jest.fn(async () => undefined),
}));

const measureInWindow = jest.requireActual<{ default: { measureInWindow: jest.Mock } }>("react-native/jest/MockNativeMethods").default.measureInWindow;
const HIDDEN = { includeHiddenElements: true } as const;
const LONG = seRun(SE_TODAY, 20);
const db = {} as AppDatabase;

beforeEach(() => {
  mockLoadFailure = false;
  mockDelayFrame = false;
  mockHoldPoster = false;
  mockAdvanceFrame = undefined;
  mockEnd = undefined;
  mockDark = false;
  mockReduceMotion = false;
  mockMotionAllowed = true;
  mockPrefs = parseHabitSettings(new Map());
  mockScene.mockClear();
  mockRewardSound.mockClear();
  resetZaytPresentationsForTests();
  measureInWindow.mockImplementation((cb: (x: number, y: number, w: number, h: number) => void) => cb(20, 100, 51, 64));
});

describe("session-end Zayt priority (5.4) & render catalog (INT-02)", () => {
  it("picks Zayt animation in 5.4 priority order", () => {
    const ordinary = seOverview(LONG);
    const madeUp = seOverview([...seRun(addDays(SE_TODAY, -2), 19), { localDate: addDays(SE_TODAY, -1), status: "made_up", fullMet: false }]);
    expect(sessionZayt(seResult(ordinary, { durationMs: 46 * 60_000, againCount: 5 }))).toEqual({ animation: "A11", card: "rest" });
    expect(sessionZayt(seResult(ordinary, { event: null, durationMs: 50 * 60_000 }))).toEqual({ animation: "A11", card: "rest" });
    expect(sessionZayt(seResult(ordinary, { againCount: 4, total: 10 }))).toEqual({ animation: "A10", card: "result" });
    expect(sessionZayt(seResult(ordinary, { event: null, againCount: 4, total: 10 }))).toBeNull();
    expect(sessionZayt(seResult(seOverview(seRun(SE_TODAY, 30))), seContext())).toEqual({ animation: "A07", card: "result" });
    expect(sessionZayt(seResult(ordinary, { event: { kind: "earned_back", length: 20, restoredDays: 1 } }))?.animation).toBe("A08s");
    expect(sessionZayt(seResult(madeUp, { event: { kind: "made_up", madeUpDay: addDays(SE_TODAY, -1), length: 20 } }))?.animation).toBe("A08");
    expect(sessionZayt(seResult(ordinary))).toEqual({ animation: "A06b", card: "result" });
    expect(sessionZayt(seResult(ordinary, { event: null }))).toBeNull();
    expect(sessionZayt(seResult(null))).toBeNull();
  });

  it("maps every pose, moment, first-week level, theme and phase to valid posters and Rive performances", () => {
    const { zaytClip } = jest.requireActual<typeof import("@/lib/zayt/gallery")>("@/lib/zayt/gallery");
    const { zaytPoster } = jest.requireActual<typeof import("@/lib/zayt/animations")>("@/lib/zayt/animations");
    const { CLIPS, FIRST_WEEK, STILLS } = jest.requireActual<typeof import("@/lib/zayt/assets")>("@/lib/zayt/assets");
    const { MOMENTS, POSTURES } = jest.requireActual<typeof import("@/lib/zayt/machine")>("@/lib/zayt/machine");
    const { files, performances } = jest.requireActual<typeof import("@/lib/zayt/performances")>("@/lib/zayt/performances");
    const { zaytPlayback } = jest.requireActual<typeof import("@/lib/zayt/playback")>("@/lib/zayt/playback");
    const { homeZaytArt } = jest.requireActual<typeof import("@/lib/zayt/presentation")>("@/lib/zayt/presentation");

    const poses = Object.keys(POSTURES) as (keyof typeof POSTURES)[];
    const moments = Object.keys(MOMENTS) as (keyof typeof MOMENTS)[];
    for (const pose of poses) {
      for (const theme of ["white", "beige", "dark", "amoled"] as const) {
        expect([pose, zaytPoster("S", pose, theme) != null, zaytPoster("M", pose, theme) != null]).toEqual([pose, true, true]);
      }
    }
    for (const pose of ["eager", "sit", "milestone"] as const) {
      const still = STILLS.M[pose];
      expect(zaytPoster("M", pose, "dark")).toBe("shared" in still ? still.shared : still.dark);
      expect(zaytPlayback({ tier: "M", animation: pose }, "dark", "idle").source).toBe(files[performances.M[pose].dark]);
    }
    for (const m of moments) expect([m, zaytPoster("S", m, "dark") != null]).toEqual([m, true]);
    expect(zaytPoster("S", "A21", "beige")).toBe(STILLS.S.wave.shared);
    expect(zaytPoster("S", "A07", "amoled")).toBe(STILLS.S.milestone.amoled);
    expect(zaytPoster("S", "A08s", "white")).toBe(CLIPS.S.A08s.poster.light);
    expect(zaytPoster("M", "A15", "dark")).toBe(STILLS.M.glow.shared);
    expect(zaytPoster("S", "sit", "dark")).toBe(STILLS.S.sit.shared);

    for (const tier of ["S", "M"] as const) {
      for (const theme of ["light", "beige", "dark", "amoled"] as const) {
        for (const firstWeekDay of [1, 2, 3, 4, 5, 6]) {
          const ev = zaytPlayback({ tier, animation: "A20", firstWeekDay }, theme, "event");
          expect(ev.source).toBe(files[performances.S[`A20_${firstWeekDay}`][theme]]);
          expect(ev.timeline).toBe(tier === "S" ? "Zayt" : "M");
        }
        const req = { tier, animation: "A07", lifetimeTier: 10 } as const;
        expect(zaytPlayback(req, theme, "growth")).toMatchObject({ source: files[performances.S.G08[theme]], growth: true });
        expect(zaytPlayback(req, theme, "growth").tint).not.toBe(0);
        expect(zaytPlayback({ ...req, lifetimeTier: 8 }, theme, "growth").tint).toBe(0);
      }
    }

    const firstWeek = [1, 2, 3, 4, 5, 6, 7].map((day) =>
      zaytPoster("S", day === 3 || day === 7 ? "A07" : "A20", "beige", day),
    );
    expect(new Set(firstWeek).size).toBe(7);
    const veteran = { tier: "S", animation: "warm", lifetimeTier: 3 } as const;
    expect(zaytPlayback(veteran, "light", "hello", 1).source).toBe(files[performances.S.G03.light]);
    expect(zaytPlayback({ ...veteran, lifetimeTier: 0 }, "light", "hello", 1).source).toBe(files[performances.S.A17b.light]);
    expect(zaytPlayback({ tier: "S", animation: "balance", firstWeekDay: 1 }, "light", "hello", 1).source).toBe(files[performances.S.A04.light]);
    expect(zaytPlayback({ tier: "S", animation: "A20", firstWeekDay: 2 }, "light", "idle").pose).toBe("balance");
    expect(zaytPlayback({ tier: "S", animation: "A07", firstWeekDay: 7 }, "dark", "event").source).toBe(files[performances.S.A07week.dark]);
    expect(zaytPoster("S", "A20", "dark", 2)).toBe(STILLS.S.balance.shared);
    expect(zaytPoster("S", "A07", "light", 7)).toBe(STILLS.S.cherish.shared);
    const homeArt = (["done", "welcome", "wave", "warm", "eager", "sit", "milestone"] as const).map(
      (pose) => homeZaytArt(pose, "DAY-OPEN", "day", 12),
    );
    const allPoses = [...new Set([...homeArt, ...poses])];
    for (const tier of ["S", "M"] as const)
      for (const theme of ["white", "light", "beige", "dark", "amoled"] as const)
        for (const animation of [...allPoses, ...moments])
          for (const lifetimeTier of [0, 3, 12])
            for (const phase of ["event", "growth", "arrive", "idle", "leave", "hello"] as const) {
              const scene = zaytPlayback({ tier, animation, firstWeekDay: 4, lifetimeTier }, theme, phase);
              const where = [tier, theme, animation, lifetimeTier, phase].join(" ");
              expect([where, files.includes(scene.source), scene.duration > 0]).toEqual([where, true, true]);
            }

    for (const level of [1, 2, 3, 4, 5] as const) expect(zaytClip({ tier: "S", animation: "A20", level }, "beige").animated).toBe(FIRST_WEEK[level].shared);
    for (const theme of ["light", "beige", "dark", "amoled"] as const) {
      const clip = zaytClip({ tier: "S", animation: "A20", level: 6 }, theme);
      expect(clip.animated).toBe(FIRST_WEEK[6][theme]);
      expect(clip.start).toEqual(require("../../zayt/animations/S/A01_rest_pose.webp"));
    }
  });
});

describe("ZaytAnimation (10.2, 10.3)", () => {
  it("plays a new event once, gates reduced motion / platform / null id / load failure, and stops mid-play on reduced motion", async () => {
    const v1 = render(<ZaytAnimation tier="S" animation="A06" height={64} presentationId="result:a" />);
    await act(async () => {});
    expect(screen.getByTestId("zayt-A06-playing", HIDDEN)).toBeTruthy();
    expect(isZaytPresented("result:a")).toBe(true);
    v1.unmount();

    const v2 = render(<ZaytAnimation tier="S" animation="A06" height={64} presentationId="result:a" />);
    await act(async () => {});
    expect(screen.getByTestId("zayt-A06-poster", HIDDEN)).toBeTruthy();
    v2.unmount();

    mockReduceMotion = true;
    const v3 = render(<ZaytAnimation tier="S" animation="A04" height={56} presentationId="return:2026-11-01" />);
    await act(async () => {});
    expect(screen.getByTestId("zayt-A04-poster", HIDDEN)).toBeTruthy();
    expect(isZaytPresented("return:2026-11-01")).toBe(false);
    v3.unmount();

    mockReduceMotion = false;
    mockMotionAllowed = false;
    const v4 = render(<ZaytAnimation tier="M" animation="A15" height={112} presentationId="juz:juz_01_completed:t" />);
    await act(async () => {});
    expect(screen.getByTestId("zayt-A15-poster", HIDDEN)).toBeTruthy();
    v4.unmount();

    mockMotionAllowed = true;
    const v5 = render(<ZaytAnimation tier="M" animation="A15" height={112} presentationId={null} />);
    await act(async () => {});
    expect(screen.getByTestId("zayt-A15-poster", HIDDEN)).toBeTruthy();
    v5.unmount();

    mockLoadFailure = true;
    const v6 = render(<ZaytAnimation tier="M" animation="A15" height={112} presentationId="unread" />);
    await act(async () => {});
    expect(screen.getByTestId("zayt-A15-poster", HIDDEN)).toBeTruthy();
    expect(isZaytPresented("unread")).toBe(false);
    v6.unmount();

    mockLoadFailure = false;
    const v7 = render(<ZaytAnimation tier="S" animation="A11" height={64} presentationId="result:d" />);
    await act(async () => {});
    expect(screen.getByTestId("zayt-A11-playing", HIDDEN)).toBeTruthy();
    mockReduceMotion = true;
    v7.rerender(<ZaytAnimation tier="S" animation="A11" height={64} presentationId="result:d" />);
    await act(async () => {});
    expect(screen.getByTestId("zayt-A11-poster", HIDDEN)).toBeTruthy();
  });

  it("switches theme in place, replays consecutive IDs, keeps poster across pose/paint commits, and sizes 44pt greeting targets", async () => {
    const presented = jest.fn();
    const props = { tier: "S", animation: "A07", height: 64, presentationId: "result:c", onPresented: presented } as const;
    const themed = render(<ZaytAnimation {...props} />);
    await act(async () => {});
    const light = mockScene.mock.lastCall![0];
    mockDark = true;
    themed.rerender(<ZaytAnimation {...props} />);
    const dark = mockScene.mock.lastCall![0];
    expect(dark.token).toBe(light.token);
    expect(dark.source).not.toBe(light.source);
    expect(presented).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("zayt-A07-playing", HIDDEN)).toBeTruthy();
    themed.unmount();
    mockDark = false;

    mockScene.mockClear();
    presented.mockClear();
    const consec = render(<ZaytAnimation tier="S" animation="A06" height={64} presentationId="one" onPresented={presented} />);
    await act(async () => {});
    consec.rerender(<ZaytAnimation tier="S" animation="A06" height={64} presentationId="two" onPresented={presented} />);
    expect(mockScene.mock.calls.map(([s]) => s.token)).toEqual(["event", "event"]);
    expect(presented).toHaveBeenCalledTimes(2);
    consec.unmount();

    const held = render(<ZaytAnimation tier="S" animation="eager" height={64} presentationId={null} />);
    await act(async () => {});
    const heldPoster = held.UNSAFE_getByType(Image);
    expect(screen.getByTestId("zayt-eager-idle", HIDDEN)).toBeTruthy();
    mockHoldPoster = true;
    held.rerender(<ZaytAnimation tier="S" animation="warm" height={64} presentationId={null} />);
    expect(held.UNSAFE_getByType(Image)).toBe(heldPoster);
    expect(StyleSheet.flatten(screen.getByTestId("zayt-poster-layer", HIDDEN).props.style).opacity).toBe(1);
    held.unmount();

    mockDelayFrame = true;
    mockAdvanceFrame = undefined;
    const { STILLS } = jest.requireActual<typeof import("@/lib/zayt/assets")>("@/lib/zayt/assets");
    const swap = render(<ZaytAnimation tier="S" animation="eager" height={40} presentationId={null} />);
    await act(async () => {});
    const swapPoster = swap.UNSAFE_getByType(Image);
    expect(swapPoster.props.source).toBe(STILLS.S.eager.shared);
    expect(mockAdvanceFrame).toBeUndefined();
    expect(screen.getByTestId("zayt-eager-poster", HIDDEN)).toBeTruthy();
    await act(async () => { swapPoster.props.onDisplay(); });
    expect(mockAdvanceFrame).toBeDefined();
    const opacity = (id: string) => StyleSheet.flatten(screen.getByTestId(id, HIDDEN).props.style).opacity;
    expect([opacity("zayt-poster-layer"), opacity("zayt-surface-layer")]).toEqual([1, 0]);
    act(() => { mockAdvanceFrame?.(); });
    expect([opacity("zayt-poster-layer"), opacity("zayt-surface-layer")]).toEqual([0, 1]);
    expect(swap.UNSAFE_getByType(Image)).toBe(swapPoster);
    swap.unmount();

    mockDelayFrame = false;
    const restFirst = render(<ZaytAnimation tier="S" animation="A21" height={64} presentationId="return:x" />);
    await act(async () => {});
    expect(restFirst.UNSAFE_getByType(Image).props.source).toBe(STILLS.S.rest.shared);
    restFirst.unmount();
    mockReduceMotion = true;
    const v5Poster = render(<ZaytAnimation tier="S" animation="A21" height={64} presentationId="return:x" />);
    await act(async () => {});
    expect(v5Poster.UNSAFE_getByType(Image).props.source).toBe(STILLS.S.wave.shared);
    v5Poster.unmount();

    mockReduceMotion = false;
    mockHoldPoster = false;
    for (const height of [40, 56, 64]) {
      const view = render(<ZaytAnimation tier="S" animation="warm" height={height} presentationId={null} />);
      await act(async () => {});
      const style = StyleSheet.flatten(screen.getByRole("button").props.style) as Record<string, number>;
      const width = Math.round(height * 0.8);
      expect(style.position).toBe("absolute");
      expect(width - style.left - style.right).toBeGreaterThanOrEqual(44);
      expect(height - style.top - style.bottom).toBeGreaterThanOrEqual(44);
      for (const side of [style.left, style.right, style.top, style.bottom]) expect(side).toBeLessThanOrEqual(0);
      if (width >= 44) expect(Math.abs(style.left) + Math.abs(style.right)).toBe(0);
      view.unmount();
    }
  });

  it("waits off-screen then plays on scroll-in", async () => {
    jest.useFakeTimers();
    try {
      measureInWindow.mockImplementation((cb: (x: number, y: number, w: number, h: number) => void) => cb(20, 5000, 51, 64));
      render(<ZaytAnimation tier="S" animation="A08" height={64} presentationId="result:b" />);
      await act(async () => {});
      expect(screen.getByTestId("zayt-A08-waiting", HIDDEN)).toBeTruthy();
      expect(isZaytPresented("result:b")).toBe(false);
      measureInWindow.mockImplementation((cb: (x: number, y: number, w: number, h: number) => void) => cb(20, 300, 51, 64));
      await act(async () => { jest.advanceTimersByTime(450); });
      expect(screen.getByTestId("zayt-A08-playing", HIDDEN)).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });

  it("keeps decoded poster through scroll-in and first painted frame", async () => {
    jest.useFakeTimers();
    try {
      mockDelayFrame = true;
      let y = 5000;
      measureInWindow.mockImplementation((cb: (x: number, y: number, w: number, h: number) => void) => cb(20, y, 51, 64));
      const view = render(<ZaytAnimation tier="S" animation="A06" height={64} presentationId="cold" />);
      const poster = view.UNSAFE_getByType(Image);
      y = 100;
      await act(async () => { jest.advanceTimersByTime(450); });
      expect(view.UNSAFE_getByType(Image)).toBe(poster);
      expect(isZaytPresented("cold")).toBe(false);
      expect(mockAdvanceFrame).toBeDefined();
      act(() => { mockAdvanceFrame?.(); });
      expect(view.UNSAFE_getByType(Image)).toBe(poster);
      expect(mockScene.mock.lastCall![0].token).toBe("event");
    } finally {
      jest.useRealTimers();
    }
  });

  it("returns to idle after greeting with cooldown and 3 greetings per visit", async () => {
    jest.useFakeTimers();
    try {
      const view = render(<ZaytAnimation tier="S" animation="warm" height={64} presentationId={null} />);
      await act(async () => {});
      const responses = new Set<number>();
      for (let visit = 0; visit < 3; visit++) {
        fireEvent.press(screen.getByRole("button"));
        for (const token of ["leave", "hello", "arrive"]) {
          expect(mockScene.mock.lastCall![0].token).toBe(token);
          if (token === "hello") responses.add(mockScene.mock.lastCall![0].source);
          act(() => { mockEnd?.(); });
        }
        expect(mockScene.mock.lastCall![0].token).toBe("idle");
        expect(screen.getByRole("button")).toBeDisabled();
        act(() => { jest.advanceTimersByTime(3100); });
      }
      expect(screen.getByRole("button")).toBeDisabled();
      expect(responses.size).toBe(3);
      view.rerender(<ZaytAnimation tier="S" animation="wave" height={64} presentationId={null} />);
      expect(screen.getByRole("button")).toBeDisabled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("unmounts Home idle on background and scroll-away", async () => {
    jest.useFakeTimers();
    let y = 100;
    const sub = jest.spyOn(AppState, "addEventListener");
    try {
      measureInWindow.mockImplementation((cb) => cb(20, y, 32, 40));
      render(<ZaytAnimation tier="S" animation="wave" height={40} presentationId={null} />);
      await act(async () => {});
      expect(mockScene.mock.lastCall![0]).toMatchObject({ fps: 12, idle: true });
      const notify = (state: "active" | "background") => {
        for (const [type, listener] of sub.mock.calls) if (type === "change") listener(state);
      };
      act(() => { notify("background"); });
      expect(screen.queryByTestId("zayt-surface-layer", HIDDEN)).toBeNull();
      act(() => { notify("active"); });
      expect(screen.getByTestId("zayt-wave-idle", HIDDEN)).toBeTruthy();
      y = 4000;
      act(() => { jest.advanceTimersByTime(450); });
      expect(screen.queryByTestId("zayt-surface-layer", HIDDEN)).toBeNull();
    } finally {
      sub.mockRestore();
      jest.useRealTimers();
    }
  });
});

describe("SessionHabitCards Zayt, reward sounds (WP-24), Show streak off (D-17), avatar & lifetime tier", () => {
  const OLD = { localDate: "2026-01-01", status: "done" as const, fullMet: false };
  const requested = () => mockRewardSound.mock.calls.map(([p]) => ({ kind: p.kind, enabled: p.enabled }));
  const renderEnd = async (input: ReturnType<typeof seResult>, language: "en" | "ar" = "en") => {
    const view = render(<SessionHabitCards input={input} db={db} language={language} isDark={false} s={strings[language]} />);
    await act(async () => {});
    return view;
  };

  it("gates Zayt on showZayt and requests drop/glint reward sounds only for new reward presentations", async () => {
    const shown = await renderEnd(seResult(seOverview(LONG)));
    expect(screen.queryByTestId("zayt-A06b-playing", HIDDEN)).toBeTruthy();
    shown.unmount();

    for (const input of [seResult(seOverview(LONG, { settings: { showZayt: false } })), seResult(null)]) {
      const v = await renderEnd(input);
      expect(screen.queryByTestId(/^zayt-/, HIDDEN)).toBeNull();
      v.unmount();
    }

    resetZaytPresentationsForTests();
    mockRewardSound.mockClear();
    (await renderEnd(seResult(seOverview([OLD, ...LONG], { settings: { zaytSounds: true } })))).unmount();
    expect(requested().at(-1)).toEqual({ kind: "drop", enabled: true });
    mockRewardSound.mockClear();
    (await renderEnd(seResult(seOverview([OLD, ...LONG], { settings: { zaytSounds: false } })))).unmount();
    expect(requested().at(-1)).toEqual({ kind: "drop", enabled: false });

    resetZaytPresentationsForTests();
    mockRewardSound.mockClear();
    const mile = await renderEnd(seResult(seOverview([OLD, ...seRun(SE_TODAY, 30)], { settings: { zaytSounds: true } })));
    expect(screen.getByTestId("zayt-A07-playing", HIDDEN)).toBeTruthy();
    expect(requested().at(-1)).toEqual({ kind: "glint", enabled: true });
    mile.unmount();

    resetZaytPresentationsForTests();
    mockRewardSound.mockClear();
    const done = seOverview([OLD, ...LONG], { settings: { zaytSounds: true } });
    (await renderEnd(seResult(done, { event: null }))).unmount();
    const rest = await renderEnd(seResult(done, { durationMs: 50 * 60_000 }));
    expect(screen.getAllByTestId(/^zayt-A11/, HIDDEN).length).toBeGreaterThan(0);
    rest.unmount();
    (await renderEnd(seResult(seOverview([OLD, ...seRun(addDays(SE_TODAY, -1), 20)], { settings: { zaytSounds: true } }), { event: null }))).unmount();
    expect(mockRewardSound).not.toHaveBeenCalled();

    resetZaytPresentationsForTests();

    const reward = { kind: "drop" as const, enabled: true };
    const first = render(<ZaytAnimation tier="S" animation="A06" height={64} presentationId="result:sound" reward={reward} />);
    await act(async () => {});
    expect(mockRewardSound).toHaveBeenCalledWith(expect.objectContaining({ id: "result:sound", kind: "drop" }));
    first.unmount();
    mockRewardSound.mockClear();
    const dup = render(<ZaytAnimation tier="S" animation="A06" height={64} presentationId="result:sound" reward={reward} />);
    const nul = render(<ZaytAnimation tier="M" animation="A15" height={112} presentationId={null} reward={reward} />);
    await act(async () => {});
    expect(mockRewardSound).not.toHaveBeenCalled();
    dup.unmount();
    nul.unmount();
  });

  it("hides streak wording and milestones when Show streak is off in en/ar (6.10, D-17)", async () => {
    const old = [{ localDate: "2026-10-01", status: "done" as const, fullMet: false }, ...seRun(SE_TODAY, 7)];
    expect(sessionZayt(seResult(seOverview(old)), seContext())?.animation).toBe("A07");
    const hiddenInput = seResult(seOverview(old, { settings: { showStreak: false } }));
    expect(sessionZayt(hiddenInput, seContext())?.animation).toBe("A06b");
    for (const language of ["en", "ar"] as const) {
      const v = await renderEnd(hiddenInput, language);
      expect(screen.getByText(language === "en" ? "8 wird days" : "أيام الوِرد: ٨")).toBeTruthy();
      expect(screen.queryByText(strings[language]["se.goal.title"])).toBeNull();
      expect(screen.queryByText(/in a row|على التوالي/)).toBeNull();
      expect(screen.getByText(strings[language]["se.done"])).toBeTruthy();
      expect(screen.queryByText(strings[language].habitMinimumMet)).toBeNull();
      v.unmount();
    }
    const back = await renderEnd(seResult(seOverview(LONG, { settings: { showStreak: false } }), { event: { kind: "earned_back", length: 9, restoredDays: 1 } }));
    expect(screen.getByText(strings.en["se.earn.back.plain"])).toBeTruthy();
    back.unmount();
  });

  it("computes profile avatar initials and tracks lifetime tier across habit changes (7.3, 5.5, 5.9)", async () => {
    expect(avatarInitial("  sara")).toBe("S");
    expect(avatarInitial("أحمد")).toBe("أ");
    expect(avatarInitial("   ")).toBeNull();

    const today = localDateOf(new Date());
    const read = jest.spyOn(habitQueries, "readHabitDays").mockResolvedValue(seRun(today, 40));
    try {
      const hook = renderHook(() => useZaytLifetimeTier(db));
      await waitFor(() => expect(hook.result.current).toBe(2));
      read.mockResolvedValue([...seRun(addDays(today, -1), 99), ...seRun(today, 1, "grace")]);
      act(() => { emitHabitChanged(); });
      await waitFor(() => expect(hook.result.current).toBe(2));
      read.mockResolvedValue(seRun(today, 100));
      act(() => { emitHabitChanged(); });
      await waitFor(() => expect(hook.result.current).toBe(3));
      read.mockRejectedValue(new Error("locked"));
      act(() => { emitHabitChanged(); });
      await waitFor(() => expect(hook.result.current).toBeUndefined());
      hook.unmount();
    } finally {
      read.mockRestore();
    }
  });
});

describe("ZaytSettingsSection (M-09, D-38, WP-23)", () => {
  it("silences locally without syncing, logs opt-outs only on off, and clears downloaded copy packs", async () => {
    const store = await openOutboxDatabase();
    try {
      const enPanel = () => <ZaytSettingsSection db={store.db} language="en" s={strings.en} />;
      const view = render(enPanel());
      const optOuts = async () => (await readEngagementLog(store.db, { kinds: ["opt_out"] })).map((e) => e.key).sort();

      await act(async () => { fireEvent.press(view.getByRole("switch", { name: strings.en["set.zayt.sounds"] })); });
      mockPrefs = await readHabitSettings(store.db);
      view.rerender(enPanel());
      expect(mockPrefs).toMatchObject({ showZayt: true, zaytSounds: false, zaytTalks: true });
      expect(view.getByRole("switch", { name: strings.en["set.zayt.sounds"] })).not.toBeChecked();
      expect(store.sql.prepare("SELECT count(*) AS n FROM sync_queue WHERE row_id = 'device_zayt_sounds'").get()?.n).toBe(0);

      await act(async () => { fireEvent(view.getByRole("switch", { name: strings.en["set.zayt.talks"] }), "valueChange", false); });
      expect(await optOuts()).toEqual(["zayt_sounds", "zayt_talks"]);
      mockPrefs = await readHabitSettings(store.db);
      view.rerender(enPanel());
      await act(async () => { fireEvent(view.getByRole("switch", { name: strings.en["set.zayt.sounds"] }), "valueChange", true); });
      await act(async () => { fireEvent(view.getByRole("switch", { name: strings.en["set.zayt.talks"] }), "valueChange", true); });
      expect(await optOuts()).toEqual(["zayt_sounds", "zayt_talks"]);
      view.unmount();

      mockPrefs = parseHabitSettings(new Map());
      store.sql.prepare("INSERT INTO user_settings (key, value, updated_at) VALUES ('device_engagement_copy_packs', '{}', 'x')").run();
      const arPanel = () => <ZaytSettingsSection db={store.db} language="ar" s={strings.ar} />;
      const arView = render(arPanel());
      const toggle = () => arView.getByRole("switch", { name: strings.ar["set.copyPacks"] });
      expect(toggle()).toBeChecked();
      expect(arView.getByText(strings.ar["set.copyPacksHint"])).toBeTruthy();
      await act(async () => { fireEvent(toggle(), "valueChange", false); });
      mockPrefs = await readHabitSettings(store.db);
      arView.rerender(arPanel());
      expect(mockPrefs.copyPacks).toBe(false);
      expect(toggle()).not.toBeChecked();
      expect(store.sql.prepare("SELECT count(*) AS n FROM user_settings WHERE key = 'device_engagement_copy_packs'").get()?.n).toBe(0);
      expect(store.sql.prepare("SELECT count(*) AS n FROM sync_queue WHERE row_id = 'device_copy_packs'").get()?.n).toBe(0);
      expect((await optOuts()).includes("copy_packs")).toBe(true);

      mockPrefs = parseHabitSettings(new Map([["device_engagement_zayt_talks", "false"]]));
      arView.rerender(arPanel());
      expect(arView.queryByRole("switch", { name: strings.ar["set.copyPacks"] })).toBeNull();
    } finally {
      await store.close();
    }
  });

  it("shows own choices and study-today note when narrowed by a study arm (GR1-01, WP-23)", async () => {
    const store = await openOutboxDatabase();
    try {
      const today = localDateOf(new Date());
      mockPrefs = parseHabitSettings(new Map([["device_engagement_study", JSON.stringify({ token: "A".repeat(43), enrolledOn: today, consent: 1, uploadedThrough: null })]]));
      expect(mockPrefs).toMatchObject({ zaytTalks: false, zaytSounds: false });
      const enrolled = render(<ZaytSettingsSection db={store.db} language="en" s={strings.en} />);
      expect(enrolled.getByRole("switch", { name: strings.en["set.zayt.talks"] })).toBeChecked();
      expect(enrolled.getByRole("switch", { name: strings.en["set.zayt.sounds"] })).toBeChecked();
      enrolled.unmount();

      const own = parseHabitSettings(new Map());
      mockPrefs = { ...own, zaytTalks: false, ownChoices: { calmEvenings: false, zaytTalks: true, zaytSounds: true } };
      for (const language of ["en", "ar"] as const) {
        const view = render(<ZaytSettingsSection db={store.db} language={language} s={strings[language]} />);
        expect(view.getByRole("switch", { name: strings[language]["set.zayt.talks"] })).toBeChecked();
        expect(view.getAllByText(strings[language]["set.studyToday"])).toHaveLength(1);
        expect(view.getByTestId("study-today-device_engagement_zayt_talks")).toBeTruthy();
        view.unmount();
      }
      mockPrefs = own;
      const plain = render(<ZaytSettingsSection db={store.db} language="en" s={strings.en} />);
      expect(plain.queryByText(strings.en["set.studyToday"])).toBeNull();
    } finally {
      await store.close();
    }
  });
});
