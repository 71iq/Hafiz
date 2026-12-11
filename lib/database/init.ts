import { Platform } from "react-native";
import type { SQLiteBindValue } from "expo-sqlite";
import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import {
  MUTASHABIHAT_DATA_VERSION,
  MUTASHABIHAT_ROWS_FILE,
  RETIRED_SIMILAR_CARD_IDS,
  refreshMutashabihatRows,
  retireSimilarCards,
} from "@/lib/database/mutashabihat-rows";
import {
  addColumnIfMissing,
  createSchema,
  createQuranTextIndexes,
  hasColumn,
  migrateUserSchema,
  QF_SYNC_QUEUE_DDL,
  readTableColumns,
  SYNC_QUEUE_DDL,
  WARM_CONNECTION_PRAGMAS_SQL,
  type TableColumns,
} from "./schema";
import { reconcileLegacyHabitDaysOnce } from "@/lib/habit/reconcile";
import {
  compareAppVersions,
  HABIT_SETTING_KEYS,
  keepProfileOnDevice,
  markOldRulesRunsOnce,
  noteAndroidClientVersion,
  noteHabitRulesClientOnce,
} from "@/lib/habit/settings";
import { addDays, localDateOf } from "@/lib/habit/dates";
import { protectExcuseReasons } from "@/lib/habit/excuse-privacy";
import { ENGAGEMENT_LOG_RETENTION_DAYS, pruneEngagementLog } from "@/lib/engagement/log";
import { installedAppVersion } from "@/lib/app-update/build-info";
import { normalizeArabicWord } from "@/lib/arabic";
import type { CanonicalWord } from "@/lib/database/word-mapping";
import type { ImportProgress, ProgressCallback } from "./init-importers";
import { loadInitImporters, type InitImportersModule } from "./init-importers-loader";

export type { ImportProgress };

const TOTAL_STEPS = 22;

let loadedImporters: InitImportersModule | null = null;

async function loadImporters(): Promise<InitImportersModule> {
  if (!loadedImporters) {
    loadedImporters = await loadInitImporters();
  }
  return loadedImporters;
}

async function readSetting(db: DatabaseExecutor, key: string): Promise<string | null> {
  const row = await db.getFirstAsync<{ value: string }>("SELECT value FROM user_settings WHERE key = ?", [key]);
  return row?.value ?? null;
}

async function writeSetting(db: DatabaseExecutor, key: string, value: string): Promise<void> {
  await db.runAsync("INSERT OR REPLACE INTO user_settings (key, value) VALUES (?, ?)", [key, value]);
}

export async function ensureTafsirSourceImported(
  db: AppDatabase,
  sourceId: Parameters<InitImportersModule["ensureTafsirSourceImported"]>[1],
) {
  const { ensureTafsirSourceImported: run } = await loadImporters();
  return run(db, sourceId);
}

async function isPopulated(db: DatabaseExecutor): Promise<boolean> {
  try {
    const result = await db.getFirstAsync<{ count: number }>("SELECT COUNT(*) as count FROM surahs");
    return (result?.count ?? 0) >= 114;
  } catch {
    return false;
  }
}

// Written only after a full first-launch import. Content tables alone cannot tell a finished import
// from one that Android killed halfway, because surahs are imported first.
const CONTENT_IMPORT_MARKER = "content_import_complete_v1";

// Tables filled by the first-launch import with plain INSERTs or partial rows. A resumed import
// clears them first so it cannot duplicate rows. User-owned tables are never listed here.
const FIRST_LAUNCH_CONTENT_TABLES = [
  "quran_text",
  "juz_map",
  "hizb_map",
  "word_roots",
  "translations",
  "page_map",
  "word_translations",
  "word_irab",
  "tajweed_rules",
  "page_lines",
] as const;

export type ContentImportState = "fresh" | "resume" | "complete";

async function countRows(db: DatabaseExecutor, sql: string): Promise<number> {
  try {
    const row = await db.getFirstAsync<{ count: number }>(sql);
    return row?.count ?? 0;
  } catch {
    return 0;
  }
}

