/**
 * Engagement spec v4, D-38 and P-16: copy packs. Extra Zayt lines ship as JSON packs listed in a
 * manifest at hafizquran.app/data/copy-packs/manifest.json, so long-term users get fresh lines
 * without an app release. A pack is never required: with none, or offline, every surface uses the
 * bundled pool.
 *
 * This module is pure. It holds the manifest and pack schemas and the checks a downloaded pack must
 * pass before any line joins a pool:
 * - the pack's SHA-256 matches the manifest (transfer integrity, not quality);
 * - the zod schema, with a recorded review for each locale and a schema version this client knows;
 * - per line: a family that takes pack lines, predicates the surface evaluates, no variable the
 *   family's bundled lines do not use, no markup, links or religious text, the widget's 30
 *   characters at worst-case values, and every 8.0 rule of the copy lint (lib/engagement/copy-lint.ts),
 *   checked against the bundled bank and the packs before it, including the motif caps.
 * A line that fails, its own schema included, is dropped and reported; the rest of its pack still
 * counts. A pack that fails the hash or the pack schema (the envelope and review) is dropped whole. Network and storage live in copy-packs-load.ts.
 */
import { z } from "zod";
import { baseVariable, placeholdersOf } from "@/lib/engagement/copy";
import { atWorst, lintCopy, MOTIF_CAP, MOTIFS, type LintLine } from "@/lib/engagement/copy-lint";
import { COPY_META, type CopyMeta, type CopySurface } from "@/lib/engagement/copy-meta";
import { COPY_PACK_KEY_PREFIX, setCopyPackLines, type CopyPackLine } from "@/lib/engagement/copy-pack-registry";
import { sha256Hex } from "@/lib/sha256";
import { strings } from "@/lib/i18n/strings";

/** The pack format this client reads. A newer pack keeps a higher number and older clients skip it. */
export const COPY_PACK_SCHEMA = 1;
/** D-38: a pack is fetched at most once a week. */
export const COPY_PACK_CHECK_DAYS = 7;
/** After a failed manifest fetch, the next attempt waits this long. */
export const COPY_PACK_RETRY_HOURS = 24;
export const COPY_PACK_MANIFEST_PATH = "/data/copy-packs/manifest.json";
export const COPY_PACK_DIRECTORY = "/data/copy-packs/";
/** The widget's line limit at worst-case values (4.5, D-61), with no fit-or-fallback allowance. */
export const COPY_PACK_WIDGET_MAX = 30;
const TEXT_MAX = 200;
const LINES_MAX = 400;
/** The most packs a manifest may list. scripts/publish-copy-packs.mjs refuses more, so keep the two equal. */
export const COPY_PACKS_MAX = 24;

/**
 * The daily families that take pack lines (8.0: monthly packs add lines per daily family), by
 * surface. Each has a Zayt pool on its surface today. Stake families (grace stake, streak evening,
 * bedtime, make-up) take none: their lines carry loss wording, and new loss wording should come with
 * a release and its review, not a download.
 */
export const COPY_PACK_FAMILIES: Readonly<Partial<Record<CopySurface, readonly string[]>>> = {
  notification: ["wird", "gain"],
  home: ["open", "done"],
  session: ["done"],
  widget: ["calm", "steady", "done"],
};

/** The predicates each surface evaluates from a line's metadata alone, so a pack line may carry them. */
const SURFACE_PREDICATES: Readonly<Partial<Record<CopySurface, readonly string[]>>> = {
  // `ramadan` (GR1-06) keeps a seasonal pack's line to dates in Ramadan; the widget has no Hijri date.
  notification: ["am", "pm", "streak", "S", "prayer", "L3+", "cond", "ramadan"],
  home: ["am", "pm", "streak", "ramadan"],
  session: ["am", "pm", "streak", "ramadan"],
  widget: ["am"],
};

/** Variables that print the streak, which need the `streak` predicate (8.0 Show streak off). */
const STREAK_VARIABLES: ReadonlySet<string> = new Set([
  "days",
  "nextDays",
  "longestDays",
  "milestoneDays",
  "nextMilestoneDays",
]);

/**
 * Pack lines carry no religious text at all (D-38), a stricter rule than the bank's citation check,
 * which allows four deployed lines.
 */
