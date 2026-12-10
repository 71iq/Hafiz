/**
 * Engagement spec v4, D-38 and 3.9: the copy-pack lines this process may use. Downloaded lines join
 * their family's pool only after they passed the hash, schema and on-device lint checks in
 * lib/engagement/copy-packs.ts; this module only holds the result, so every surface reads one set.
 *
 * Empty at start and whenever copy packs are off: the bundled pool is always the offline floor.
 * Pack keys start with `pack.` and never collide with a bundled key.
 */
import { COPY_META, type CopyMeta, type CopySurface } from "@/lib/engagement/copy-meta";

export const COPY_PACK_KEY_PREFIX = "pack.";

export type CopyPackLine = Readonly<{
  key: string;
  meta: CopyMeta;
  en: string;
  ar: string;
  /** The Arabic form addressed to a woman, when the line has one. */
  arF?: string;
}>;

let lines: ReadonlyMap<string, CopyPackLine> = new Map();
let families: ReadonlyMap<string, readonly string[]> = new Map();
let version = 0;

const familyId = (surface: CopySurface, family: string) => `${surface}/${family}`;

/** Replaces the active pack lines. Callers pass only lines that passed every check. */
export function setCopyPackLines(next: readonly CopyPackLine[]): void {
  const byKey = new Map<string, CopyPackLine>();
  const byFamily = new Map<string, string[]>();
  for (const line of next) {
    if (!line.key.startsWith(COPY_PACK_KEY_PREFIX) || byKey.has(line.key)) continue;
    byKey.set(line.key, line);
    const id = familyId(line.meta.surface, line.meta.family);
    byFamily.set(id, [...(byFamily.get(id) ?? []), line.key]);
  }
  lines = byKey;
  families = byFamily;
  version += 1;
}

/** Changes whenever the active lines change, for callers that cache what they build from them. */
export function copyPackVersion(): number {
  return version;
}

export function activeCopyPackLines(): readonly CopyPackLine[] {
  return [...lines.values()];
}

/** Metadata for a bundled line or a line in an active downloaded copy pack. */
export function copyMetaOf(key: string): CopyMeta | undefined {
  return COPY_META[key] ?? lines.get(key)?.meta;
}

/** A pack line's template in `language`, the `f` form in Arabic when asked and present. */
export function copyPackTemplate(key: string, language: "en" | "ar", address?: "m" | "f"): string | null {
  const line = lines.get(key);
  if (!line) return null;
  if (language === "en") return line.en;
  return address === "f" && line.arF !== undefined ? line.arF : line.ar;
}

/** The active pack keys of one surface and family, in pack order. */
export function copyPackKeys(surface: CopySurface, family: string): readonly string[] {
  return families.get(familyId(surface, family)) ?? [];
}
