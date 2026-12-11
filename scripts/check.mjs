#!/usr/bin/env node
// Fast local pre-push verification gate: typecheck, lint, boundary checks, and Node script tests.
// Runs typecheck first (instant when warm, avoids cold RAM overlap with ESLint), then runs
// lint, check:boundaries, and test:scripts concurrently when ESLint's cache is warm.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const verbose = process.argv.includes("--verbose") || process.argv.includes("-v");
const eslintCachePath = path.join(root, "node_modules/.cache/eslint/.eslintcache");

function formatSeconds(ms) {
  return `${(ms / 1000).toFixed(2)}s`;
}

function runStep({ name, script, env }) {
  const startedAt = performance.now();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(root, script)], {
      cwd: root,
      env: env ? { ...process.env, ...env } : process.env,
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
        code: 1,
        durationMs: performance.now() - startedAt,
        stdout,
        stderr: `${stderr}${error.message}\n`,
      });
    });
    child.on("close", (code, signal) => {
      resolve({
        name,
        code: code ?? (signal ? 1 : 0),
        durationMs: performance.now() - startedAt,
        stdout,
        stderr,
      });
    });
  });
}

function reportStep(res, { alwaysShowOutput = false } = {}) {
  const passed = res.code === 0;
  const badge = passed ? "✔" : "✖";
  console.log(`${badge} ${res.name.padEnd(18)} (${formatSeconds(res.durationMs)})`);
  const showOutput = !passed || verbose || (alwaysShowOutput && (res.stdout.trim() || res.stderr.trim()));
  if (showOutput) {
    if (res.stdout.trim()) process.stdout.write(`${res.stdout.trimEnd()}\n`);
    if (res.stderr.trim()) process.stderr.write(`${res.stderr.trimEnd()}\n`);
  }
  return passed;
}

const startedAll = performance.now();
const results = [];

const typecheckRes = await runStep({ name: "typecheck", script: "scripts/typecheck.mjs" });
results.push({ res: typecheckRes, alwaysShowOutput: false });

const hasWarmLintCache = fs.existsSync(eslintCachePath);
if (hasWarmLintCache) {
  const [lintRes, boundariesRes, scriptsRes] = await Promise.all([
    runStep({ name: "lint", script: "scripts/lint.mjs" }),
    runStep({ name: "check:boundaries", script: "scripts/check-boundaries.mjs" }),
    runStep({
      name: "test:scripts",
      script: "scripts/test-scripts.mjs",
      env: { HAFIZ_TEST_SCRIPTS_CONCURRENCY: process.env.HAFIZ_TEST_SCRIPTS_CONCURRENCY ?? "3" },
    }),
  ]);
  results.push(
    { res: lintRes, alwaysShowOutput: true },
    { res: boundariesRes, alwaysShowOutput: false },
    { res: scriptsRes, alwaysShowOutput: false },
  );
} else {
  const lintRes = await runStep({ name: "lint", script: "scripts/lint.mjs" });
  const [boundariesRes, scriptsRes] = await Promise.all([
    runStep({ name: "check:boundaries", script: "scripts/check-boundaries.mjs" }),
    runStep({ name: "test:scripts", script: "scripts/test-scripts.mjs" }),
  ]);
  results.push(
    { res: lintRes, alwaysShowOutput: true },
    { res: boundariesRes, alwaysShowOutput: false },
    { res: scriptsRes, alwaysShowOutput: false },
  );
}

let allPassed = true;
for (const { res, alwaysShowOutput } of results) {
  if (!reportStep(res, { alwaysShowOutput })) allPassed = false;
}

const totalMs = performance.now() - startedAll;
if (allPassed) {
  console.log(`\nAll local checks passed in ${formatSeconds(totalMs)}`);
  process.exit(0);
} else {
  console.error(`\nOne or more local checks failed in ${formatSeconds(totalMs)}`);
  process.exit(1);
}
