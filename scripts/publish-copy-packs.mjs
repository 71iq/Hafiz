#!/usr/bin/env node
// Engagement spec v4, D-38 and P-16: copies the reviewed copy packs in content/copy-packs/ to the web
// export's public/data/copy-packs/ and writes the manifest the apps fetch, with each pack's SHA-256.
//
// A pack at the top of content/copy-packs/ is one the editor means to publish, so a pack without a
// recorded review (reviewedBy and reviewedAt) for both English and Arabic stops the build. Drafts
// stay in content/copy-packs/drafts/, which this script never reads. The device checks every line
// again (lib/engagement/copy-packs.ts); tests/unit/engagement-copy-pack.test.ts runs the same
// checks over every pack here, drafts included, and the deploy job runs it, so a published pack
// with a line the device would drop stops the deploy.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PACK_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/**
 * The most packs the apps accept in one manifest (COPY_PACKS_MAX in lib/engagement/copy-packs.ts).
 * A longer manifest fails on every device and no pack in it is used, so the build stops instead.
 */
export const COPY_PACKS_MAX = 24;

export class CopyPackError extends Error {}

function reviewOf(pack, locale, file) {
  const review = pack?.review?.[locale];
  const by = typeof review?.reviewedBy === "string" ? review.reviewedBy.trim() : "";
  const at = typeof review?.reviewedAt === "string" ? review.reviewedAt : "";
  if (!by || !DATE.test(at)) {
    throw new CopyPackError(`${file}: no recorded ${locale === "ar" ? "native Arabic" : "English"} review (reviewedBy and reviewedAt)`);
  }
  return at;
}

/**
 * Reads the packs in `sourceDir` and writes them and manifest.json to `targetDir`, removing any pack
 * file there that is no longer published. Returns the manifest.
 */
export function publishCopyPacks(sourceDir, targetDir) {
  const files = fs.existsSync(sourceDir)
    ? fs
        .readdirSync(sourceDir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
        .map((entry) => entry.name)
        .sort()
    : [];
  if (files.length > COPY_PACKS_MAX) {
    throw new CopyPackError(
      `${files.length} packs, but the apps accept at most ${COPY_PACKS_MAX}. Retire the oldest packs from content/copy-packs/ (docs/copy-packs.md)`,
    );
  }
  const packs = [];
  let latest = "";
  for (const file of files) {
    const bytes = fs.readFileSync(path.join(sourceDir, file));
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) throw new CopyPackError(`${file}: remove the byte order mark`);
    let pack;
    try {
      pack = JSON.parse(bytes.toString("utf8"));
    } catch (error) {
      throw new CopyPackError(`${file}: not JSON (${error.message})`);
    }
    const id = file.slice(0, -".json".length);
    if (!PACK_ID.test(id) || pack?.id !== id) throw new CopyPackError(`${file}: the pack id must match the file name`);
    if (pack.schema !== 1) throw new CopyPackError(`${file}: unknown schema ${pack.schema}`);
    if (!Array.isArray(pack.lines) || pack.lines.length === 0) throw new CopyPackError(`${file}: no lines`);
    for (const locale of ["en", "ar"]) {
      const at = reviewOf(pack, locale, file);
      if (at > latest) latest = at;
    }
    packs.push({ id, file, sha256: crypto.createHash("sha256").update(bytes).digest("hex"), bytes });
  }

  fs.mkdirSync(targetDir, { recursive: true });
  const published = new Set(packs.map((pack) => pack.file));
  for (const existing of fs.readdirSync(targetDir)) {
    if (existing !== "manifest.json" && !published.has(existing)) fs.rmSync(path.join(targetDir, existing), { force: true });
  }
  for (const pack of packs) fs.writeFileSync(path.join(targetDir, pack.file), pack.bytes);
  const manifest = {
    version: latest ? Number(latest.replace(/-/g, "")) : 0,
    packs: packs.map(({ id, file, sha256 }) => ({ id, file, sha256 })),
  };
  fs.writeFileSync(path.join(targetDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [sourceDir = "content/copy-packs", targetDir = "public/data/copy-packs"] = process.argv.slice(2);
  try {
    const manifest = publishCopyPacks(sourceDir, targetDir);
    console.log(`Copy packs: ${manifest.packs.length} published to ${targetDir}`);
  } catch (error) {
    if (!(error instanceof CopyPackError)) throw error;
    console.error(`Copy packs refused: ${error.message}`);
    process.exit(1);
  }
}
