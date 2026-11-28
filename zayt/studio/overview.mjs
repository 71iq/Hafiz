import path from "node:path";
import fs from "node:fs";
import { out, manifest, sharp, save, surfaces } from "./common.mjs";
import { groups } from "./sheets.mjs";
const evidence = process.env.ZAYT_EVIDENCE;
const collections = [
  ["A01-S", "A01-M", "A01-L", "A02-S", "A04-S", "A06-S", "A06b-S", "A06c-S"],
  ["A04-M", "A06-M", "A10-M"],
  ["A07-S", "A08-S", "A08s-S", "A10-S", "A11-S", "A17-S", "A21-S"],
  ["A15-M"],
  ["A19-L"],
  [1, 2, 3, 4, 5, 6].map((n) => "A20-S-" + n),
  [1, 2, 3, 4, 5, 6, 7, 8].map((n) => "G0" + n + "-S"),
  [1, 2, 3, 4, 5, 6].map((n) => "T0" + n + "-S"),
  [7, 8, 9, 10, 11, 12].map((n) => "T" + String(n).padStart(2, "0") + "-S"),
];
async function stack(names, file) {
  const parts = [];
  let width = 0,
    height = 0;
  for (const name of names) {
    const input = fs.readFileSync(path.join(out, "contacts", name + ".png")),
      { width: w, height: h } = await sharp(input).metadata();
    parts.push({ input, left: 0, top: height });
    height += h;
    width = Math.max(width, w);
  }
  save(
    file,
    await sharp({ create: { width, height, channels: 3, background: "#f3eee5" } })
      .composite(parts)
      .png()
      .toBuffer(),
  );
}
if (evidence)
  for (const [i, names] of collections.entries()) await stack(names, path.join(evidence, `review-${i + 1}.png`));
await stack(["A04-S", "A06c-S", "A07-S", "G05-S", "G08-S"], path.join(out, "five-samples.png"));
await stack(["A07-S"], path.join(out, "pilot-slots.png"));
for (const [id, tier] of [
  ["A07", "S"],
  ["A15", "M"],
])
  for (const theme of ["light", "dark"])
    fs.copyFileSync(
      path.join(out, "contacts", id + "-" + tier + ".png"),
      path.join(out, "contacts", id + "-" + tier + "-" + theme + ".png"),
    );
const palette = ["beige", "beige", "light", "light", "dark", "dark", "amoled", "amoled"];
const items = groups(),
  width = 540,
  height = 34 + items.length * 58,
  parts = [],
  labels = [];
for (const [r, group] of items.entries()) {
  const j = group[0],
    label = [j.id, j.tier, j.level].filter(Boolean).join(" ");
  labels.push([5, r * 58 + 62, label]);
  const thumbnails = new Map();
  for (const [c, background] of surfaces.entries()) {
    const actual = group.find((j) => j.variant === palette[c]) || j;
    if (!thumbnails.has(actual.media)) {
      const file = path.join(out, actual.media);
      const { delay = [] } = await sharp(file, { animated: true }).metadata();
      const time = { A02: 2.3, A07: 0.87, A15: 1.12, A20: 0.86 }[j.id] ?? j.seconds * 0.48;
      let end = 0;
      const index = delay.findIndex((duration) => (end += duration) > time * 1000);
      const page = index < 0 ? Math.max(0, delay.length - 1) : index;
      thumbnails.set(actual.media, await sharp(file, { page }).resize(45, 56).png().toBuffer());
    }
    const input = await sharp(thumbnails.get(actual.media)).flatten({ background }).png().toBuffer();
    parts.push({ input, left: 100 + c * 54, top: 32 + r * 58 });
  }
}
["Beige", "Card", "White", "Card", "Dark", "Card", "AMOLED", "Card"].forEach((t, i) =>
  labels.push([100 + i * 54, 22, t]),
);
parts.push({
  input: Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${labels.map(([x, y, s]) => `<text x="${x}" y="${y}" font-family="DejaVu Sans" font-size="11" fill="#39382f">${s}</text>`).join("")}</svg>`,
  ),
  left: 0,
  top: 0,
});
save(
  path.join(out, "surfaces.png"),
  await sharp({ create: { width, height, channels: 3, background: "#f3eee5" } })
    .composite(parts)
    .png()
    .toBuffer(),
);
