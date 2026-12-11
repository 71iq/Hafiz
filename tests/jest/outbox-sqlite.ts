import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import { createConnectionOwner } from "@/lib/database/connection-owner";
import { createSchema, migrateUserSchema } from "@/lib/database/schema";
import type { AppDatabase } from "@/lib/database/types";

/**
 * Real app schema behind the production connection owner, backed by node:sqlite.
 * The owner serializes transactions like the app does, so a write made on the outer database
 * inside a transaction callback hangs instead of silently passing.
 */
export type OutboxDatabase = {
  db: AppDatabase;
  sql: DatabaseSync;
  /** Make the nth matching queue INSERT throw, counting from 1 after this call. */
  failQueueInsert(nth: number, table?: "sync_queue" | "qf_sync_queue"): void;
  queueInsertAttempts(): number;
  /** Every statement sent to SQLite since the database opened, in order. */
  statements: string[];
  close(): Promise<void>;
};

function isSqlInputValue(value: unknown): value is SQLInputValue {
  return (
    value === null ||
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "string" ||
    ArrayBuffer.isView(value)
  );
}

function bindValues(args: unknown[]): SQLInputValue[] {
  const values = args.length === 1 && Array.isArray(args[0]) ? args[0] : args;
  if (!values.every(isSqlInputValue)) throw new Error("Invalid synthetic SQLite binding");
  return values;
}

/**
 * `legacy` runs first, to create tables as an older version of the app left them. `path` names a file
 * to reopen after close, which stands in for an app restart; the default is a fresh in-memory database.
 */
export async function openOutboxDatabase(
  legacy?: (sql: DatabaseSync) => void,
  path = ":memory:",
): Promise<OutboxDatabase> {
  const sql = new DatabaseSync(path);
  legacy?.(sql);
  let failure: { nth: number; table: string } | null = null;
  let attempts = 0;
  const statements: string[] = [];
  const stmtCache = new Map<string, { statement: StatementSync; hasColumns: boolean }>();
  const owner = createConnectionOwner({
    execAsync: async (source) => {
      statements.push(source);
      if (/\b(CREATE|ALTER|DROP|ATTACH|DETACH)\b/i.test(source)) stmtCache.clear();
      sql.exec(source);
    },
    prepareAsync: async (source) => {
      statements.push(source);
      let cached = stmtCache.get(source);
      if (!cached) {
        const statement = sql.prepare(source);
        cached = { statement, hasColumns: statement.columns().length > 0 };
        stmtCache.set(source, cached);
      }
      const { statement, hasColumns } = cached;
      return {
        executeAsync: async (...args: unknown[]) => {
          const values = bindValues(args);
          if (failure && new RegExp(`INSERT INTO ${failure.table}\\b`).test(source)) {
            const tupleMatches = source.match(/\(\?,\s*\?,\s*\?,\s*\?,\s*'pending',\s*\?\)/g);
            const count = tupleMatches ? tupleMatches.length : 1;
            const prev = attempts;
            attempts += count;
            if (prev < failure.nth && attempts >= failure.nth) {
              throw new Error(`Synthetic ${failure.table} write failure`);
            }
          }
          const result = hasColumns ? null : statement.run(...values);
          return {
            changes: Number(result?.changes ?? 0),
            lastInsertRowId: Number(result?.lastInsertRowid ?? 0),
            getFirstAsync: async <T>() => (statement.get(...values) as T | undefined) ?? null,
            getAllAsync: async <T>() => statement.all(...values) as T[],
          };
        },
        finalizeAsync: async () => {},
      };
    },
    closeAsync: async () => {
      stmtCache.clear();
      sql.close();
    },
  });
  await createSchema(owner.database);
  await migrateUserSchema(owner.database);
  return {
    db: owner.database,
    sql,
    failQueueInsert(nth, table = "sync_queue") {
      failure = { nth, table };
      attempts = 0;
    },
    queueInsertAttempts: () => attempts,
    statements,
    close: () => owner.close(),
  };
}
