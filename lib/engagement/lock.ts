import { Platform } from "react-native";
import type { AppDatabase } from "@/lib/database/types";

/** 3.13: a holder that never released the lock (a killed process) loses it after 2 minutes. */
export const ENGAGEMENT_LOCK_TTL_MS = 2 * 60 * 1000;

/**
 * 3.13: take the single-flight lock that foreground replans and periodic work share, as one row in
 * engagement_lock taken with INSERT ... WHERE NOT EXISTS in a transaction. Returns whether `owner`
 * holds it now. A lock older than 2 minutes is taken over; the same owner may take it again.
 */
export async function acquireEngagementLock(
  database: AppDatabase,
  owner: string,
  now: Date = new Date(),
): Promise<boolean> {
  let held = false;
  await database.withTransactionAsync(async (db) => {
    await db.runAsync("DELETE FROM engagement_lock WHERE acquired_at < ?", [
      new Date(now.getTime() - ENGAGEMENT_LOCK_TTL_MS).toISOString(),
    ]);
    await db.runAsync("UPDATE engagement_lock SET acquired_at = ? WHERE owner = ?", [now.toISOString(), owner]);
    await db.runAsync(
      "INSERT INTO engagement_lock (id, owner, acquired_at) SELECT 1, ?, ? WHERE NOT EXISTS (SELECT 1 FROM engagement_lock)",
      [owner, now.toISOString()],
    );
    const row = await db.getFirstAsync<{ owner: string }>("SELECT owner FROM engagement_lock WHERE id = 1");
    held = row?.owner === owner;
  });
  return held;
}

export async function releaseEngagementLock(database: AppDatabase, owner: string): Promise<void> {
  await database.runAsync("DELETE FROM engagement_lock WHERE owner = ?", [owner]);
}

/**
 * Run `work` under the lock, or return null without running it while another owner holds it. The
 * lock is released however `work` ends.
 */
export async function withEngagementLock<T>(
  database: AppDatabase,
  owner: string,
  work: () => Promise<T>,
  now: Date = new Date(),
): Promise<T | null> {
  if (!(await acquireEngagementLock(database, owner, now))) return null;
  try {
    return await work();
  } finally {
    await releaseEngagementLock(database, owner);
  }
}

/** How often a waiting replan looks at the lock again. */
const LOCK_POLL_MS = 250;

/** The part of the Web Locks API (navigator.locks) the replan lock uses. */
export type WebLockManager = Readonly<{
  request: <T>(name: string, options: { signal?: AbortSignal }, callback: () => Promise<T>) => Promise<T>;
}>;

/** GR1-02: the Web Locks name every Hafiz tab of this origin shares for the replan. */
export const WEB_ENGAGEMENT_LOCK = "hafiz-engagement-replan";

/** The browser's Web Locks on web, or null (native, or a browser without them). */
export function webLockManager(): WebLockManager | null {
  if (Platform.OS !== "web") return null;
  const locks = (globalThis as { navigator?: { locks?: Partial<WebLockManager> } }).navigator?.locks;
  return locks && typeof locks.request === "function" ? (locks as WebLockManager) : null;
}

export type LockWaitOptions = Readonly<{
  /** The longest wait before giving up and running anyway: past the TTL the lock is taken over. */
  timeoutMs?: number;
  pollMs?: number;
  clock?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  /** Defaults to the browser's Web Locks; null uses the SQLite row. */
  webLocks?: WebLockManager | null;
}>;

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * GR1-02: on web the lock is a Web Lock, which the browser releases as soon as the page that held it
 * goes. The SQLite row of a reloaded page stayed until its 2-minute TTL, so the reloaded page's first
 * replan, and with it the web push upload, waited up to 2 minutes. Every tab of the origin shares the
 * one name. A holder that never finishes is waited for only as long as the row's takeover, then the
 * work runs anyway, as it does on native.
 */
async function withWebLock<T>(locks: WebLockManager, work: () => Promise<T>, timeoutMs: number): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let granted = false;
  try {
    return await locks.request(WEB_ENGAGEMENT_LOCK, { signal: controller.signal }, () => {
      granted = true;
      clearTimeout(timer);
      return work();
    });
  } catch (error) {
    if (granted) throw error;
    if (!controller.signal.aborted) console.warn("[Engagement] Could not take the replan lock:", error);
    return work();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 3.13: run `work` once `owner` holds the lock, waiting while another owner (the periodic work in
 * another runtime, or the foreground while the task runs) holds it. A holder that died loses the lock
 * after the TTL, so the wait ends by then. A database error taking the lock never blocks the work: a
 * replan that runs alongside another is only redundant, never wrong.
 */
export async function withEngagementLockWaiting<T>(
  database: AppDatabase,
  owner: string,
  work: () => Promise<T>,
  {
    timeoutMs = ENGAGEMENT_LOCK_TTL_MS + 5_000,
    pollMs = LOCK_POLL_MS,
    clock = () => new Date(),
    sleep = defaultSleep,
    webLocks = webLockManager(),
  }: LockWaitOptions = {},
): Promise<T> {
  // Calls from one owner in this runtime share one hold: the row is released when the last ends, so
  // an earlier call finishing never frees the lock under a later one still running.
  const nested = (holds.get(owner) ?? 0) > 0;
  if (!nested && webLocks) {
    holds.set(owner, 1);
    try {
      return await withWebLock(webLocks, work, timeoutMs);
    } finally {
      holds.delete(owner);
    }
  }
  let held = nested;
  if (!nested) {
    const started = clock().getTime();
    for (;;) {
      try {
        held = await acquireEngagementLock(database, owner, clock());
      } catch (error) {
        console.warn("[Engagement] Could not take the replan lock:", error);
        break;
      }
      if (held || (holds.get(owner) ?? 0) > 0 || clock().getTime() - started >= timeoutMs) break;
      await sleep(pollMs);
    }
    held = held || (holds.get(owner) ?? 0) > 0;
  }
  if (held) holds.set(owner, (holds.get(owner) ?? 0) + 1);
  try {
    return await work();
  } finally {
    if (held) {
      const left = (holds.get(owner) ?? 1) - 1;
      if (left > 0) holds.set(owner, left);
      else {
        holds.delete(owner);
        await releaseEngagementLock(database, owner).catch(() => undefined);
      }
    }
  }
}

/** Calls in this runtime currently inside withEngagementLockWaiting, by owner. */
const holds = new Map<string, number>();

/** A lock owner name unique to this JavaScript runtime, so two runtimes never share a lock. */
export function lockOwner(kind: "foreground" | "background"): string {
  return `${kind}:${RUNTIME_ID}`;
}

const RUNTIME_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
