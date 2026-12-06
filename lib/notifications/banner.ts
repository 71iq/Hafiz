import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { loadCopyPacks } from "@/lib/engagement/copy-packs-load";
import { ramadanPlanOfferOpen } from "@/lib/engagement/long-term";
import { readRamadanPlan } from "@/lib/engagement/long-term-load";
import { pickShownAt, readPicks, storePick } from "@/lib/engagement/log";
import { SUCCESS_WINDOW_DAYS } from "@/lib/engagement/select";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import { deviceClock, type DayClock } from "@/lib/notifications/clock";
import { projectHabit } from "@/lib/notifications/habit-projection";
import { isSetAsideToday, planNotifications } from "@/lib/notifications/planner";
import { reminderPlatform } from "@/lib/notifications/platform";
import { hijriDateOf, RAMADAN_MONTH } from "@/lib/notifications/ramadan";
import { loadReminderContext, rescheduleReminders } from "@/lib/notifications/schedule";
import {
  bannerDismissedSchema,
  LOCAL_KEYS,
  ramadanOfferSchema,
  readLocalSetting,
  writeLocalSetting,
  writeReminderPref,
} from "@/lib/notifications/settings";
import { renderNotification, type Language, type TemplateUse } from "@/lib/notifications/templates";
import { WIRD_TYPES, type NotificationType, type RamadanAnchor, type ReminderRoute } from "@/lib/notifications/types";

export type ReminderBanner =
  | Readonly<{ kind: "ramadan_offer"; hijriYear: number; localDate: LocalDate; textKey: RamadanOfferKey }>
  | Readonly<{
      kind: "reminder";
      type: NotificationType;
      localDate: LocalDate;
      title: string;
      body: string;
      route: ReminderRoute;
    }>;

/** 3.9: the banner is its own surface, with its own stored picks and 10-day rule. */
export const BANNER_SURFACE = "banner";

/** The banner's earlier lines (picks whose instant passed) and today's stored picks by type. */
async function readBannerLines(
  db: DatabaseExecutor,
  today: LocalDate,
  now: Date,
): Promise<{ history: TemplateUse[]; preferred: Map<string, string> }> {
  try {
    const picks = await readPicks(db, BANNER_SURFACE, addDays(today, -SUCCESS_WINDOW_DAYS));
    const history: TemplateUse[] = [];
    const preferred = new Map<string, string>();
    for (const pick of picks) {
      if (pick.slot === null || pick.key === null) continue;
      if (pick.localDate === today) preferred.set(`${pick.slot}|${today}`, pick.key);
      else if (pickShownAt(pick).getTime() <= now.getTime()) history.push({ templateId: pick.key, at: pickShownAt(pick) });
    }
    return { history, preferred };
  } catch (error) {
    console.warn("[Reminders] Could not read the banner's lines:", error);
    return { history: [], preferred: new Map() };
  }
}

const STATE_FOR_TYPE: Partial<Record<NotificationType, readonly string[]>> = {
  makeup_window: ["make_up_open"],
  streak_at_risk: ["at_risk"],
  late_reminder: ["at_risk"],
  grace_used: ["at_risk"],
  earnback_open: ["earn_back"],
  // REMIND-07's habit gate without today's minimum. With the minimum met it shows under any headline,
  // an open earn-back included, while review is left.
  review_reminder: ["at_risk", "empty", "make_up_open"],
};

/** Reminders that stay true once today's minimum is met: al-Kahf, and the second sitting while review is left. */
const SHOWN_WHEN_DONE: ReadonlySet<NotificationType> = new Set<NotificationType>(["friday_kahf", "review_reminder"]);

export type RamadanOfferKey = "notifRamadanOffer" | "notifRamadanOfferRest";

/** GR2-01: "Ramadan has begun" holds for its first week (1 to 7 Ramadan); from the 8th the offer is for the rest of it. */
export function ramadanOfferKey(hijriDay: number): RamadanOfferKey {
  return hijriDay <= 7 ? "notifRamadanOffer" : "notifRamadanOfferRest";
}

/**
 * The in-app reminder for right now (NOT-03). Web always uses it because it cannot schedule; native
 * uses it only while notifications are not allowed. It is the latest reminder due today under the
 * same rules as the notifications, still true at `now`, and not dismissed today. During the first
 * days of Ramadan it offers the Ramadan reminder times once (NOT-10).
 */
