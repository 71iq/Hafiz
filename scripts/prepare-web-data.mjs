#!/usr/bin/env node
// Copy data files to public/ for web static serving.
// On web, these are fetched at runtime via fetch() instead of being bundled into the JS bundle.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import { CopyPackError, publishCopyPacks } from "./publish-copy-packs.mjs";

const gzipAsync = promisify(zlib.gzip);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function statOrNull(filePath) {
  try {
    return fs.statSync(filePath);
  } catch {
    return null;
  }
}

function syncFile(src, dst) {
  const srcStat = fs.statSync(src);
  const dstStat = statOrNull(dst);
  if (!dstStat || srcStat.mtimeMs > dstStat.mtimeMs || srcStat.size !== dstStat.size) {
    fs.copyFileSync(src, dst);
  }
}

async function main() {
  console.log("Preparing web data files...");

  const quranDb = path.join(root, "assets/data/quran.db");
  const dbStat = statOrNull(quranDb);
  if (!dbStat || dbStat.size === 0) {
    const res = spawnSync(process.execPath, [path.join(root, "scripts/build-quran-db.mjs")], {
      cwd: root,
      stdio: "inherit",
    });
    if (res.status !== 0) process.exit(res.status ?? 1);
  }

  for (const rel of [
    "public/data/translations",
    "public/data/layout",
    "public/data/mutashabihat",
    "public/data/tafsir-sources",
  ]) {
    fs.mkdirSync(path.join(root, rel), { recursive: true });
  }

  // Runtime JSON that is still intentionally lazy on web.
  for (const file of [
    "surah-info.json",
    "wbw-arabic-meanings.json",
    "irab-per-word.json",
    "tajweed-rules-ar.json",
    "tajweed-rules-en.json",
    "al-qira-at-al-mawsoo-ah-al-qur-aniyyah.json",
    "asbab-al-nuzul.json",
  ]) {
    syncFile(path.join(root, "assets/data", file), path.join(root, "public/data", file));
  }

  // The generated similar-verse rows; the raw NourQuran JSON is a build input only.
  syncFile(
    path.join(root, "assets/data/mutashabihat/nourquran_hafiz_rows.json"),
    path.join(root, "public/data/mutashabihat/nourquran_hafiz_rows.json"),
  );
  syncFile(
    path.join(root, "assets/data/layout/page-words.json"),
    path.join(root, "public/data/layout/page-words.json"),
  );
  syncFile(
    path.join(root, "assets/data/layout/page-lines.json"),
    path.join(root, "public/data/layout/page-lines.json"),
  );

  const translationsDir = path.join(root, "assets/data/translations");
  for (const entry of fs.readdirSync(translationsDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    syncFile(path.join(translationsDir, entry.name), path.join(root, "public/data/translations", entry.name));
  }

  // Gzip stale or missing tafsir sources in parallel across available CPU cores.
  const stalePairs = [];
  const tafsirRoot = path.join(root, "assets/data/tafsir-sources");
  for (const sourceDir of fs.readdirSync(tafsirRoot, { withFileTypes: true })) {
    if (!sourceDir.isDirectory()) continue;
    const srcDir = path.join(tafsirRoot, sourceDir.name);
    const dstDir = path.join(root, "public/data/tafsir-sources", sourceDir.name);
    fs.mkdirSync(dstDir, { recursive: true });
    for (const file of fs.readdirSync(srcDir, { withFileTypes: true })) {
      if (!file.isFile() || !file.name.endsWith(".json")) continue;
      const srcPath = path.join(srcDir, file.name);
      const dstPath = path.join(dstDir, `${file.name}.gz`);
      const dstStat = statOrNull(dstPath);
      if (!dstStat || fs.statSync(srcPath).mtimeMs > dstStat.mtimeMs) {
        stalePairs.push([srcPath, dstPath]);
      }
    }
  }

  if (stalePairs.length > 0) {
    const jobs = Math.min(8, os.availableParallelism ? os.availableParallelism() : os.cpus().length);
    let cursor = 0;
    await Promise.all(
      Array.from({ length: Math.min(jobs, stalePairs.length) }, async () => {
        while (cursor < stalePairs.length) {
          const [srcPath, dstPath] = stalePairs[cursor++];
          const compressed = await gzipAsync(await fs.promises.readFile(srcPath));
          const tmpPath = `${dstPath}.tmp.${process.pid}.${cursor}`;
          await fs.promises.writeFile(tmpPath, compressed);
          await fs.promises.rename(tmpPath, dstPath);
        }
      }),
    );
  }

  // Engagement D-38: reviewed copy packs and their manifest. A pack without a recorded review stops here.
  try {
    const targetDir = path.join(root, "public/data/copy-packs");
    const manifest = publishCopyPacks(path.join(root, "content/copy-packs"), targetDir);
    console.log(`Copy packs: ${manifest.packs.length} published to public/data/copy-packs`);
  } catch (error) {
    if (!(error instanceof CopyPackError)) throw error;
    console.error(`Copy packs refused: ${error.message}`);
    process.exit(1);
  }

  console.log("Done. Web data files copied to public/data/");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
