import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { writeUserSetting } from "@/lib/database/user-settings";

/** A device credential protects these controls only on the installation where it was enabled. */
export const SETTINGS_LOCK_KEY = "device_practice_settings_lock";

export async function readSettingsLock(db: DatabaseExecutor): Promise<boolean> {
  const row = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM user_settings WHERE key = ? AND deleted_at IS NULL",
    [SETTINGS_LOCK_KEY],
  );
  return row?.value === "true";
}

export async function confirmDeviceCredential(
  prompt: string,
  cancel: string,
): Promise<"confirmed" | "cancelled" | "unavailable"> {
  // Expo resolves the native module on first use, including on installations without a credential.
  const auth = require("expo-local-authentication") as typeof import("expo-local-authentication");
  if ((await auth.getEnrolledLevelAsync()) < auth.SecurityLevel.SECRET) return "unavailable";
  const result = await auth.authenticateAsync({
    promptMessage: prompt,
    cancelLabel: cancel,
    disableDeviceFallback: false,
  });
  if (result.success) return "confirmed";
  return ["user_cancel", "system_cancel", "app_cancel"].includes(result.error) ? "cancelled" : "unavailable";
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
