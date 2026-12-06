import type { LocalDate } from "@/lib/habit/dates";
import { addDays } from "@/lib/habit/dates";

/**
 * Engagement 3.13: Android's standby buckets, by the value UsageStatsManager.getAppStandbyBucket()
 * returns. `exempted` (5) is a system app's; Hafiz treats it as active.
 */
export type StandbyBucket = "active" | "working_set" | "frequent" | "rare" | "restricted";

/** From the least to the most limited. */
export const STANDBY_BUCKETS: readonly StandbyBucket[] = ["active", "working_set", "frequent", "rare", "restricted"];

/** The more limited of two readings; a missing one gives way to the other. */
export function worseBucket(a: StandbyBucket | null, b: StandbyBucket | null): StandbyBucket | null {
  if (a === null) return b;
  if (b === null) return a;
  return STANDBY_BUCKETS.indexOf(a) >= STANDBY_BUCKETS.indexOf(b) ? a : b;
}

/** What can keep a reminder from arriving on time, read natively (HafizWidgetModule.reliability). */
export type ReliabilitySignals = Readonly<{
  notificationsEnabled: boolean;
  /** SCHEDULE_EXACT_ALARM is granted, or the OS is older than Android 12 and needs no grant. */
  exactAlarms: boolean;
  /** ActivityManager.isBackgroundRestricted (Android 9+), false before. */
  backgroundRestricted: boolean;
  /** Null before Android 9. */
  standbyBucket: StandbyBucket | null;
  /** Build.VERSION.SDK_INT, so the exact-alarm page is offered only where it exists (31+). */
  sdk: number;
  /**
   * GR1-02: when Hafiz was force-stopped in the last 14 days, in milliseconds (ApplicationExitInfo,
   * API 30+; empty before, and missing on an older native build). A force-stop clears its alarms.
   */
  stoppedAt?: readonly number[];
}>;

/** UsageStatsManager bucket constants to names; anything past RESTRICTED (NEVER) is restricted. */
export function bucketOf(raw: unknown): StandbyBucket | null {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  if (raw <= 10) return "active";
  if (raw <= 20) return "working_set";
  if (raw <= 30) return "frequent";
  if (raw <= 40) return "rare";
  return "restricted";
}

/** The exact-alarm settings page exists from Android 12 (API 31). */
export const EXACT_ALARM_SDK = 31;

/** Whether the user can still allow exact times: Android 12+ without the grant. */
export function canAskExact(signals: ReliabilitySignals | null): boolean {
  return signals !== null && !signals.exactAlarms && signals.sdk >= EXACT_ALARM_SDK;
}

/** 3.13: a reminder shown more than 15 minutes after its time arrived late. */
export const LATE_DELIVERY_MS = 15 * 60 * 1000;
/** 3.13: the card looks at the last 7 delivered reminders. */
const RECENT_DELIVERIES = 7;
/** 3.13: 2 of those 7 arriving late show the card. */
const LATE_TO_SHOW = 2;
/** 3.13: a dismissed card stays away for 30 days. */
export const RELIABILITY_SILENCE_DAYS = 30;

/** A reminder this device saw in the tray, with the moment Android posted it. */
export type PostedReminder = Readonly<{ scheduledFor: string; postedAt: string }>;

/** How many of the last 7 reminders seen in the tray were posted more than 15 minutes late. */
export function lateDeliveries(rows: readonly PostedReminder[]): number {
  return [...rows]
    .filter((row) => Number.isFinite(Date.parse(row.scheduledFor)) && Number.isFinite(Date.parse(row.postedAt)))
    .sort((a, b) => Date.parse(b.scheduledFor) - Date.parse(a.scheduledFor))
    .slice(0, RECENT_DELIVERIES)
    .filter((row) => Date.parse(row.postedAt) - Date.parse(row.scheduledFor) > LATE_DELIVERY_MS).length;
}

/** GR1-02: reminders restored after the OS dropped them, on this many different dates... */
const STOPPED_TO_SHOW = 2;
/** ...within this many days, today included. */
const STOPPED_WINDOW_DAYS = 14;

/**
 * GR1-02: whether something keeps stopping Hafiz (a force-stop clears its alarms): a replan restored
 * dropped reminders on 2 different dates in the last 14 days. One restore can be a person's own
 * force-stop or an update, so it alone says nothing about the phone.
 */
export function keepsStopping(restoredOn: readonly LocalDate[], today: LocalDate): boolean {
  const from = addDays(today, -(STOPPED_WINDOW_DAYS - 1));
  return new Set(restoredOn.filter((date) => date >= from && date <= today)).size >= STOPPED_TO_SHOW;
}

/**
 * The Home card's message (home.reliable.*): `blocked` when notifications are off for Hafiz, `battery`
 * when Android restricts it in the background or keeps it in the Rare or Restricted bucket, `stopped`
 * when something on the phone keeps stopping Hafiz and clearing its reminders, `late` when 2 of the
 * last 7 reminders came more than 15 minutes late. `exact` is `late` where allowing exact times is the fix.
 */
export type ReliabilityIssue = "blocked" | "battery" | "stopped" | "late" | "exact";

export type ReliabilityCardInput = Readonly<{
  /** The master switch is on. With reminders off nothing can be late. */
  remindersOn: boolean;
  /** The OS notification permission. Only a denial counts: an install not asked yet is not blocked. */
  permission: "granted" | "denied" | "undetermined" | "unsupported";
  signals: ReliabilitySignals | null;
  posted: readonly PostedReminder[];
  /** The local dates a replan restored reminders the OS had dropped (engagement_log reminders_restored). */
  restoredOn?: readonly LocalDate[];
  /** The local date the card was last dismissed, if any. */
  dismissedOn: LocalDate | null;
  today: LocalDate;
}>;

/**
 * 3.13: the one reason the card shows, or null. It shows while a cause holds and reminders are on,
 * and after a dismissal stays away for 30 days. Notifications off comes first, since nothing arrives;
 * then background limits; then repeated stops (GR1-02); then measured lateness.
 */
export function reliabilityIssue(input: ReliabilityCardInput): ReliabilityIssue | null {
  if (!input.remindersOn) return null;
  if (input.dismissedOn !== null && addDays(input.dismissedOn, RELIABILITY_SILENCE_DAYS) > input.today) return null;
  const { signals } = input;
  if (input.permission === "denied" || (input.permission === "granted" && signals?.notificationsEnabled === false)) {
    return "blocked";
  }
  if (signals?.backgroundRestricted || signals?.standbyBucket === "rare" || signals?.standbyBucket === "restricted") {
    return "battery";
  }
  if (keepsStopping(input.restoredOn ?? [], input.today)) return "stopped";
  if (lateDeliveries(input.posted) >= LATE_TO_SHOW) return canAskExact(signals) ? "exact" : "late";
  return null;
}
