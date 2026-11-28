import type { DatabaseExecutor } from "@/lib/database/types";
import { putUserSetting, removeUserSetting } from "@/lib/database/user-settings";
import { ENGAGEMENT_ADDRESS_KEY } from "@/lib/habit/settings";

/**
 * Engagement 2.1: how Arabic lines address the user, أنتَ (`m`, the default the app uses today) or
 * أنتِ (`f`). A gender of address is personal data with no need to reach the server, so it lives
 * only on this device (`device_` keys never sync).
 */
export type AddressForm = "m" | "f";

export function parseAddressForm(value: string | null | undefined): AddressForm {
  return value === "f" ? "f" : "m";
}

/** The address form, and whether the user has chosen one (it is asked once per device). */
export async function readAddressForm(db: DatabaseExecutor): Promise<{ form: AddressForm; chosen: boolean }> {
  const row = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM user_settings WHERE key = ? AND deleted_at IS NULL",
    [ENGAGEMENT_ADDRESS_KEY],
  );
  return { form: parseAddressForm(row?.value), chosen: row !== null && row !== undefined };
}

export async function writeAddressForm(db: DatabaseExecutor, form: AddressForm | null): Promise<void> {
  if (form === null) await removeUserSetting(db, ENGAGEMENT_ADDRESS_KEY);
  else await putUserSetting(db, ENGAGEMENT_ADDRESS_KEY, form);
}
