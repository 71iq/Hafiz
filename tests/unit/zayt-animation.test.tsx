import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react-native";
import { Image } from "expo-image";
import { AppState, StyleSheet } from "react-native";
import { SessionHabitCards, sessionZayt } from "@/components/habit/SessionHabitCards";
import { ZaytAnimation } from "@/components/habit/ZaytAnimation";
import { avatarInitial } from "@/components/profile/ProfileAvatar";
import type { AppDatabase } from "@/lib/database/types";
import { addDays, localDateOf } from "@/lib/habit/dates";
import * as habitQueries from "@/lib/habit/queries";
import { emitHabitChanged } from "@/lib/habit/use-habit-overview";
import { SE_TODAY, seContext, seOverview, seResult, seRun } from "@/tests/jest/session-end-fixture";
import { strings } from "@/lib/i18n/strings";
import { isZaytPresented, resetZaytPresentationsForTests, useZaytLifetimeTier } from "@/lib/zayt/presentation";

let mockDark = false;
let mockReduceMotion = false;
let mockMotionAllowed = true;

const mockScene = jest.fn<void, [import("@/components/zayt/rig-types").ZaytScene]>();
let mockLoadFailure = false;
let mockDelayFrame = false;
let mockAdvanceFrame: (() => void) | undefined;
let mockEnd: (() => void) | undefined;
jest.mock("@/components/zayt/ZaytRig", () => ({
  __esModule: true,
  default: function MockRig(props: import("@/components/zayt/rig-types").ZaytRigProps) {
    const React = require("react") as typeof import("react");
    const {scene,onError} = props;
    const ref = React.useRef(props);
    ref.current = props;
    React.useEffect(() => {
      let mounted = true;
      if (mockLoadFailure) onError();
      else {
        mockScene(scene);
        mockEnd = () => { if (mounted) ref.current.onEnd(scene.token); };
        mockAdvanceFrame = () => { if (mounted) ref.current.onPaint(scene.token); };
        if (!mockDelayFrame) mockAdvanceFrame();
      }
      return () => { mounted = false; };
    }, [scene,onError]);
    return null;
  },
}));
// The real poster reports itself on screen; a held poster has not drawn yet (WIRD-11 first paint).
let mockHoldPoster = false;
jest.mock("expo-image", () => {
  const React = require("react") as typeof import("react");
  const actual = jest.requireActual<typeof import("expo-image")>("expo-image");
  function MockImage(props: import("expo-image").ImageProps) {
    const { onDisplay, onLoad } = props;
    React.useEffect(() => {
      if (!mockHoldPoster) (onDisplay ?? (onLoad as (() => void) | undefined))?.();
    }, [onDisplay, onLoad]);
    return React.createElement(actual.Image, props);
  }
  return { ...actual, Image: MockImage };
});
jest.mock("@/lib/settings/context", () => ({ useSettings: () => ({ isDark: mockDark }) }));
jest.mock("@/lib/ui/reduced-motion", () => ({ useReducedMotionPreference: () => mockReduceMotion }));
jest.mock("@/lib/zayt/animations", () => ({
  ...jest.requireActual<typeof import("@/lib/zayt/animations")>("@/lib/zayt/animations"),
  zaytMotionAllowed: () => mockMotionAllowed,
}));
jest.mock("@/components/notifications/ReminderPromptCard", () => ({ ReminderPromptCard: () => null }));
jest.mock("@/components/habit/WidgetOfferCard", () => ({ WidgetOfferCard: () => null }));
// A device that can play the reward sounds (WP-24); the sound itself is recorded, not played.
const mockRewardSound = jest.fn<null, [{ id: string; kind: string; enabled: boolean; shown: boolean }]>(() => null);
jest.mock("@/lib/zayt/reward-sound", () => ({ zaytSoundSupported: true, presentRewardSound: () => undefined }));
jest.mock("@/components/habit/ZaytRewardSound", () => ({
  ZaytRewardSound: (props: { id: string; kind: string; enabled: boolean; shown: boolean }) => mockRewardSound(props),
}));
// The device context is read from SQLite in the app; here it is empty.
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

