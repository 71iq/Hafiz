#!/usr/bin/env node
// Parallel TypeScript type-checker backed by the official `typescript` Compiler API.
// Runs the exact same strict checks over every file included by tsconfig.json as `tsc --noEmit`,
// distributing per-file semantic checking across worker threads and skipping redundant re-checks
// when every tracked source, declaration, directory, and config file is unchanged.

import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

const ROOT = process.cwd();
const TSCONFIG_PATH = path.resolve(ROOT, "tsconfig.json");
const DEFAULT_BUILD_INFO = path.resolve(ROOT, "node_modules/.cache/tsc/tsconfig.tsbuildinfo");
const STAMP_FILE = path.resolve(ROOT, "node_modules/.cache/tsc/typecheck-parallel.json");

const CONFIG_INPUTS = [
  TSCONFIG_PATH,
  path.join(ROOT, "node_modules/expo/tsconfig.base.json"),
  path.join(ROOT, "package-lock.json"),
  path.join(ROOT, "expo-env.d.ts"),
  path.join(ROOT, "nativewind-env.d.ts"),
];

function statSignature(filePath) {
  try {
    const stat = fs.statSync(filePath);
    return `${stat.size}:${Math.trunc(stat.mtimeMs)}`;
  } catch {
    return null;
  }
}

function dirMtime(dirPath) {
  try {
    return Math.trunc(fs.statSync(dirPath).mtimeMs);
  } catch {
    return null;
  }
}

function configMetaHash() {
  const hash = crypto.createHash("sha256");
  for (const filePath of CONFIG_INPUTS) {
    hash.update(filePath);
    hash.update("=");
    hash.update(statSignature(filePath) ?? "missing");
    hash.update("\0");
  }
  return hash.digest("hex");
}

function readTsBuildInfoPathQuick() {
  try {
    const raw = JSON.parse(fs.readFileSync(TSCONFIG_PATH, "utf8"));
    const configured = raw?.compilerOptions?.tsBuildInfoFile;
    return configured ? path.resolve(ROOT, configured) : DEFAULT_BUILD_INFO;
  } catch {
    return DEFAULT_BUILD_INFO;
  }
}

function rootTsEntries() {
  try {
    return fs
      .readdirSync(ROOT)
      .filter((name) => name.endsWith(".ts") || name.endsWith(".tsx"))
      .sort();
  } catch {
    return [];
  }
}

