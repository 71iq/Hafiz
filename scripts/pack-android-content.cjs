// Store each offline resource independently so opening a page only decompresses its own font.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { Worker, isMainThread, parentPort } = require("node:worker_threads");
const { zstdCompressSync, zstdDecompressSync, constants } = require("node:zlib");

const assets = path.resolve(__dirname, "../assets");
const data = path.join(assets, "data");
const digest = (bytes, algorithm = "sha256") => createHash(algorithm).update(bytes).digest("hex");
const ZSTD_LEVEL = 12;

function packCacheDir() {
  if (process.env.HAFIZ_PACK_CACHE === "0") return null;
  const base = process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");
  return path.join(base, "hafiz-android", `pack-zst-l${ZSTD_LEVEL}`);
}

function readCachedZst(cacheDir, sourceHash) {
  if (!cacheDir) return null;
  try {
    const entry = path.join(cacheDir, `${sourceHash}.zst`);
    const sigFile = `${entry}.sha256`;
    if (!fs.existsSync(entry) || !fs.existsSync(sigFile)) return null;
    const expected = fs.readFileSync(sigFile, "utf8").trim();
    if (expected.length !== 64) return null;
    const cached = fs.readFileSync(entry);
    if (digest(cached) === expected) return cached;
  } catch {
    // Ignore unreadable or corrupted cache entries and recompute.
  }
  return null;
}

function writeCachedZst(cacheDir, sourceHash, compressed) {
  if (!cacheDir) return;
  try {
    const entry = path.join(cacheDir, `${sourceHash}.zst`);
    const tmpEntry = `${entry}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
    fs.writeFileSync(tmpEntry, compressed);
    fs.renameSync(tmpEntry, entry);
    const sigFile = `${entry}.sha256`;
    const tmpSig = `${sigFile}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
    fs.writeFileSync(tmpSig, `${digest(compressed)}\n`);
    fs.renameSync(tmpSig, sigFile);
  } catch {
    // Cache writes are best-effort.
  }
}

// The datasets Android reads by name instead of through the native require maps. A dataset missing
// here fails only at runtime on Android, so tests/unit/android-content-pack.test.ts compares this
// list with those maps.
function datasetFiles() {
  const files = [
    ...fs.readdirSync(data).filter((name) => name.endsWith(".json")),
    "layout/page-lines.json",
    "wbw/wbw.json",
    "masaq/masaq-aggregated.json",
    "mutashabihat/nourquran_hafiz_rows.json",
  ];
  for (const dir of ["translations", "tafseer"]) {
    for (const name of fs.readdirSync(path.join(data, dir))) {
      if (name.endsWith(".json")) files.push(dir + "/" + name);
    }
  }
  return files;
}

function packFile(from, outFile, cacheDir) {
  const original = fs.readFileSync(from);
  const sourceHash = cacheDir ? digest(original) : null;
  let compressed = sourceHash ? readCachedZst(cacheDir, sourceHash) : null;
  if (!compressed) {
    const params = { [constants.ZSTD_c_compressionLevel]: ZSTD_LEVEL };
    if (original.length >= 4 * 1024 * 1024 && constants.ZSTD_c_nbWorkers !== undefined) {
      params[constants.ZSTD_c_nbWorkers] = 4;
    }
    compressed = zstdCompressSync(original, { params });
    if (!zstdDecompressSync(compressed).equals(original)) throw new Error("Packing failed: " + from);
    if (sourceHash) writeCachedZst(cacheDir, sourceHash, compressed);
  }
  fs.writeFileSync(outFile, compressed);
}

function hashClassic(from) {
  const bytes = fs.readFileSync(from);
  return { urlHash: digest(bytes, "md5"), sha256: digest(bytes), size: bytes.length };
}

function hashTafsir(from) {
  const raw = fs.readFileSync(from);
  return { sha256: digest(raw), size: raw.length };
}