// React Native's Jest View mock shares these instance methods, so this sets where every View sits.
const measureInWindow = jest.requireActual<{ default: { measureInWindow: jest.Mock } }>("react-native/jest/MockNativeMethods")
  .default.measureInWindow;
/** Zayt is hidden from screen readers, so queries must include hidden elements. */
const HIDDEN = { includeHiddenElements: true } as const;

beforeEach(() => {
  mockLoadFailure = false;
  mockDelayFrame = false;
  mockHoldPoster = false;
  mockAdvanceFrame = undefined;
  mockScene.mockClear();
  mockRewardSound.mockClear();
  mockEnd = undefined;
  mockDark = false;
  mockReduceMotion = false;
  mockMotionAllowed = true;
  resetZaytPresentationsForTests();
  // Zayt sits fully on screen.
  measureInWindow.mockImplementation((callback: (x: number, y: number, w: number, h: number) => void) =>
    callback(20, 100, 51, 64),
  );
});

const LONG = seRun(SE_TODAY, 20);

describe("the session-end Zayt (5.4 order)", () => {
  const ordinary = seOverview(LONG);

  it("puts the rest suggestion first, in the rest card", () => {
    expect(sessionZayt(seResult(ordinary, { durationMs: 46 * 60_000, againCount: 5 }))).toEqual({ animation: "A11", card: "rest" });
  });

  it("keeps Zayt for rest with no streak event", () => {
    expect(sessionZayt(seResult(ordinary, { event: null, durationMs: 50 * 60_000 }))).toEqual({ animation: "A11", card: "rest" });
  });

  it("never puts Zayt in the struggle card: a hard session's result card holds A10's calm smile (m8, D-30, GR1-06)", () => {
    expect(sessionZayt(seResult(ordinary, { againCount: 4, total: 10 }))).toEqual({ animation: "A10", card: "result" });
    expect(sessionZayt(seResult(ordinary, { event: null, againCount: 4, total: 10 }))).toBeNull();
  });

  it("plays A07 at a streak milestone", () => {
    const thirty = seOverview(seRun(SE_TODAY, 30));
    expect(sessionZayt(seResult(thirty), seContext())).toEqual({ animation: "A07", card: "result" });
  });

  it("uses A08s for a streak earned back and A08 for a day made up", () => {
    expect(sessionZayt(seResult(ordinary, { event: { kind: "earned_back", length: 20, restoredDays: 1 } }))?.animation).toBe("A08s");
    const madeUp = seOverview([...seRun(addDays(SE_TODAY, -2), 19), { localDate: addDays(SE_TODAY, -1), status: "made_up", fullMet: false }]);
    expect(
      sessionZayt(seResult(madeUp, { event: { kind: "made_up", madeUpDay: addDays(SE_TODAY, -1), length: 20 } }))?.animation,
    ).toBe("A08");
  });

  it("marks today's minimum with the A06 pool, and shows nothing without an event or an overview", () => {
    // Twenty wird days: the pool's even-day clip.
    expect(sessionZayt(seResult(ordinary))).toEqual({ animation: "A06b", card: "result" });
    expect(sessionZayt(seResult(ordinary, { event: null }))).toBeNull();
    expect(sessionZayt(seResult(null))).toBeNull();
  });
});

