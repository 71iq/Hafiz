import { z } from "zod";
import { useAuthStore } from "@/lib/auth/store";
import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { hasCompletedAccountRestore, readRestorePause } from "@/lib/database/sync-restore-state";
import { putUserSetting, removeUserSetting } from "@/lib/database/user-settings";
import { recordCheerSent, recordCheersReceived } from "@/lib/engagement/summary-signals";
import { readEngagementLog } from "@/lib/engagement/log";
import {
  linkCacheSchema,
  linkDayRows,
  linkZoneName,
  parseAccountLinks,
  parseDeviceLinks,
  type LinkCache,
  type LinkCheerKind,
} from "@/lib/engagement/links";
import {
  LINK_CACHE_KEY,
  LINK_CHEERS_OFF_KEY,
  LINK_CUES_KEY,
  LINK_NOTES_KEY,
  LINK_TOKEN_KEY,
  parseLinkJson,
  readLinkCache,
  readLinkCheersOff,
  readLinkCuesOff,
  readLinkNotesSeen,
  readLinkValue,
  emitLinksChanged,
} from "@/lib/engagement/links-read";
import { deviceTimeZone, type LocalDate } from "@/lib/habit/dates";
import { loadHabitOverview } from "@/lib/habit/queries";
import { captureSocialOwner } from "@/lib/social/owner";
import { callSocialRpcRaw, socialFailureOf } from "@/lib/social/remote";
import { isSupabaseConfigured, supabase } from "@/lib/supabase";

export { subscribeLinksChanged } from "@/lib/engagement/links-read";

/**
 * Engagement spec v4, 6.9 and 3.13: the network side of links. Everything here is optional: without
 * an account service, offline, or while the server's links_enabled flag is off, nothing is shown and
 * nothing else waits on it (P-01). Storage keys and the reads other surfaces use are in links-read.ts.
 */
/** A foreground pull at most this often; the background task runs every 2 hours while a link exists. */
const LINK_PULL_MIN_MS = 5 * 60_000;

async function readLinkToken(db: DatabaseExecutor): Promise<string | null> {
  const token = await readLinkValue(db, LINK_TOKEN_KEY);
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
}

export async function setLinkCue(db: DatabaseExecutor, linkId: string, on: boolean): Promise<void> {
  const off = await readLinkCuesOff(db);
  if (on) off.delete(linkId);
  else off.add(linkId);
  await putUserSetting(db, LINK_CUES_KEY, JSON.stringify([...off]));
  emitLinksChanged();
}

/** GR1-03: "Show cheers from {{buddy}}", stored on this device only. Off hides that link's cheers everywhere. */
export async function setLinkCheersShown(db: DatabaseExecutor, linkId: string, shown: boolean): Promise<void> {
  const off = await readLinkCheersOff(db);
  if (shown) off.delete(linkId);
  else off.add(linkId);
  await putUserSetting(db, LINK_CHEERS_OFF_KEY, JSON.stringify([...off]));
  emitLinksChanged();
}

export async function markLinkNoteSeen(db: DatabaseExecutor, linkId: string): Promise<void> {
  const seen = await readLinkNotesSeen(db);
  if (seen.has(linkId)) return;
  seen.add(linkId);
  await putUserSetting(db, LINK_NOTES_KEY, JSON.stringify([...seen]));
}

// ─── The viewer and the server flag ────────────────────────────

/** Who this device is for links: a child device holds a token; an adult needs an account. */
export type LinkViewer = Readonly<{ userId: string | null; child: boolean }>;

let flagKnown: boolean | null = null;
let flagInFlight: Promise<boolean | null> | null = null;

/**
 * links_enabled on the server, read once per app run: true, false, or null while it cannot be asked
 * (offline). A server without the function counts as off for this run. Concurrent callers share one
 * in-flight probe.
 */