const RELIGIOUS_PACK =
  /\bAllah\b|\bGod\b|\bProphet\b|\bhadith\b|\bdu'?a\b|\bdua\b|\bayahs?\b|\bverses?\b|\bamen\b|\bsunnah\b|الله|النبي|رسول|حديث|دعاء|آية|آيات|آمين|ﷺ|ﷻ|[﴾﴿]|رواه|صلى|تعالى|سبحان/i;
/** No markup, links or control characters: a pack is words and placeholders, never anything that runs. */
const UNSAFE_TEXT = /[<>`\\]|javascript:|https?:|www\.|\.(com|org|net|app)\b|[\u0000-\u001f\u007f‪-‮⁦-⁩]/i;
const PLACEHOLDER_NAME = /^[a-zA-Z]+(:acc|:gen)?$/;
const ARABIC_LETTER = /[؀-ۿ]/;

const id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
const localDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const review = z.object({ reviewedBy: z.string().trim().min(1).max(80), reviewedAt: localDate });

export const copyPackManifestSchema = z.object({
  version: z.number().int().min(0),
  packs: z
    .array(
      z.object({
        id,
        file: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}\.json$/),
        sha256: z.string().regex(/^[0-9a-f]{64}$/),
      }),
    )
    .max(COPY_PACKS_MAX),
});
export type CopyPackManifest = z.infer<typeof copyPackManifestSchema>;

const lineSchema = z.object({
  id,
  surface: z.enum(["notification", "home", "session", "widget"]),
  family: z.string().min(1).max(40),
  preds: z.array(z.string().max(20)).max(4).optional(),
  en: z.string().trim().min(1).max(TEXT_MAX),
  ar: z.string().trim().min(1).max(TEXT_MAX),
  arF: z.string().trim().min(1).max(TEXT_MAX).optional(),
});

/**
 * The pack envelope. Lines stay unknown here and are parsed one by one with `lineSchema`, so one
 * malformed line is dropped on its own (P-16) instead of failing the whole pack.
 */
export const copyPackSchema = z.object({
  schema: z.number().int(),
  id,
  title: z.string().max(80).optional(),
  review: z.object({ en: review, ar: review }),
  lines: z.array(z.unknown()).min(1).max(LINES_MAX),
});
export type CopyPack = z.infer<typeof copyPackSchema>;
export type CopyPackLineInput = z.infer<typeof lineSchema>;

/** A name for a line in drop reports: its id when it has a usable one, else its position. */
function lineLabel(raw: unknown, index: number): string {
  const lineId = typeof raw === "object" && raw !== null ? (raw as { id?: unknown }).id : undefined;
  return typeof lineId === "string" && lineId.length > 0 && lineId.length <= 40 ? lineId : `#${index + 1}`;
}

/** Why a line was dropped: lint rule names and the pack's own checks. */
export type CopyPackDrop = Readonly<{ line: string; rules: readonly string[] }>;

export type CopyPackCheck =
  | Readonly<{ ok: true; id: string; lines: readonly CopyPackLine[]; dropped: readonly CopyPackDrop[] }>
  | Readonly<{ ok: false; reason: "hash" | "json" | "schema" | "version" | "id" }>;

export function copyPackKey(packId: string, lineId: string): string {
  return `${COPY_PACK_KEY_PREFIX}${packId}.${lineId}`;
}

let bundled: readonly LintLine[] | null = null;

/** The bundled bank as lint lines, built once: what every pack line is checked against. */
export function bundledLintLines(): readonly LintLine[] {
  if (bundled) return bundled;
  const en = strings.en as Readonly<Record<string, string>>;
  const ar = strings.ar as Readonly<Record<string, string>>;
  bundled = Object.entries(COPY_META).flatMap(([key, meta]) => {
    if (en[key] === undefined || ar[key] === undefined) return [];
    const arF = ar[`${key}__f`];
    return [{ key, en: en[key], ar: ar[key], ...(arF !== undefined ? { arF } : {}), meta: meta as CopyMeta }];
  });
  return bundled;
}

const familyVariableCache = new Map<string, ReadonlySet<string>>();