/**
 * Decides whether the bundled Quran content must be imported. Installs from before the marker
 * existed count as complete when their core tables are full; anything else with surahs present
 * was interrupted and resumes.
 */
export async function resolveContentImportState(db: DatabaseExecutor): Promise<ContentImportState> {
  if (!(await isPopulated(db))) return "fresh";
  if ((await readSetting(db, CONTENT_IMPORT_MARKER).catch(() => null)) === "1") return "complete";

  const coreChecks = [
    ["SELECT COUNT(*) as count FROM quran_text", 6236],
    ["SELECT COUNT(*) as count FROM translations", 6236],
    ["SELECT COUNT(*) as count FROM tafseer WHERE source = 'muyassar'", 6236],
    ["SELECT COUNT(*) as count FROM juz_map", 1],
    ["SELECT COUNT(*) as count FROM hizb_map", 1],
    ["SELECT COUNT(*) as count FROM page_map", 604],
    ["SELECT COUNT(*) as count FROM word_roots", 1],
    ["SELECT COUNT(*) as count FROM word_translations", 1],
    ["SELECT COUNT(*) as count FROM word_irab", 1],
    ["SELECT COUNT(*) as count FROM tajweed_rules", 1],
  ] as const;
  for (const [sql, minimum] of coreChecks) {
    if ((await countRows(db, sql)) < minimum) return "resume";
  }
  await writeSetting(db, CONTENT_IMPORT_MARKER, "1");
  return "complete";
}

async function clearPartialContentImport(db: AppDatabase): Promise<void> {
  for (const table of FIRST_LAUNCH_CONTENT_TABLES) {
    await db.execAsync(`DELETE FROM ${table}`);
  }
  await db.execAsync("DELETE FROM tafseer WHERE source IN ('muyassar', 'zilal')");
}

const BASMALA_SEARCH_PREFIX = "بسم الله الرحمن الرحيم ";

function dropFirstWords(text: string, count: number): string {
  return text.split(" ").slice(count).join(" ");
}

/**
 * The bundled plain text once prefixed ayah 1 of every surah except Al-Fatiha and At-Tawba with the
 * Basmala, so copying, searching or reviewing 2:1 gave "بسم الله الرحمن الرحيم الم". The Basmala
 * opens the surah but is not part of that ayah (Al-Fatiha 1:1 is the exception). The bundled data is
 * corrected; this removes the prefix from databases imported before the correction.
 */
export async function removeBasmalaPrefixFromFirstAyahs(db: AppDatabase): Promise<number> {
  const probe = await db.getFirstAsync<{ text_search: string }>(
    "SELECT text_search FROM quran_text WHERE surah = 2 AND ayah = 1",
  );
  if (!probe?.text_search?.startsWith(BASMALA_SEARCH_PREFIX)) return 0;
  const rows = await db.getAllAsync<{ surah: number; text_uthmani: string; text_clean: string; text_search: string }>(
    "SELECT surah, text_uthmani, text_clean, text_search FROM quran_text WHERE ayah = 1 AND surah NOT IN (1, 9)",
  );
  const updates = rows
    .filter((row) => row.text_search.startsWith(BASMALA_SEARCH_PREFIX))
    .map((row) => [
      dropFirstWords(row.text_uthmani, 4),
      dropFirstWords(row.text_clean, 4),
      dropFirstWords(row.text_search, 4),
      row.surah,
    ]);
  const { batchInsert } = await loadImporters();
  await batchInsert(
    db,
    "UPDATE quran_text SET text_uthmani = ?, text_clean = ?, text_search = ? WHERE surah = ? AND ayah = 1",
    updates,
  );
  return updates.length;
}

