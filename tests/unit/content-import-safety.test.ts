import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { createDatabaseBridgeClient, createDatabaseBridgeHost } from "@/lib/database/bridge-connection";
import { decodeDbMessage } from "@/lib/database/bridge-messages";
import { createConnectionOwner } from "@/lib/database/connection-owner";
import { ensureTafsirSourceImported, resolveContentImportState } from "@/lib/database/init";
import type { AppDatabase } from "@/lib/database/types";
import { TAFSIR_SOURCES } from "@/lib/tafsir/sources";
import { readActiveTranslations } from "@/lib/translations/active";
import { importTranslation, TranslationImportCancelled } from "@/lib/translations/import";
import { deferred, flushMicrotasks } from "@/tests/jest/async";

type TranslationRow = { surah: number; ayah: number; text: string };
type SourceRow = { surah: number; ayah: number; source: string; text: string };

let mockPlatformOS: "android" | "web" = "android";
let mockLoadSourceFile: (source: string, surah: number) => unknown | Promise<unknown> = () => null;
const mockLoaderCalls: { source: string; surah: number }[] = [];
let mockLoadTranslation: (code: string) => Promise<TranslationRow[] | null> = async () => [];

jest.mock("expo-asset", () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock("react-native", () => ({ Platform: { get OS() { return mockPlatformOS; } } }));
jest.mock("@/lib/database/native-loaders", () => ({
  loadNativeData: jest.fn(),
  loadNativeTafseer: jest.fn(),
  nativeTafsirSourceLoader: (source: string, surah: number) => () => {
    mockLoaderCalls.push({ source, surah });
    return mockLoadSourceFile(source, surah);
  },
}));
jest.mock("@/lib/database/schema", () => ({
  createSchema: jest.fn(),
  createQuranTextIndexes: jest.fn(),
  migrateUserSchema: jest.fn(),
}));
jest.mock("@/lib/arabic", () => ({
  normalizeArabicCore: jest.fn((v: string) => v),
  normalizeArabicWord: jest.fn((v: string) => v),
}));
jest.mock("@/lib/reflection-journey/schema", () => ({
  buildAyahCountIndex: jest.fn(),
  computeReflectionJourneyFingerprint: jest.fn(),
  loadAndValidateReflectionJourneySeed: jest.fn(),
}));
jest.mock("../../assets/data/surah-english-names.json", () => ({ __esModule: true, default: [] }));
jest.mock("@/lib/app-update/build-info", () => ({ installedAppVersion: () => null }));
jest.mock("@/lib/translations/translation-requires", () => ({
  loadTranslation: (code: string) => mockLoadTranslation(code),
}));

function isSqlInputValue(v: unknown): v is SQLInputValue {
  return v === null || typeof v === "number" || typeof v === "bigint" || typeof v === "string" || ArrayBuffer.isView(v);
}

function bindValues(args: unknown[]): SQLInputValue[] {
  const values = args.length === 1 && Array.isArray(args[0]) ? args[0] : args;
  if (!values.every(isSqlInputValue)) throw new Error("Invalid synthetic SQLite binding");
  return values;
}

async function waitUntil(predicate: () => boolean) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await new Promise<void>((r) => setTimeout(r, 0));
  }
  throw new Error("Timed out waiting for synthetic barrier");
}

function makeGate(releases: (() => void)[]) {
  let entered = false;
  const waiting = deferred<void>();
  releases.push(waiting.resolve);
  return {
    release: waiting.resolve,
    waitForStart: () => waitUntil(() => entered),
    async wait() { entered = true; await waiting.promise; },
  };
}