/** The base variables a bundled family uses in either locale: the only ones its pack lines may use. */
function familyVariables(surface: CopySurface, family: string): ReadonlySet<string> {
  const cacheKey = `${surface}/${family}`;
  const known = familyVariableCache.get(cacheKey);
  if (known) return known;
  const names = new Set<string>();
  for (const line of bundledLintLines()) {
    if (line.meta.surface !== surface || line.meta.family !== family) continue;
    for (const text of [line.en, line.ar, line.arF ?? ""]) {
      for (const placeholder of placeholdersOf(text)) names.add(baseVariable(placeholder.raw));
    }
  }
  familyVariableCache.set(cacheKey, names);
  return names;
}

/** The pack's own checks for one line, before the copy lint. */
function lineProblems(line: CopyPackLineInput): string[] {
  const problems: string[] = [];
  const families = COPY_PACK_FAMILIES[line.surface] ?? [];
  if (!families.includes(line.family)) problems.push("family");
  const allowedPreds = SURFACE_PREDICATES[line.surface] ?? [];
  const preds = line.preds ?? [];
  if (preds.some((pred) => !allowedPreds.includes(pred)) || new Set(preds).size !== preds.length) problems.push("predicate");
  const texts: readonly (readonly [string, "en" | "ar"])[] = [
    [line.en, "en"],
    [line.ar, "ar"],
    ...(line.arF !== undefined ? [[line.arF, "ar"] as const] : []),
  ];
  const known = familyVariables(line.surface, line.family);
  for (const [text, locale] of texts) {
    if (RELIGIOUS_PACK.test(text)) problems.push("religious-text");
    if (UNSAFE_TEXT.test(text)) problems.push("unsafe-text");
    const placeholders = placeholdersOf(text);
    if (/[{}]/.test(text.replace(/\{\{[^{}]+\}\}/g, ""))) problems.push("placeholder");
    for (const placeholder of placeholders) {
      if (!PLACEHOLDER_NAME.test(placeholder.raw)) problems.push("placeholder");
      const base = baseVariable(placeholder.raw);
      if (!known.has(base)) problems.push("unknown-variable");
      if (STREAK_VARIABLES.has(base) && !preds.includes("streak")) problems.push("streak-predicate");
    }
    if (locale === "ar" && !ARABIC_LETTER.test(text)) problems.push("language");
    if (locale === "en" && ARABIC_LETTER.test(text)) problems.push("language");
    if (line.surface === "widget" && atWorst(text, locale).length > COPY_PACK_WIDGET_MAX) problems.push("widget-length");
  }
  return [...new Set(problems)];
}

function toPackLine(packId: string, line: CopyPackLineInput): CopyPackLine {
  const meta: CopyMeta = {
    surface: line.surface,
    family: line.family,
    voice: "zayt",
    ...(line.preds && line.preds.length > 0 ? { preds: line.preds } : {}),
    ...(line.arF !== undefined ? { feminine: true as const } : {}),
  };
  return {
    key: copyPackKey(packId, line.id),
    meta,
    en: line.en,
    ar: line.ar,
    ...(line.arF !== undefined ? { arF: line.arF } : {}),
  };
}

function motifsOf(line: Pick<LintLine, "en" | "ar" | "arF">): { en: string[]; ar: string[] } {
  return {
    en: MOTIFS.filter((motif) => motif.en.test(line.en)).map((motif) => motif.name),
    ar: MOTIFS.filter((motif) => motif.ar.test(line.ar) || (line.arF !== undefined && motif.ar.test(line.arF))).map(
      (motif) => motif.name,
    ),
  };
}

/** Parses JSON without throwing. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Parses a manifest, or null when it is not one. */
export function parseCopyPackManifest(text: string): CopyPackManifest | null {
  const parsed = copyPackManifestSchema.safeParse(parseJson(text));
  return parsed.success ? parsed.data : null;
}

/**
 * Checks one downloaded pack. `sha256` and `id` come from the manifest; `accepted` holds the lines
 * of the packs listed before this one, which count for repeats and motif caps.
 */