async function linksFlag(): Promise<boolean | null> {
  if (!isSupabaseConfigured()) return false;
  if (flagKnown !== null) return flagKnown;
  if (flagInFlight) return flagInFlight;
  const probe = (async () => {
    try {
      flagKnown = (await callSocialRpcRaw("links_enabled", {})) === true;
    } catch (error) {
      if (socialFailureOf(error).kind === "offline") return null;
      flagKnown = false;
    }
    return flagKnown;
  })().finally(() => {
    if (flagInFlight === probe) flagInFlight = null;
  });
  flagInFlight = probe;
  return probe;
}

/** Whether links are on. False without a server, offline before the first answer, or when off. */
export async function linksEnabled(): Promise<boolean> {
  return (await linksFlag()) === true;
}

/** Tests only. */
export function resetLinksFlagForTests(): void {
  flagKnown = null;
  flagInFlight = null;
}

// ─── Remote calls ──────────────────────────────────────────────

export type LinkError =
  | "signed_out"
  | "disabled"
  | "offline"
  | "invalid_code"
  | "own_code"
  | "link_limit"
  | "link_exists"
  | "too_many_attempts"
  | "already_sent"
  | "not_kept"
  | "not_allowed"
  | "not_linked"
  | "unknown_device"
  | "failed";

export type LinkResult<T extends object = object> = Readonly<({ ok: true } & T) | { ok: false; error: LinkError }>;

const KNOWN_ERRORS: ReadonlySet<string> = new Set<LinkError>([
  "signed_out",
  "disabled",
  "invalid_code",
  "own_code",
  "link_limit",
  "link_exists",
  "too_many_attempts",
  "already_sent",
  "not_kept",
  "not_allowed",
  "not_linked",
  "unknown_device",
]);

function errorOf(payload: unknown): LinkError {
  const error = (payload as { error?: unknown } | null)?.error;
  return typeof error === "string" && KNOWN_ERRORS.has(error) ? (error as LinkError) : "failed";
}

/** Calls an account RPC as the signed-in user, or answers signed_out or offline. */
async function accountCall(
  fn: string,
  args: Record<string, unknown>,
): Promise<{ ok: true; payload: unknown } | { ok: false; error: LinkError }> {
  if (!isSupabaseConfigured()) return { ok: false, error: "disabled" };
  const userId = useAuthStore.getState().user?.id ?? null;
  const owner = userId ? captureSocialOwner(userId) : null;
  if (!owner) return { ok: false, error: "signed_out" };
  try {
    const payload = await callSocialRpcRaw(fn, args, owner);
    if ((payload as { ok?: unknown } | null)?.ok === true) return { ok: true, payload };
    return { ok: false, error: errorOf(payload) };
  } catch (error) {
    return { ok: false, error: socialFailureOf(error).kind === "offline" ? "offline" : "failed" };
  }
}

/** Calls link-redeem or link-days with the public key. The child device has no session of its own. */
async function deviceCall(
  fn: "link-redeem" | "link-days",
  body: Record<string, unknown>,
): Promise<{ ok: true; payload: unknown } | { ok: false; error: LinkError }> {
  if (!isSupabaseConfigured()) return { ok: false, error: "disabled" };
  try {
    const { data, error } = await supabase.functions.invoke(fn, { body });
    if ((data as { ok?: unknown } | null)?.ok === true) return { ok: true, payload: data };
    if (data) return { ok: false, error: errorOf(data) };
    const context = (error as { context?: unknown } | null)?.context;
    if (context && typeof (context as Response).json === "function") {
      try {
        return { ok: false, error: errorOf(await (context as Response).json()) };
      } catch {
        return { ok: false, error: "failed" };
      }
    }
    return { ok: false, error: "offline" };
  } catch {
    return { ok: false, error: "offline" };
  }
}

const inviteSchema = z.object({ code: z.string().regex(/^[A-Z2-9]{6,8}$/), expires_at: z.string() });

