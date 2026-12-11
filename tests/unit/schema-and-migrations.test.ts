import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { SQLiteBindParams } from "expo-sqlite";
import { insertPreparedRows } from "@/lib/database/bulk-insert";
import { removeBasmalaPrefixFromFirstAyahs } from "@/lib/database/init";
import { addColumnIfMissing, migrateUserSchema, readTableColumns } from "@/lib/database/schema";
import type { AppDatabase, TransactionDatabase } from "@/lib/database/types";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

jest.mock("expo-asset", () => ({ Asset: { fromModule: jest.fn() } }));

describe("RF-195 bulk inserts", () => {
  let sql: DatabaseSync;
  let executeCalls = 0;

  const transaction = () =>
    ({
      prepareAsync: async (source: string) => {
        const stmt = sql.prepare(source);
        return {
          executeAsync: async (...args: unknown[]) => {
            executeCalls++;
            const values = (Array.isArray(args[0]) ? args[0] : args) as SQLInputValue[];
            const result = stmt.run(...values);
            return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
          },
          finalizeAsync: async () => {},
        };
      },
    }) as unknown as TransactionDatabase;
  const rowsFor = (count: number): SQLiteBindParams[] =>
    Array.from({ length: count }, (_, i) => [1 + (i % 7), 1 + Math.floor(i / 7), 1 + (i % 3), `w${i}`, `v${i}`]);
  const insertOneByOne = (table: string, verb: string, rows: SQLiteBindParams[]) => {
    const stmt = sql.prepare(`${verb} INTO ${table} (surah, ayah, word_pos, word, value) VALUES (?, ?, ?, ?, ?)`);
    for (const row of rows) stmt.run(...(row as SQLInputValue[]));
  };

  beforeEach(() => {
    sql = new DatabaseSync(":memory:");
    executeCalls = 0;
    for (const name of ["multi", "single"]) {
      sql.exec(
        `CREATE TABLE ${name} (surah INTEGER, ayah INTEGER, word_pos INTEGER, word TEXT, value TEXT, PRIMARY KEY (surah, ayah, word_pos))`,
      );
    }
  });
  afterEach(() => sql.close());

  it.each(["INSERT OR REPLACE", "INSERT OR IGNORE"])(
    "%s stores the same rows as one statement per row, including repeated keys",
    async (verb) => {
      const rows = rowsFor(1000);
      await insertPreparedRows(
        transaction(),
        `${verb} INTO multi (surah, ayah, word_pos, word, value) VALUES (?, ?, ?, ?, ?)`,
        rows,
      );
      insertOneByOne("single", verb, rows);
      expect(sql.prepare("SELECT * FROM multi ORDER BY surah, ayah, word_pos").all()).toEqual(
        sql.prepare("SELECT * FROM single ORDER BY surah, ayah, word_pos").all(),
      );
    },
  );

  it("batches within SQLite's 999 bound-value limit, keeps non-VALUES one-per-row, and skips empty input", async () => {
    await insertPreparedRows(
      transaction(),
      "INSERT OR REPLACE INTO multi (surah, ayah, word_pos, word, value) VALUES (?, ?, ?, ?, ?)",
      rowsFor(1000),
    );
    expect(executeCalls).toBe(6);

    executeCalls = 0;
    await insertPreparedRows(
      transaction(),
      "INSERT INTO multi (surah, ayah, word_pos, word, value) VALUES (?, ?, ?, ?, ?)",
      [],
    );
    expect(executeCalls).toBe(0);

    sql.exec("DELETE FROM multi");
    insertOneByOne("multi", "INSERT", rowsFor(3));
    await insertPreparedRows(
      transaction(),
      "UPDATE multi SET value = ? WHERE surah = ? AND ayah = ? AND word_pos = ?",
      [["x", 1, 1, 1], ["y", 2, 1, 2]],
    );
    expect(executeCalls).toBe(2);
    expect(sql.prepare("SELECT value FROM multi ORDER BY surah").all()).toEqual([
      { value: "x" },
      { value: "y" },
      { value: "v2" },
    ]);
  });
});