function isStampFreshFast(buildInfoPath) {
  // Deleting tsconfig.tsbuildinfo (or the stamp) forces a cold check.
  if (!fs.existsSync(buildInfoPath) || !fs.existsSync(STAMP_FILE)) return false;
  try {
    const stamp = JSON.parse(fs.readFileSync(STAMP_FILE, "utf8"));
    if (stamp.version !== 3) return false;
    if (stamp.configHash !== configMetaHash()) return false;
    if (!Array.isArray(stamp.files) || stamp.files.length === 0) return false;
    if (!Array.isArray(stamp.dirs) || stamp.dirs.length === 0) return false;
    if (JSON.stringify(stamp.rootTs) !== JSON.stringify(rootTsEntries())) return false;
    for (const [dirPath, expectedMtime] of stamp.dirs) {
      if (dirMtime(dirPath) !== expectedMtime) return false;
    }
    for (const [filePath, expectedSig] of stamp.files) {
      if (statSignature(filePath) !== expectedSig) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function collectParentDirs(filePaths) {
  // Track every source directory below ROOT (not ROOT itself, whose mtime changes when dist/ or
  // test artifacts are written). Top-level *.ts/*.tsx additions are caught via rootTsEntries().
  const dirs = new Set();
  for (const filePath of filePaths) {
    let dir = path.dirname(filePath);
    while (dir.startsWith(ROOT) && dir !== ROOT && !dirs.has(dir)) {
      dirs.add(dir);
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return [...dirs].sort();
}

function writeFreshStamp(buildInfoPath, tsVersion, trackedFiles) {
  fs.mkdirSync(path.dirname(buildInfoPath), { recursive: true });
  fs.mkdirSync(path.dirname(STAMP_FILE), { recursive: true });
  const uniqueFiles = [...new Set(trackedFiles)].sort();
  const dirs = collectParentDirs(uniqueFiles).map((d) => [d, dirMtime(d)]);
  const files = uniqueFiles.map((f) => [f, statSignature(f)]);
  const stamp = {
    version: 3,
    tsVersion,
    configHash: configMetaHash(),
    rootTs: rootTsEntries(),
    dirs,
    files,
  };
  const tmpStamp = `${STAMP_FILE}.tmp.${process.pid}`;
  fs.writeFileSync(tmpStamp, JSON.stringify(stamp));
  fs.renameSync(tmpStamp, STAMP_FILE);
  if (!fs.existsSync(buildInfoPath)) {
    fs.writeFileSync(buildInfoPath, JSON.stringify({ version: tsVersion, parallelStamp: true }));
  }
}

function formatDiagnostics(ts, diagnostics) {
  const host = {
    getCurrentDirectory: () => ROOT,
    getCanonicalFileName: (f) => f,
    getNewLine: () => os.EOL,
  };
  return process.stdout.isTTY
    ? ts.formatDiagnosticsWithColorAndContext(diagnostics, host)
    : ts.formatDiagnostics(diagnostics, host);
}

async function runWorker() {
  const { default: ts } = await import("typescript");
  const { shardIndex, shardCount, options, fileNames } = workerData;
  const compilerOptions = { ...options, incremental: false, noEmit: true };
  const program = ts.createProgram({ rootNames: fileNames, options: compilerOptions });

  const diagnostics = [];
  if (shardIndex === 0) {
    diagnostics.push(...program.getOptionsDiagnostics());
    diagnostics.push(...program.getGlobalDiagnostics());
  }

  const skipLibCheck = Boolean(compilerOptions.skipLibCheck);
  const checkable = program
    .getSourceFiles()
    .filter((sf) => !sf.isDeclarationFile || !skipLibCheck)
    .sort((a, b) => b.text.length - a.text.length);

  // Snake-order partitioning balances large files evenly across all workers.
  for (let i = 0; i < checkable.length; i += 1) {
    const block = Math.floor(i / shardCount);
    const offset = i % shardCount;
    const owner = block % 2 === 0 ? offset : shardCount - 1 - offset;
    if (owner !== shardIndex) continue;
    const sf = checkable[i];
    diagnostics.push(...program.getSyntacticDiagnostics(sf));
    diagnostics.push(...program.getSemanticDiagnostics(sf));
  }

  const formatted = diagnostics.length > 0 ? formatDiagnostics(ts, diagnostics) : "";
  const trackedFiles =
    shardIndex === 0
      ? program
          .getSourceFiles()
          .map((sf) => sf.fileName)
          .filter((f) => !f.includes("/node_modules/"))
      : null;

  parentPort.postMessage({
    errorCount: diagnostics.filter((d) => d.category === ts.DiagnosticCategory.Error).length,
    formatted,
    trackedFiles,
  });
}

function chooseWorkerCount() {
  const requested = Number.parseInt(process.env.HAFIZ_TSC_WORKERS ?? "", 10);
  if (Number.isFinite(requested) && requested >= 1) return requested;
  const cpus = os.availableParallelism ? os.availableParallelism() : os.cpus().length;
  const totalGiB = os.totalmem() / 1024 ** 3;
  // Cap at 3 workers (~3.6 GiB RSS) so checks stay comfortably inside a 6 GiB memory scope.
  const memCap = totalGiB >= 10 ? 3 : totalGiB >= 6 ? 2 : 1;
  return Math.max(1, Math.min(memCap, Math.floor(cpus / 2) || 1));
}

async function runMain() {
  const args = process.argv.slice(2);
  const forceCold = args.includes("--force") || args.includes("--no-cache");
  const extraTscArgs = args.filter((arg) => arg !== "--force" && arg !== "--no-cache");
  if (extraTscArgs.length > 0) {
    const tscBin = fs.realpathSync(path.join(ROOT, "node_modules/.bin/tsc"));
    const res = spawnSync(process.execPath, [tscBin, "--noEmit", ...extraTscArgs], { cwd: ROOT, stdio: "inherit" });
    if (res.error) throw res.error;
    process.exit(res.status ?? (res.signal ? 1 : 0));
  }
  const buildInfoPath = readTsBuildInfoPathQuick();

  if (!forceCold && isStampFreshFast(buildInfoPath)) {
    process.exit(0);
  }

  const { default: ts } = await import("typescript");
  const readResult = ts.readConfigFile(TSCONFIG_PATH, ts.sys.readFile);
  if (readResult.error) {
    process.stderr.write(formatDiagnostics(ts, [readResult.error]));
    process.exit(2);
  }
  const parsed = ts.parseJsonConfigFileContent(
    readResult.config,
    ts.sys,
    path.dirname(TSCONFIG_PATH),
    undefined,
    TSCONFIG_PATH,
  );
  if (parsed.errors.length > 0) {
    process.stderr.write(formatDiagnostics(ts, parsed.errors));
    process.exit(2);
  }

  const shardCount = chooseWorkerCount();
  const results = await Promise.all(
    Array.from({ length: shardCount }, (_, shardIndex) => {
      return new Promise((resolve, reject) => {
        const worker = new Worker(new URL(import.meta.url), {
          workerData: {
            shardIndex,
            shardCount,
            options: parsed.options,
            fileNames: parsed.fileNames,
          },
        });
        worker.once("message", resolve);
        worker.once("error", reject);
        worker.once("exit", (code) => {
          if (code !== 0) reject(new Error(`TypeScript worker ${shardIndex} exited with code ${code}`));
        });
      });
    }),
  );

  let totalErrors = 0;
  let trackedFiles = [];
  for (const res of results) {
    totalErrors += res.errorCount;
    if (res.formatted) process.stdout.write(res.formatted);
    if (res.trackedFiles) trackedFiles = res.trackedFiles;
  }

  if (totalErrors > 0) {
    try {
      fs.rmSync(STAMP_FILE, { force: true });
    } catch {
      // Ignore cleanup errors.
    }
    process.exit(2);
  }

  const resolvedBuildInfo = parsed.options.tsBuildInfoFile
    ? path.resolve(ROOT, parsed.options.tsBuildInfoFile)
    : buildInfoPath;
  writeFreshStamp(resolvedBuildInfo, ts.version, trackedFiles);
}

if (isMainThread) {
  runMain().catch((error) => {
    console.error(error);
    process.exit(1);
  });
} else {
  runWorker().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
