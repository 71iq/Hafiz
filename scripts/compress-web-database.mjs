#!/usr/bin/env node
// Writes a gzip copy beside each SQLite database in the web export. The expo-sqlite web worker
// (patches/expo-sqlite) downloads that copy on a first visit and keeps the database itself as the
// fallback, so the copy must decompress to exactly the exported file.

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const MIN_CACHE_BYTES = 1024 * 1024;

function cacheDir() {
  const base = process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");
  return path.join(base, "hafiz-web-db-gz");
}

function gzipFast(source) {
  if (source.length >= MIN_CACHE_BYTES) {
    try {
      return execFileSync("pigz", ["-9", "-c"], {
        input: source,
        maxBuffer: source.length + 1024 * 1024,
        stdio: ["pipe", "pipe", "ignore"],
      });
    } catch {
      // Fall back to Node's built-in zlib when pigz is unavailable.
    }
  }
  return zlib.gzipSync(source, { level: 9 });
}

function readCachedGzip(sourceHash) {
  try {
    const entry = path.join(cacheDir(), `${sourceHash}.gz`);
    if (!fs.existsSync(entry)) return null;
    const cached = fs.readFileSync(entry);
    const sigFile = `${entry}.sha256`;
    if (fs.existsSync(sigFile)) {
      const expected = fs.readFileSync(sigFile, "utf8").trim();
      if (expected.length === 64 && sha256(cached) === expected) return cached;
    }
    if (sha256(zlib.gunzipSync(cached)) === sourceHash) {
      writeCachedSig(sigFile, sha256(cached));
      return cached;
    }
  } catch {
    // Ignore unreadable or corrupted cache entries and recompute.
  }
  return null;
}

function writeCachedSig(sigFile, compressedHash) {
  try {
    const temp = `${sigFile}.tmp.${process.pid}`;
    fs.writeFileSync(temp, `${compressedHash}\n`);
    fs.renameSync(temp, sigFile);
  } catch {
    // Best-effort companion signature write.
  }
}

function writeCachedGzip(sourceHash, compressed) {
  try {
    const dir = cacheDir();
    fs.mkdirSync(dir, { recursive: true });
    const entry = path.join(dir, `${sourceHash}.gz`);
    const temp = `${entry}.tmp.${process.pid}`;
    fs.writeFileSync(temp, compressed);
    fs.renameSync(temp, entry);
    writeCachedSig(`${entry}.sha256`, sha256(compressed));
  } catch {
    // Cache writes are best-effort.
  }
}

function databasesUnder(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs
    .readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".db"))
    .map((entry) => path.join(entry.parentPath, entry.name));
}

export function compressWebDatabases(dist) {
  const written = [];
  for (const database of databasesUnder(path.join(dist, "assets"))) {
    const source = fs.readFileSync(database);
    const sourceHash = sha256(source);
    let compressed = source.length >= MIN_CACHE_BYTES ? readCachedGzip(sourceHash) : null;
    if (!compressed) {
      compressed = gzipFast(source);
      if (sha256(zlib.gunzipSync(compressed)) !== sourceHash) {
        throw new Error(`The gzip copy of ${database} does not match the database`);
      }
      if (source.length >= MIN_CACHE_BYTES) {
        writeCachedGzip(sourceHash, compressed);
      }
    }
    const temporary = `${database}.gz.tmp`;
    fs.writeFileSync(temporary, compressed);
    fs.renameSync(temporary, `${database}.gz`);
    written.push({ database, bytes: source.length, gzipBytes: compressed.length });
  }
  return written;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dist = path.resolve(process.argv[2] ?? "dist");
  const written = compressWebDatabases(dist);
  if (written.length === 0) {
    console.error(`[compress-web-database] No database found under ${path.join(dist, "assets")}`);
    process.exit(1);
  }
  for (const { database, bytes, gzipBytes } of written) {
    console.log(`[compress-web-database] ${path.relative(dist, database)}.gz ${gzipBytes} bytes (database ${bytes})`);
  }
}
