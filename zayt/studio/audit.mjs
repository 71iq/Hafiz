import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { appAssets, out, jobs, frameDir, nameFrame, sharp, sha, save, json, themes, manifest } from "./common.mjs";
import { decode, bounds, nominal } from "./decoded.mjs";
import { sample, rest } from "./poses.mjs";

const rows = [],
  restFrames = new Map();
const rgba = (buffer, w, h) => sharp(buffer, { raw: { width: w, height: h, channels: 4 } });
for (const tier of Object.keys(manifest.tiers)) {
  restFrames.set(tier, (await decode(path.join(out, tier, "A01_rest_pose.webp"))).frames[0]);
}
for (const job of jobs) {
  const file = path.join(out, job.media);
  const d = await decode(file),
    dir = frameDir(job);
  const check = (value, what) => assert.ok(value, job.key + " " + what);
  if (job.seconds) check(fs.readFileSync(path.join(appAssets, job.media)).equals(d.bytes), "gallery copies differ");
  check(d.alpha && d.width === job.size[0] && d.height === job.size[1], "dimensions/alpha");
  check(
    d.frames[0].equals(restFrames.get(job.tier)) && d.frames.at(-1).equals(restFrames.get(job.tier)),
    "decoded rest seam",
  );
  check(d.total === Math.round(job.seconds * 1000), "duration");
  if (job.seconds) check(d.loops === (job.loop_count || 1), "loop count");
  let margin = Math.min(...job.size),
    maxDelta = 0,
    worstFrame = 0;
  // A delta frame may retain RGB beneath zero alpha. Positive coverage and alpha
  // must agree at every pixel, including frames that the WebP encoder combined.
  for (let i = 0; i < job.nominal_samples; i++) {
    const source = await sharp(path.join(dir, nameFrame(i)))
        .ensureAlpha()
        .raw()
        .toBuffer(),
      image = nominal(d, job, i);
    const b = bounds(image, d.width, d.height);
    check(b, "empty frame " + i);
    const edge = Math.min(b[0], b[1], d.width - 1 - b[2], d.height - 1 - b[3]);
    if (edge < margin) {
      margin = edge;
      worstFrame = i;
    }
    for (let a = 3; a < source.length; a += 4) {
      const error = Math.abs(source[a] - image[a]);
      maxDelta = Math.max(maxDelta, error);
      if (!source[a] && !image[a]) continue;
      for (let k = 1; k <= 3; k++) maxDelta = Math.max(maxDelta, Math.abs(source[a - k] - image[a - k]));
    }
  }
  check(margin > 0, `clips frame ${worstFrame} (margin ${margin})`);
  check(maxDelta === 0, "differs from capture by " + maxDelta);
  assert.deepEqual(sample(job, 0), rest());
  assert.deepEqual(sample(job, job.seconds), rest());
  const themeHashes = {};
  const slot = manifest.tiers[job.tier].display_pt;
  for (const theme of job.variant ? [job.variant] : themes) {
    const input = rgba(d.at(0), d.width, d.height);
    const result = await input
      .resize(Math.round(0.8 * slot), slot)
      .flatten({ background: manifest.themes[theme] })
      .raw()
      .toBuffer();
    themeHashes[theme] = sha(result);
  }
  rows.push({
    key: job.key,
    file: job.media,
    theme: job.variant || "shared",
    width: d.width,
    height: d.height,
    samples: job.nominal_samples,
    encodedFrames: d.frames.length,
    milliseconds: d.total,
    loops: d.loops,
    margin,
    worstFrame,
    maxDelta,
    restHash: sha(d.frames[0]),
    slotPt: slot,
    restAtSlot: themeHashes,
    bytes: d.bytes.length,
    sha256: sha(d.bytes),
  });
  console.log(job.key, "margin", margin, "decoded frames", d.frames.length);
}
for (const job of jobs.filter((j) => j.variant === "light" || j.variant === "dark")) {
  const pair = jobs.find(
    (j) => j.id === job.id && j.tier === job.tier && j.variant === (job.variant === "light" ? "beige" : "amoled"),
  );
  assert.equal(
    rows.find((r) => r.key === job.key).sha256,
    rows.find((r) => r.key === pair.key).sha256,
    "legacy light/dark selector " + job.key,
  );
}
const total = rows.reduce((sum, r) => sum + r.bytes, 0);
json(path.join(out, "size-report.json"), { fps: manifest.fps, bytesAcrossCatalogPaths: total, exports: rows });
save(
  path.join(out, "size-report.md"),
  `# Zayt export sizes\n\nThe ${rows.length} catalog paths total ${total.toLocaleString("en-US")} bytes. Shared transparent foregrounds appear once. Each light/beige and dark/AMOLED pair has the same digest.\n\n| Export | Canvas | Frames | Duration (ms) | Bytes |\n| --- | --- | ---: | ---: | ---: |\n` +
    rows
      .map((r) => `| ${r.key} | ${r.width} × ${r.height} | ${r.encodedFrames} | ${r.milliseconds} | ${r.bytes} |`)
      .join("\n") +
    "\n",
);
json(path.join(out, "review-metrics.json"), {
  renders: rows.length,
  nominalFrames: rows.reduce((s, r) => s + r.samples, 0),
  uniqueTimelines: new Set(jobs.map((j) => [j.id, j.level].filter(Boolean).join("-"))).size,
  themes,
  slotHeights: [56, 112, 160],
  maximumDecodedChannelError: Math.max(...rows.map((r) => r.maxDelta)),
  minimumTransparentMargin: Math.min(...rows.map((r) => r.margin)),
  decodedRestByTier: Object.fromEntries([...restFrames].map(([k, v]) => [k, sha(v)])),
});