async function runNewTabImports(db: AppDatabase, onProgress: ProgressCallback): Promise<boolean> {
  let allSucceeded = true;
  // Idempotent: only import tables that are empty. Safe to call on fresh
  // installs and existing installs alike. Wrap each in try/catch so a
  // single bad dataset doesn't block the rest.
  const tableExists = async (table: string): Promise<boolean> => {
    try {
      await db.getFirstAsync(`SELECT 1 FROM ${table} LIMIT 1`);
      return true;
    } catch {
      return false;
    }
  };

  const safeHasRows = async (table: string): Promise<boolean> => {
    try {
      const r = await db.getFirstAsync<{ found: number }>(`SELECT EXISTS(SELECT 1 FROM ${table}) AS found`);
      return Boolean(r?.found);
    } catch {
      return false;
    }
  };

  const safeHasAtLeast = async (table: string, minRows: number): Promise<boolean> => {
    try {
      const r = await db.getFirstAsync<{ c: number }>(`SELECT COUNT(*) AS c FROM (SELECT 1 FROM ${table} LIMIT ?)`, [
        minRows,
      ]);
      return (r?.c ?? 0) >= minRows;
    } catch {
      return false;
    }
  };

  const safeImport = async (label: string, fn: () => Promise<void>): Promise<void> => {
    try {
      await fn();
    } catch (e) {
      allSucceeded = false;
      console.error(`[Import] ${label} failed:`, e);
    }
  };

  if (await tableExists("word_meanings_ar")) {
    const check = await db.getFirstAsync<{
      stale_word: string | null;
      has_canonical: number;
      has_any: number;
    }>(
      `SELECT
         (SELECT word FROM word_meanings_ar WHERE surah = 2 AND ayah = 255 AND word_pos = 1) AS stale_word,
         EXISTS(SELECT 1 FROM word_meanings_ar WHERE surah = 2 AND ayah = 255 AND word_pos = 6) AS has_canonical,
         EXISTS(SELECT 1 FROM word_meanings_ar) AS has_any`,
    );
    const stale = !!check?.stale_word || (Boolean(check?.has_any) && !check?.has_canonical);
    if (stale) {
      console.log("[Import] word_meanings_ar: stale source-position data detected — re-importing");
      await db.execAsync("DELETE FROM word_meanings_ar");
    }
  }
  const importIfEmpty = async (table: string, fn: () => Promise<void>) => {
    if (!(await safeHasRows(table))) await safeImport(table, fn);
  };
  const imp = await loadImporters();
  let sharedCanonicalByAyah: Map<string, CanonicalWord[]> | undefined;
  const getCanonicalByAyah = async () => {
    sharedCanonicalByAyah ??= await imp.loadCanonicalWordsByAyah(db);
    return sharedCanonicalByAyah;
  };
  await importIfEmpty("word_meanings_ar", async () => imp.importWordMeaningsAr(db, onProgress, await getCanonicalByAyah()));

  // Detect old Da'as data. Earlier imports copied source positions directly,
  // so grouped Fatiha rows made 1:2 word 1 point at "اسْمَ" instead of
  // "الْحَمْدُ". Rebuild with canonical MASAQ word positions.
  if (await tableExists("word_irab_daas")) {
    const check = await db.getFirstAsync<{ fatiha_word: string | null; has_1_1: number }>(
      `SELECT
         (SELECT word FROM word_irab_daas WHERE surah = 1 AND ayah = 2 AND word_pos = 1) AS fatiha_word,
         EXISTS(SELECT 1 FROM word_irab_daas WHERE surah = 1 AND ayah = 1) AS has_1_1`,
    );
    const has11 = Boolean(check?.has_1_1);
    const stale =
      (has11 && check?.fatiha_word == null) ||
      (check?.fatiha_word != null && normalizeArabicWord(check.fatiha_word) !== normalizeArabicWord("الْحَمْدُ")) ||
      (has11 && !(await safeHasAtLeast("word_irab_daas", 1000)));
    if (stale) {
      console.log("[Import] word_irab_daas: stale source-position data detected — re-importing");
      await db.execAsync("DELETE FROM word_irab_daas");
    }
  }
  await importIfEmpty("word_irab_daas", async () => imp.importWordIrabDaas(db, onProgress, await getCanonicalByAyah()));
  // Release the 77k-word lookup map as soon as both canonical-word importers finish.
  sharedCanonicalByAyah = undefined;
  await importIfEmpty("tajweed_rules_ar", () => imp.importTajweedRulesAr(db, onProgress));
  await importIfEmpty("tajweed_rules_en", () => imp.importTajweedRulesEn(db, onProgress));
  await importIfEmpty("qiraat_encyclopedia", () => imp.importQiraatEncyclopedia(db, onProgress));
  await importIfEmpty("asbab_al_nuzul", () => imp.importAsbabAlNuzul(db, onProgress));
  // The similar-verse rows come only from the generated rows file, never the raw NourQuran JSON,
  // whose passages are not aligned with the Quran text (lib/database/mutashabihat-rows.ts).
  await safeImport("mutashabihat", async () => {
    const refresh = await refreshMutashabihatRows(db, async () => {
      const rows = await imp.loadData(MUTASHABIHAT_ROWS_FILE);
      imp.releaseData(MUTASHABIHAT_ROWS_FILE);
      return rows;
    });
    if (refresh.replaced || refresh.retiredCards.length > 0) {
      console.log(
        `[Import] similar-verse rows ${refresh.replaced ? "refreshed" : "current"}; ${refresh.retiredCards.length} cards of retired slots deleted`,
      );
    }
  });
  if (Platform.OS !== "web") {
    await safeImport("reflection_journey_levels", () => imp.importReflectionJourneyLevels(db, onProgress));
  }
  return allSucceeded;
}

