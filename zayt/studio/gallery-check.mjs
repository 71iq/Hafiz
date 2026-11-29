import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { cache, dependency, flags, out, jobs, themes, sharp, json } from "./common.mjs";

const browser = await dependency("playwright").chromium.launch({
  args: flags,
  env: {
    ...process.env,
    LD_LIBRARY_PATH:
      process.env.ZAYT_LD_LIBRARY_PATH || "/home/ehab/.local/share/elpsy-browser-runtime/root/usr/lib/x86_64-linux-gnu",
  },
});
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  const errors = [],
    remote = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (r) => {
    if (/^https?:/.test(r.url())) remote.push(r.url());
  });
  await page.context().setOffline(true);
  await page.goto(pathToFileURL(path.join(out, "gallery.html")).href);
  async function loaded() {
    await page.evaluate(async () => {
      await Promise.all([...document.images].map((img) => img.decode()));
      if (document.documentElement.scrollWidth > innerWidth) throw Error("gallery overflows");
    });
  }
  async function pick(id, value) {
    await page.selectOption("#" + id, String(value));
  }
  const sets = Map.groupBy(jobs, (j) => [j.id, j.tier, j.level].join("/"));
  let themeChecks = 0;
  for (const group of sets.values()) {
    const job = group[0];
    await pick("anim", job.id);
    await pick("tier", job.tier);
    if (job.level) await pick("level", job.level);
    for (const theme of themes) {
      await pick("surface", theme);
      await loaded();
      assert.equal(await page.locator("img[data-moving]").count(), 0);
      if (job.seconds) {
        await page.click("#replay");
        await loaded();
        const node = page.locator("img[data-moving]");
        assert.equal(await node.count(), 1);
        assert.ok(
          (await node.getAttribute("src")).startsWith((group.find((j) => j.variant === theme) || job).media + "?"),
        );
      }
      themeChecks++;
    }
  }
  await pick("anim", "A07");
  await pick("tier", "S");
  await pick("surface", "amoled");
  await pick("locale", "ar");
  assert.equal(await page.locator("#cards").getAttribute("dir"), "rtl");
  for (const target of ["zoom", "session", "welcome", "slot"]) {
    await pick("size", target);
    await page.click("#replay");
    await loaded();
    assert.equal(await page.locator("[data-moving]").count(), 1);
  }
  const first = page.locator("#stage figure").first().locator("img");
  const rest = page.locator("#stage figure").last().locator("img");
  const pixels = async (el) =>
    sharp(await el.screenshot({ animations: "allow" }))
      .removeAlpha()
      .raw()
      .toBuffer();
  const restUrl = await rest.getAttribute("src");
  await first.evaluate(async (img, src) => {
    img.src = src;
    await img.decode();
  }, restUrl);
  const neutral = await pixels(first);
  await page.click("#replay");
  await page.waitForTimeout(710);
  assert.ok(!(await pixels(first)).equals(neutral), "A07 apex stayed at rest");
  await page.waitForTimeout(2750);
  const held = await pixels(first);
  const restRms = Math.sqrt(held.reduce((sum, v, i) => sum + (v - neutral[i]) ** 2, 0) / held.length);
  // Chromium scales still and animated WebP with slightly different filters.
  // Inspect the actual painted clip-to-clip seam at the same CSS pixel origin.
  assert.ok(restRms < 2, "A07 painted hold differs visibly from A01: " + restRms);
  await page.waitForTimeout(450);
  assert.ok(held.equals(await pixels(first)), "A07 continued playing");
  await pick("anim", "A06");
  await page.click("#replay");
  await page.waitForTimeout(2050);
  assert.ok(held.equals(await pixels(first)), "A06 and A07 do not paint the same rest frame");
  for (const kind of ["poses", "props", "icons"]) {
    await pick("kind", kind);
    const names = await page.locator("#still option").evaluateAll((opts) => opts.map((o) => o.value));
    for (const name of names) {
      await pick("still", name);
      await loaded();
    }
  }
  await pick("anim", "A20");
  await pick("level", 6);
  await pick("surface", "beige");
  await pick("kind", "props");
  await pick("still", "second_olive");
  await page.screenshot({
    path: path.join(process.env.ZAYT_EVIDENCE || path.join(cache, "v5"), "gallery-390.png"),
    fullPage: true,
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(remote, []);
  const result = {
    viewport: [390, 844],
    themeChecks,
    remote,
    errors,
    reducedMotion: true,
    arabicRTL: true,
    chromiumA07RestHold: true,
    paintedA06A07SeamIdentical: true,
    stillVsAnimatedRms: restRms,
  };
  json(path.join(process.env.ZAYT_EVIDENCE || path.join(cache, "v5"), "gallery-check.json"), result);
  console.log(result);
} finally {
  await browser.close();
}
