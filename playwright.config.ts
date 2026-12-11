import { defineConfig, devices } from "@playwright/test";
import fs from "node:fs";

const isCI = Boolean(process.env.CI);
const parsedWorkers = Number.parseInt(process.env.PLAYWRIGHT_WORKERS ?? "", 10);
const workers = Number.isFinite(parsedWorkers) && parsedWorkers >= 1 ? parsedWorkers : isCI ? 2 : 1;
const port = Number(process.env.PLAYWRIGHT_PORT ?? 8099);
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${port}`;
const chromiumChannel =
  process.env.PLAYWRIGHT_CHROMIUM_CHANNEL ?? (!isCI && fs.existsSync("/usr/bin/google-chrome") ? "chrome" : undefined);
const chromiumUse = chromiumChannel ? { channel: chromiumChannel } : {};

export default defineConfig({
  testDir: "./tests/e2e",
  forbidOnly: isCI,
  fullyParallel: isCI,
  retries: isCI ? 1 : 0,
  workers,
  timeout: 120_000,
  expect: {
    timeout: 20_000,
  },
  outputDir: "test-results/playwright/artifacts",
  reporter: isCI
    ? [["github"], ["list"], ["json", { outputFile: "test-results/playwright/results.json" }]]
    : [
        ["list"],
        ["json", { outputFile: "test-results/playwright/results.json" }],
        ["html", { outputFolder: "test-results/playwright/html", open: "never" }],
      ],
  use: {
    baseURL,
    actionTimeout: 20_000,
    navigationTimeout: 120_000,
    trace: isCI ? "on-first-retry" : "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
  },
  webServer: {
    command: `node scripts/serve-dist.mjs ${port}`,
    url: baseURL,
    timeout: 30_000,
    reuseExistingServer: !isCI,
  },
  projects: [
    {
      name: "smoke-chromium",
      use: {
        ...devices["Desktop Chrome"],
        ...chromiumUse,
        viewport: { width: 390, height: 844 },
      },
    },
    {
      name: "ui-360-chromium",
      use: {
        ...devices["Desktop Chrome"],
        ...chromiumUse,
        viewport: { width: 360, height: 780 },
      },
    },
    {
      name: "ui-390-chromium",
      use: {
        ...devices["Desktop Chrome"],
        ...chromiumUse,
        viewport: { width: 390, height: 844 },
      },
    },
    {
      name: "ui-412-chromium",
      use: {
        ...devices["Desktop Chrome"],
        ...chromiumUse,
        viewport: { width: 412, height: 915 },
      },
    },
    {
      name: "ui-768-chromium",
      use: {
        ...devices["Desktop Chrome"],
        ...chromiumUse,
        viewport: { width: 768, height: 1024 },
      },
    },
    {
      name: "ui-1024-chromium",
      use: {
        ...devices["Desktop Chrome"],
        ...chromiumUse,
        viewport: { width: 1024, height: 900 },
      },
    },
    {
      name: "ui-1440-chromium",
      use: {
        ...devices["Desktop Chrome"],
        ...chromiumUse,
        viewport: { width: 1440, height: 1000 },
      },
    },
    {
      name: "ui-webkit",
      use: {
        ...devices["Desktop Safari"],
        viewport: { width: 412, height: 915 },
      },
    },
    {
      name: "ui-firefox",
      use: {
        ...devices["Desktop Firefox"],
        viewport: { width: 768, height: 1024 },
      },
    },
  ],
});
