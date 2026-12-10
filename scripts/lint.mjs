#!/usr/bin/env node
// Runs ESLint with a persistent cache under node_modules/.cache/eslint/ and uses bounded
// worker concurrency on cold cache-less full-repo runs while avoiding worker startup overhead
// (and ESLintPoorConcurrencyWarning) on warm cached or scoped runs.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const eslintCli = fs.realpathSync(path.join(root, "node_modules/.bin/eslint"));
const cacheLocation = path.join(root, "node_modules/.cache/eslint/.eslintcache");

const userArgs = process.argv.slice(2);
const hasExplicitTargets = userArgs.some((arg) => !arg.startsWith("-"));
const hasConcurrencyFlag = userArgs.some((arg) => arg === "--concurrency" || arg.startsWith("--concurrency="));
const hasNoCacheFlag = userArgs.includes("--no-cache");

const args = hasExplicitTargets ? [...userArgs] : [".", "--ext", ".js,.jsx,.ts,.tsx", ...userArgs];

if (!hasNoCacheFlag) {
  args.push("--cache", "--cache-location", cacheLocation);
}

const isColdFullRun = !hasExplicitTargets && (hasNoCacheFlag || !fs.existsSync(cacheLocation));
if (isColdFullRun && !hasConcurrencyFlag) {
  const requested = Number.parseInt(process.env.HAFIZ_ESLINT_CONCURRENCY ?? "", 10);
  const cpus = os.availableParallelism ? os.availableParallelism() : os.cpus().length;
  const totalGiB = os.totalmem() / 1024 ** 3;
  // Cap at 3 threads (~5 GiB peak) so full cold lint stays under a 6 GiB memory scope.
  const memCap = totalGiB >= 10 ? 3 : totalGiB >= 6 ? 2 : 1;
  const concurrency =
    Number.isFinite(requested) && requested >= 1 ? requested : Math.max(1, Math.min(memCap, Math.floor(cpus / 2) || 1));
  if (concurrency > 1) {
    args.push("--concurrency", String(concurrency));
  }
}

const result = spawnSync(process.execPath, [eslintCli, ...args], { cwd: root, stdio: "inherit" });
if (result.error) throw result.error;
process.exit(result.status ?? (result.signal ? 1 : 0));