/** 6.9: a code for a buddy, the learner's teacher, or (8 characters, 15 minutes) a child's device. */
export async function createLinkInvite(
  want: "buddy" | "teacher" | "child_parent",
): Promise<LinkResult<{ code: string; expiresAt: string }>> {
  const result = await accountCall("link_invite", { want });
  if (!result.ok) return result;
  const parsed = inviteSchema.safeParse(result.payload);
  return parsed.success
    ? { ok: true, code: parsed.data.code, expiresAt: parsed.data.expires_at }
    : { ok: false, error: "failed" };
}

/** "Join with a code" on an account: a buddy's, a learner's (for the teacher) or a child's teacher code. */
export async function joinLink(db: AppDatabase, code: string): Promise<LinkResult> {
  const result = await accountCall("link_join", { code_text: code });
  if (result.ok) await refreshLinks(db, { force: true });
  return result.ok ? { ok: true } : result;
}

export async function setLinkShare(
  db: AppDatabase,
  linkId: string,
  change: Readonly<{ shareKept?: boolean; shareTogether?: boolean }>,
): Promise<LinkResult> {
  const result = await accountCall("link_set_share", {
    target_link: linkId,
    share_kept: change.shareKept ?? null,
    share_together: change.shareTogether ?? null,
  });
  if (result.ok) await refreshLinks(db, { force: true });
  return result.ok ? { ok: true } : result;
}

/** One preset cheer a day, dated by the sender's local date. */
export async function sendLinkCheer(
  db: AppDatabase,
  linkId: string,
  kind: LinkCheerKind,
  today: LocalDate,
): Promise<LinkResult> {
  // The "together" preset needs today's kept row on the server first.
  if (kind === "together") await refreshLinks(db, { force: true });
  const result = await accountCall("link_send_cheer", { target_link: linkId, cheer_kind: kind, cheer_date: today });
  if (result.ok)
    await recordCheerSent(db, linkId, kind, today).catch((error: unknown) =>
      console.warn("[Links] Cheer log failed:", error),
    );
  if (result.ok || (!result.ok && result.error === "already_sent")) await refreshLinks(db, { force: true });
  return result.ok ? { ok: true } : result;
}

export async function leaveLink(db: AppDatabase, linkId: string, viewer: LinkViewer): Promise<LinkResult> {
  if (viewer.child) {
    const token = await readLinkToken(db);
    if (!token) return { ok: false, error: "unknown_device" };
    const result = await deviceCall("link-days", { action: "leave", token, link_id: linkId });
    if (result.ok) await refreshLinks(db, { force: true });
    return result.ok ? { ok: true } : result;
  }
  const result = await accountCall("link_leave", { target_link: linkId });
  if (result.ok) await refreshLinks(db, { force: true });
  return result.ok ? { ok: true } : result;
}

/** On the child's device: the parent's 8-character code. A new token is stored before anything else. */
export async function redeemParentCode(db: AppDatabase, code: string): Promise<LinkResult> {
  const held = await readLinkToken(db);
  const result = await deviceCall("link-redeem", held ? { code, token: held } : { code });
  if (!result.ok) return result;
  const token = (result.payload as { token?: unknown }).token;
  if (!held) {
    if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return { ok: false, error: "failed" };
    await putUserSetting(db, LINK_TOKEN_KEY, token);
  }
  await refreshLinks(db, { force: true });
  return { ok: true };
}

/** On the child's device, under the parent's settings lock: a code for the child's teacher. */
export async function createChildTeacherInvite(
  db: AppDatabase,
): Promise<LinkResult<{ code: string; expiresAt: string }>> {
  const token = await readLinkToken(db);
  if (!token) return { ok: false, error: "unknown_device" };
  const result = await deviceCall("link-days", { action: "teacher_invite", token });
  if (!result.ok) return result;
  const parsed = inviteSchema.safeParse(result.payload);
  return parsed.success
    ? { ok: true, code: parsed.data.code, expiresAt: parsed.data.expires_at }
    : { ok: false, error: "failed" };
}

// ─── Pull and post ─────────────────────────────────────────────

