#!/usr/bin/env node

import path from "node:path";
import { repoRoot, runUiReport } from "./run-ui-phase.mjs";

runUiReport({
  target: "tests/e2e/report-only",
  project: process.env.UI_BASELINE_PROJECT ?? "ui-390-chromium",
  skipBuild: process.env.UI_BASELINE_SKIP_BUILD === "1",
  label: "UI baseline",
  summaryPath: path.join(repoRoot, "test-results/ui-baseline-summary.json"),
  requireReport: true,
});
