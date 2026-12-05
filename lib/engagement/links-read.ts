import { z } from "zod";
import type { DatabaseExecutor } from "@/lib/database/types";
import { putUserSetting } from "@/lib/database/user-settings";
import {
  buddiesKeptToday,
  cheersToday,
  homeBuddies,
  isContingentCheer,
  linkCacheSchema,
  linksFor,
  plannerCheer,
  togetherForBuddy,
  togetherMilestones,
  TOGETHER_MILESTONE_PREFIX,
  type LinkCache,
  type TogetherMilestone,
  type LinkView,
  type ReceivedCheer,
} from "@/lib/engagement/links";
import { localDateOf, type LocalDate } from "@/lib/habit/dates";
import { markCelebrated } from "@/lib/habit/settings";

/**
 * Engagement spec v4, 6.9: what this device stored about its links, read without a network call by
 * Home, the reminder plan and the link screen. lib/engagement/links-load.ts pulls and writes it.
 *
 * - device_engagement_links: the last pull, tagged with the account (or the link token's mode) that
 *   made it, so another account on this device never sees it. "Clear my engagement data" removes it;
 *   the next pull brings it back.
 * - device_engagement_link_cues: links whose "Tell me when {{buddy}} keeps today" is off (D-51).
 * - device_engagement_link_notes: links whose first-view note on days kept together was shown.
 * - device_engagement_link_cheer_slots: the reminder time each received cheer was planned on, so a
 *   cheer whose reminder time has passed is not announced again by a later replan (3.17).
 * - device_engagement_link_cheers_off: links whose "Show cheers from {{buddy}}" is off (GR1-03): their
 *   cheers show neither on Home nor in a reminder.
 * - device_engagement_link_milestones: the local date this device first showed each together
 *   milestone (GR1-06). Sync keeps the newer habit_celebrated_link* value, so a second device that
 *   records the same milestone a day later would otherwise move this device's date to that day.
 * - device_link_token: a child device's link token. It is a credential for the parent's link, not
 *   something Hafiz learned, so it is outside the device_engagement_ prefix that "Clear my engagement
 *   data" removes. None of these keys sync.
 */
export const LINK_CACHE_KEY = "device_engagement_links";
export const LINK_CUES_KEY = "device_engagement_link_cues";
export const LINK_NOTES_KEY = "device_engagement_link_notes";
export const LINK_CHEER_SLOTS_KEY = "device_engagement_link_cheer_slots";
export const LINK_CHEERS_OFF_KEY = "device_engagement_link_cheers_off";
export const LINK_TOKEN_KEY = "device_link_token";
export const LINK_MILESTONES_SEEN_KEY = "device_engagement_link_milestones";

export const linkIdList = z.array(z.string()).max(64);

export async function readLinkValue(db: DatabaseExecutor, key: string): Promise<string | null> {
  const row = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM user_settings WHERE key = ? AND deleted_at IS NULL",
    [key],
  );
  return row?.value ?? null;
}