describe("removeBasmalaPrefixFromFirstAyahs", () => {
  const BASMALA = "بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ";
  const BASMALA_CLEAN = "بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ";
  const BASMALA_SEARCH = "بسم الله الرحمن الرحيم";
  let sql: DatabaseSync;
  let db: AppDatabase;

  beforeEach(() => {
    sql = new DatabaseSync(":memory:");
    sql.exec(
      "CREATE TABLE quran_text (surah INTEGER, ayah INTEGER, text_uthmani TEXT, text_clean TEXT, text_search TEXT, PRIMARY KEY (surah, ayah))",
    );
    const ins = sql.prepare("INSERT INTO quran_text VALUES (?, ?, ?, ?, ?)");
    ins.run(1, 1, BASMALA, BASMALA_CLEAN, BASMALA_SEARCH);
    ins.run(2, 1, `${BASMALA} الٓمٓ`, `${BASMALA_CLEAN} الم`, `${BASMALA_SEARCH} الم`);
    ins.run(9, 1, "بَرَآءَةٌ مِّنَ ٱللَّهِ", "بَرَاءَةٌ مِنَ اللَّهِ", "براءة من الله");
    ins.run(27, 30, `إِنَّهُۥ مِن سُلَيْمَٰنَ وَإِنَّهُۥ ${BASMALA}`, "x", `انه من سليمان وانه ${BASMALA_SEARCH}`);
    ins.run(114, 1, `${BASMALA} قُلْ أَعُوذُ بِرَبِّ ٱلنَّاسِ`, `${BASMALA_CLEAN} قل`, `${BASMALA_SEARCH} قل اعوذ برب الناس`);
    db = {
      getFirstAsync: async (q: string, p: unknown[] = []) => sql.prepare(q).get(...(p as never[])) ?? null,
      getAllAsync: async (q: string, p: unknown[] = []) => sql.prepare(q).all(...(p as never[])),
      withTransactionAsync: async (op: (tx: TransactionDatabase) => Promise<void>) =>
        op({
          prepareAsync: async (q: string) => {
            const stmt = sql.prepare(q);
            return { executeAsync: async (p: unknown[]) => stmt.run(...(p as never[])), finalizeAsync: async () => {} };
          },
          runAsync: async (q: string, p: unknown[] = []) => sql.prepare(q).run(...(p as never[])),
        } as unknown as TransactionDatabase),
    } as unknown as AppDatabase;
  });
  afterEach(() => sql.close());

  const text = (surah: number, ayah: number) =>
    sql.prepare("SELECT text_uthmani, text_clean, text_search FROM quran_text WHERE surah = ? AND ayah = ?").get(surah, ayah);

  it("removes Basmala from first ayahs while keeping 1:1, 9:1 and 27:30, then is idempotent", async () => {
    await expect(removeBasmalaPrefixFromFirstAyahs(db)).resolves.toBe(2);
    expect(text(2, 1)).toEqual({ text_uthmani: "الٓمٓ", text_clean: "الم", text_search: "الم" });
    expect(text(114, 1)).toMatchObject({ text_uthmani: "قُلْ أَعُوذُ بِرَبِّ ٱلنَّاسِ", text_search: "قل اعوذ برب الناس" });
    expect(text(1, 1)).toMatchObject({ text_uthmani: BASMALA });
    expect(text(9, 1)).toMatchObject({ text_search: "براءة من الله" });
    expect((text(27, 30) as { text_search: string }).text_search.endsWith(BASMALA_SEARCH)).toBe(true);

    await expect(removeBasmalaPrefixFromFirstAyahs(db)).resolves.toBe(0);
    expect(text(2, 1)).toMatchObject({ text_uthmani: "الٓمٓ" });
  });
});

