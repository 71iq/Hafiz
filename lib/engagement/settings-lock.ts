import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { readUserSetting } from "@/lib/database/setting-reads";
import { writeUserSetting } from "@/lib/database/user-settings";
export { confirmDeviceCredential } from "./device-credential";

/** A device credential protects these controls only on the installation where it was enabled. */
export const SETTINGS_LOCK_KEY = "device_practice_settings_lock";

export async function readSettingsLock(db: DatabaseExecutor): Promise<boolean> {
  return (await readUserSetting(db, SETTINGS_LOCK_KEY)) === "true";
}

export async function writeSettingsLock(db: AppDatabase, enabled: boolean): Promise<void> {
  await writeUserSetting(db, SETTINGS_LOCK_KEY, String(enabled));
}

/**
 * One unlock covers moving between gated screens, such as Settings to plan setup and back. It ends
 * when the app leaves the foreground, or shortly after no gated screen is focused.
 */
export const SETTINGS_GRANT_HANDOFF_MS = 1500;
let granted = false;
let focusedGates = 0;
let expiry: ReturnType<typeof setTimeout> | null = null;

export function settingsGrantActive(): boolean {
  return granted;
}

export function grantSettings(): void {
  granted = true;
}

export function endSettingsGrant(): void {
  granted = false;
  if (expiry) clearTimeout(expiry);
  expiry = null;
}

export function enterSettingsGate(): void {
  focusedGates++;
  if (expiry) clearTimeout(expiry);
  expiry = null;
}

export function leaveSettingsGate(): void {
  focusedGates = Math.max(0, focusedGates - 1);
  if (focusedGates === 0 && granted && !expiry) expiry = setTimeout(endSettingsGrant, SETTINGS_GRANT_HANDOFF_MS);
}