export function parseLinkJson<T>(value: string | null, schema: z.ZodType<T>): T | null {
  if (!value) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function readLinkCache(db: DatabaseExecutor): Promise<LinkCache | null> {
  return parseLinkJson(await readLinkValue(db, LINK_CACHE_KEY), linkCacheSchema);
}

export async function readLinkCuesOff(db: DatabaseExecutor): Promise<Set<string>> {
  return new Set(parseLinkJson(await readLinkValue(db, LINK_CUES_KEY), linkIdList) ?? []);
}

export async function readLinkCheersOff(db: DatabaseExecutor): Promise<Set<string>> {
  return new Set(parseLinkJson(await readLinkValue(db, LINK_CHEERS_OFF_KEY), linkIdList) ?? []);
}

const milestonesSeen = z.record(z.string(), z.string());

/**
 * GR1-06: the together milestones recorded on this account, by key, with the local date each was
 * first shown: the synced habit_celebrated_link* keys, valued with the instant they were recorded,
 * or this device's own first date (LINK_MILESTONES_SEEN_KEY) when that is earlier.
 */
export async function readTogetherShown(
  db: DatabaseExecutor,
  dateOf: (at: Date) => LocalDate = localDateOf,
): Promise<Map<string, LocalDate>> {
  const [rows, seenValue] = await Promise.all([
    db.getAllAsync<{ key: string; value: string }>(
      "SELECT key, value FROM user_settings WHERE key LIKE ? ESCAPE '\\' AND deleted_at IS NULL",
      [`${TOGETHER_MILESTONE_PREFIX.replace(/_/g, "\\_")}%`],
    ),
    readLinkValue(db, LINK_MILESTONES_SEEN_KEY),
  ]);
  const seen = parseLinkJson(seenValue, milestonesSeen) ?? {};
  const shown = new Map<string, LocalDate>();
  for (const row of rows) {
    const at = Date.parse(row.value);
    const synced = Number.isFinite(at) ? dateOf(new Date(at)) : "0000-01-01";
    const local = seen[row.key];
    shown.set(row.key, local !== undefined && local < synced ? local : synced);
  }
  return shown;
}

/**
 * GR1-06: a together milestone showed. Records it on the account once (markCelebrated) and keeps
 * this device's first date, so a later value from another device cannot show it here again.
 */
export async function markTogetherMilestone(
  db: DatabaseExecutor,
  key: string,
  { now = new Date(), dateOf = localDateOf }: Readonly<{ now?: Date; dateOf?: (at: Date) => LocalDate }> = {},
): Promise<void> {
  const seen = parseLinkJson(await readLinkValue(db, LINK_MILESTONES_SEEN_KEY), milestonesSeen) ?? {};
  if (seen[key] === undefined) {
    seen[key] = dateOf(now);
    await putUserSetting(db, LINK_MILESTONES_SEEN_KEY, JSON.stringify(seen));
  }
  await markCelebrated(db, key, now);
}

export async function readLinkNotesSeen(db: DatabaseExecutor): Promise<Set<string>> {
  return new Set(parseLinkJson(await readLinkValue(db, LINK_NOTES_KEY), linkIdList) ?? []);
}

const cheerSlots = z.array(z.object({ key: z.string(), at: z.string() })).max(64);
/** A wave is read for 3 days (link_view, WAVE_REACH_MS), so a cheer's slot is kept four. */
const CHEER_SLOT_KEEP_MS = 4 * 24 * 3_600_000;

/** The cheers a reminder already carried: their planned reminder time is at or before `now`. */
export async function readSpentCheers(db: DatabaseExecutor, now: Date): Promise<Set<string>> {
  const slots = parseLinkJson(await readLinkValue(db, LINK_CHEER_SLOTS_KEY), cheerSlots) ?? [];
  return new Set(slots.filter((slot) => Date.parse(slot.at) <= now.getTime()).map((slot) => slot.key));
}

/**
 * 3.17: the reminder at `at` carries cheer `key`. A replan before `at` moves it; once `at` has passed
 * the cheer counts as delivered and plannerCheer skips it. A slot already passed is never moved.
 */
export async function recordCheerSlot(db: DatabaseExecutor, key: string, at: Date, now: Date): Promise<void> {
  const slots = parseLinkJson(await readLinkValue(db, LINK_CHEER_SLOTS_KEY), cheerSlots) ?? [];
  const recent = slots.filter((slot) => now.getTime() - Date.parse(slot.at) < CHEER_SLOT_KEEP_MS);
  const held = recent.find((slot) => slot.key === key);
  if (held && Date.parse(held.at) <= now.getTime()) return;
  if (held?.at === at.toISOString() && recent.length === slots.length) return;
  const next = [...recent.filter((slot) => slot.key !== key), { key, at: at.toISOString() }].slice(-64);
  await putUserSetting(db, LINK_CHEER_SLOTS_KEY, JSON.stringify(next));
}

// ─── Change events ─────────────────────────────────────────────

type Listener = () => void;
const listeners = new Set<Listener>();

/** Home, the link screen and the reminder plan listen: links, cheers or a cue switch changed. */
export function subscribeLinksChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function emitLinksChanged(): void {
  for (const listener of listeners) listener();
}

/** The signed-in account. Loaded only once a stored pull exists, so a device without links never loads it. */
function currentUserId(): string | null {
  const { useAuthStore } = require("@/lib/auth/store") as typeof import("@/lib/auth/store");
  return useAuthStore.getState().user?.id ?? null;
}

export type LinkSurfaceState = Readonly<{
  links: readonly LinkView[];
  /** Home's buddy row (6.9): buddies who kept today and share it, from a pull made today. */
  homeBuddies: readonly string[];
  /** D-51 buddyKeptToday with the per-link cue, and the days kept together for notifTBuddyZ4. */
  buddy: Readonly<{ name: string; togetherDays: number | null }> | null;
  /** 3.17: cheers that arrived today, for Home. */
  cheers: readonly ReceivedCheer[];
  /** GR1-06: days kept together that just reached 7, 30 or 100, for Home's buddy row; none on hold. */
  togetherMilestones: readonly TogetherMilestone[];
  /**
   * The cheer for the next reminder, with its cheerKey; one a reminder already carried is left out. A
   * wave may ride a reminder until `until` (3 days after it was sent); any other cheer only today's.
   */
  plannerCheer: Readonly<{ kind: "wave" | "together" | "cheer"; from: string; key: string; until: string | null }> | null;
  /** The last pull is older than two background intervals (link.offline). */
  stale: boolean;
  /** When the last pull was made. */
  fetchedAt: string | null;
}>;

export const NO_LINKS: LinkSurfaceState = {
  links: [],
  homeBuddies: [],
  buddy: null,
  cheers: [],
  togetherMilestones: [],
  plannerCheer: null,
  stale: false,
  fetchedAt: null,
};

/** Stale after 4 hours: two missed background runs, or a device in the Rare bucket (D-60). */
export const LINK_STALE_MS = 4 * 3_600_000;

/**
 * What Home and the planner show from the stored pull. `keptToday` drops the reminder cheer and the
 * buddy evening input once the receiver's day is kept (3.17, D-51); Home still shows today's cheers.
 * `hold` (a lapse or the week after a return, GR1-03) drops what compares: the buddy row, the buddy
 * evening and the contingent "together" cheer. A wave and a plain cheer still come. Cheers from a link
 * whose "Show cheers" switch is off never show.
 */
export async function readLinkSurfaces(
  db: DatabaseExecutor,
  input: Readonly<{
    child: boolean;
    keptToday: boolean;
    now?: Date;
    dateOf?: (at: Date) => LocalDate;
    /** The signed-in account; read from the auth store when left out. */
    userId?: string | null;
    /** GR1-03: the receiver is in a lapse or the return week (lifecycle.ts socialHoldOn). */
    hold?: boolean;
    /** The receiver's latest kept day, so a wave from an away day can still reach them (cheersToday). */
    lastKept?: LocalDate | null;
  }>,
): Promise<LinkSurfaceState> {
  const cache = await readLinkCache(db);
  if (!cache || cache.links.length === 0) return NO_LINKS;
  const userId = input.userId !== undefined ? input.userId : cache.mode === "account" ? currentUserId() : null;
  const links = linksFor(cache, { userId, child: input.child });
  if (links.length === 0) return NO_LINKS;
  const now = input.now ?? new Date();
  const dateOf = input.dateOf ?? localDateOf;
  const [cuesOff, spent, cheersOff, togetherShownOn] = await Promise.all([
    readLinkCuesOff(db),
    readSpentCheers(db, now),
    readLinkCheersOff(db),
    readTogetherShown(db, dateOf),
  ]);
  const today = dateOf(now);
  const hold = input.hold === true;
  const cheers = cheersToday(links, { today, dateOf, now, lastKept: input.lastKept }).filter(
    (cheer) => !cheersOff.has(cheer.linkId) && !(hold && isContingentCheer(cheer.kind)),
  );
  // "Kept today" from a pull made on an earlier date says nothing about today.
  const pulledToday = dateOf(new Date(cache.fetchedAt)) === today;
  const keptNames = input.keptToday || !pulledToday || hold ? [] : buddiesKeptToday(links, cuesOff);
  const name = keptNames[0] ?? null;
  return {
    links,
    homeBuddies: pulledToday && !hold ? homeBuddies(links) : [],
    buddy: name ? { name, togetherDays: togetherForBuddy(links, name) } : null,
    cheers,
    // GR1-06: a shared milestone waits out a lapse or the return week, like the buddy row.
    togetherMilestones: hold ? [] : togetherMilestones(links, togetherShownOn, today),
    // 3.17: a cheer to a receiver who already kept today adds nothing to a reminder, and a cheer a
    // reminder already carried is not announced again; Home still lists both.
    plannerCheer: input.keptToday ? null : plannerCheer(cheers, spent),
    stale: now.getTime() - Date.parse(cache.fetchedAt) > LINK_STALE_MS,
    fetchedAt: cache.fetchedAt,
  };
}