describe("user schema migration reads the schema once", () => {
  let store: OutboxDatabase | null = null;
  const columnsOf = (table: string) =>
    store!.sql
      .prepare(`SELECT name FROM pragma_table_info('${table}')`)
      .all()
      .map((r) => String(r.name));

  afterEach(async () => {
    await store?.close();
    store = null;
  });

  it("adds missing legacy columns and backfills them", async () => {
    store = await openOutboxDatabase((sql) => {
      sql.exec(`
        CREATE TABLE study_cards (
          id TEXT PRIMARY KEY, deck_id TEXT NOT NULL, due TEXT NOT NULL, stability REAL NOT NULL,
          difficulty REAL NOT NULL, elapsed_days INTEGER NOT NULL, scheduled_days INTEGER NOT NULL,
          learning_steps INTEGER NOT NULL DEFAULT 0, reps INTEGER NOT NULL DEFAULT 0,
          lapses INTEGER NOT NULL DEFAULT 0, state INTEGER NOT NULL DEFAULT 0, last_review TEXT
        );
        INSERT INTO study_cards (id, deck_id, due, stability, difficulty, elapsed_days, scheduled_days, last_review)
          VALUES ('2:255', 'synthetic', '2026-02-01T00:00:00.000Z', 1, 1, 0, 1, '2026-01-31T00:00:00.000Z');
        CREATE TABLE highlights (
          id INTEGER PRIMARY KEY AUTOINCREMENT, surah INTEGER NOT NULL, ayah INTEGER NOT NULL,
          word_start INTEGER, word_end INTEGER, color TEXT NOT NULL, created_at TEXT NOT NULL
        );
        INSERT INTO highlights (surah, ayah, color, created_at) VALUES (2, 255, 'gold', '2026-01-05T00:00:00.000Z');
      `);
    });
    expect(columnsOf("study_cards")).toEqual(
      expect.arrayContaining([
        "created_at", "updated_at", "suspended_at", "buried_until", "marked_at", "deleted_at", "tier", "tier_changed_at",
      ]),
    );
    expect(columnsOf("highlights")).toEqual(expect.arrayContaining(["sync_id", "updated_at", "deleted_at"]));
    expect(store.sql.prepare("SELECT created_at, updated_at, deleted_at FROM study_cards").get()).toEqual({
      created_at: "1970-01-01T00:00:00.000Z",
      updated_at: "1970-01-01T00:00:00.000Z",
      deleted_at: null,
    });
    expect(store.sql.prepare("SELECT sync_id, updated_at FROM highlights").get()).toEqual({
      sync_id: "highlight:2:255:ayah:ayah:gold",
      updated_at: "2026-01-05T00:00:00.000Z",
    });
  });

  it("sends no column probe and no ALTER when the schema is current", async () => {
    store = await openOutboxDatabase();
    store.statements.length = 0;
    await migrateUserSchema(store.db);
    expect(store.statements.filter((s) => /ALTER TABLE/i.test(s))).toEqual([]);
    expect(store.statements.filter((s) => /^SELECT \w+ FROM \w+ LIMIT 1$/.test(s.trim()))).toEqual([]);
    expect(store.statements.filter((s) => s.includes("pragma_table_info"))).toHaveLength(1);
    expect(store.statements.length).toBeLessThan(10);
  });

  it("reports a missing table and deduplicates case-insensitive column adds", async () => {
    store = await openOutboxDatabase();
    const columns = await readTableColumns(store.db);
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    await addColumnIfMissing(store.db, columns, "absent_table", "note", "note TEXT");
    await addColumnIfMissing(store.db, columns, "bookmarks", "audit_note", "audit_note TEXT");
    await addColumnIfMissing(store.db, columns, "bookmarks", "AUDIT_NOTE", "audit_note TEXT");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(columns.has("absent_table")).toBe(false);
    expect(columnsOf("bookmarks").filter((name) => name === "audit_note")).toHaveLength(1);
    warn.mockRestore();
  });
});
