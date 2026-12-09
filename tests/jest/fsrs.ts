import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { State } from "@/lib/fsrs/scheduler";

export const SYNTHETIC_OLD_ISO = "2026-01-01T00:00:00.000Z";
export const SYNTHETIC_NEW_ISO = "2026-02-01T00:00:00.000Z";

export function makeStudyCardRow(
  id = "2:255",
  overrides: Record<string, SQLInputValue> = {},
): Record<string, SQLInputValue> {
  return {
    id,
    deck_id: "synthetic",
    due: SYNTHETIC_OLD_ISO,
    stability: 5,
    difficulty: 4,
    elapsed_days: 1,
    scheduled_days: 1,
    learning_steps: 0,
    reps: 1,
    lapses: 0,
    state: State.Review,
    last_review: SYNTHETIC_OLD_ISO,
    suspended_at: null,
    buried_until: null,
    marked_at: null,
    created_at: SYNTHETIC_OLD_ISO,
    updated_at: SYNTHETIC_NEW_ISO,
    deleted_at: null,
    ...overrides,
  };
}

export function insertRow(sql: DatabaseSync, table: string, row: Record<string, SQLInputValue>): void {
  const columns = Object.keys(row);
  sql
    .prepare(`INSERT INTO ${table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`)
    .run(...Object.values(row));
}

export function putSetting(
  sql: DatabaseSync,
  key: string,
  value: string,
  updatedAt = SYNTHETIC_OLD_ISO,
): void {
  sql.prepare("INSERT OR REPLACE INTO user_settings (key,value,updated_at) VALUES (?,?,?)").run(key, value, updatedAt);
}
