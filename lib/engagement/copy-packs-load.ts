/**
 * Engagement spec v4, D-38: copy packs on the device. The manifest is fetched at most once a week,
 * opportunistically, while the "New Zayt lines" switch, Show Zayt and "Zayt talks" are on. Packs
 * that pass the checks in copy-packs.ts are cached in `device_engagement_copy_packs` exactly as
 * downloaded, with the manifest version, and are checked again each time this process loads them.
 * Nothing about the user is sent: the requests are plain GETs of static files.
 *
 * The cache never syncs. "Clear my engagement data" removes it with the other device_engagement_
 * records, and the next check downloads the packs again. Turning the switch off removes it at once.
 */
import { Platform } from "react-native";
import { z } from "zod";
import type { DatabaseExecutor } from "@/lib/database/types";
import { parseSettingJson, readUserSetting } from "@/lib/database/setting-reads";
import { putUserSetting, removeUserSetting } from "@/lib/database/user-settings";
import { copyPackVersion, setCopyPackLines, type CopyPackLine } from "@/lib/engagement/copy-pack-registry";
import type { CachedCopyPack } from "@/lib/engagement/copy-packs";
import { loadCopyPacksModule } from "@/lib/engagement/copy-packs-loader";
import { logEngagement } from "@/lib/engagement/log";
import { COPY_PACKS_KEY, HABIT_SETTING_KEYS, ZAYT_TALKS_KEY } from "@/lib/habit/settings";

const COPY_PACK_CHECK_DAYS = 7;
const COPY_PACK_RETRY_HOURS = 24;
const COPY_PACK_MANIFEST_PATH = "/data/copy-packs/manifest.json";
const COPY_PACK_DIRECTORY = "/data/copy-packs/";
const COPY_PACKS_MAX = 24;

export const COPY_PACKS_CACHE_KEY = "device_engagement_copy_packs";
/** Native clients fetch from the site; the web app fetches from its own origin. */
const SITE_ORIGIN = "https://hafizquran.app";
const FETCH_TIMEOUT_MS = 15_000;
/** A manifest or pack larger than this is not one. */
const TEXT_LIMIT = 300_000;
const HOUR_MS = 3_600_000;

const cacheSchema = z.object({
  checkedAt: z.string().nullable(),
  attemptedAt: z.string().nullable(),
  manifestVersion: z.number().int().nullable(),
  packs: z
    .array(z.object({ id: z.string().max(40), sha256: z.string().regex(/^[0-9a-f]{64}$/), text: z.string().max(TEXT_LIMIT) }))
    .max(COPY_PACKS_MAX),
});
type CopyPackCache = z.infer<typeof cacheSchema>;

const EMPTY_CACHE: CopyPackCache = { checkedAt: null, attemptedAt: null, manifestVersion: null, packs: [] };

function copyPackOrigin(): string {
  return Platform.OS === "web" ? "" : SITE_ORIGIN;
}

/** Whether packs may be used and fetched: the switch, Show Zayt and "Zayt talks" are all on. */
async function copyPacksEnabled(db: DatabaseExecutor): Promise<boolean> {
  const rows = await db.getAllAsync<{ key: string; value: string }>(
    "SELECT key, value FROM user_settings WHERE key IN (?, ?, ?) AND deleted_at IS NULL",
    [COPY_PACKS_KEY, HABIT_SETTING_KEYS.hideZayt, ZAYT_TALKS_KEY],
  );
  const values = new Map(rows.map((row) => [row.key, row.value]));
  return (
    values.get(COPY_PACKS_KEY) !== "false" &&
    values.get(HABIT_SETTING_KEYS.hideZayt) !== "true" &&
    values.get(ZAYT_TALKS_KEY) !== "false"
  );
}

async function readCache(db: DatabaseExecutor): Promise<{ raw: string | null; cache: CopyPackCache }> {
  const raw = await readUserSetting(db, COPY_PACKS_CACHE_KEY);
  return { raw, cache: parseSettingJson(raw, cacheSchema) ?? EMPTY_CACHE };
}

/**
 * The cache text this process last activated and the pool version that produced, so a load with
 * nothing new skips the checks.
 */
let activeRaw: string | null | undefined;
let activeVersion = -1;
/** Bumped when the switch goes off, so a check already under way does not write the packs back. */
let generation = 0;
let inFlight: Promise<CopyPackRefresh> | null = null;

/**
 * Makes the cached packs this process's pool, or empties it while packs are off. Cheap when the
 * cache has not changed since the last call. Never throws: on a failed read the pool is left as is.
 */
export async function loadCopyPacks(db: DatabaseExecutor): Promise<void> {
  try {
    if (!(await copyPacksEnabled(db))) {
      if (activeRaw !== null || activeVersion !== copyPackVersion()) setCopyPackLines([]);
      activeRaw = null;
      activeVersion = copyPackVersion();
      return;
    }
    const { raw, cache } = await readCache(db);
    if (raw === activeRaw && activeVersion === copyPackVersion()) return;
    if (cache.packs.length === 0) {
      setCopyPackLines([]);
    } else {
      const { activateCopyPacks } = await loadCopyPacksModule();
      activateCopyPacks(cache.packs);
    }
    activeRaw = raw;
    activeVersion = copyPackVersion();
  } catch (error) {
    console.warn("[Engagement] Could not load copy packs:", error);
  }
}

/** Turning the switch off: the downloaded lines leave the pool and the device at once. */
export async function clearCopyPacks(db: DatabaseExecutor): Promise<void> {
  generation += 1;
  setCopyPackLines([]);
  activeRaw = null;
  activeVersion = copyPackVersion();
  await removeUserSetting(db, COPY_PACKS_CACHE_KEY);
}