export function checkCopyPack(
  text: string,
  expected: Readonly<{ sha256: string; id: string }>,
  accepted: readonly CopyPackLine[] = [],
): CopyPackCheck {
  if (sha256Hex(text) !== expected.sha256) return { ok: false, reason: "hash" };
  const json = parseJson(text);
  if (json === undefined) return { ok: false, reason: "json" };
  const parsed = copyPackSchema.safeParse(json);
  if (!parsed.success) return { ok: false, reason: "schema" };
  const pack = parsed.data;
  if (pack.schema !== COPY_PACK_SCHEMA) return { ok: false, reason: "version" };
  if (pack.id !== expected.id) return { ok: false, reason: "id" };

  const dropped = new Map<string, Set<string>>();
  const drop = (lineId: string, rule: string) => dropped.set(lineId, (dropped.get(lineId) ?? new Set()).add(rule));
  const seenIds = new Set<string>();
  const candidates: { input: CopyPackLineInput; line: CopyPackLine }[] = [];
  for (const [index, raw] of pack.lines.entries()) {
    const parsedLine = lineSchema.safeParse(raw);
    if (!parsedLine.success) {
      drop(lineLabel(raw, index), "schema");
      continue;
    }
    const input = parsedLine.data;
    if (seenIds.has(input.id)) {
      drop(input.id, "duplicate-id");
      continue;
    }
    seenIds.add(input.id);
    const problems = lineProblems(input);
    for (const problem of problems) drop(input.id, problem);
    if (problems.length === 0) candidates.push({ input, line: toPackLine(pack.id, input) });
  }

  // Every 8.0 rule against the bundled bank and the packs before this one. Motif caps are counted
  // below line by line, so a pack over a cap loses only the lines past it.
  const bank = bundledLintLines();
  const lintLines: LintLine[] = candidates.map(({ line }) => line);
  const issues = lintCopy(lintLines, [...bank, ...accepted, ...lintLines]).filter((issue) => issue.rule !== "motif-cap");
  const keyToId = new Map(candidates.map(({ input, line }) => [line.key, input.id]));
  for (const issue of issues) {
    const lineId = keyToId.get(issue.key);
    if (lineId !== undefined) drop(lineId, issue.rule);
  }

  const counts = new Map<string, number>();
  for (const line of [...bank, ...accepted]) {
    if (line.meta.voice !== "zayt") continue;
    const motifs = motifsOf(line);
    for (const name of motifs.en) counts.set(`en:${name}`, (counts.get(`en:${name}`) ?? 0) + 1);
    for (const name of motifs.ar) counts.set(`ar:${name}`, (counts.get(`ar:${name}`) ?? 0) + 1);
  }
  const lines: CopyPackLine[] = [];
  for (const { input, line } of candidates) {
    if (dropped.has(input.id)) continue;
    const motifs = motifsOf(line);
    const keys = [...motifs.en.map((name) => `en:${name}`), ...motifs.ar.map((name) => `ar:${name}`)];
    if (keys.some((key) => (counts.get(key) ?? 0) + 1 > MOTIF_CAP)) {
      drop(input.id, "motif-cap");
      continue;
    }
    for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
    lines.push(line);
  }
  return {
    ok: true,
    id: pack.id,
    lines,
    dropped: [...dropped].map(([line, rules]) => ({ line, rules: [...rules].sort() })),
  };
}

/** A pack as cached on the device: the manifest's id and hash, and the text exactly as downloaded. */
export type CachedCopyPack = Readonly<{ id: string; sha256: string; text: string }>;

export type CopyPackActivation = Readonly<{
  lines: readonly CopyPackLine[];
  results: readonly Readonly<{ id: string; check: CopyPackCheck }>[];
}>;

/**
 * Checks the cached packs in manifest order with the rules this client has now, and makes the lines
 * that pass the active pool. Rechecking at load means a client with stricter rules never uses a line
 * an older one accepted.
 */
export function activateCopyPacks(packs: readonly CachedCopyPack[]): CopyPackActivation {
  const lines: CopyPackLine[] = [];
  const results: { id: string; check: CopyPackCheck }[] = [];
  for (const pack of packs) {
    const check = checkCopyPack(pack.text, pack, lines);
    results.push({ id: pack.id, check });
    if (check.ok) lines.push(...check.lines);
  }
  setCopyPackLines(lines);
  return { lines, results };
}