export async function loadReminderBanner(
  db: AppDatabase,
  {
    now = new Date(),
    language,
    clock = deviceClock,
    streakCardShown = false,
  }: {
    now?: Date;
    language?: Language;
    clock?: DayClock;
    /**
     * REMIND-06: Home's streak card is on screen and already says the wird reminder's step and
     * stake, so the banner skips wird-type reminders and shows the latest other one due.
     */
    streakCardShown?: boolean;
  } = {},
): Promise<ReminderBanner | null> {
  const context = await loadReminderContext(db, { now, language, clock });
  const { prefs, input } = context;
  if (!prefs.enabled) return null;
  const today = clock.dateOf(now);

  // D-32: the adjusted Hijri date, so the offer starts on the same day as the Ramadan plan offer.
  const hijri = (input.hijri ?? hijriDateOf)(today);
  if (hijri?.month === RAMADAN_MONTH && prefs.ramadanAnchor === null) {
    const offered = await readLocalSetting(db, LOCAL_KEYS.ramadanOffer, ramadanOfferSchema);
    // One Ramadan card at a time: on 1 to 3 Ramadan the plan offer comes first (GR1-01).
    const planFirst = offered?.hijri_year !== hijri.year && ramadanPlanOfferOpen(hijri, await readRamadanPlan(db).catch(() => null));
    if (offered?.hijri_year !== hijri.year && !planFirst) {
      return { kind: "ramadan_offer", hijriYear: hijri.year, localDate: today, textKey: ramadanOfferKey(hijri.day) };
    }
  }

  if (reminderPlatform.supportsScheduling && (await reminderPlatform.getPermission()).status === "granted") return null;

  // D-38: the cached copy packs join the template pools before the plan picks a line, so the
  // banner's stored pick for today (D-10) still resolves when nothing else has loaded them yet.
  await loadCopyPacks(db);
  const dayStart = clock.at(today, 0);
  const lines = await readBannerLines(db, today, now);
  const plan = planNotifications({
    ...input,
    // Plan from just before midnight so every slot of today counts as upcoming.
    now: new Date(dayStart.getTime() - 1),
    horizonDays: 2,
    backoff: 0,
    delivered: [],
    remindLater: null,
    surface: BANNER_SURFACE,
    lineHistory: lines.history,
    preferredTemplates: lines.preferred,
  });
  const snapshot = projectHabit(input, today, now).snapshot;
  const minimumMet = snapshot.streak.todayStatus === "done";
  const dueAll = plan.slots.filter((slot) => slot.at.getTime() <= now.getTime() && slot.localDate === today);
  const wirdDue = dueAll.some((slot) => WIRD_TYPES.has(slot.type));
  // Under the streak card a due wird reminder still holds REMIND-07's review banner back until the
  // minimum is met, as it would if it were shown.
  const due = streakCardShown
    ? dueAll.filter(
        (slot) => !WIRD_TYPES.has(slot.type) && !(slot.type === "review_reminder" && !minimumMet && wirdDue),
      )
    : dueAll;
  // Before today's minimum, the main sitting's reminder keeps the banner when it is due: REMIND-07's
  // review banner takes over only once the minimum is met or nothing else is due.
  const latestDue = due[due.length - 1];
  const latest =
    latestDue?.type === "review_reminder" && !minimumMet
      ? (due.filter((slot) => WIRD_TYPES.has(slot.type)).at(-1) ?? latestDue)
      : latestDue;
  if (!latest) return null;

  const current = snapshot.headline.kind;
  if (["excused_today", "rest_day", "kept_today", "paused"].includes(current) && latest.type !== "friday_kahf") return null;
  if (current === "done_today" && !SHOWN_WHEN_DONE.has(latest.type)) return null;
  if (latest.type === "review_reminder") {
    // Today's review state at `now`, not when the plan was made, and never on a day set aside.
    if (!context.reviewLeft.left || isSetAsideToday(snapshot, input.habit.pause, today)) return null;
    if (!minimumMet && !STATE_FOR_TYPE.review_reminder!.includes(current)) return null;
  } else {
    const needed = STATE_FOR_TYPE[latest.type];
    if (needed && !needed.includes(current)) return null;
  }

  const dismissed = await readLocalSetting(db, LOCAL_KEYS.bannerDismissed, bannerDismissedSchema);
  if (dismissed?.local_date === today && dismissed.kind === latest.type) return null;

  const { title, body } = renderNotification(latest, context.language, context.surahNames);
  // D-10: the line shown is the banner's pick for today and its type, so it holds through the day.
  await storePick(db, { surface: BANNER_SURFACE, date: today, slot: latest.type, key: latest.templateId, now }).catch(
    (error: unknown) => console.warn("[Reminders] Could not store the banner's line:", error),
  );
  return { kind: "reminder", type: latest.type, localDate: today, title, body, route: latest.route };
}

/** Hide the banner for the rest of the day. A later reminder of another type can still show. */
export async function dismissReminderBanner(db: DatabaseExecutor, banner: ReminderBanner): Promise<void> {
  if (banner.kind === "ramadan_offer") {
    await writeLocalSetting(db, LOCAL_KEYS.ramadanOffer, { hijri_year: banner.hijriYear });
    return;
  }
  await writeLocalSetting(db, LOCAL_KEYS.bannerDismissed, { local_date: banner.localDate, kind: banner.type });
}

/** NOT-10: answer the Ramadan offer once. A choice moves the anchor for Ramadan only. */
export async function answerRamadanOffer(
  db: AppDatabase,
  { hijriYear, choice, now = new Date() }: { hijriYear: number; choice: RamadanAnchor | null; now?: Date },
): Promise<void> {
  if (choice) await writeReminderPref(db, { kind: "ramadanAnchor", value: choice });
  await writeLocalSetting(db, LOCAL_KEYS.ramadanOffer, { hijri_year: hijriYear });
  await rescheduleReminders(db, { now });
}