describe("the render catalog", () => {
  it("gives every pose and moment a v5 poster in the theme's light", () => {
    const { zaytPoster } = jest.requireActual<typeof import("@/lib/zayt/animations")>("@/lib/zayt/animations");
    const { CLIPS, STILLS } = jest.requireActual<typeof import("@/lib/zayt/assets")>("@/lib/zayt/assets");
    const { MOMENTS, POSTURES } = jest.requireActual<typeof import("@/lib/zayt/machine")>("@/lib/zayt/machine");
    for (const pose of Object.keys(POSTURES) as (keyof typeof POSTURES)[]) {
      for (const theme of ["white", "beige", "dark", "amoled"] as const) {
        expect([pose, zaytPoster("S", pose, theme) != null]).toEqual([pose, true]);
        expect([pose, zaytPoster("M", pose, theme) != null]).toEqual([pose, true]);
      }
    }
    for (const moment of Object.keys(MOMENTS) as (keyof typeof MOMENTS)[]) {
      expect([moment, zaytPoster("S", moment, "dark") != null]).toEqual([moment, true]);
    }
    expect(zaytPoster("S", "A21", "beige")).toBe(STILLS.S.wave.shared);
    expect(zaytPoster("S", "A07", "amoled")).toBe(STILLS.S.milestone.amoled);
    expect(zaytPoster("S", "A08s", "white")).toBe(CLIPS.S.A08s.poster.light);
    expect(zaytPoster("M", "A15", "dark")).toBe(STILLS.M.glow.shared);
    expect(zaytPoster("S", "sit", "dark")).toBe(STILLS.S.sit.shared);
  });

  it("opens the matching Rive performance for each tier, day, theme and growth beat", () => {
    const {zaytPlayback} = jest.requireActual<typeof import("@/lib/zayt/playback")>("@/lib/zayt/playback");
    const {files,performances} = jest.requireActual<typeof import("@/lib/zayt/performances")>("@/lib/zayt/performances");
    for (const tier of ["S","M"] as const) for (const theme of ["light","beige","dark","amoled"] as const) {
      for (const firstWeekDay of [1,2,3,4,5,6]) {
        const event = zaytPlayback({tier,animation:"A20",firstWeekDay},theme,"event");
        expect(event.source).toBe(files[performances.S[`A20_${firstWeekDay}`][theme]]);
        expect(event.timeline).toBe(tier === "S" ? "Zayt" : "M");
      }
      const request = {tier, animation:"A07",lifetimeTier:10} as const;
      expect(zaytPlayback(request,theme,"growth")).toMatchObject({source:files[performances.S.G08[theme]],growth:true});
      expect(zaytPlayback(request,theme,"growth").tint).not.toBe(0);
      expect(zaytPlayback({...request,lifetimeTier:8},theme,"growth").tint).toBe(0);
    }
  });

  it("plays every Home pose and session-end moment through a bundled performance in each phase (INT-02)", () => {
    const { zaytPlayback } = jest.requireActual<typeof import("@/lib/zayt/playback")>("@/lib/zayt/playback");
    const { files } = jest.requireActual<typeof import("@/lib/zayt/performances")>("@/lib/zayt/performances");
    const { MOMENTS, POSTURES } = jest.requireActual<typeof import("@/lib/zayt/machine")>("@/lib/zayt/machine");
    const { homeZaytArt } = jest.requireActual<typeof import("@/lib/zayt/presentation")>("@/lib/zayt/presentation");
    const homeArt = (["done", "welcome", "wave", "warm", "eager", "sit", "milestone"] as const).map(homeZaytArt);
    const poses = [...new Set([...homeArt, ...(Object.keys(POSTURES) as (keyof typeof POSTURES)[])])];
    const moments = Object.keys(MOMENTS) as (keyof typeof MOMENTS)[];
    const phases = ["event", "growth", "arrive", "idle", "leave", "hello"] as const;
    for (const tier of ["S", "M"] as const)
      for (const theme of ["white", "light", "beige", "dark", "amoled"] as const)
        for (const animation of [...poses, ...moments])
          for (const lifetimeTier of [0, 3, 12])
            for (const phase of phases) {
              const scene = zaytPlayback({ tier, animation, firstWeekDay: 4, lifetimeTier }, theme, phase);
              const where = [tier, theme, animation, lifetimeTier, phase].join(" ");
              expect([where, files.includes(scene.source), scene.duration > 0]).toEqual([where, true, true]);
            }
  });

  it("selects each first-week level and the themed sixth-day sparkle", () => {
    const { zaytClip } = jest.requireActual<typeof import("@/lib/zayt/animations")>("@/lib/zayt/animations");
    const { FIRST_WEEK, STILLS } = jest.requireActual<typeof import("@/lib/zayt/assets")>("@/lib/zayt/assets");
    for (const level of [1, 2, 3, 4, 5] as const) {
      expect(zaytClip({ tier: "S", animation: "A20", level }, "beige").animated).toBe(FIRST_WEEK[level].shared);
    }
    for (const theme of ["light", "beige", "dark", "amoled"] as const) {
      const clip = zaytClip({ tier: "S", animation: "A20", level: 6 }, theme);
      expect(clip.animated).toBe(FIRST_WEEK[6][theme]);
      expect(clip.start).toBe(STILLS.S.rest.shared);
    }
  });
});

