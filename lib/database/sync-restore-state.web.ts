import type { DatabaseExecutor } from "@/lib/database/types";
import type { RestorePauseState } from "@/lib/database/sync";

const ACCOUNT_RESTORE_VERSION = "20260614_account_restore_v1";
const RESTORE_PAUSE_VERSION = 1;
const RESTORE_PAUSE_STATES: ReadonlySet<string> = new Set<RestorePauseState>(["pending_consent", "cancelled"]);

function accountRestoreKey(userId: string): string {
  return `sync_account_restore_${userId}_${ACCOUNT_RESTORE_VERSION}`;
}

function restorePauseKey(userId: string): string {
  return `device_sync_restore_pause_${userId}`;
}

export async function hasCompletedAccountRestore(db: DatabaseExecutor, userId: string): Promise<boolean> {
  const row = await db.getFirstAsync<{ value: string }>("SELECT value FROM user_settings WHERE key = ?", [
    accountRestoreKey(userId),
  ]);
  return row?.value === "true";
}

export async function readRestorePause(db: DatabaseExecutor, userId: string): Promise<RestorePauseState | null> {
  const row = await db.getFirstAsync<{ value: string }>("SELECT value FROM user_settings WHERE key = ?", [
    restorePauseKey(userId),
  ]);
  if (!row?.value) return null;
  try {
    const parsed: unknown = JSON.parse(row.value);
    if (!parsed || typeof parsed !== "object") return null;
    const { version, state } = parsed as { version?: unknown; state?: unknown };
    if (version !== RESTORE_PAUSE_VERSION || typeof state !== "string" || !RESTORE_PAUSE_STATES.has(state)) return null;
    return state as RestorePauseState;
  } catch {
    return null;
  }
}
