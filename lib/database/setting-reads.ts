import type { DatabaseExecutor } from "@/lib/database/types";

type SafeParser<T> = { safeParse(value: unknown): { success: true; data: T } | { success: false } };

/** Read one live setting's raw string value, or null when missing or tombstoned. */
export async function readUserSetting(db: DatabaseExecutor, key: string): Promise<string | null> {
  const row = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM user_settings WHERE key = ? AND deleted_at IS NULL",
    [key],
  );
  return row?.value ?? null;
}

/** Parse a JSON setting value through a schema, returning null when missing or invalid. */
export function parseSettingJson<T>(value: string | null | undefined, schema: SafeParser<T>): T | null {
  if (!value) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Read and validate one JSON setting value, returning null when missing or invalid. */
export async function readUserSettingJson<T>(
  db: DatabaseExecutor,
  key: string,
  schema: SafeParser<T>,
): Promise<T | null> {
  return parseSettingJson(await readUserSetting(db, key), schema);
}
