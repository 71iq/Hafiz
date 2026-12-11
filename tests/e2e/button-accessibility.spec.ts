import { expect, test } from "@playwright/test";
import { assertHealthyPage, captureConsole, waitForQaReady } from "./helpers";

for (const key of ["Enter", "Space"] as const) {
  test(`activates the sheet footer button with ${key}`, async ({ browser }) => {
    const context = await browser.newContext({
      locale: "en-US",
      viewport: { width: 390, height: 844 },
    });
    const page = await context.newPage();
    const capture = captureConsole(page);

    try {
      await waitForQaReady(page);
      await page.goto("/home", { waitUntil: "domcontentloaded" });
      await page.getByText("Excuse or pause", { exact: true }).click();

      const dialog = page.getByRole("dialog");
      const footer = dialog
        .getByRole("button", { name: "Mark excused", exact: true })
        .filter({ hasText: "Mark excused" });

      await expect(dialog).toBeVisible();
      await expect(footer).toBeVisible();
      await footer.focus();
      await footer.press(key);

      await expect(dialog.getByText("Marked days", { exact: true })).toBeVisible();
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByText("Excused day. Your streak is safe.", { exact: true })).toBeVisible();
      await assertHealthyPage(page, capture);
    } finally {
      await context.close();
    }
  });
}