describe("ZaytAnimation (10.2 and 10.3)", () => {
  it("plays a new event once, and a remount shows the poster", async () => {
    const view = render(<ZaytAnimation tier="S" animation="A06" height={64} presentationId="result:a" />);
    await act(async () => undefined);
    expect(screen.getByTestId("zayt-A06-playing", HIDDEN)).toBeTruthy();
    expect(isZaytPresented("result:a")).toBe(true);
    view.unmount();

    render(<ZaytAnimation tier="S" animation="A06" height={64} presentationId="result:a" />);
    await act(async () => undefined);
    expect(screen.getByTestId("zayt-A06-poster", HIDDEN)).toBeTruthy();
  });

  it("shows only the poster under reduced motion, and keeps the event for later", async () => {
    mockReduceMotion = true;
    render(<ZaytAnimation tier="S" animation="A04" height={56} presentationId="return:2026-11-01" />);
    await act(async () => undefined);
    expect(screen.getByTestId("zayt-A04-poster", HIDDEN)).toBeTruthy();
    expect(isZaytPresented("return:2026-11-01")).toBe(false);
  });

  it("shows only the poster on a platform that has not passed the gate", async () => {
    mockMotionAllowed = false;
    render(<ZaytAnimation tier="M" animation="A15" height={112} presentationId="juz:juz_01_completed:t" />);
    await act(async () => undefined);
    expect(screen.getByTestId("zayt-A15-poster", HIDDEN)).toBeTruthy();
  });

  it("shows the poster for an event that is not new, such as a restored juz notice", async () => {
    render(<ZaytAnimation tier="M" animation="A15" height={112} presentationId={null} />);
    await act(async () => undefined);
    expect(screen.getByTestId("zayt-A15-poster", HIDDEN)).toBeTruthy();
  });

  it("waits on the first frame while Zayt is off screen, then plays when it scrolls in", async () => {
    jest.useFakeTimers();
    measureInWindow.mockImplementation((callback: (x: number, y: number, w: number, h: number) => void) =>
      callback(20, 5000, 51, 64),
    );
    render(<ZaytAnimation tier="S" animation="A08" height={64} presentationId="result:b" />);
    await act(async () => undefined);
    expect(screen.getByTestId("zayt-A08-waiting", HIDDEN)).toBeTruthy();
    expect(isZaytPresented("result:b")).toBe(false);

    measureInWindow.mockImplementation((callback: (x: number, y: number, w: number, h: number) => void) =>
      callback(20, 300, 51, 64),
    );
    await act(async () => {
      jest.advanceTimersByTime(450);
    });
    expect(screen.getByTestId("zayt-A08-playing", HIDDEN)).toBeTruthy();
    jest.useRealTimers();
  });

  it("changes the themed performance in place without presenting the celebration twice", async () => {
    const presented = jest.fn();
    const props = {tier:"S",animation:"A07",height:64,presentationId:"result:c",onPresented:presented} as const;
    const view = render(<ZaytAnimation {...props}/>);
    await act(async () => undefined);
    const light = mockScene.mock.lastCall![0];
    mockDark = true;
    view.rerender(<ZaytAnimation {...props}/>);
    const dark = mockScene.mock.lastCall![0];
    expect(dark.token).toBe(light.token);
    expect(dark.source).not.toBe(light.source);
    expect(presented).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("zayt-A07-playing", HIDDEN)).toBeTruthy();
  });

  it("keeps the same decoded poster through visibility and the first surface frame", async () => {
    jest.useFakeTimers();
    try {
      mockDelayFrame = true;
      let y = 5000;
      measureInWindow.mockImplementation((callback: (x: number, y: number, w: number, h: number) => void) => callback(20, y, 51, 64));
      const view = render(<ZaytAnimation tier="S" animation="A06" height={64} presentationId="cold" />);
      const poster = view.UNSAFE_getByType(Image);
      y = 100;
      await act(async () => jest.advanceTimersByTime(450));
      expect(view.UNSAFE_getByType(Image)).toBe(poster);
      expect(isZaytPresented("cold")).toBe(false);
      expect(mockAdvanceFrame).toBeDefined();
      act(() => mockAdvanceFrame?.());
      expect(view.UNSAFE_getByType(Image)).toBe(poster);
      expect(mockScene.mock.lastCall![0].token).toBe("event");
    } finally { jest.useRealTimers(); }
  });

  it("keeps the same poster through a change of held pose, so Zayt never leaves Home's card (B3-FIX H1)", async () => {
    const view = render(<ZaytAnimation tier="S" animation="eager" height={64} presentationId={null} />);
    await act(async () => undefined);
    const poster = view.UNSAFE_getByType(Image);
    expect(screen.getByTestId("zayt-eager-idle", HIDDEN)).toBeTruthy();
    // The session end refreshes Home's card behind it: the open pose becomes the done pose. Until the
    // new poster has drawn, the same poster image stays fully opaque in the same slot.
    mockHoldPoster = true;
    view.rerender(<ZaytAnimation tier="S" animation="warm" height={64} presentationId={null} />);
    expect(view.UNSAFE_getByType(Image)).toBe(poster);
    expect(StyleSheet.flatten(screen.getByTestId("zayt-poster-layer", HIDDEN).props.style).opacity).toBe(1);
  });

  it("starts consecutive event IDs, including a repeated animation", async () => {
    const presented = jest.fn();
    const view = render(<ZaytAnimation tier="S" animation="A06" height={64} presentationId="one" onPresented={presented} />);
    await act(async () => undefined);
    view.rerender(<ZaytAnimation tier="S" animation="A06" height={64} presentationId="two" onPresented={presented} />);
    expect(mockScene.mock.calls.map(([scene]) => scene.token)).toEqual(["event","event"]);
    expect(presented).toHaveBeenCalledTimes(2);
  });

  it("keeps an event unconsumed when the renderer fails", async () => {
    mockLoadFailure = true;
    render(<ZaytAnimation tier="M" animation="A15" height={112} presentationId="unread" />);
    await act(async () => undefined);
    expect(screen.getByTestId("zayt-A15-poster", HIDDEN)).toBeTruthy();
    expect(isZaytPresented("unread")).toBe(false);
  });

  it("a greeting returns to the same posture, with a cooldown and three greetings per visit", async () => {
    jest.useFakeTimers();
    try {
      const view = render(<ZaytAnimation tier="S" animation="warm" height={64} presentationId={null} />);
      await act(async () => undefined);
      const greet = () => fireEvent.press(screen.getByRole("button"));
      const completeGreeting = () => {
        for (const token of ["leave","hello","arrive"]) {
          expect(mockScene.mock.lastCall![0].token).toBe(token);
          act(() => mockEnd?.());
        }
        expect(mockScene.mock.lastCall![0].token).toBe("idle");
      };
      for (let visit = 0; visit < 3; visit++) {
        greet();
        completeGreeting();
        expect(screen.getByRole("button")).toBeDisabled();
        act(() => jest.advanceTimersByTime(3100));
      }
      expect(screen.getByRole("button")).toBeDisabled();
      view.rerender(<ZaytAnimation tier="S" animation="wave" height={64} presentationId={null}/>);
      expect(screen.getByRole("button")).toBeDisabled();
    } finally { jest.useRealTimers(); }
  });

  it("gives the greeting a 44 pt target around Home's small Zayt without moving the slot (INT-02)", async () => {
    for (const height of [40, 56, 64]) {
      const view = render(<ZaytAnimation tier="S" animation="warm" height={height} presentationId={null} />);
      await act(async () => undefined);
      const style = StyleSheet.flatten(screen.getByRole("button").props.style) as Record<string, number>;
      const width = Math.round(height * 0.8);
      expect(style.position).toBe("absolute");
      expect(width - style.left - style.right).toBeGreaterThanOrEqual(44);
      expect(height - style.top - style.bottom).toBeGreaterThanOrEqual(44);
      // The target only reaches outward, and not at all once the art is 44 pt on that side.
      for (const side of [style.left, style.right, style.top, style.bottom]) expect(side).toBeLessThanOrEqual(0);
      if (width >= 44) expect(Math.abs(style.left) + Math.abs(style.right)).toBe(0);
      view.unmount();
    }
  });

  it("stops at the poster when reduced motion turns on part way", async () => {
    const view = render(<ZaytAnimation tier="S" animation="A11" height={64} presentationId="result:d" />);
    await act(async () => undefined);
    expect(screen.getByTestId("zayt-A11-playing", HIDDEN)).toBeTruthy();
    mockReduceMotion = true;
    view.rerender(<ZaytAnimation tier="S" animation="A11" height={64} presentationId="result:d" />);
    await act(async () => undefined);
    expect(screen.getByTestId("zayt-A11-poster", HIDDEN)).toBeTruthy();
  });

  it("keeps the poster fully opaque until the first painted frame, then swaps both layers in one commit", async () => {
    mockHoldPoster = true;
    mockDelayFrame = true;
    const { STILLS } = jest.requireActual<typeof import("@/lib/zayt/assets")>("@/lib/zayt/assets");
    const view = render(<ZaytAnimation tier="S" animation="eager" height={40} presentationId={null} />);
    await act(async () => undefined);
    const poster = view.UNSAFE_getByType(Image);
    expect(poster.props.source).toBe(STILLS.S.eager.shared);
    // The poster has not drawn, so no renderer competes with it for the first frames.
    expect(mockAdvanceFrame).toBeUndefined();
    expect(screen.getByTestId("zayt-eager-poster", HIDDEN)).toBeTruthy();
    await act(async () => poster.props.onDisplay());
    expect(mockAdvanceFrame).toBeDefined();
    const opacity = (layer: string) => StyleSheet.flatten(screen.getByTestId(layer,HIDDEN).props.style).opacity;
    expect([opacity("zayt-poster-layer"),opacity("zayt-surface-layer")]).toEqual([1,0]);
    act(() => mockAdvanceFrame?.());
    expect([opacity("zayt-poster-layer"),opacity("zayt-surface-layer")]).toEqual([0,1]);
    expect(view.UNSAFE_getByType(Image)).toBe(poster);
  });

  it("unmounts Home idle in the background and when scrolled away", async () => {
    jest.useFakeTimers();
    let y = 100;
    const sub = jest.spyOn(AppState,"addEventListener");
    try {
      measureInWindow.mockImplementation(callback => callback(20,y,32,40));
      render(<ZaytAnimation tier="S" animation="wave" height={40} presentationId={null}/>);
      await act(async () => undefined);
      expect(mockScene.mock.lastCall![0]).toMatchObject({fps:12,idle:true});
      const notify = (state: "active" | "background") => { for (const [type, listener] of sub.mock.calls) if (type === "change") listener(state); };
      act(() => notify("background"));
      expect(screen.queryByTestId("zayt-surface-layer",HIDDEN)).toBeNull();
      act(() => notify("active"));
      expect(screen.getByTestId("zayt-wave-idle",HIDDEN)).toBeTruthy();
      y = 4000;
      act(() => jest.advanceTimersByTime(450));
      expect(screen.queryByTestId("zayt-surface-layer",HIDDEN)).toBeNull();
    } finally { sub.mockRestore(); jest.useRealTimers(); }
  });

  it("waits on the rest still for a new moment and shows the moment's v5 poster once it is not new", async () => {
    mockHoldPoster = true;
    const { STILLS } = jest.requireActual<typeof import("@/lib/zayt/assets")>("@/lib/zayt/assets");
    const first = render(<ZaytAnimation tier="S" animation="A21" height={64} presentationId="return:x" />);
    await act(async () => undefined);
    expect(first.UNSAFE_getByType(Image).props.source).toBe(STILLS.S.rest.shared);
    first.unmount();
    mockReduceMotion = true;
    const later = render(<ZaytAnimation tier="S" animation="A21" height={64} presentationId="return:x" />);
    await act(async () => undefined);
    expect(later.UNSAFE_getByType(Image).props.source).toBe(STILLS.S.wave.shared);
  });
});