function openHarness(schemaSql: string) {
  const sql = new DatabaseSync(":memory:");
  sql.exec(schemaSql);
  const commands: string[] = [], mutationSql: string[] = [];
  let beforeExecute: ((statement: string, values: SQLInputValue[]) => Promise<void>) | null = null;
  let afterExec: ((statement: string) => void) | null = null;
  const owner = createConnectionOwner({
    execAsync: async (statement) => {
      commands.push(statement);
      sql.exec(statement);
      afterExec?.(statement);
    },
    prepareAsync: async (source) => {
      const statement = sql.prepare(source);
      return {
        executeAsync: async (...args: unknown[]) => {
          const values = bindValues(args);
          await beforeExecute?.(source, values);
          if (/^\s*(?:DELETE|INSERT|REPLACE|UPDATE)\b/i.test(source)) mutationSql.push(source);
          const result = statement.columns().length ? null : statement.run(...values);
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
    closeAsync: async () => sql.close(),
  });
  return {
    sql, owner, db: owner.database, commands, mutationSql,
    set beforeExecute(fn: typeof beforeExecute) { beforeExecute = fn; },
    set afterExec(fn: typeof afterExec) { afterExec = fn; },
  };
}

let silenceImportLogs: jest.SpyInstance | undefined;
beforeEach(() => {
  silenceImportLogs = jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  silenceImportLogs?.mockRestore();
});

// ─── 1. Content import state ────────────────────────────────────────────────

describe("resolveContentImportState", () => {
  type Counts = Record<string, number>;
  const complete: Counts = {
    surahs: 114, quran_text: 6236, translations: 6236, "tafseer WHERE source = 'muyassar'": 6236,
    juz_map: 135, hizb_map: 60, page_map: 604, word_roots: 50268, word_translations: 77429, word_irab: 77411, tajweed_rules: 60057,
  };
  const fakeDb = (counts: Counts, settings: Record<string, string> = {}) => {
    const writes: [string, string][] = [];
    const db = {
      getFirstAsync: async (sql: string, params?: unknown[]) => {
        if (sql.includes("FROM user_settings")) {
          const key = String((params ?? [])[0]);
          return key in settings ? { value: settings[key] } : null;
        }
        const table = Object.keys(counts).find((name) => sql.includes(`FROM ${name}`));
        return { count: table ? counts[table] : 0 };
      },
      runAsync: async (_sql: string, params: unknown[]) => {
        writes.push([String(params[0]), String(params[1])]);
        settings[String(params[0])] = String(params[1]);
        return { changes: 1, lastInsertRowId: 0 };
      },
    } as unknown as AppDatabase;
    return { db, writes };
  };

  it("classifies fresh, interrupted resume, legacy complete install (marking it), and marked complete", async () => {
    await expect(resolveContentImportState(fakeDb({ surahs: 0 }).db)).resolves.toBe("fresh");

    const resumed = fakeDb({ surahs: 114, quran_text: 6236, translations: 0 });
    await expect(resolveContentImportState(resumed.db)).resolves.toBe("resume");
    expect(resumed.writes).toEqual([]);

    const legacy = fakeDb(complete);
    await expect(resolveContentImportState(legacy.db)).resolves.toBe("complete");
    expect(legacy.writes).toEqual([["content_import_complete_v1", "1"]]);

    await expect(resolveContentImportState(fakeDb({ surahs: 114 }, { content_import_complete_v1: "1" }).db)).resolves.toBe("complete");
  });
});

// ─── 2. Tafsir import safety (RF-155 / RF-104) ──────────────────────────────

describe("RF-155/RF-104 tafsir import safety", () => {
  const originalDecompressionStream = Object.getOwnPropertyDescriptor(globalThis, "DecompressionStream");
  let h: ReturnType<typeof openHarness>;
  const releases: (() => void)[] = [];
  const bridgeCleanup: (() => void)[] = [];

  const sourceRows = (source: string): SourceRow[] =>
    h.sql.prepare("SELECT surah, ayah, source, text FROM tafseer WHERE source = ? ORDER BY surah, ayah").all(source).map((r) => ({
      surah: Number(r.surah), ayah: Number(r.ayah), source: String(r.source), text: String(r.text),
    }));
  const snapshot = () => ({
    target: sourceRows("qurtubi"),
    unrelated: sourceRows("other-source"),
    settings: h.sql.prepare("SELECT key, value FROM user_settings ORDER BY key").all(),
    queue: h.sql.prepare("SELECT id, data, status FROM sync_queue ORDER BY id").all(),
  });
  const addStoredRows = (source: string, count: number, prefix: string) => {
    const ins = h.sql.prepare("INSERT INTO tafseer (surah, ayah, source, text) VALUES (?, ?, ?, ?)");
    for (let i = 0; i < count; i++) ins.run(1, i + 1, source, prefix + i);
  };
  const syntheticFiles = (uniqueCount: number, includeLastDuplicate = false): Map<number, unknown[]> => {
    const files = new Map<number, unknown[]>();
    for (let i = 0; i < uniqueCount; i++) {
      const surah = (i % 114) + 1, ayah = Math.floor(i / 114) + 1;
      const rows = files.get(surah) ?? [];
      const text = i === 0 ? "<b>tuple candidate</b>" : i === 114 ? "<i>object candidate</i>" : "synthetic row " + i;
      rows.push(i === 0 ? [surah, ayah, text] : { surah, ayah, text });
      files.set(surah, rows);
    }
    if (includeLastDuplicate) {
      const last = files.get(114) ?? [];
      last.push({ surah: 114, ayah: 1, text: "<p>last duplicate</p>" });
      files.set(114, last);
    }
    return files;
  };
  const generationFiles = (count: number, gen: string, extra = false) => {
    const files = syntheticFiles(count);
    for (const [surah, rows] of files) {
      files.set(surah, rows.map((v) =>
        Array.isArray(v) ? [v[0], v[1], gen + String(v[2])] : { ...(v as Record<string, unknown>), text: gen + String((v as { text: unknown }).text) },
      ));
    }
    if (extra) (files.get(114) ?? []).push({ surah: 114, ayah: 999, text: gen + "extra" });
    return files;
  };
  const selectNativeFiles = (files: Map<number, unknown[]>, rejectSurah?: number) => {
    mockPlatformOS = "android";
    mockLoadSourceFile = async (_s, surah) => {
      if (surah === rejectSurah) throw new Error("synthetic source-load failure at " + surah);
      return files.get(surah) ?? [];
    };
  };

  beforeEach(() => {
    mockPlatformOS = "android";
    mockLoadSourceFile = () => null;
    mockLoaderCalls.length = 0;
    releases.length = 0;
    bridgeCleanup.length = 0;
    h = openHarness(`
      PRAGMA foreign_keys=ON;
      CREATE TABLE tafseer (surah INTEGER NOT NULL, ayah INTEGER NOT NULL, source TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY (surah, ayah, source));
      CREATE TABLE user_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE sync_queue (id INTEGER PRIMARY KEY, data TEXT NOT NULL, status TEXT NOT NULL);
    `);
    addStoredRows("qurtubi", 2, "old target ");
    addStoredRows("other-source", 1, "other ");
    h.sql.prepare("INSERT INTO user_settings (key, value) VALUES (?, ?)").run("synthetic-setting", "retained");
    h.sql.prepare("INSERT INTO sync_queue (id, data, status) VALUES (1, ?, 'pending')").run('{"marker":"retained"}');
    h.mutationSql.length = 0;
  });

  afterEach(async () => {
    for (const r of releases) r();
    for (const c of bridgeCleanup) c();
    await h.owner.close();
    if (originalDecompressionStream) Object.defineProperty(globalThis, "DecompressionStream", originalDecompressionStream);
    else Reflect.deleteProperty(globalThis, "DecompressionStream");
    jest.restoreAllMocks();
  });

  it.each(TAFSIR_SOURCES.filter((s) => s.importKind === "surahRows").map((s) => ({ id: s.id, expected: s.expectedRows ?? 6236 })))(
    "keeps the $id complete-count fast path",
    async ({ id, expected }) => {
      h.sql.prepare("DELETE FROM tafseer WHERE source = 'qurtubi'").run();
      addStoredRows(id, expected, "complete ");
      h.mutationSql.length = 0;
      await ensureTafsirSourceImported(h.db, id);
      expect([mockLoaderCalls, h.mutationSql, sourceRows(id).length]).toEqual([[], [], expected]);
    },
  );

  it("retains old data across loader failure, pending final file, duplicate-only threshold, empty files, and web errors", async () => {
    const before = snapshot();
    for (const failedSurah of [1, 114]) {
      selectNativeFiles(new Map(), failedSurah);
      await expect(ensureTafsirSourceImported(h.db, "qurtubi")).rejects.toThrow("synthetic source-load failure at " + failedSurah);
      expect(snapshot()).toEqual(before);
      expect(h.mutationSql).toEqual([]);
    }

    // Pending final file does not mutate
    mockLoaderCalls.length = 0;
    const finalFile = deferred<unknown>();
    mockLoadSourceFile = async (_s, surah) => (surah === 114 ? finalFile.promise : []);
    const importing = expect(ensureTafsirSourceImported(h.db, "qurtubi")).rejects.toThrow("Tafsir source qurtubi is unavailable");
    try {
      await waitUntil(() => mockLoaderCalls.some((c) => c.surah === 114));
      expect(snapshot()).toEqual(before);
      expect(h.mutationSql).toEqual([]);
    } finally { finalFile.resolve([]); }
    await importing;
    expect(mockLoaderCalls.map((c) => c.surah)).toEqual(Array.from({ length: 114 }, (_, i) => i + 1));

    // Duplicate coordinates below unique threshold + null candidate
    for (const setup of [() => selectNativeFiles(syntheticFiles(6233, true)), () => { mockLoadSourceFile = async () => null; }]) {
      mockLoaderCalls.length = 0;
      setup();
      await expect(ensureTafsirSourceImported(h.db, "qurtubi")).rejects.toThrow("Tafsir source qurtubi is unavailable");
      expect(snapshot()).toEqual(before);
      expect([h.mutationSql.length, mockLoaderCalls.length]).toEqual([0, 114]);
    }

    // Web HTTP & invalid JSON failures
    for (const kind of ["http", "invalid JSON"] as const) {
      mockPlatformOS = "web";
      const fetchSpy = jest.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        if (String(input).endsWith(".gz")) return new Response(null, { status: 404 });
        return kind === "http" ? new Response("unavailable", { status: 503 }) : new Response("{", { status: 200 });
      });
      await expect(ensureTafsirSourceImported(h.db, "qurtubi")).rejects.toThrow();
      expect(snapshot()).toEqual(before);
      expect(h.mutationSql).toEqual([]);
      expect(fetchSpy).toHaveBeenCalled();
      fetchSpy.mockRestore();
    }
  });

  it("falls back from optional gzip to web JSON and filters/coerces rows on retryable native replacement", async () => {
    const files = syntheticFiles(6234, true);
    mockPlatformOS = "web";
    Object.defineProperty(globalThis, "DecompressionStream", { configurable: true, value: class {} });
    const fetchMock = jest.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith(".gz")) return new Response(null, { status: 404 });
      return new Response(JSON.stringify(files.get(Number(/\/(\d+)\.json$/.exec(url)?.[1])) ?? []), { status: 200 });
    });
    await ensureTafsirSourceImported(h.db, "qurtubi");
    expect([sourceRows("qurtubi").length, sourceRows("other-source").length, fetchMock.mock.calls.length]).toEqual([6234, 1, 228]);
    expect(sourceRows("qurtubi").find((r) => r.surah === 1 && r.ayah === 1)?.text).toBe("tuple candidate");
    expect(sourceRows("qurtubi").find((r) => r.surah === 1 && r.ayah === 2)?.text).toBe("object candidate");
    expect(sourceRows("qurtubi").find((r) => r.surah === 114 && r.ayah === 1)?.text).toBe("last duplicate");

    // Retry native with mixed valid/invalid rows
    h.sql.prepare("DELETE FROM tafseer WHERE source = 'qurtubi'").run();
    addStoredRows("qurtubi", 2, "old target ");
    const completeFiles = syntheticFiles(6234, true);
    completeFiles.get(114)!.push(
      { surah: 114, ayah: 101, text: 42 }, { surah: 114, ayah: 102, text: true },
      { surah: "114", ayah: 103, text: "bad" }, { surah: 114, ayah: "104", text: "bad" },
      { surah: 114, ayah: 105.5, text: "bad" }, { surah: 114, ayah: 106, text: "<p><br></p>" }, null,
    );
    selectNativeFiles(completeFiles);
    await ensureTafsirSourceImported(h.db, "qurtubi");
    const rows = sourceRows("qurtubi");
    expect(rows).toHaveLength(6236);
    expect(rows.find((r) => r.surah === 114 && r.ayah === 101)?.text).toBe("42");
    expect(rows.find((r) => r.surah === 114 && r.ayah === 102)?.text).toBe("true");
    expect(rows.some((r) => r.surah === 114 && [103, 104, 105.5, 106].includes(r.ayah))).toBe(false);
    expect(snapshot().settings).toEqual([{ key: "synthetic-setting", value: "retained" }]);
    expect(snapshot().queue).toEqual([{ id: 1, data: '{"marker":"retained"}', status: "pending" }]);
  });

  it.each(["tuple candidate", "synthetic row 700"])("rolls back INSERT trigger rejection at %s and retries", async (failedText) => {
    selectNativeFiles(syntheticFiles(6234));
    h.sql.exec("CREATE TEMP TABLE rejected_text (value TEXT)");
    h.sql.prepare("INSERT INTO rejected_text VALUES (?)").run(failedText);
    h.sql.exec("CREATE TEMP TRIGGER fail_tafsir_insert BEFORE INSERT ON tafseer WHEN NEW.source='qurtubi' AND NEW.text IN (SELECT value FROM rejected_text) BEGIN SELECT RAISE(ABORT, 'synthetic replacement insert rejected'); END");
    const before = snapshot();
    await expect(ensureTafsirSourceImported(h.db, "qurtubi")).rejects.toThrow("synthetic replacement insert rejected");
    expect(snapshot()).toEqual(before);
    expect(h.commands.filter((c) => c === "ROLLBACK")).toHaveLength(1);
    h.sql.exec("DROP TRIGGER fail_tafsir_insert");
    await ensureTafsirSourceImported(h.db, "qurtubi");
    expect([sourceRows("qurtubi").length, sourceRows("other-source")]).toEqual([6234, before.unrelated]);
  });

  it("rolls back deferred-constraint COMMIT failure and handles lost COMMIT ack without replay", async () => {
    selectNativeFiles(syntheticFiles(6234));
    h.sql.exec(`CREATE TEMP TABLE commit_parent (id INTEGER PRIMARY KEY);
      CREATE TEMP TABLE commit_tripwire (parent_id INTEGER REFERENCES commit_parent(id) DEFERRABLE INITIALLY DEFERRED);
      CREATE TEMP TRIGGER fail_tafsir_commit AFTER INSERT ON tafseer WHEN NEW.source='qurtubi' AND NEW.text='tuple candidate'
      BEGIN INSERT INTO commit_tripwire VALUES (999); END;`);
    const before = snapshot();
    await expect(ensureTafsirSourceImported(h.db, "qurtubi")).rejects.toThrow("FOREIGN KEY constraint failed");
    expect(snapshot()).toEqual(before);
    expect(h.sql.prepare("SELECT count(*) AS count FROM commit_tripwire").get()).toEqual({ count: 0 });
    h.sql.exec("DROP TRIGGER fail_tafsir_commit");
    await ensureTafsirSourceImported(h.db, "qurtubi");
    expect(sourceRows("qurtubi")).toHaveLength(6234);

    // Lost COMMIT ack
    h.sql.prepare("DELETE FROM tafseer WHERE source = 'qurtubi'").run();
    addStoredRows("qurtubi", 2, "old target ");
    h.commands.length = 0;
    const lostAck = Object.freeze(new Error("synthetic lost COMMIT ack"));
    h.afterExec = (cmd) => { if (cmd === "COMMIT") throw lostAck; };
    await expect(ensureTafsirSourceImported(h.db, "qurtubi")).rejects.toMatchObject({ primaryError: lostAck });
    expect([h.commands.filter((c) => c === "COMMIT").length, sourceRows("qurtubi").length]).toEqual([1, 6234]);
    expect(sourceRows("qurtubi").some((r) => r.text.startsWith("old target "))).toBe(false);
    await expect(ensureTafsirSourceImported(h.db, "qurtubi")).rejects.toThrow("no longer active");
  });

  it.each(["qurtubi", "jalalayn"] as const)("serializes qurtubi replacement with %s and an ordinary write", async (secondSource) => {
    const aFinal = makeGate(releases), bFinal = makeGate(releases), firstInsert = makeGate(releases);
    const aFiles = generationFiles(6234, "A:", true);
    const secondCount = TAFSIR_SOURCES.find((s) => s.id === secondSource)?.expectedRows ?? 6236;
    const bFiles = generationFiles(secondCount, "B:");
    let gen = 0;
    mockLoadSourceFile = async (_s, surah) => {
      if (surah === 1) gen += 1;
      const isFirst = gen === 1;
      const rows = (isFirst ? aFiles : bFiles).get(surah) ?? [];
      if (surah === 114) await (isFirst ? aFinal : bFinal).wait();
      return rows;
    };
    let held = false, seenAtWrite: number | undefined;
    h.beforeExecute = async (stmt, values) => {
      if (!held && /INSERT OR REPLACE INTO tafseer/.test(stmt) && String(values[3]).startsWith("A:")) { held = true; await firstInsert.wait(); }
      if (stmt === "INSERT INTO user_settings VALUES (?, ?)" && values[0] === "ordinary-write") seenAtWrite = sourceRows("qurtubi").length;
    };
    const first = ensureTafsirSourceImported(h.db, "qurtubi");
    void first.catch(() => {});
    let second: Promise<void> | undefined, ordinary: ReturnType<AppDatabase["runAsync"]> | undefined;
    try {
      await aFinal.waitForStart();
      second = ensureTafsirSourceImported(h.db, secondSource);
      void second.catch(() => {});
      await bFinal.waitForStart();
      aFinal.release();
      await firstInsert.waitForStart();
      ordinary = h.db.runAsync("INSERT INTO user_settings VALUES (?, ?)", "ordinary-write", "retained");
      bFinal.release();
      await flushMicrotasks(80);
    } finally { aFinal.release(); bFinal.release(); firstInsert.release(); }
    await Promise.all([first, second, ordinary]);
    expect(seenAtWrite).toBe(6235);
    expect(sourceRows("qurtubi")).toHaveLength(secondSource === "qurtubi" ? secondCount : 6235);
    expect(sourceRows("qurtubi").every((r) => r.text.startsWith(secondSource === "qurtubi" ? "B:" : "A:"))).toBe(true);
    if (secondSource !== "qurtubi") {
      expect(sourceRows(secondSource)).toHaveLength(secondCount);
      expect(sourceRows(secondSource).every((r) => r.text.startsWith("B:"))).toBe(true);
    }
    expect(h.sql.prepare("SELECT value FROM user_settings WHERE key='ordinary-write'").get()).toEqual({ value: "retained" });
  });

  it("rolls back remote bridge replacement failure before admitting another tab's ordinary write", async () => {
    selectNativeFiles(syntheticFiles(6234));
    h.sql.exec("CREATE TEMP TRIGGER fail_remote_import BEFORE INSERT ON tafseer WHEN NEW.source='qurtubi' AND NEW.text='synthetic row 700' BEGIN SELECT RAISE(ABORT, 'synthetic remote insert rejected'); END;");
    const before = snapshot(), firstInsert = makeGate(releases);
    let held = false;
    h.beforeExecute = async (stmt) => { if (!held && /INSERT OR REPLACE INTO tafseer/.test(stmt)) { held = true; await firstInsert.wait(); } };
    const clients: ReturnType<typeof createDatabaseBridgeClient>[] = [];
    let serial = 0;
    const host = createDatabaseBridgeHost(h.owner, {
      hostId: "tafsir-host", isActive: () => true, uniqueId: () => "tok-" + ++serial,
      postMessage: (m) => { if (m.type === "response") for (const c of clients) c.handleResponse(m); return true; },
    });
    const mkClient = (tabId: string) => {
      const c = createDatabaseBridgeClient({
        tabId, hostId: "tafsir-host", isActive: () => true, uniqueId: () => "req-" + ++serial, onDisconnect: () => {},
        postMessage: (v) => { const msg = decodeDbMessage(v); if (msg?.type === "request") void host.handleRequest(msg); return true; },
      });
      clients.push(c);
      return c.database;
    };
    bridgeCleanup.push(() => { clients.forEach((c) => c.retire(new Error("done"))); host.retire(new Error("done")); });
    const [remote, ordinaryTab] = [mkClient("import-tab"), mkClient("ordinary-tab")];
    const failed = expect(ensureTafsirSourceImported(remote, "qurtubi")).rejects.toThrow("synthetic remote insert rejected");
    let ordinary: ReturnType<AppDatabase["runAsync"]> | undefined;
    try {
      await firstInsert.waitForStart();
      ordinary = ordinaryTab.runAsync("INSERT INTO user_settings VALUES (?, ?)", "other-tab", "retained");
    } finally { firstInsert.release(); }
    await failed;
    await ordinary;
    expect([sourceRows("qurtubi"), sourceRows("other-source"), snapshot().queue]).toEqual([before.target, before.unrelated, before.queue]);
    expect(h.sql.prepare("SELECT key, value FROM user_settings ORDER BY key").all()).toEqual([
      { key: "other-tab", value: "retained" }, { key: "synthetic-setting", value: "retained" },
    ]);
    expect(h.commands.filter((c) => c === "ROLLBACK")).toHaveLength(1);
  });
});

