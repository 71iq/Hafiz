#!/usr/bin/env node
// Runs web, Android, and iOS dependency-cruiser boundary checks in parallel,
// preserving deterministic per-platform output and non-zero exit codes on any violation.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const depcruiseCli = fs.realpathSync(path.join(root, "node_modules/.bin/depcruise"));

const TARGETS = [
  { name: "web", config: ".dependency-cruiser.cjs" },
  { name: "android", config: ".dependency-cruiser.android.cjs" },
  { name: "ios", config: ".dependency-cruiser.ios.cjs" },
];

function runTarget({ name, config }) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        depcruiseCli,
        "app",
        "components",
        "lib",
        "--config",
        config,
        "--output-type",
        "err",
        "--no-ignore-known",
        "--no-cache",
      ],
      { cwd: root, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code, signal) => {
      resolve({ name, code: code ?? (signal ? 1 : 0), stdout, stderr });
    });
  });
}

const results = await Promise.all(TARGETS.map(runTarget));
let exitCode = 0;
for (const { name, code, stdout, stderr } of results) {
  const out = stdout.trim();
  const err = stderr.trim();
  if (out) process.stdout.write(`[${name}] ${out}\n`);
  if (err) process.stderr.write(`[${name}] ${err}\n`);
  if (code !== 0 && exitCode === 0) exitCode = code;
}
process.exit(exitCode);
