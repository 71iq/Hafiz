#!/usr/bin/env node
// Formats only git-modified and untracked (non-ignored) files with Prettier.
// Supports `--check` or `--list-different` passthrough to verify without writing.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const prettierCli = fs.realpathSync(path.join(root, "node_modules/.bin/prettier"));

const gitResult = spawnSync("git", ["status", "--porcelain", "-z", "--untracked-files=all"], {
  cwd: root,
  encoding: "utf8",
  maxBuffer: 16 * 1024 * 1024,
});
if (gitResult.error) throw gitResult.error;
if (gitResult.status !== 0) {
  process.stderr.write(gitResult.stderr || "Failed to inspect git working tree.\n");
  process.exit(gitResult.status ?? 1);
}

const entries = gitResult.stdout.split("\0");
const files = new Set();
for (let i = 0; i < entries.length; i += 1) {
  const entry = entries[i];
  if (!entry) continue;
  const status = entry.slice(0, 2);
  let relPath = entry.slice(3);
  // Porcelain -z emits NUL-separated `newPath\0oldPath` for renames/copies.
  if (status[0] === "R" || status[0] === "C") {
    i += 1;
  }
  // Skip deleted paths.
  if (status[0] === "D" || status[1] === "D") continue;
  const fullPath = path.join(root, relPath);
  try {
    if (fs.statSync(fullPath).isFile()) {
      files.add(relPath);
    }
  } catch {
    // Ignore paths that vanished between git status and statSync.
  }
}

const targets = [...files].sort();
if (targets.length === 0) {
  console.log("No changed files to format.");
  process.exit(0);
}

const userArgs = process.argv.slice(2);
const hasModeFlag = userArgs.some(
  (arg) =>
    arg === "--check" ||
    arg === "-c" ||
    arg === "--list-different" ||
    arg === "-l" ||
    arg === "--write" ||
    arg === "-w",
);
const modeArgs = hasModeFlag ? [] : ["--write"];
const args = [
  prettierCli,
  ...modeArgs,
  "--ignore-path",
  ".prettierignore",
  "--ignore-unknown",
  "--no-error-on-unmatched-pattern",
  ...userArgs,
  ...targets,
];

const res = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit" });
if (res.error) throw res.error;
process.exit(res.status ?? (res.signal ? 1 : 0));
