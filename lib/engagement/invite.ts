/**
 * GR1-03: the first-week invite on Home. On lifetime wird days 2 to 7, an adult with an account,
 * where the server has links on and no link exists yet, sees one card: Invite a buddy, Link your
 * teacher or Not now. It shows on one date only, answered or not, never on a child profile, and it
 * is that day's one offer (D-55): it waits for a day with no other offer, and the session end offers
 * nothing more on its day. Its state stays on this device.
 */
import { z } from "zod";
import type { DatabaseExecutor } from "@/lib/database/types";
import { putUserSetting } from "@/lib/database/user-settings";
import { logEngagement, readEngagementLog } from "@/lib/engagement/log";
import type { LocalDate } from "@/lib/habit/dates";

/** Device-only: the date the invite showed and, once answered, the answer. */
export const INVITE_KEY = "device_engagement_invite";
/** engagement_log surface and key of the invite's offer rows (D-55). */
export const INVITE_SURFACE = "home";
export const INVITE_OFFER_KEY = "invite";

export const INVITE_ANSWERS = ["buddy", "teacher", "later"] as const;
export type InviteAnswer = (typeof INVITE_ANSWERS)[number];

const inviteSchema = z.object({
  shown: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  answer: z.enum(INVITE_ANSWERS).optional(),
});
export type InviteRecord = z.infer<typeof inviteSchema>;

/** First-week wird days on which the invite may show: after the first, through the seventh. */
export const INVITE_FIRST_DAY = 2;
export const INVITE_LAST_DAY = 7;

export type InviteInput = Readonly<{
  today: LocalDate;
  /** 2.4 firstWeekDay: the wird days so far while the first week runs, else null. */
  firstWeekDay: number | null;
  child: boolean;
  signedIn: boolean;
  /** The server's links_enabled flag. */
  linksOn: boolean;
  /** This account already has a link, so there is nothing to invite to. */
  linked: boolean;
  record: InviteRecord | null;
  /** Another offer showed today: a session-end offer, a Home setup offer or a long-term offer. */
  otherOfferToday: boolean;
}>;

/** Whether Home shows the invite today. */
export function inviteDue(input: InviteInput): boolean {
  if (input.child || !input.signedIn || !input.linksOn || input.linked) return false;
  if (input.record) return input.record.shown === input.today && input.record.answer === undefined;
  const day = input.firstWeekDay;
  if (day === null || day < INVITE_FIRST_DAY || day > INVITE_LAST_DAY) return false;
  return !input.otherOfferToday;
}

export function parseInviteRecord(value: string | null): InviteRecord | null {
  if (!value) return null;
  try {
    const parsed = inviteSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function readInviteRecord(db: DatabaseExecutor): Promise<InviteRecord | null> {
  const row = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM user_settings WHERE key = ? AND deleted_at IS NULL",
    [INVITE_KEY],
  );
  return parseInviteRecord(row?.value ?? null);
}

/** An offer other than the invite showed today (D-55 reads the same rows). */
export async function otherOfferShownToday(db: DatabaseExecutor, today: LocalDate): Promise<boolean> {
  const offers = await readEngagementLog(db, { kinds: ["offer"], since: today });
  return offers.some(
    (entry) => entry.localDate === today && !(entry.surface === INVITE_SURFACE && entry.key === INVITE_OFFER_KEY),
  );
}

/** The invite showed: it keeps this date, and the day's one offer is taken. */
export async function recordInviteShown(db: DatabaseExecutor, today: LocalDate): Promise<void> {
  const record = await readInviteRecord(db);
  if (record) return;
  await putUserSetting(db, INVITE_KEY, JSON.stringify({ shown: today } satisfies InviteRecord));
  await logEngagement(db, { kind: "offer", surface: INVITE_SURFACE, key: INVITE_OFFER_KEY, data: { choice: "shown" } });
}

/** Invite a buddy, Link your teacher or Not now: the card does not come back. */
export async function answerInvite(db: DatabaseExecutor, today: LocalDate, answer: InviteAnswer): Promise<void> {
  const record = await readInviteRecord(db);
  await putUserSetting(db, INVITE_KEY, JSON.stringify({ shown: record?.shown ?? today, answer } satisfies InviteRecord));
  await logEngagement(db, { kind: "offer", surface: INVITE_SURFACE, key: INVITE_OFFER_KEY, data: { choice: answer } });
}

/** D-55: the session end's "an offer showed today" counts the invite. */
export function isInviteOffer(entry: Readonly<{ surface: string | null; key: string | null }>): boolean {
  return entry.surface === INVITE_SURFACE && entry.key === INVITE_OFFER_KEY;
}
