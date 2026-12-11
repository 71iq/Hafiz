import { useEffect, useState } from "react";
import type { AppDatabase } from "@/lib/database/types";
import { lifetimeTier } from "@/lib/engagement/facts";
import { localDateOf } from "@/lib/habit/dates";
import { readHabitDays } from "@/lib/habit/queries";
import { readHabitSettings, type HabitSettings } from "@/lib/habit/settings";
import { lifetimeWirdDays, toDayMap } from "@/lib/habit/streak";
import { subscribeHabitChanged } from "@/lib/habit/use-habit-overview";
import type { Escalation, Phase } from "@/lib/engagement/deadline";
import type { DayState } from "@/lib/engagement/describe";
import type { ZaytPose } from "@/lib/zayt/machine";

/**
 * 10.3: which Zayt events have already played. An event plays once, when it is new: a session result,
 * a return episode, a juz completed on this device or a just-finished Journey. The record lives here,
 * outside the image component, so a remount, a revisit, a sync or a restore shows the poster instead
 * of a replay. Only the return episode is kept across launches (by its caller); the other events
 * cannot reappear after a restart.
 */
const MAX_TRACKED_ZAYT_EVENTS = 512;
const presented = new Set<string>();
/** Events created on this device in this run, such as a juz unlocked by a review just now. */
const live = new Set<string>();
const resultIds = new WeakMap<object, string>();
let nextResultId = 0;

function addBounded(set: Set<string>, id: string): void {
  if (set.has(id)) return;
  if (set.size >= MAX_TRACKED_ZAYT_EVENTS) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
  set.add(id);
}

export function isZaytPresented(id: string): boolean {
  return presented.has(id);
}

export function markZaytPresented(id: string): void {
  addBounded(presented, id);
}

/** A session result's event ID, stable for as long as the flow keeps that result object. */
export function zaytResultEventId(result: object): string {
  let id = resultIds.get(result);
  if (!id) {
    nextResultId += 1;
    id = `result:${nextResultId}`;
    resultIds.set(result, id);
  }
  return id;
}

export function markZaytLiveEvent(id: string): void {
  addBounded(live, id);
}

export function isZaytLiveEvent(id: string): boolean {
  return live.has(id);
}

export function resetZaytPresentationsForTests(): void {
  presented.clear();
  live.clear();
}

/**
 * The Show Zayt setting (ZAY-02) for screens without the habit overview. Unknown while it loads,
 * and a failed read hides Zayt.
 */
export function useZaytSettings(db: AppDatabase): HabitSettings | null | undefined {
  const [settings, setSettings] = useState<HabitSettings | null>();
  useEffect(() => {
    let generation = 0;
    const read = () => {
      const request = ++generation;
      void readHabitSettings(db).then(
        (value) => { if (request === generation) setSettings(value); },
        () => { if (request === generation) setSettings(null); },
      );
    };
    read();
    const unsubscribe = subscribeHabitChanged(read);
    return () => { generation++; unsubscribe(); };
  }, [db]);
  return settings;
}

/**
 * 5.5, 5.9: the lifetime tier whose trick a celebration plays, for a screen without the habit
 * overview (the Journey's A15). Undefined while it loads or when the read fails, which plays the
 * moment without a trick rather than a wrong one.
 */
export function useZaytLifetimeTier(db: AppDatabase): number | undefined {
  const [tier, setTier] = useState<number | undefined>(undefined);
  useEffect(() => {
    let current = true;
    const read = () =>
      readHabitDays(db)
        .then((days) => {
          if (current) setTier(lifetimeTier(lifetimeWirdDays(toDayMap(days), localDateOf(new Date()))));
        })
        .catch(() => {
          if (current) setTier(undefined);
        });
    void read();
    const unsubscribe = subscribeHabitChanged(() => void read());
    return () => {
      current = false;
      unsubscribe();
    };
  }, [db]);
  return tier;
}

/** 5.2: who holds Home's one Zayt. */
export type HomeZaytHolder = "welcome" | "juz" | "streak";

/**
 * 5.2: one Zayt per screen on Home, in this order: the welcome-back card, then a juz notice, then
 * the streak card's still, which hides when another shows. Null while Show Zayt is off or unknown,
 * and while the reliability card shows, since Zayt is never beside one (5.7, D-56).
 */
export function homeZaytHolder(
  input: Readonly<{ showZayt: boolean; welcomeBack: boolean; juzNotice: boolean; reliabilityCard?: boolean }>,
): HomeZaytHolder | null {
  if (!input.showZayt || input.reliabilityCard) return null;
  if (input.welcomeBack) return "welcome";
  if (input.juzNotice) return "juz";
  return "streak";
}