describe("Show Zayt in the session summary (ZAY-02)", () => {
  const db = {} as AppDatabase;

  it("shows Zayt only when the setting is known to be on", async () => {
    const shown = render(<SessionHabitCards input={seResult(seOverview(LONG))} db={db} language="en" isDark={false} s={strings.en} />);
    await act(async () => undefined);
    expect(screen.queryByTestId("zayt-A06b-playing", HIDDEN)).toBeTruthy();
    shown.unmount();

    const hidden = render(
      <SessionHabitCards
        input={seResult(seOverview(LONG, { settings: { showZayt: false } }))}
        db={db}
        language="en"
        isDark={false}
        s={strings.en}
      />,
    );
    await act(async () => undefined);
    expect(screen.queryByTestId(/^zayt-/, HIDDEN)).toBeNull();
    hidden.unmount();

    render(<SessionHabitCards input={seResult(null)} db={db} language="en" isDark={false} s={strings.en} />);
    await act(async () => undefined);
    expect(screen.queryByTestId(/^zayt-/, HIDDEN)).toBeNull();
  });
});

describe("the reward sound request (WP-24, D-50)", () => {
  const db = {} as AppDatabase;
  const OLD = { localDate: "2026-01-01", status: "done" as const, fullMet: false };
  const requested = () => mockRewardSound.mock.calls.map(([props]) => ({ kind: props.kind, enabled: props.enabled }));
  const end = async (input: ReturnType<typeof seResult>) => {
    const view = render(<SessionHabitCards input={input} db={db} language="en" isDark={false} s={strings.en} />);
    await act(async () => undefined);
    return view;
  };

  it("asks for the drop when today's minimum is met, following the sound switch", async () => {
    (await end(seResult(seOverview([OLD, ...LONG], { settings: { zaytSounds: true } }))) ).unmount();
    expect(requested().at(-1)).toEqual({ kind: "drop", enabled: true });
    mockRewardSound.mockClear();
    await end(seResult(seOverview([OLD, ...LONG], { settings: { zaytSounds: false } })));
    expect(requested().at(-1)).toEqual({ kind: "drop", enabled: false });
  });

  it("asks for the glint at an A07 streak milestone", async () => {
    await end(seResult(seOverview([OLD, ...seRun(SE_TODAY, 30)], { settings: { zaytSounds: true } })));
    expect(screen.getByTestId("zayt-A07-playing", HIDDEN)).toBeTruthy();
    expect(requested().at(-1)).toEqual({ kind: "glint", enabled: true });
  });

  it("asks for nothing after extra review, below the minimum, or from the rest card", async () => {
    const done = seOverview([OLD, ...LONG], { settings: { zaytSounds: true } });
    (await end(seResult(done, { event: null }))).unmount();
    // Zayt sits in the rest suggestion after 45 minutes; that card is not a reward.
    const rest = await end(seResult(done, { durationMs: 50 * 60_000 }));
    expect(screen.getAllByTestId(/^zayt-A11/, HIDDEN).length).toBeGreaterThan(0);
    rest.unmount();
    const open = seOverview([OLD, ...seRun(addDays(SE_TODAY, -1), 20)], { settings: { zaytSounds: true } });
    await end(seResult(open, { event: null }));
    expect(mockRewardSound).not.toHaveBeenCalled();
  });

  it("asks only for a presentation that is new, never on a remount or without an event id", async () => {
    const reward = { kind: "drop" as const, enabled: true };
    const first = render(<ZaytAnimation tier="S" animation="A06" height={64} presentationId="result:sound" reward={reward} />);
    await act(async () => undefined);
    expect(mockRewardSound).toHaveBeenCalledWith(expect.objectContaining({ id: "result:sound", kind: "drop" }));
    first.unmount();
    mockRewardSound.mockClear();
    render(<ZaytAnimation tier="S" animation="A06" height={64} presentationId="result:sound" reward={reward} />);
    render(<ZaytAnimation tier="M" animation="A15" height={112} presentationId={null} reward={reward} />);
    await act(async () => undefined);
    expect(mockRewardSound).not.toHaveBeenCalled();
  });
});