async function ensureQfUserSyncSchema(db: DatabaseExecutor, columns: TableColumns): Promise<void> {
  const added: [table: string, column: string, definition: string][] = [
    ["bookmarks", "updated_at", "updated_at TEXT"],
    ["bookmarks", "deleted_at", "deleted_at TEXT"],
    ["bookmarks", "qf_bookmark_id", "qf_bookmark_id TEXT"],
    ["bookmarks", "qf_synced_at", "qf_synced_at TEXT"],
    ["bookmarks", "qf_sync_error", "qf_sync_error TEXT"],
    ["bookmarks", "qf_is_in_default_collection", "qf_is_in_default_collection INTEGER NOT NULL DEFAULT 0"],
    ["bookmarks", "qf_collections_count", "qf_collections_count INTEGER NOT NULL DEFAULT 0"],
    ["study_cards", "updated_at", "updated_at TEXT"],
    ["study_cards", "suspended_at", "suspended_at TEXT"],
    ["study_cards", "buried_until", "buried_until TEXT"],
    ["study_cards", "marked_at", "marked_at TEXT"],
    ["study_cards", "deleted_at", "deleted_at TEXT"],
    ["private_notes", "updated_at", "updated_at TEXT"],
    ["private_notes", "qf_note_id", "qf_note_id TEXT"],
    ["private_notes", "qf_synced_at", "qf_synced_at TEXT"],
    ["private_notes", "qf_sync_error", "qf_sync_error TEXT"],
    ["private_notes", "qf_ranges_json", "qf_ranges_json TEXT"],
    ["reflection_journey_entries", "updated_at", "updated_at TEXT"],
  ];
  for (const [table, column, definition] of added) {
    await addColumnIfMissing(db, columns, table, column, definition);
  }

  await db.execAsync(`
    UPDATE bookmarks SET updated_at = created_at WHERE updated_at IS NULL;
    UPDATE study_cards SET updated_at = created_at WHERE updated_at IS NULL;
    UPDATE private_notes SET updated_at = created_at WHERE updated_at IS NULL;
    UPDATE reflection_journey_entries SET updated_at = created_at WHERE updated_at IS NULL;
    ${QF_SYNC_QUEUE_DDL};
    CREATE INDEX IF NOT EXISTS idx_qf_sync_queue_status ON qf_sync_queue(status, id);
    CREATE INDEX IF NOT EXISTS idx_qf_sync_queue_local ON qf_sync_queue(entity_type, local_id);
    CREATE INDEX IF NOT EXISTS idx_bookmarks_updated ON bookmarks(updated_at);
    CREATE INDEX IF NOT EXISTS idx_bookmarks_qf_id ON bookmarks(qf_bookmark_id);
    CREATE INDEX IF NOT EXISTS idx_private_notes_qf_id ON private_notes(qf_note_id);
  `);
}

