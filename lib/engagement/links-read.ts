import { z } from "zod";
import type { DatabaseExecutor } from "@/lib/database/types";
import {
  buddiesKeptToday,
  cheersToday,
  homeBuddies,
  linkCacheSchema,
  linksFor,
  plannerCheer,
  togetherForBuddy,
  type LinkCache,
  type LinkView,
  type ReceivedCheer,
} from "@/lib/engagement/links";
import { localDateOf, type LocalDate } from "@/lib/habit/dates";

/**
 * Engagement spec v4, 6.9: what this device stored about its links, read without a network call by
 * Home, the reminder plan and the link screen. lib/engagement/links-load.ts pulls and writes it.
 *
 * - device_engagement_links: the last pull, tagged with the account (or the link token's mode) that
 *   made it, so another account on this device never sees it. "Clear my engagement data" removes it;
 *   the next pull brings it back.
 * - device_engagement_link_cues: links whose "Tell me when {{buddy}} keeps today" is off (D-51).
 * - device_engagement_link_notes: links whose first-view note on days kept together was shown.
 * - device_link_token: a child device's link token. It is a credential for the parent's link, not
 *   something Hafiz learned, so it is outside the device_engagement_ prefix that "Clear my engagement
 *   data" removes. None of these keys sync.
 */
export const LINK_CACHE_KEY = "device_engagement_links";
export const LINK_CUES_KEY = "device_engagement_link_cues";
export const LINK_NOTES_KEY = "device_engagement_link_notes";
export const LINK_TOKEN_KEY = "device_link_token";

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

export async function readLinkNotesSeen(db: DatabaseExecutor): Promise<Set<string>> {
  return new Set(parseLinkJson(await readLinkValue(db, LINK_NOTES_KEY), linkIdList) ?? []);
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
  /** The cheer for the next reminder today. */
  plannerCheer: Readonly<{ kind: "wave" | "together" | "cheer"; from: string }> | null;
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
  plannerCheer: null,
  stale: false,
  fetchedAt: null,
};

/** Stale after 4 hours: two missed background runs, or a device in the Rare bucket (D-60). */
export const LINK_STALE_MS = 4 * 3_600_000;

/**
 * What Home and the planner show from the stored pull. `keptToday` drops the reminder cheer and the
 * buddy evening input once the receiver's day is kept (3.17, D-51); Home still shows today's cheers.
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
  }>,
): Promise<LinkSurfaceState> {
  const cache = await readLinkCache(db);
  if (!cache || cache.links.length === 0) return NO_LINKS;
  const userId = input.userId !== undefined ? input.userId : cache.mode === "account" ? currentUserId() : null;
  const links = linksFor(cache, { userId, child: input.child });
  if (links.length === 0) return NO_LINKS;
  const cuesOff = await readLinkCuesOff(db);
  const now = input.now ?? new Date();
  const dateOf = input.dateOf ?? localDateOf;
  const today = dateOf(now);
  const cheers = cheersToday(links, { today, dateOf });
  // "Kept today" from a pull made on an earlier date says nothing about today.
  const pulledToday = dateOf(new Date(cache.fetchedAt)) === today;
  const keptNames = input.keptToday || !pulledToday ? [] : buddiesKeptToday(links, cuesOff);
  const name = keptNames[0] ?? null;
  return {
    links,
    homeBuddies: pulledToday ? homeBuddies(links) : [],
    buddy: name ? { name, togetherDays: togetherForBuddy(links, name) } : null,
    cheers,
    // 3.17: a cheer to a receiver who already kept today adds nothing to a reminder.
    plannerCheer: input.keptToday ? null : plannerCheer(cheers),
    stale: now.getTime() - Date.parse(cache.fetchedAt) > LINK_STALE_MS,
    fetchedAt: cache.fetchedAt,
  };
}