describe("Show streak off in the session summary (6.10, D-17)", () => {
  const db = {} as AppDatabase;
  const seven = seRun(SE_TODAY, 7);
  // Outside the first week, so the streak milestone is the moment.
  const hidden = (days = seven) =>
    seOverview(days, { settings: { showStreak: false } });

  it("counts wird days instead of the streak, celebrates no streak milestone and offers no streak goal", async () => {
    const old = [{ localDate: "2026-10-01", status: "done" as const, fullMet: false }, ...seven];
    expect(sessionZayt(seResult(seOverview(old)), seContext())?.animation).toBe("A07");
    const hiddenInput = seResult(hidden(old));
    expect(sessionZayt(hiddenInput, seContext())?.animation).toBe("A06b");
    for (const language of ["en", "ar"] as const) {
      const view = render(<SessionHabitCards input={hiddenInput} db={db} language={language} isDark={false} s={strings[language]} />);
      await act(async () => undefined);
      expect(screen.getByText(language === "en" ? "8 wird days" : "أيام الوِرد: ٨")).toBeTruthy();
      expect(screen.queryByText(strings[language]["se.goal.title"])).toBeNull();
      expect(screen.queryByText(/in a row|على التوالي/)).toBeNull();
      // D-17: the plain done line, never "Your streak is safe for today".
      expect(screen.getByText(strings[language]["se.done"])).toBeTruthy();
      expect(screen.queryByText(strings[language].habitMinimumMet)).toBeNull();
      view.unmount();
    }
  });

  it("says the streak is back without its length", async () => {
    render(
      <SessionHabitCards
        input={seResult(hidden(seRun(SE_TODAY, 20)), { event: { kind: "earned_back", length: 9, restoredDays: 1 } })}
        db={db}
        language="en"
        isDark={false}
        s={strings.en}
      />,
    );
    await act(async () => undefined);
    expect(screen.getByText(strings.en["se.earn.back.plain"])).toBeTruthy();
  });
});

