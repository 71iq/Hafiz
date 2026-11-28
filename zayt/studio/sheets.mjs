import path from "node:path";
import { out, manifest, jobs, sharp, save } from "./common.mjs";
import { decode } from "./decoded.mjs";

const framesAt = {
  A02: [0, 0.75, 1.48, 2.28, 2.8, 3.21, 3.32, 3.52, 4.2, 4.8],
  A04: [0, 0.12, 0.29, 0.47, 0.65, 0.83, 1.04, 1.27, 1.5, 1.75, 2],
  A06: [0, 0.11, 0.22, 0.33, 0.48, 0.56, 0.67, 0.81, 1.05, 1.33, 1.6],
  A07: [0, 0.24, 0.38, 0.5, 0.6, 0.74, 0.88, 1.1, 1.22, 1.38, 1.56, 1.84, 2.48, 3],
  A08: [0, 0.1, 0.27, 0.43, 0.54, 0.7, 0.84, 1.02, 1.15, 1.35, 1.66, 2],
  A11: [0, 0.16, 0.39, 0.58, 0.76, 0.95, 1.18, 1.48, 1.72, 1.94, 2.2],
  A15: [0, 0.44, 0.59, 0.78, 0.92, 1.09, 1.36, 1.64, 1.88, 2.07, 2.32, 2.65, 3.08, 3.52, 4],
};
const svgText = (w, h, labels) =>
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${labels.map(([x, y, s]) => `<text x="${x}" y="${y}" fill="#423d36" font-family="DejaVu Sans" font-size="12">${s}</text>`).join("")}</svg>`,
  );
export async function strip(group) {
  const job = group[0],
    h = manifest.tiers[job.tier].display_pt,
    w = Math.round(h * 0.8);
  const times = framesAt[job.id] || Array.from({ length: job.seconds ? 12 : 1 }, (_, i) => (job.seconds * i) / 11);
  const width = Math.max(285, 8 + (w + 2) * times.length),
    height = 2 * h + 48,
    parts = [],
    labels = [[5, 16, `${job.id} · ${job.name} ${job.level || ""} · ${job.tier} · ${h} pt`]];
  for (const [row, theme] of ["beige", "amoled"].entries()) {
    const file = (group.find((j) => j.variant === theme) || job).media,
      d = await decode(path.join(out, file));
    for (const [i, time] of times.entries()) {
      const input = await sharp(d.at(time * 1000), { raw: { width: d.width, height: d.height, channels: 4 } })
        .resize(w, h)
        .flatten({ background: manifest.themes[theme] })
        .png()
        .toBuffer();
      parts.push({ input, left: 4 + i * (w + 2), top: 22 + row * h });
      if (!row) labels.push([4 + i * (w + 2), height - 6, time.toFixed(2)]);
    }
  }
  return sharp({ create: { width, height, channels: 3, background: "#f3eee5" } })
    .composite([...parts, { input: svgText(width, height, labels), left: 0, top: 0 }])
    .png()
    .toBuffer();
}
export function groups() {
  const values = Map.groupBy(jobs, (j) => [j.id, j.tier, j.level].filter(Boolean).join("-"));
  return [...values.values()];
}
if (process.argv[1] === new URL(import.meta.url).pathname) {
  const requested = process.argv.slice(2);
  for (const group of groups()) {
    const j = group[0];
    if (requested.includes("all") || requested.includes(j.id) || (requested.includes("pilot") && j.id === "A07"))
      save(path.join(out, "contacts", [j.id, j.tier, j.level].filter(Boolean).join("-") + ".png"), await strip(group));
  }
}
