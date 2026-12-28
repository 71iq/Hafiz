import { expect, test } from "@playwright/test";

test("Zayt stays in its allotted space with reduced motion in both languages", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/onboarding", { waitUntil: "domcontentloaded" });
  const poster = page.getByTestId("zayt-A04-poster");
  for (const lang of ["en", "ar"]) {
    if (lang === "ar") await page.getByRole("button", { name: "العربية" }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", lang);
    await expect(poster).toBeVisible();
    const image = await poster.boundingBox();
    const slot = await page.getByTestId("zayt-poster-layer").boundingBox();
    expect(image).toEqual(slot);
    await expect(page.getByTestId("zayt-surface-layer")).toHaveCount(0);
  }
});

test("a greeting keeps the last frame painted while the next clip loads", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/onboarding", { waitUntil: "domcontentloaded" });
  const button = page.getByRole("button", { name: "Say hello to Zayt" });
  await expect(button).toBeEnabled();
  let release!: () => void;
  const paused = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/*A17_S*.riv*", async (route) => {
    await paused;
    await route.continue();
  });
  const requested = page.waitForRequest("**/*A17_S*.riv*");
  try {
    await button.press("Enter");
    await requested;
    const painted = await page.getByTestId("zayt-surface-layer").evaluate((layer) =>
      Array.from(layer.querySelectorAll("canvas")).some((canvas) => {
        if (getComputedStyle(canvas).opacity === "0") return false;
        const probe = document.createElement("canvas").getContext("2d")!;
        probe.drawImage(canvas, 0, 0, 12, 12);
        return probe.getImageData(0, 0, 12, 12).data.some((v, i) => i % 4 === 3 && v > 0);
      }),
    );
    expect(painted).toBe(true);
  } finally {
    release();
  }
  await expect(button).toBeEnabled();
});