// ─── 3. Translation import safety ───────────────────────────────────────────

describe("atomic active-translation replacement and W14 cancellation", () => {
  let h: ReturnType<typeof openHarness>;
  const releases: (() => void)[] = [];
  const candidate = (prefix = "candidate:", count = 1001): TranslationRow[] =>
    Array.from({ length: count }, (_, i) => ({ surah: 1, ayah: i + 1, text: prefix + (i + 1) }));
  const rows = () => h.sql.prepare("SELECT surah,ayah,text FROM translation_active ORDER BY surah,ayah").all();
  const snapshot = () => ({
    target: rows(),
    other: h.sql.prepare("SELECT * FROM other_content").all(),
    settings: h.sql.prepare("SELECT key,value FROM user_settings ORDER BY key").all(),
    queue: h.sql.prepare("SELECT * FROM sync_queue ORDER BY id").all(),
  });

  beforeEach(() => {
    releases.length = 0;
    mockLoadTranslation = async () => candidate();
    h = openHarness(`PRAGMA foreign_keys=ON;
      CREATE TABLE translation_active (surah INTEGER NOT NULL,ayah INTEGER NOT NULL,text TEXT NOT NULL,PRIMARY KEY(surah,ayah));
      CREATE TABLE other_content (value TEXT); INSERT INTO other_content VALUES ('unrelated retained');
      CREATE TABLE user_settings (key TEXT PRIMARY KEY,value TEXT,updated_at TEXT,deleted_at TEXT); INSERT INTO user_settings (key,value) VALUES ('translation_active_lang','old-language');
      CREATE TABLE sync_queue (id INTEGER PRIMARY KEY,data TEXT,status TEXT); INSERT INTO sync_queue VALUES (1,'retained queue','pending');
      INSERT INTO translation_active VALUES (1,1,'old one'),(1,2,'old two');`);
  });

  afterEach(async () => {
    for (const r of releases) r();
    await h.owner.close();
  });

  it("withholds stale, damaged and missing text without modifying the source", async () => {
    mockLoadTranslation = async () =>
      ["valid", "bad\uFFFDtext", "  "].map((text, i) => ({ surah: 1, ayah: i + 1, text }));
    await importTranslation(h.db, "fr");
    expect(await readActiveTranslations(h.db, "ur", 1, 1, 3)).toEqual([]);
    expect(await readActiveTranslations(h.db, "fr", 1, 1, 3)).toEqual([{ surah: 1, ayah: 1, text: "valid" }]);
    expect(rows()).toHaveLength(3);
  });

  it("retains old content on loader error, missing bundle, pending load, and W14 cancellation, then replaces cleanly", async () => {
    const before = snapshot();
    const failure = Object.freeze(new Error("synthetic loader rejected"));
    mockLoadTranslation = async () => { throw failure; };
    await expect(importTranslation(h.db, "synthetic-language")).rejects.toBe(failure);
    mockLoadTranslation = async () => null;
    await expect(importTranslation(h.db, "synthetic-language")).rejects.toThrow("No bundled translation for language: synthetic-language");
    expect([snapshot(), h.commands]).toEqual([before, []]);

    // W14 cancelled before replacement
    let current = true;
    const gCancel = makeGate(releases);
    mockLoadTranslation = async () => { await gCancel.wait(); return candidate(); };
    const cancelling = importTranslation(h.db, "synthetic-language", { shouldContinue: () => current });
    await gCancel.waitForStart();
    current = false;
    gCancel.release();
    await expect(cancelling).rejects.toBeInstanceOf(TranslationImportCancelled);
    expect([snapshot(), h.commands]).toEqual([before, []]);

    // The active language must change in the same commit as its rows.
    const gLoad = makeGate(releases);
    mockLoadTranslation = async () => { await gLoad.wait(); return candidate(); };
    const importing = importTranslation(h.db, "synthetic-language");
    try {
      await gLoad.waitForStart();
      expect([snapshot(), h.commands]).toEqual([before, []]);
    } finally { gLoad.release(); }
    await importing;
    expect(snapshot()).toEqual({
      ...before,
      target: candidate(),
      settings: [{ key: "translation_active_lang", value: "synthetic-language" }],
    });
  });

  it.each(["candidate:1", "candidate:701"])(
    "rolls back INSERT trigger rejection at %s and retries",
    async (failedText) => {
      h.sql.exec("CREATE TEMP TABLE rejected_translation (value TEXT)");
      h.sql.prepare("INSERT INTO rejected_translation VALUES (?)").run(failedText);
      h.sql.exec(
        "CREATE TEMP TRIGGER reject_translation BEFORE INSERT ON translation_active WHEN NEW.text IN (SELECT value FROM rejected_translation) BEGIN SELECT RAISE(ABORT,'synthetic translation INSERT rejected'); END;",
      );
      const before = snapshot();
      await expect(importTranslation(h.db, "synthetic-language")).rejects.toThrow(
        "synthetic translation INSERT rejected",
      );
      expect([snapshot(), h.commands.filter((c) => c === "ROLLBACK").length]).toEqual([before, 1]);
      h.sql.exec("DROP TRIGGER reject_translation");
      await importTranslation(h.db, "synthetic-language");
      expect(snapshot()).toEqual({
        ...before,
        target: candidate(),
        settings: [{ key: "translation_active_lang", value: "synthetic-language" }],
      });
    },
  );

  it("rolls back deferred-constraint COMMIT failure, serializes concurrent generations, and never replays lost COMMIT ack", async () => {
    h.sql.exec(`CREATE TEMP TABLE commit_parent (id INTEGER PRIMARY KEY);
      CREATE TEMP TABLE commit_child (parent_id INTEGER REFERENCES commit_parent(id) DEFERRABLE INITIALLY DEFERRED);
      CREATE TEMP TRIGGER reject_translation_commit AFTER INSERT ON translation_active WHEN NEW.text='candidate:701' BEGIN INSERT INTO commit_child VALUES (999); END;`);
    const before = snapshot();
    await expect(importTranslation(h.db, "synthetic-language")).rejects.toThrow("FOREIGN KEY constraint failed");
    expect([snapshot(), h.commands.filter((c) => c === "ROLLBACK").length]).toEqual([before, 1]);
    h.sql.exec("DROP TRIGGER reject_translation_commit");

    // Concurrent generations A & B around an ordinary write
    const aLoad = makeGate(releases), bLoad = makeGate(releases), aInsert = makeGate(releases);
    mockLoadTranslation = async (code) => { await (code === "A" ? aLoad : bLoad).wait(); return candidate(code + ":", code === "A" ? 1002 : 1001); };
    let held = false, observedCount: number | undefined;
    h.beforeExecute = async (src, vals) => {
      if (!held && src.startsWith("INSERT INTO translation_active") && vals[2] === "A:1") { held = true; await aInsert.wait(); }
      if (src === "INSERT INTO user_settings (key,value) VALUES (?, ?)") observedCount = rows().length;
    };
    const first = importTranslation(h.db, "A"), second = importTranslation(h.db, "B");
    void first.catch(() => {}); void second.catch(() => {});
    let ordinary: Promise<unknown> | undefined;
    try {
      await aLoad.waitForStart();
      await bLoad.waitForStart();
      aLoad.release();
      await aInsert.waitForStart();
      ordinary = h.db.runAsync("INSERT INTO user_settings (key,value) VALUES (?, ?)", "ordinary-write", "retained");
      bLoad.release();
      await flushMicrotasks(80);
    } finally { aLoad.release(); bLoad.release(); aInsert.release(); }
    await Promise.all([first, second, ordinary]);
    expect([observedCount, rows()]).toEqual([1002, candidate("B:", 1001)]);
    expect(snapshot().settings).toEqual([
      { key: "ordinary-write", value: "retained" },
      { key: "translation_active_lang", value: "B" },
    ]);

    // Lost COMMIT ack never replays
    h.beforeExecute = null;
    mockLoadTranslation = async () => candidate();
    h.commands.length = 0;
    const lostAck = Object.freeze(new Error("synthetic translation COMMIT ack lost"));
    h.afterExec = (src) => { if (src === "COMMIT") throw lostAck; };
    await expect(importTranslation(h.db, "synthetic-language")).rejects.toMatchObject({ primaryError: lostAck });
    expect([rows(), h.commands.filter((c) => c === "COMMIT").length]).toEqual([candidate(), 1]);
    await expect(importTranslation(h.db, "synthetic-language")).rejects.toThrow("no longer active");
  });
});