describe("the profile placeholder (7.3)", () => {
  it("uses the first visible character of the trimmed name", () => {
    expect(avatarInitial("  sara")).toBe("S");
    expect(avatarInitial("أحمد")).toBe("أ");
    expect(avatarInitial("   ")).toBeNull();
  });
});

describe("the lifetime tier for a screen without the habit overview (5.5, 5.9)", () => {
  const db = {} as AppDatabase;
  afterEach(() => jest.restoreAllMocks());

  it("reads the tier of the wird days recited so far, again after a habit change, and none after a failed read", async () => {
    const today = localDateOf(new Date());
    const read = jest.spyOn(habitQueries, "readHabitDays").mockResolvedValue(seRun(today, 40));
    const hook = renderHook(() => useZaytLifetimeTier(db));
    await waitFor(() => expect(hook.result.current).toBe(2));
    // Kept days without a recitation are not wird days: 99 recited is still tier 2, 100 is tier 3.
    read.mockResolvedValue([...seRun(addDays(today, -1), 99), ...seRun(today, 1, "grace")]);
    act(() => emitHabitChanged());
    await waitFor(() => expect(hook.result.current).toBe(2));
    read.mockResolvedValue(seRun(today, 100));
    act(() => emitHabitChanged());
    await waitFor(() => expect(hook.result.current).toBe(3));
    read.mockRejectedValue(new Error("locked"));
    act(() => emitHabitChanged());
    await waitFor(() => expect(hook.result.current).toBeUndefined());
    hook.unmount();
  });
});