// ─── Warm-launch fast path ───────────────────────────────────
// Bump BOOT_SCHEMA_VERSION whenever schema.ts or init.ts adds a table, column, index, or
// content/data migration so existing installs re-run the full initialization once and re-stamp.
const BOOT_SCHEMA_VERSION = 1;
const BOOT_STAMP_SETTING = "device_boot_stamp_v1";

function expectedBootStamp(): string {
  return `v${BOOT_SCHEMA_VERSION}|${Platform.OS}|${MUTASHABIHAT_DATA_VERSION}|${installedAppVersion() ?? ""}`;
}

const RETIRED_IDS_PLACEHOLDERS = RETIRED_SIMILAR_CARD_IDS.map(() => "?").join(", ");

const WARM_BOOT_PROBE_SQL = `
  SELECT
    (SELECT user_version FROM pragma_user_version) AS user_version,
    (SELECT value FROM user_settings WHERE key = ?) AS boot_stamp,
    (SELECT value FROM user_settings WHERE key = ? AND deleted_at IS NULL) AS client_min,
    EXISTS(SELECT 1 FROM habit_days WHERE reason IS NOT NULL AND reason <> 'other') AS has_unprotected_excuse,
    EXISTS(
      SELECT 1 FROM sync_queue
      WHERE table_name = 'habit_days'
        AND data NOT LIKE '%"reason":null%'
        AND data NOT LIKE '%"reason":"other"%'
    ) AS has_unprotected_queue,
    EXISTS(SELECT 1 FROM engagement_log WHERE local_date < ?) AS has_stale_engagement${
      RETIRED_SIMILAR_CARD_IDS.length > 0
        ? `,\n    EXISTS(SELECT 1 FROM study_cards WHERE deleted_at IS NULL AND id IN (${RETIRED_IDS_PLACEHOLDERS})) AS has_retired_cards`
        : ""
    }
`;

type WarmBootProbe = {
  user_version: number;
  boot_stamp: string | null;
  client_min: string | null;
  has_unprotected_excuse: number;
  has_unprotected_queue: number;
  has_stale_engagement: number;
  has_retired_cards?: number;
};

async function writeBootStamp(db: AppDatabase): Promise<void> {
  await writeSetting(db, BOOT_STAMP_SETTING, expectedBootStamp());
  await db.execAsync(`PRAGMA user_version = ${BOOT_SCHEMA_VERSION}`);
}

/**
 * On an already-initialized database matching this build's schema, content, and version stamp,
 * applies per-connection PRAGMAs and verifies every launch-time invariant in a single read-only
 * query. Any pending cleanup (excuse privacy, 180-day log retention, retired similar cards,
 * Android client version) runs only when detected, avoiding 170+ redundant DDL/scan statements
 * and unnecessary write transactions on every warm start.
 */
async function tryWarmBootFastPath(db: AppDatabase, onProgress: ProgressCallback): Promise<boolean> {
  await db.execAsync(WARM_CONNECTION_PRAGMAS_SQL);
  const stamp = expectedBootStamp();
  const now = new Date();
  const pruneCutoff = addDays(localDateOf(now), -ENGAGEMENT_LOG_RETENTION_DAYS);
  const params: string[] = [BOOT_STAMP_SETTING, HABIT_SETTING_KEYS.clientMin, pruneCutoff];
  if (RETIRED_SIMILAR_CARD_IDS.length > 0) {
    params.push(...RETIRED_SIMILAR_CARD_IDS);
  }
  let probe: WarmBootProbe | null = null;
  try {
    probe = await db.getFirstAsync<WarmBootProbe>(WARM_BOOT_PROBE_SQL, params);
  } catch {
    return false;
  }
  if (!probe || probe.user_version !== BOOT_SCHEMA_VERSION || probe.boot_stamp !== stamp) {
    return false;
  }

  const androidVersion = Platform.OS === "android" ? installedAppVersion() : null;
  const needsClientVersion =
    androidVersion !== null &&
    compareAppVersions(androidVersion, androidVersion) === 0 &&
    (probe.client_min === null || (compareAppVersions(probe.client_min, androidVersion) ?? -1) < 0);
  const needsExcuseProtection = Boolean(probe.has_unprotected_excuse || probe.has_unprotected_queue);
  const needsPrune = Boolean(probe.has_stale_engagement);
  const needsRetire = Boolean(probe.has_retired_cards);

  if (needsClientVersion || needsExcuseProtection || needsPrune || needsRetire) {
    await db.withTransactionAsync(async (tx) => {
      if (needsClientVersion) await noteAndroidClientVersion(tx, androidVersion);
      if (needsExcuseProtection) await protectExcuseReasons(tx);
      if (needsPrune) await pruneEngagementLog(tx, now);
      if (needsRetire) await retireSimilarCards(tx);
    });
  }

  onProgress({ step: "Complete", current: TOTAL_STEPS, total: TOTAL_STEPS, detail: "Already imported" });
  return true;
}

