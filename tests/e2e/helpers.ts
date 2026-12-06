import { expect, type BrowserContext, type Locator, type Page } from "@playwright/test";

const frameworkOverlayPatterns = [
  /Failed to compile/i,
  /Unhandled Runtime Error/i,
  /Metro has encountered/i,
  /Internal server error/i,
  /Cannot find module/i,
];

const knownStaticExportPageErrors = [/Minified React error #418/];

/**
 * A release adds its server functions in the deploy step, after this smoke runs against the deployed
 * API, so a function that release adds answers 404 here. The app reads that as "off" (links-load.ts
 * linksFlag). Only these RPCs may 404; any other missing resource still fails the page.
 */
const knownPreMigrationRpc404 = [/\/rest\/v1\/rpc\/links_enabled(?:\?|$)/];
const resource404 = /^Failed to load resource: the server responded with a status of 404\b/;

export type ConsoleCapture = {
  errors: string[];
  pageErrors: string[];
  /** Known pre-migration RPC 404s seen on this page, and how many console errors they excused. Never reset. */
  rpc404: { seen: number; excused: number };
};

export function captureConsole(page: Page): ConsoleCapture {
  const capture: ConsoleCapture = { errors: [], pageErrors: [], rpc404: { seen: 0, excused: 0 } };
  page.on("response", (response) => {
    if (response.status() === 404 && knownPreMigrationRpc404.some((pattern) => pattern.test(response.url()))) {
      capture.rpc404.seen += 1;
    }
  });
  page.on("console", (message) => {
    if (message.type() === "error") {
      capture.errors.push(message.text());
    }
  });
  page.on("pageerror", (error) => {
    capture.pageErrors.push(error.message);
  });
  return capture;
}

export async function waitForQaReady(page: Page) {
  await page.goto("/qa-ready", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("QA_READY")).toBeVisible({ timeout: 120_000 });
}

export async function assertHealthyPage(page: Page, capture: ConsoleCapture) {
  await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => {});

  // A route may still show a text-free loading skeleton when the network goes idle (the review
  // session loads its queue from SQLite), so wait for content instead of sampling once.
  await expect
    .poll(async () => (await page.locator("body").innerText({ timeout: 20_000 })).trim().length, {
      timeout: 15_000,
    })
    .toBeGreaterThan(8);
  const bodyText = await page.locator("body").innerText({ timeout: 20_000 });

  for (const pattern of frameworkOverlayPatterns) {
    expect(bodyText).not.toMatch(pattern);
  }

  const unexpectedPageErrors = capture.pageErrors.filter(
    (message) => !knownStaticExportPageErrors.some((pattern) => pattern.test(message)),
  );
  const unexpectedConsoleErrors = capture.errors.filter((message) => {
    if (knownStaticExportPageErrors.some((pattern) => pattern.test(message))) return false;
    // The browser's message has no URL: excuse one 404 per known RPC 404 response, no more.
    if (resource404.test(message) && capture.rpc404.excused < capture.rpc404.seen) {
      capture.rpc404.excused += 1;
      return false;
    }
    return true;
  });

  expect(unexpectedPageErrors, "unexpected page errors").toEqual([]);
  expect(unexpectedConsoleErrors, "unexpected console errors").toEqual([]);
}

export async function prepareContentImportPreview(context: BrowserContext, language: "en" | "ar") {
  // Local exports acquire their release metadata only when packaged for deployment.
  await context.route("/__release.json", (route) => route.fulfill({ json: { commit: "0".repeat(40) } }));
  await context.addInitScript((language) => {
    if (location.hostname === "127.0.0.1" || location.hostname === "localhost")
      localStorage.setItem("hafiz_ui_language", language);
  }, language);
}

export async function assertReadableNotice(notice: Locator) {
  await expect(notice).toBeVisible();
  await expect(notice).toBeInViewport({ ratio: 1 });
  const unoccluded = await notice.evaluate((element: HTMLElement) => {
    const previous = element.style.pointerEvents;
    element.style.pointerEvents = "auto";
    try {
      const bounds = element.getBoundingClientRect();
      return [0.25, 0.5, 0.75].every((x) =>
        [0.25, 0.5, 0.75].every((y) => {
          const hit = document.elementFromPoint(bounds.x + bounds.width * x, bounds.y + bounds.height * y);
          return hit === element || element.contains(hit);
        }),
      );
    } finally {
      element.style.pointerEvents = previous;
    }
  });
  expect(unoccluded).toBe(true);
}

export async function databaseSql(
  page: Page,
  operation: "exec" | "getAll" | "getFirst",
  source: string,
): Promise<unknown> {
  return page.evaluate(
    async ({ operation, source }) => {
      const channel = new BroadcastChannel("hafiz-db-bridge");
      const clientId = "qa-database-preview-" + crypto.randomUUID();
      function receive(send: () => void, accepts: (value: Record<string, unknown>) => boolean) {
        return new Promise<Record<string, unknown>>((resolve, reject) => {
          const timeout = window.setTimeout(() => {
            channel.removeEventListener("message", listener);
            reject(new Error("Synthetic tafsir preview database request timed out"));
          }, 20_000);
          const listener = (event: MessageEvent<unknown>) => {
            const value = event.data;
            if (!value || typeof value !== "object" || Array.isArray(value)) return;
            const message = value as Record<string, unknown>;
            if (message.version !== 1 || !accepts(message)) return;
            window.clearTimeout(timeout);
            channel.removeEventListener("message", listener);
            resolve(message);
          };
          channel.addEventListener("message", listener);
          send();
        });
      }
      try {
        const host = await receive(
          () => channel.postMessage({ type: "host-probe", version: 1, tabId: clientId }),
          (message) => message.type === "host-ready" && typeof message.tabId === "string" && message.tabId !== clientId,
        );
        const requestId = crypto.randomUUID();
        const reply = await receive(
          () =>
            channel.postMessage({
              type: "request",
              version: 1,
              requestId,
              fromTabId: clientId,
              targetTabId: host.tabId,
              operation,
              source,
              params: [],
            }),
          (message) =>
            message.type === "response" &&
            message.requestId === requestId &&
            message.fromTabId === host.tabId &&
            message.targetTabId === clientId,
        );
        if (reply.ok !== true) throw new Error(String(reply.error));
        return reply.result;
      } finally {
        channel.close();
      }
    },
    { operation, source },
  );
}
