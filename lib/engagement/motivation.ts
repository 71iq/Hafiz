import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { putUserSetting } from "@/lib/database/user-settings";
import { addDays, diffDays, type LocalDate } from "@/lib/habit/dates";
import { HABIT_SETTING_KEYS, type HabitSettings } from "@/lib/habit/settings";
import { logEngagement, readEngagementLog, type EngagementEvent } from "@/lib/engagement/log";
import type { MotivationAnswer } from "@/lib/engagement/metrics";

/**
 * 9.3 and D-53: the 90-day check. From lifetime 30, every 90 days, Home asks what keeps the wird
 * going, with the optional automaticity item (M-16). Private and skippable: the answer, the offer and
 * the choice stay in engagement_log on this device. The answer acts once: "I'd feel bad if I didn't"
 * offers calm evenings and hiding the streak number, with "Keep as is" equal.
 */
export const MOTIVATION_FROM_LIFETIME = 30;
export const MOTIVATION_EVERY_DAYS = 90;

/**
 * The offers the check can make today. The fallback slot is offered by Home's timing card, which
 * reads the latest answer (lib/engagement/timing-load.ts). For `calm`, `calm` and `hideStreak` say
 * which buttons show; at least one is true. `reason` shows the user's own reason back (6.6, D-53).
 */
export type MotivationOffer =
  | Readonly<{ key: "calm"; calm: boolean; hideStreak: boolean }>
  | Readonly<{ key: "reason"; reason: string }>;

export type MotivationCheckInput = Readonly<{
  today: LocalDate;
  lifetime: number;
  /** Today's wird is done, so the question never stands before it. */
  doneToday: boolean;
  settings: Pick<HabitSettings, "profile" | "calmEvenings" | "showStreak">;
  events: readonly EngagementEvent[];
}>;

/** The last time the check was answered or skipped, or null. */
export function lastMotivationCheck(events: readonly EngagementEvent[]): LocalDate | null {
  let latest: LocalDate | null = null;
  for (const event of events) {
    if (
      (event.kind === "motivation" || event.kind === "motivation_skip") &&
      (latest === null || event.localDate > latest)
    ) {
      latest = event.localDate;
    }
  }
  return latest;
}

/**
 * Due from lifetime 30, then 90 days after the last answer or skip. Shown on a done day only, so it
 * never stands between the user and the wird, and never on a child profile, whose evenings are calm
 * already and whose answers a parent would give.
 */
export function motivationCheckDue(input: MotivationCheckInput): boolean {
  if (input.settings.profile === "child" || !input.doneToday || input.lifetime < MOTIVATION_FROM_LIFETIME) return false;
  const last = lastMotivationCheck(input.events);
  return last === null || diffDays(last, input.today) >= MOTIVATION_EVERY_DAYS;
}

/**
 * The 90-day check is on Home today: due, or answered or skipped today. Its "Others expect it of me"
 * answer owns the reason that day, so the long-term card's reason echo waits (one reason card a day).
 */
export function motivationCheckToday(input: MotivationCheckInput): boolean {
  return motivationCheckDue(input) || lastMotivationCheck(input.events) === input.today;
}

/**
 * D-53: the one change an answer offers, or null. "I'd feel bad if I didn't" offers calm evenings
 * while they are off and can take effect, and hiding the streak number while it shows. "The app
 * reminds me" and an automaticity of 6 or 7 lead to the fallback slot on Home's timing card, which
 * names its time. "Others expect it of me" shows the reason saved at a session end, when there is one
 * and its echo is not hidden (6.6); without one it offers nothing, so no offer promises a change the
 * app cannot make.
 *
 * `calmAvailable` is false on web until an Android app that reads habit_calm_evenings has run on the
 * account (P-13): web has no surface that reads it, older APKs ignore it, and Settings > Wird hides
 * its switch there, so accepting would change nothing the user could see or undo.
 */
export function motivationOffer(
  answer: MotivationAnswer | null,
  settings: Pick<HabitSettings, "calmEvenings" | "showStreak">,
  calmAvailable: boolean,
  /** The saved reason, or null when there is none or its echo is hidden. */
  reason: string | null = null,
): MotivationOffer | null {
  if (answer === "a4") return reason?.trim() ? { key: "reason", reason: reason.trim() } : null;
  if (answer !== "a2") return null;
  const calm = calmAvailable && !settings.calmEvenings;
  const hideStreak = settings.showStreak;
  if (!calm && !hideStreak) return null;
  return { key: "calm", calm, hideStreak };
}

/** The offer's heading, which names only the changes it shows buttons for. */
export function motivationOfferCopyKey(
  offer: Extract<MotivationOffer, { key: "calm" }>,
): "home.motivation.calmOffer" | "home.motivation.calmOnly" | "home.motivation.hideOffer" {
  if (offer.calm && offer.hideStreak) return "home.motivation.calmOffer";
  return offer.calm ? "home.motivation.calmOnly" : "home.motivation.hideOffer";
}

export async function recordMotivationAnswer(
  db: DatabaseExecutor,
  {
    answer,
    automaticity,
    now = new Date(),
  }: { answer: MotivationAnswer | null; automaticity: number | null; now?: Date },
): Promise<void> {
  await logEngagement(db, { kind: "motivation", data: { answer, automaticity }, now });
}

export async function skipMotivationCheck(db: DatabaseExecutor, now: Date = new Date()): Promise<void> {
  await logEngagement(db, { kind: "motivation_skip", now });
}

export type OfferChoice = "accept" | "hideStreak" | "keep";

/** M-24: an offer shown (choice null) or answered. */
export async function recordOffer(
  db: DatabaseExecutor,
  { key, choice, source, now = new Date() }: { key: string; choice: OfferChoice | null; source: string; now?: Date },
): Promise<void> {
  await logEngagement(db, { kind: "offer", key, data: { choice, source }, now });
}

/**
 * Apply a choice on the calm offer: calm evenings (synced habit_calm_evenings) or a hidden streak
 * (habit_show_streak false). The choice is logged with the change in one transaction.
 */
export async function chooseCalmOffer(
  database: AppDatabase,
  choice: OfferChoice,
  now: Date = new Date(),
): Promise<void> {
  await database.withTransactionAsync(async (db) => {
    if (choice === "accept") await putUserSetting(db, HABIT_SETTING_KEYS.calmEvenings, "true");
    if (choice === "hideStreak") await putUserSetting(db, HABIT_SETTING_KEYS.showStreak, "false");
    await recordOffer(db, { key: "calm", choice, source: "motivation", now });
  });
}

/** The check's events, for motivationCheckDue. */
export async function readMotivationEvents(db: DatabaseExecutor, today: LocalDate): Promise<EngagementEvent[]> {
  return readEngagementLog(db, {
    kinds: ["motivation", "motivation_skip"],
    since: addDays(today, -MOTIVATION_EVERY_DAYS - 1),
  });
}