async function defaultFetchText(url: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal: controller.signal, cache: "no-cache" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const contentLength = Number(response.headers?.get?.("content-length"));
    if (Number.isFinite(contentLength) && contentLength > TEXT_LIMIT * 4) {
      throw new Error("Copy pack payload exceeds maximum size");
    }
    const text = await response.text();
    if (text.length > TEXT_LIMIT) {
      throw new Error("Copy pack payload exceeds maximum size");
    }
    return text;
  } finally {
    clearTimeout(timer);
  }
}

export type CopyPackRefresh = "off" | "fresh" | "waiting" | "failed" | "updated";

/**
 * Checks the manifest when the last check is a week old (D-38), downloads new or changed packs,
 * keeps the ones that pass, logs what was dropped (P-16) and loads the result. A failed check
 * changes nothing and waits a day. One check runs at a time in a process.
 */
export function refreshCopyPacks(
  db: DatabaseExecutor,
  options: Readonly<{ now?: Date; fetchText?: (url: string) => Promise<string>; origin?: string }> = {},
): Promise<CopyPackRefresh> {
  if (inFlight) return inFlight;
  inFlight = runRefresh(db, options).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function runRefresh(
  db: DatabaseExecutor,
  { now = new Date(), fetchText = defaultFetchText, origin = copyPackOrigin() }: Readonly<{
    now?: Date;
    fetchText?: (url: string) => Promise<string>;
    origin?: string;
  }>,
): Promise<CopyPackRefresh> {
  if (!(await copyPacksEnabled(db))) {
    await loadCopyPacks(db);
    return "off";
  }
  const started = generation;
  const { cache } = await readCache(db);
  const at = now.getTime();
  const checked = cache.checkedAt ? Date.parse(cache.checkedAt) : NaN;
  if (Number.isFinite(checked) && at - checked >= 0 && at - checked < COPY_PACK_CHECK_DAYS * 24 * HOUR_MS) {
    await loadCopyPacks(db);
    return "fresh";
  }
  const attempted = cache.attemptedAt ? Date.parse(cache.attemptedAt) : NaN;
  if (Number.isFinite(attempted) && at - attempted >= 0 && at - attempted < COPY_PACK_RETRY_HOURS * HOUR_MS) {
    await loadCopyPacks(db);
    return "waiting";
  }

  const write = async (next: CopyPackCache) => {
    // The switch went off while this check ran: leave the device without packs.
    if (generation !== started || !(await copyPacksEnabled(db))) return false;
    await putUserSetting(db, COPY_PACKS_CACHE_KEY, JSON.stringify(next));
    return true;
  };
  const fail = async () => {
    await write({ ...cache, attemptedAt: now.toISOString() });
    await loadCopyPacks(db);
    return "failed" as const;
  };

  let manifestText: string;
  try {
    manifestText = await fetchText(`${origin}${COPY_PACK_MANIFEST_PATH}`);
  } catch {
    return fail();
  }
  const { checkCopyPack, parseCopyPackManifest } = await loadCopyPacksModule();
  const manifest = manifestText.length <= TEXT_LIMIT ? parseCopyPackManifest(manifestText) : null;
  if (!manifest) return fail();

  // Fetch all uncached packs concurrently (bounded to 6) before checking in manifest order so
  // duplicate detection and drop logs remain deterministic.
  const cachedTextByKey = new Map(cache.packs.map((pack) => [`${pack.id}\0${pack.sha256}`, pack.text]));
  const fetchedTexts: (string | undefined)[] = manifest.packs.map((entry) =>
    cachedTextByKey.get(`${entry.id}\0${entry.sha256}`),
  );
  const missingIndices = manifest.packs
    .map((_, index) => index)
    .filter((index) => fetchedTexts[index] === undefined);

  if (missingIndices.length > 0) {
    let next = 0;
    let fetchFailed = false;
    const workerCount = Math.min(6, missingIndices.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (!fetchFailed) {
          const slot = next;
          if (slot >= missingIndices.length) return;
          next += 1;
          const index = missingIndices[slot]!;
          const entry = manifest.packs[index]!;
          try {
            fetchedTexts[index] = await fetchText(`${origin}${COPY_PACK_DIRECTORY}${entry.file}`);
          } catch {
            fetchFailed = true;
            return;
          }
        }
      }),
    );
    if (fetchFailed) return fail();
  }

  const packs: CachedCopyPack[] = [];
  const accepted: CopyPackLine[] = [];
  const drops: { pack: string; reason?: string; lines?: readonly unknown[] }[] = [];
  for (let index = 0; index < manifest.packs.length; index += 1) {
    const entry = manifest.packs[index]!;
    const text = fetchedTexts[index]!;
    if (text.length > TEXT_LIMIT) {
      drops.push({ pack: entry.id, reason: "size" });
      continue;
    }
    const check = checkCopyPack(text, entry, accepted);
    if (!check.ok) {
      drops.push({ pack: entry.id, reason: check.reason });
      continue;
    }
    if (check.dropped.length > 0) drops.push({ pack: entry.id, lines: check.dropped });
    accepted.push(...check.lines);
    packs.push({ id: entry.id, sha256: entry.sha256, text });
  }

  const saved = await write({
    checkedAt: now.toISOString(),
    attemptedAt: now.toISOString(),
    manifestVersion: manifest.version,
    packs,
  });
  if (!saved) return "off";
  for (const drop of drops) {
    await logEngagement(db, {
      kind: "copy_pack_drop",
      key: drop.pack,
      data: drop.reason ? { reason: drop.reason } : { lines: drop.lines },
      now,
    }).catch((error: unknown) => console.warn("[Engagement] Could not log a copy-pack drop:", error));
  }
  await loadCopyPacks(db);
  return "updated";
}
