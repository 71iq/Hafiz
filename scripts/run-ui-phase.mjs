#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(__dirname, "..");

const phaseFiles = {
  "provider-boundaries": "tests/e2e/report-only/provider-boundaries.spec.ts",
  "responsive-overflow": "tests/e2e/report-only/responsive-overflow.spec.ts",
  "route-inventory": "tests/e2e/report-only/route-inventory.spec.ts",
  "rtl-ui-contract": "tests/e2e/report-only/rtl-ui-contract.spec.ts",
  "sync-contract": "tests/e2e/report-only/sync-contract.spec.ts",
  "ui-contract": "tests/e2e/report-only/ui-contract.spec.ts",
};

function collectTestResults(suite, results = []) {
  for (const spec of suite.specs ?? []) {
    for (const test of spec.tests ?? []) {
      const lastResult = test.results?.at(-1);
      results.push({
        title: [...(suite.titlePath ?? []), spec.title].filter(Boolean).join(" > "),
        status: lastResult?.status ?? test.outcome ?? "unknown",
      });
    }
  }
  for (const child of suite.suites ?? []) {
    collectTestResults(child, results);
  }
  return results;
}

function summarizePlaywrightReport(reportPath, { includeFailures = false } = {}) {
  const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
  const results = [];
  for (const suite of report.suites ?? []) {
    collectTestResults(suite, results);
  }
  const total = results.length;
  const skipped = results.filter((item) => item.status === "skipped").length;
  const passed = results.filter((item) => item.status === "passed").length;
  const failed = total - passed - skipped;
  const summary = { total, passed, failed, skipped, failureRate: failed / Math.max(1, total - skipped) };
  if (includeFailures) {
    summary.failures = results.filter((item) => item.status !== "passed" && item.status !== "skipped");
  }
  return summary;
}

export function runUiReport({ target, project, skipBuild, label, summaryPath, requireReport = false }) {
  const reportPath = path.join(repoRoot, "test-results/playwright/results.json");
  fs.rmSync(path.dirname(reportPath), { recursive: true, force: true });

  if (!skipBuild) {
    const build = spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "build:web:test"], {
      cwd: repoRoot,
      stdio: "inherit",
      env: process.env,
    });
    if (build.status !== 0) process.exit(build.status ?? 1);
  }

  const result = spawnSync(
    process.platform === "win32" ? "npx.cmd" : "npx",
    ["playwright", "test", target, "--project", project],
    { cwd: repoRoot, stdio: "inherit", env: process.env },
  );

  const hasReport = fs.existsSync(reportPath);
  if (requireReport && !hasReport) {
    console.error(`[${label}] Playwright did not write a JSON report.`);
    process.exit(result.status ?? 1);
  }

  const summary = hasReport
    ? summarizePlaywrightReport(reportPath, { includeFailures: Boolean(summaryPath) })
    : { total: 0, passed: 0, failed: 0, skipped: 0, failureRate: 0 };

  if (summaryPath) {
    fs.mkdirSync(path.dirname(summaryPath), { recursive: true });
    fs.writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`);
  }

  console.log(
    `[${label}] total=${summary.total} passed=${summary.passed} failed=${summary.failed} skipped=${summary.skipped} failureRate=${(summary.failureRate * 100).toFixed(1)}%`,
  );
  if (summaryPath) console.log(`[${label}] summary=${path.relative(repoRoot, summaryPath)}`);

  if (result.error) {
    console.error(result.error);
    process.exit(1);
  }
  process.exit(0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const phase = process.argv[2];
  if (!phase || phase === "--help" || phase === "-h") {
    console.log(
      "Usage: npm run test:ui:phase -- <provider-boundaries|responsive-overflow|route-inventory|rtl-ui-contract|sync-contract|ui-contract|all>",
    );
    process.exit(0);
  }
  const target = phase === "all" ? "tests/e2e/report-only" : phaseFiles[phase];
  if (!target) {
    console.error(`[UI phase] Unknown phase: ${phase}`);
    process.exit(1);
  }
  runUiReport({
    target,
    project: process.env.UI_PHASE_PROJECT ?? "ui-390-chromium",
    skipBuild: process.env.UI_PHASE_SKIP_BUILD === "1",
    label: `UI phase:${phase}`,
  });
}
