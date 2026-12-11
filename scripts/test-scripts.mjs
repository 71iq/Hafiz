#!/usr/bin/env node
// Runs all fast Node script test suites with bounded parallelism and deterministic,
// non-interleaved output (starting the longest suites first to minimize wall time).

import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const verbose = process.argv.includes("--verbose") || process.argv.includes("-v");

// Ordered longest-first for scheduling; reported in deterministic order below.
const SUITES = [
  { name: "metro-unicode", file: "scripts/tests/metro-unicode.test.cjs" },
  { name: "boundaries", file: "scripts/tests/dependency-boundaries.test.cjs" },
  { name: "lint-coverage", file: "scripts/tests/lint-coverage.test.cjs" },
  { name: "dependency-security", file: "scripts/tests/dependency-security.test.cjs" },
  { name: "web-build", file: "scripts/tests/web-build.test.mjs" },
  { name: "security-dependency-owner", file: "scripts/tests/security-dependency-owner.test.cjs" },
  { name: "icon-tool", file: "scripts/tests/icon-tool.test.cjs" },
  { name: "copy-packs", file: "scripts/tests/copy-packs.test.mjs" },
  { name: "jest-config", file: "scripts/tests/jest-config.test.cjs" },
  { name: "router-dependency-range", file: "scripts/tests/router-dependency-range.test.cjs" },
];

function chooseConcurrency() {
  const requested = Number.parseInt(process.env.HAFIZ_TEST_SCRIPTS_CONCURRENCY ?? "", 10);
  if (Number.isFinite(requested) && requested >= 1) return Math.min(requested, SUITES.length);
  const cpus = os.availableParallelism ? os.availableParallelism() : os.cpus().length;
  return Math.max(2, Math.min(4, Math.floor(cpus / 2) || 2));
}

function formatSeconds(ms) {
  return `${(ms / 1000).toFixed(2)}s`;
}

function runSuite({ name, file }) {
  const startedAt = performance.now();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--test", "--test-reporter=spec", file], {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      resolve({
        name,
        file,
        code: 1,
        durationMs: performance.now() - startedAt,
        stdout,
        stderr: `${stderr}${error.message}\n`,
      });
    });
    child.on("close", (code, signal) => {
      resolve({
        name,
        file,
        code: code ?? (signal ? 1 : 0),
        durationMs: performance.now() - startedAt,
        stdout,
        stderr,
      });
    });
  });
}

async function runPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < items.length) {
      const idx = nextIndex;
      nextIndex += 1;
      results[idx] = await fn(items[idx]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

const startedAll = performance.now();
const results = await runPool(SUITES, chooseConcurrency(), runSuite);
const totalMs = performance.now() - startedAll;

let failed = 0;
for (const res of results) {
  const passed = res.code === 0;
  if (!passed) failed += 1;
  const badge = passed ? "✔" : "✖";
  console.log(`${badge} ${res.name.padEnd(26)} (${formatSeconds(res.durationMs)})`);
  if (!passed || verbose) {
    if (res.stdout.trim()) process.stdout.write(`${res.stdout.trimEnd()}\n`);
    if (res.stderr.trim()) process.stderr.write(`${res.stderr.trimEnd()}\n`);
  }
}

const passedCount = results.length - failed;
console.log(`\n${passedCount}/${results.length} script test suites passed in ${formatSeconds(totalMs)}`);
process.exit(failed > 0 ? 1 : 0);