/**
 * 5.3 Home column: Zayt's still on the streak card for the day state. `wave` greets a start or a
 * fresh start, `warm` an open day, `eager` only from the eager start on a stake evening (and in a
 * make-up's last hours with the streak at stake), `sit` in `rest` and on days off, `done` the A06
 * poster, `milestone` the A07 poster and `welcome` the A04 poster.
 */
export type HomeZaytPose = "wave" | "warm" | "eager" | "sit" | "done" | "milestone" | "welcome";

/**
 * 2.9.1: the mood family a pose belongs to, shared with the widget and the notification icon. Calm
 * and warm are one family here: 2.9 pairs Home's warm still with the widget's calm set on an open
 * morning, and only eager, rest and celebrate tell a different story.
 */
export type ZaytMoodFamily = "warm" | "eager" | "rest" | "celebrate";

export function homeZaytMood(pose: HomeZaytPose): ZaytMoodFamily {
  switch (pose) {
    case "eager":
      return "eager";
    case "sit":
      return "rest";
    case "done":
    case "milestone":
      return "celebrate";
    case "wave":
    case "warm":
    case "welcome":
      return "warm";
  }
}

export type HomeZaytPoseInput = Readonly<{
  dayState: DayState;
  phase: Phase | null;
  escalation: Escalation;
  milestone: boolean;
  monthMet: boolean;
  returnDay: boolean;
  /** DAY-FRESH after a gap of 7 or more. */
  longGap: boolean;
  /** DAY-EARNBACK with today's wird counted: the A06 poster, as the widget's done set (2.9). */
  doneToday?: boolean;
  /** D-53 calm evenings: nothing escalates, as the widget stops at steady (4.3). */
  calmEvenings?: boolean;
  /**
   * GR1-06 (5.3): a linked person's cheer is on Home today. Zayt waves in place of its warm still,
   * the same mood family, so Home keeps one Zayt and agrees with the widget, which never shows links.
   */
  cheer?: boolean;
}>;

/**
 * 5.3, with its rule: no pose is less happy because today is open; only eager reacts to an open day,
 * and only while the real deadline escalates (a stake evening kind from the eager start, or a
 * make-up with the streak at stake), never in `rest`, for a child or with the streak hidden, which
 * the deadline already rules out.
 */
export function homeZaytPose(input: HomeZaytPoseInput): HomeZaytPose {
  const steady = input.escalation === "steady" || input.calmEvenings === true;
  switch (input.dayState) {
    case "DAY-START":
    case "DAY-NOPLAN":
      return "wave";
    case "DAY-OPEN":
      if (input.phase === "rest") return "sit";
      return steady ? (input.cheer ? "wave" : "warm") : "eager";
    case "DAY-MAKEUP":
      return steady ? "warm" : "eager";
    case "DAY-EARNBACK":
      return input.doneToday ? "done" : input.cheer ? "wave" : "warm";
    case "DAY-KEPT":
    case "DAY-DONE":
      if (input.returnDay) return "welcome";
      if (input.milestone || input.monthMet) return "milestone";
      return "done";
    case "DAY-OFF":
    case "DAY-PAUSED":
      return "sit";
    case "DAY-FRESH":
      return input.longGap ? "welcome" : "wave";
  }
}

/**
 * 5.3: the v5 still Home's Zayt shows for a pose. A done day shows the shimmer, a milestone or the
 * month met the milestone glow, and a return waves.
 */
export type HomeZaytArt = ZaytPose;

export function homeZaytArt(pose: HomeZaytPose): HomeZaytArt {
  switch (pose) {
    case "done":
      return "shimmer";
    case "welcome":
      return "wave";
    case "wave":
    case "warm":
    case "eager":
    case "sit":
    case "milestone":
      return pose;
  }
}

/** 2.9.1: the family of a widget still (lib/widget/copy.ts WIDGET_POSE_SETS), its halo form included. */
export function widgetZaytMood(pose: string): ZaytMoodFamily {
  switch (pose.replace(/_halo$/, "")) {
    case "eager":
    case "bounce_up":
    case "lean_in":
    case "antsy":
    case "ready":
      return "eager";
    case "sit":
      return "rest";
    case "shimmer":
    case "milestone":
      return "celebrate";
    default:
      return "warm";
  }
}

/** 5.2: 40 pt on ordinary days, 56 pt on event days (a milestone, the month met, a return). */
export function homeZaytHeight(pose: HomeZaytPose): number {
  return pose === "milestone" || pose === "welcome" ? 56 : 40;
}