/** When the last pull that posted this device's days ran. Only such a pull starts the 5-minute wait. */
let lastPull = 0;
/** The running pull, and whether it posts this device's days (null until it has decided). */
type RunningPull = { promise: Promise<LinkCache | null>; posts: boolean | null };
let inFlight: RunningPull | null = null;
/** One pull queued behind the running one, with the latest caller's time and force. */
let followUp: Promise<LinkCache | null> | null = null;
let followUpNow = 0;
let followUpForce = false;

/** When this JavaScript run started: a sync pull that started later reflects this run's account data. */
const RUN_STARTED_AT = Date.now();
/** The account this run last posted for, and since when the run has known it. */
let accountSince: { userId: string; at: number } | null = null;

/**
 * D-52, 6.9: whether this device's habit days are the account's own and current enough to post.
 * The account's restore is complete here, no restore consent or pause is waiting, and a complete
 * sync pull has started since this run (or this account's sign-in) began. Before that, a new phone,
 * a stale web tab or a second device would post its old copy as the account's days. The server never
 * lowers a date either; this keeps a device from posting a copy it has not caught up yet.
 */
async function daysCurrentFor(db: AppDatabase, userId: string, now: Date): Promise<boolean> {
  if (accountSince?.userId !== userId) {
    accountSince = { userId, at: accountSince === null ? Math.min(RUN_STARTED_AT, now.getTime()) : now.getTime() };
  }
  const [restored, pause, pulledAt] = await Promise.all([
    hasCompletedAccountRestore(db, userId),
    readRestorePause(db, userId),
    readLinkValue(db, "last_pull_at"),
  ]);
  const pulled = pulledAt ? Date.parse(pulledAt) : Number.NaN;
  return restored && pause === null && Number.isFinite(pulled) && pulled >= accountSince.at;
}

/**
 * Posts this device's settled days to its links and pulls what each link may see, then stores the
 * result. Offline or refused, the last pull stays and nothing else waits (P-01, `link.offline`). A
 * refusal for the account (signed out, flag off) or an unknown child token clears the stored pull, so
 * nothing stale is shown. Returns the stored pull.
 */
export async function refreshLinks(
  db: AppDatabase,
  { now = new Date(), force = false }: { now?: Date; force?: boolean } = {},
): Promise<LinkCache | null> {
  if (!force && now.getTime() - lastPull < LINK_PULL_MIN_MS) return readLinkCache(db);
  if (inFlight?.posts === true) return inFlight.promise;
  if (inFlight) {
    // A running pull that has not decided to post may have read last_pull_at before a sync that has
    // finished since. Once it settles, its answer stands if it posted; otherwise one more pull runs
    // (GR1-04: the pull after the run's first sync must post).
    const running = inFlight;
    followUpNow = Math.max(followUpNow, now.getTime());
    followUpForce ||= force;
    followUp ??= running.promise
      .catch(() => null)
      .then((result) => {
        const next = { now: new Date(followUpNow), force: followUpForce };
        followUp = null;
        followUpNow = 0;
        followUpForce = false;
        return running.posts === true ? result : refreshLinks(db, next);
      });
    return followUp;
  }
  const running: RunningPull = { promise: Promise.resolve(null), posts: null };
  inFlight = running;
  running.promise = pull(db, now, running).finally(() => {
    if (inFlight === running) inFlight = null;
  });
  return running.promise;
}

/** Tests only. */
export function resetLinkPullForTests(): void {
  lastPull = 0;
  inFlight = null;
  followUp = null;
  followUpNow = 0;
  followUpForce = false;
  accountSince = null;
}

/**
 * Records whether the running pull posts. Only a pull that posts starts the 5-minute wait: a pull
 * before the auth store has a user, or before this run's first sync pull, must not delay the post.
 */
function decidePost(running: RunningPull, posts: boolean, now: Date): void {
  running.posts = posts;
  if (posts) lastPull = now.getTime();
}