// ─── Main initialization ─────────────────────────────────────

export async function initializeDatabase(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  try {
    await runInitializeDatabase(db, onProgress);
  } finally {
    // Always free import caches even if an import step throws partway through.
    loadedImporters?.clearImportCaches();
  }
}

async function runInitializeDatabase(db: AppDatabase, onProgress: ProgressCallback): Promise<void> {
  if (await tryWarmBootFastPath(db, onProgress)) {
    return;
  }

  console.log("[Import] Creating schema...");
  await createSchema(db);
  // One read of every table's columns replaces a probe query per column on each start.
  const columns = await readTableColumns(db);
  await migrateUserSchema(db, columns);
  await ensureQfUserSyncSchema(db, columns);
  await db.withTransactionAsync(async (tx) => {
    // Before reconcile writes days from logs, so a fresh install is not taken for an upgrade.
    await noteHabitRulesClientOnce(tx);
    await reconcileLegacyHabitDaysOnce(tx);
    // Before any reader or sync, so no streak is counted by the new rule on an upgraded device.
    await markOldRulesRunsOnce(tx);
    // P-13: web shows the settings older APKs ignore once this Android version has run on the account.
    if (Platform.OS === "android") await noteAndroidClientVersion(tx, installedAppVersion());
    // D-29: before any pull, true excuse reasons move to the device-only excuse_detail table.
    await protectExcuseReasons(tx);
    // D-27: before any pull or reader, the child choice moves off the synced settings.
    await keepProfileOnDevice(tx);
    await pruneEngagementLog(tx);
  });

  const importState = await resolveContentImportState(db);
  if (importState === "resume") {
    console.warn("[Import] Previous first-launch import was interrupted; importing again.");
    await clearPartialContentImport(db);
  }
  const imp = await loadImporters();
  if (importState === "complete") {
    await imp.ensureDefaultSurahEnglishNames(db);

    // Check if page_lines needs migration (added after initial import)
    const hasPageLines = await db.getFirstAsync<{ found: number }>("SELECT EXISTS(SELECT 1 FROM page_lines) AS found");
    if (!hasPageLines?.found) {
      console.log("[Import] Migrating: importing page_lines...");
      await imp.importPageLines(db, onProgress);
    }

    // Ensure QCF2 columns exist (added after initial import)
    await addColumnIfMissing(db, columns, "quran_text", "text_qcf2", "text_qcf2 TEXT NOT NULL DEFAULT ''");
    await addColumnIfMissing(db, columns, "quran_text", "v2_page", "v2_page INTEGER NOT NULL DEFAULT 0");

    // Check if QCF2 data needs populating or updating (word grouping fix). Only "none" matters, so
    // this stops at the first populated row instead of counting all 6,236.
    const qcf2Check = await db.getFirstAsync<{ cnt: number }>(
      "SELECT EXISTS (SELECT 1 FROM quran_text WHERE text_qcf2 != '') as cnt",
    );
    // Detect old char-level splitting: verse 66:1 has 17 individual PUA chars
    // but should have 15 word groups (2 words use 2 PUA chars each).
    const needsQcf2Rewrite =
      (qcf2Check?.cnt ?? 0) > 0
        ? await db
            .getFirstAsync<{ text_qcf2: string }>("SELECT text_qcf2 FROM quran_text WHERE surah = 66 AND ayah = 1")
            .then((row) => {
              const tokens = (row?.text_qcf2 ?? "").split(/\s+/).filter(Boolean).length;
              return tokens === 17; // old data has 17 individual chars; correct data has 15 word groups
            })
        : false;

    if ((qcf2Check?.cnt ?? 0) === 0 || needsQcf2Rewrite) {
      console.log("[Import] Migrating: populating QCF2 text data...");
      const qcf2Data =
        await imp.loadData<Array<{ verse_key: string; code_v2: string; v2_page: number }>>("quran-qcf2.json");
      const qcf2Map = new Map<string, { code_v2: string; v2_page: number }>();
      for (const v of qcf2Data) {
        qcf2Map.set(v.verse_key, { code_v2: v.code_v2, v2_page: v.v2_page });
      }
      const updateRows: SQLiteBindValue[][] = [];
      for (const [key, val] of qcf2Map) {
        const [s, a] = key.split(":");
        updateRows.push([val.code_v2, val.v2_page, parseInt(s), parseInt(a)]);
      }
      await imp.batchInsert(
        db,
        "UPDATE quran_text SET text_qcf2 = ?, v2_page = ? WHERE surah = ? AND ayah = ?",
        updateRows,
      );
      console.log(`[Import] QCF2 migration done: ${updateRows.length} rows updated`);
    }

    // Migrate tafseer table to multi-source schema if needed
    try {
      if (!hasColumn(columns, "tafseer", "source")) {
        console.log("[Import] Migrating tafseer table to multi-source schema...");
        await db.execAsync(`
          CREATE TABLE tafseer_new (
            surah INTEGER NOT NULL,
            ayah INTEGER NOT NULL,
            source TEXT NOT NULL DEFAULT 'muyassar',
            text TEXT NOT NULL,
            PRIMARY KEY (surah, ayah, source)
          );
          INSERT INTO tafseer_new (surah, ayah, source, text)
            SELECT surah, ayah, 'muyassar', text FROM tafseer;
          DROP TABLE tafseer;
          ALTER TABLE tafseer_new RENAME TO tafseer;
          CREATE INDEX IF NOT EXISTS idx_tafseer_source ON tafseer(source);
        `);
        console.log("[Import] Tafsir migration done.");
      }
    } catch (e) {
      console.warn("[Import] Tafsir migration check:", e);
    }

    // Import zilal if not yet imported
    const hasZilal = await db.getFirstAsync<{ found: number }>(
      "SELECT EXISTS(SELECT 1 FROM tafseer WHERE source = 'zilal') AS found",
    );
    if (!hasZilal?.found) {
      console.log("[Import] Importing zilal tafseer...");
      await imp.importZilal(db, onProgress);
    }

    // Add text_search column for diacritics-stripped search (Phase 4 migration)
    await addColumnIfMissing(db, columns, "quran_text", "text_search", "text_search TEXT NOT NULL DEFAULT ''");
    const searchCheck = await db.getFirstAsync<{ text_search: string }>(
      "SELECT text_search FROM quran_text WHERE surah = 1 AND ayah = 1",
    );
    if (!searchCheck?.text_search) {
      console.log("[Import] Migrating: populating text_search column...");
      const allTexts = await db.getAllAsync<{ surah: number; ayah: number; text_clean: string }>(
        "SELECT surah, ayah, text_clean FROM quran_text",
      );
      const updateRows = allTexts.map((t) => [imp.stripDiacritics(t.text_clean), t.surah, t.ayah]);
      await imp.batchInsert(db, "UPDATE quran_text SET text_search = ? WHERE surah = ? AND ayah = ?", updateRows);
      console.log(`[Import] text_search migration done: ${updateRows.length} rows`);
    }

    await createQuranTextIndexes(db);

    const basmalaFixed = await removeBasmalaPrefixFromFirstAyahs(db);
    if (basmalaFixed > 0) console.log(`[Import] Removed the Basmala prefix from ${basmalaFixed} first ayahs`);

    // Migrate sync_queue table to add row_id, status, synced_at columns (Phase 6)
    if (!hasColumn(columns, "sync_queue", "row_id")) {
      console.log("[Import] Migrating sync_queue table...");
      try {
        await db.execAsync(`
          DROP TABLE IF EXISTS sync_queue;
          ${SYNC_QUEUE_DDL};
          CREATE INDEX IF NOT EXISTS idx_sync_queue_status ON sync_queue(table_name);
          CREATE INDEX IF NOT EXISTS idx_sync_queue_status_id ON sync_queue(status, id);
          CREATE INDEX IF NOT EXISTS idx_sync_queue_status_synced ON sync_queue(status, synced_at);
          CREATE INDEX IF NOT EXISTS idx_sync_queue_table_row ON sync_queue(table_name, row_id);
        `);
        console.log("[Import] sync_queue migration done.");
      } catch (e) {
        console.warn("[Import] sync_queue migration error:", e);
      }
    }

    // Import new tab datasets if their tables are empty (migration for existing installs).
    const newTabsCurrent = await runNewTabImports(db, onProgress);
    const surahInfoCount = await db.getFirstAsync<{ count: number }>("SELECT COUNT(*) as count FROM surah_info");
    if ((surahInfoCount?.count ?? 0) < 228) {
      await imp.importSurahInfo(db, onProgress);
    }

    if (newTabsCurrent) {
      await writeBootStamp(db);
    }
    imp.clearImportCaches();
    console.log("[Import] Database already populated, skipping import.");
    onProgress({ step: "Complete", current: TOTAL_STEPS, total: TOTAL_STEPS, detail: "Already imported" });
    return;
  }

  console.log("[Import] Starting first-launch data import...");
  const startTime = Date.now();

  // Pre-warm: kick off every network fetch in parallel (web only — native
  // uses require() which is synchronous). Each call primes loadCache so
  // importers await already-in-flight promises instead of triggering fresh
  // sequential downloads.
  if (Platform.OS === "web") {
    const prewarmFiles = [
      "quran-data.json",
      "quran-qcf2.json",
      "surah-info.json",
      "reflection-journey.json",
      "zilal.json",
      "translation-sahih.json",
      "page-map.json",
      "wbw/wbw.json",
      "masaq/masaq-aggregated.json",
      "tajweed.json",
      "layout/page-lines.json",
      "wbw-arabic-meanings.json",
      "irab-per-word.json",
      "tajweed-rules-ar.json",
      "tajweed-rules-en.json",
      "al-qira-at-al-mawsoo-ah-al-qur-aniyyah.json",
      "asbab-al-nuzul.json",
      MUTASHABIHAT_ROWS_FILE,
    ];
    for (const file of prewarmFiles) void imp.loadData(file);
    for (let i = 1; i <= 114; i++) void imp.loadTafseerFile(i);
  }

  await imp.importSurahs(db, onProgress);
  await imp.importQuranText(db, onProgress);
  await imp.importJuzAndHizb(db, onProgress);
  await imp.importWordRoots(db, onProgress);
  await imp.importTafseer(db, onProgress);
  await imp.importZilal(db, onProgress);
  await imp.importTranslations(db, onProgress);
  await imp.importPageMap(db, onProgress);
  await imp.importWordTranslations(db, onProgress);
  await imp.importWordIrab(db, onProgress);
  await imp.importTajweed(db, onProgress);
  await imp.importPageLines(db, onProgress);
  const newTabsCurrent = await runNewTabImports(db, onProgress);
  await imp.importSurahInfo(db, onProgress);

  // Create tafseer source index (not in schema.ts to avoid error on old tables without source column)
  await db.execAsync("CREATE INDEX IF NOT EXISTS idx_tafseer_source ON tafseer(source)");

  await createQuranTextIndexes(db);

  // Free the fetch cache — the parsed JSON (~50MB) has been inserted into
  // SQLite and is no longer needed in memory.
  imp.clearImportCaches();
  await writeSetting(db, CONTENT_IMPORT_MARKER, "1");
  if (newTabsCurrent) {
    await writeBootStamp(db);
  }

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log(`[Import] All imports complete in ${elapsed}s`);
  onProgress({ step: "Complete", current: TOTAL_STEPS, total: TOTAL_STEPS, detail: `Done in ${elapsed}s` });
}
