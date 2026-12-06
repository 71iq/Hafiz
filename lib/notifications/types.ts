import type { LocalDate } from "@/lib/habit/dates";
import type { PrayerName } from "@/lib/prayer/times";

/** Spec 5.8.2. */
export const NOTIFICATION_TYPES = [
  "wird_reminder",
  "streak_at_risk",
  "remind_later",
  "late_reminder",
  "makeup_window",
  "grace_used",
  "earnback_open",
  "friday_kahf",
  "comeback",
  "review_reminder",
  "quiet_notice",
  "season",
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/**
 * Types with their own switch in Settings and their own synced `notif_pref_<type>` value. The review
 * reminder (REMIND-07) has none: `notif_pref_review_anchor` alone turns it on or off, so no second
 * value can contradict it. The quiet notice (3.10, the LS-1 stop note) follows the master switch
 * only. The season invitation (3.1, LS-8 to LS-10) follows the comeback switch, since it replaced
 * the comeback reminder's Ramadan invitation. All stay in NOTIFICATION_TYPES so a tap on them is
 * still recognized.
 */
type UntoggledType = "review_reminder" | "quiet_notice" | "season";
export type ToggleableNotificationType = Exclude<NotificationType, UntoggledType>;
const UNTOGGLED: ReadonlySet<NotificationType> = new Set<NotificationType>([
  "review_reminder",
  "quiet_notice",
  "season",
]);
export const TOGGLEABLE_NOTIFICATION_TYPES: readonly ToggleableNotificationType[] = NOTIFICATION_TYPES.filter(
  (type): type is ToggleableNotificationType => !UNTOGGLED.has(type),
);

/** 5.8.2 defaults. late_reminder and friday_kahf are opt-in. remind_later is the "Remind me in 1 hour" action. */
const DEFAULT_TYPE_PREFS: Readonly<Record<ToggleableNotificationType, boolean>> = {
  wird_reminder: true,
  streak_at_risk: true,
  remind_later: true,
  late_reminder: false,
  makeup_window: true,
  grace_used: true,
  earnback_open: true,
  friday_kahf: false,
  comeback: true,
};

/**
 * Reminders that ask for a session, which count as ignored when no session follows within 2 hours
 * (NOT-09). Kahf messages, the review reminder and the season invitation are not counted (3.1), so
 * ignoring an extra never thins the main reminder. The planner projects the same set. grace_used
 * keeps its deployed type and switch: the grace note (8.2.7) on the day the grace day settles.
 */
export const COUNTED_FOR_BACKOFF: ReadonlySet<NotificationType> = new Set<NotificationType>([
  "wird_reminder",
  "streak_at_risk",
  "remind_later",
  "late_reminder",
  "makeup_window",
  "grace_used",
  "earnback_open",
  "comeback",
]);

/**
 * Types that are about today's wird. They stop once the minimum is done (NOT-05) or the day is covered.
 * The review reminder is not one: it stays due after the minimum while review is left (REMIND-07).
 */
export const WIRD_TYPES: ReadonlySet<NotificationType> = new Set<NotificationType>([
  "wird_reminder",
  "streak_at_risk",
  "remind_later",
  "late_reminder",
  "makeup_window",
  "grace_used",
  "earnback_open",
  "comeback",
]);

/** The plan anchor (3.3, 5.5): minutes after a chosen prayer, or a clock time. */
export type ReminderAnchor =
  | Readonly<{ kind: "prayer"; prayer: PrayerName; offsetMinutes: number }>
  | Readonly<{ kind: "clock"; minutes: number }>;

/** ANC-01: after Fajr by default; 5.8.2: 20 minutes after the prayer. */
export const DEFAULT_ANCHOR: ReminderAnchor = { kind: "prayer", prayer: "fajr", offsetMinutes: 20 };
export const MAX_PRAYER_OFFSET_MINUTES = 120;

/** NOT-10: in Ramadan the user may move the anchor to after Taraweeh or before Suhoor. */
export const RAMADAN_ANCHORS = ["after_taraweeh", "before_suhoor"] as const;
export type RamadanAnchor = (typeof RAMADAN_ANCHORS)[number];

export type ReminderPrefs = Readonly<{
  /** The master switch (NOT-11). Turning it off keeps each type's own setting. */
  enabled: boolean;
  types: Readonly<Record<ToggleableNotificationType, boolean>>;
  anchor: ReminderAnchor;
  /**
   * REMIND-07: the optional second sitting for review, or null when it is off. It keeps its own time
   * in Ramadan; only the main anchor follows the Ramadan time.
   */
  reviewAnchor: ReminderAnchor | null;
  /** Preferred clock time for Later, or an explicit opt-out. Unset until the learner chooses. */
  backup: number | "off" | null;
  ramadanAnchor: RamadanAnchor | null;
  /** AMB-04: show 1 on the app icon while today's wird is open. */
  badge: boolean;
}>;

export const DEFAULT_REMINDER_PREFS: ReminderPrefs = {
  enabled: true,
  types: DEFAULT_TYPE_PREFS,
  anchor: DEFAULT_ANCHOR,
  reviewAnchor: null,
  backup: null,
  ramadanAnchor: null,
  badge: false,
};

/** Where a tap on the notification leads. */
export type ReminderRoute = "home" | "wird" | "kahf";

/** 3.1: the five notification large icons, Zayt stills by mood (drawable-nodpi/zayt_n_*.webp). */
export const NOTIFICATION_ICONS = [
  "zayt_n_wave",
  "zayt_n_warm",
  "zayt_n_eager",
  "zayt_n_ready",
  "zayt_n_shimmer",
] as const;
export type NotificationIcon = (typeof NOTIFICATION_ICONS)[number];

/** 8.2.17: the three preset cheers a linked person can send. */
export type CheerKind = "wave" | "together" | "cheer";
/** 3.17: the clause that follows a cheer, by the slot it rides, so a stake slot keeps its stake. */
export type CheerClause = "clause.step" | "clause.grace" | "clause.streak" | "clause.makeup";

/** One planned notification, before its text is rendered. */
export type PlannedSlot = Readonly<{
  /** A locally chosen cue for this date's morning invitation. */
  intention?: import("@/lib/engagement/intention").IntentionEvent;
  type: NotificationType;
  localDate: LocalDate;
  at: Date;
  templateId: string;
  vars: Readonly<Record<string, string | number>>;
  route: ReminderRoute;
  /**
   * 2.9.2, 3.2: `wird:<date>` on every wird-type notification but Later. The D-40 patch skips
   * presentation while the gate for that date is set (the day is done). Inert without the patch.
   */
  gate?: string;
  /** 3.1: the Zayt still for the mood at this instant, with Show Zayt on. Read by the D-40 patch. */
  largeIcon?: NotificationIcon;
  /** 3.18: the text stays private on a secure lock screen, with notifPublic as the public title. */
  sensitive?: boolean;
  /** 3.17: a cheer carried as the body's prefix, followed by the slot's own clause. */
  cheer?: Readonly<{ kind: CheerKind; buddy: string; clause: CheerClause }>;
  /**
   * Keep a reminder of this type and date already scheduled, but schedule none new: today's late
   * reminder planned at 23:00 or later. It passed the same checks as any slot (completion, settings,
   * cap, back-off), so an alarm set earlier stays unless one of them now says no.
   */
  existingOnly?: boolean;
}>;

/** A notification_log row (spec 7.2). Device-local, never synced. */
export type NotificationLogRow = {
  id: string;
  type: string;
  template_id: string;
  local_date: LocalDate;
  scheduled_for: string;
  os_id: string | null;
  delivered_at: string | null;
  opened_at: string | null;
  converted: number;
  cancelled_at: string | null;
  /** 3.9: the language the reminder was worded in, "en" or "ar"; null on rows from before. */
  language?: string | null;
  /** 3.9: the template's voice pool, "zayt" or "plain"; null on rows from before. */
  pool?: string | null;
  /** 3.9: where it showed, "notification" for a scheduled reminder; null on rows from before. */
  surface?: string | null;
  /** 3.13: when Android posted it, read from the tray or a tap; null until seen. Measures lateness. */
  posted_at?: string | null;
};