async function pull(db: AppDatabase, now: Date, running: RunningPull): Promise<LinkCache | null> {
  const previous = await readLinkCache(db);
  const flag = await linksFlag();
  // Offline before the flag is known: keep the last pull for Home and the reminders.
  if (flag === null) return previous;
  if (!flag) return keep(db, previous, null);
  const overview = await loadHabitOverview(db, { now });
  const settings = overview.settings;
  const child = settings.profile === "child";
  const today = overview.today;
  const recitedToday = await readEngagementLog(db, { kinds: ["offapp"], since: today })
    .then((rows) =>
      rows.some((row) => row.localDate === today && (row.data as { listener?: unknown } | null)?.listener === true),
    )
    .catch(() => false);
  const rows = linkDayRows({
    days: overview.days,
    today,
    pause: settings.pause,
    rest: settings.restWeekdays,
    makeUpPending: overview.streak.makeUpPending,
    recitedToday,
  });
  const tz = linkZoneName(deviceTimeZone(now));
  const userId = useAuthStore.getState().user?.id ?? null;
  // A signed-in device posts only once its copy of the account's days is current; until then it
  // still pulls, and the next pull after a sync (use-link-pulls) posts. A child device without an
  // account has nothing to restore. Only a pull that posts starts the 5-minute wait (decidePost).
  const current = userId === null || (await daysCurrentFor(db, userId, now));

  if (child) {
    const token = await readLinkToken(db);
    if (!token) return keep(db, previous, null);
    decidePost(running, current, now);
    const streak = settings.showStreak ? overview.streak.length : null;
    const posted = current
      ? await deviceCall("link-days", { action: "post", token, days: rows, tz, streak })
      : ({ ok: true, payload: null } as const);
    if (!posted.ok && posted.error !== "offline")
      return keep(db, previous, posted.error === "unknown_device" || posted.error === "disabled" ? null : previous);
    const pulled = await deviceCall("link-days", { action: "pull", token });
    if (!pulled.ok) {
      return keep(db, previous, pulled.error === "offline" || pulled.error === "failed" ? previous : null);
    }
    const links = parseDeviceLinks(pulled.payload);
    if (!links) return previous;
    return store(db, { mode: "device", userId: null, fetchedAt: now.toISOString(), links });
  }

  if (!userId) return keep(db, previous, null);
  decidePost(running, current, now);
  const posted = current ? await accountCall("link_post_days", { day_rows: rows, tz }) : { ok: true as const };
  if (!posted.ok && posted.error !== "offline" && posted.error !== "failed") return keep(db, previous, null);
  const viewed = await accountCall("link_view", {});
  if (!viewed.ok) return keep(db, previous, viewed.error === "offline" || viewed.error === "failed" ? previous : null);
  const links = parseAccountLinks(viewed.payload);
  if (!links) return previous;
  return store(db, { mode: "account", userId, fetchedAt: now.toISOString(), links });
}

async function store(db: AppDatabase, cache: LinkCache): Promise<LinkCache> {
  const before = await readLinkValue(db, LINK_CACHE_KEY);
  const next = JSON.stringify(cache);
  await putUserSetting(db, LINK_CACHE_KEY, next);
  // 9.5: each received cheer is counted once on this device for the opt-in summary.
  await recordCheersReceived(db, cache).catch((error: unknown) => console.warn("[Links] Cheer log failed:", error));
  if (before !== null && sameLinks(before, cache)) return cache;
  emitLinksChanged();
  return cache;
}

/** The pull changed something a surface shows, not only its time. */
function sameLinks(before: string, cache: LinkCache): boolean {
  const old = parseLinkJson(before, linkCacheSchema);
  return old !== null && JSON.stringify({ ...old, fetchedAt: "" }) === JSON.stringify({ ...cache, fetchedAt: "" });
}

/** Keeps `next` (the previous pull, or nothing). Clearing a stored pull tells every surface. */
async function keep(db: AppDatabase, previous: LinkCache | null, next: LinkCache | null): Promise<LinkCache | null> {
  if (next === null && previous !== null) {
    await removeUserSetting(db, LINK_CACHE_KEY);
    emitLinksChanged();
  }
  return next;
}