if (!isMainThread) {
  const cacheDir = packCacheDir();
  parentPort.on("message", (job) => {
    try {
      if (job.kind === "pack") {
        packFile(job.from, job.to, cacheDir);
        parentPort.postMessage({ id: job.id, ok: true });
      } else if (job.kind === "classic") {
        parentPort.postMessage({ id: job.id, ok: true, value: hashClassic(job.from) });
      } else if (job.kind === "tafsir") {
        parentPort.postMessage({ id: job.id, ok: true, value: hashTafsir(job.from) });
      } else {
        throw new Error("Unknown job kind: " + job.kind);
      }
    } catch (error) {
      parentPort.postMessage({ id: job.id, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  });
}

async function runPool(jobs, concurrency) {
  if (jobs.length === 0) return [];
  const workerCount = Math.max(1, Math.min(concurrency, jobs.length));
  const results = new Array(jobs.length);
  if (workerCount === 1) {
    const cacheDir = packCacheDir();
    for (let i = 0; i < jobs.length; i += 1) {
      const job = jobs[i];
      if (job.kind === "pack") packFile(job.from, job.to, cacheDir);
      else if (job.kind === "classic") results[i] = hashClassic(job.from);
      else if (job.kind === "tafsir") results[i] = hashTafsir(job.from);
    }
    return results;
  }

  let next = 0;
  let completed = 0;
  return new Promise((resolve, reject) => {
    let settled = false;
    const workers = [];
    const fail = (err) => {
      if (settled) return;
      settled = true;
      for (const w of workers) w.terminate();
      reject(err);
    };
    const dispatch = (worker) => {
      if (settled) return;
      if (next >= jobs.length) return;
      const index = next++;
      worker.postMessage({ ...jobs[index], id: index });
    };
    for (let i = 0; i < workerCount; i += 1) {
      const worker = new Worker(module.filename);
      workers.push(worker);
      worker.on("message", (msg) => {
        if (!msg.ok) {
          fail(new Error(msg.error));
          return;
        }
        results[msg.id] = msg.value;
        completed += 1;
        if (completed === jobs.length) {
          settled = true;
          Promise.all(workers.map((w) => w.terminate())).then(() => resolve(results), reject);
          return;
        }
        dispatch(worker);
      });
      worker.on("error", fail);
      worker.on("exit", (code) => {
        if (!settled && code !== 0) fail(new Error(`pack worker exited with code ${code}`));
      });
      dispatch(worker);
    }
  });
}

async function packContent(target) {
  const out = path.join(path.resolve(target), "reader");
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  // Pre-create output and cache directories so workers never race on mkdir.
  const cacheDir = packCacheDir();
  if (cacheDir) fs.mkdirSync(cacheDir, { recursive: true });
  fs.mkdirSync(path.join(out, "v4"), { recursive: true });
  const datasets = [...datasetFiles(), "quran.db"];
  for (const name of datasets) {
    fs.mkdirSync(path.dirname(path.join(out, "data", name)), { recursive: true });
  }

  const jobs = [];
  // Schedule heaviest Zstd compression jobs first (LPT) so one large file (e.g. quran.db) doesn't
  // create a long tail at the end of the worker pool.
  const packJobs = datasets.map((name) => {
    const from = path.join(data, name);
    return { kind: "pack", from, to: path.join(out, "data", name + ".zst"), size: fs.statSync(from).size };
  });
  for (let page = 1; page <= 604; page += 1) {
    const name = "p" + page + ".ttf";
    const from = path.join(assets, "fonts/QPC_V4_TAJWEED", name);
    packJobs.push({ kind: "pack", from, to: path.join(out, "v4", name + ".zst"), size: fs.statSync(from).size });
  }
  packJobs.sort((a, b) => b.size - a.size);
  for (const job of packJobs) jobs.push({ kind: "pack", from: job.from, to: job.to });

  const classicStart = jobs.length;
  for (let page = 1; page <= 604; page += 1) {
    jobs.push({ kind: "classic", from: path.join(assets, "fonts/QPC_V2", "p" + page + ".ttf") });
  }

  const tafsirSources = fs.readdirSync(path.join(assets, "data/tafsir-sources")).sort();
  const tafsirOffsets = [];
  for (const source of tafsirSources) {
    tafsirOffsets.push({ source, start: jobs.length });
    for (let surah = 1; surah <= 114; surah += 1) {
      jobs.push({ kind: "tafsir", from: path.join(assets, "data/tafsir-sources", source, surah + ".json") });
    }
  }

  const concurrency = Math.max(1, Math.min(os.availableParallelism ? os.availableParallelism() : os.cpus().length, 6));
  const results = await runPool(jobs, concurrency);

  const classic = results.slice(classicStart, classicStart + 604);
  const tafsir = {};
  for (const { source, start } of tafsirOffsets) {
    tafsir[source] = results.slice(start, start + 114);
  }

  fs.writeFileSync(path.join(out, "downloads.json"), JSON.stringify({ classic, tafsir }));
  fs.writeFileSync(path.join(out, "classic-version"), digest(JSON.stringify(classic)));
}

module.exports = { datasetFiles };

if (isMainThread && require.main === module) {
  packContent(process.argv[2]).catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
