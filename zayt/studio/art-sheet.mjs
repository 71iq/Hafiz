import fs from "node:fs";
import path from "node:path";
import { out, sharp, save, manifest } from "./common.mjs";
const art = JSON.parse(fs.readFileSync(path.join(out, "art.json")));
const rows = [
  ...Object.entries(art.widgets).map(([name, files]) => ({ name, files })),
  ...Object.entries(art.props).map(([name, files]) => ({ name, files })),
  ...Object.entries(art.notifications).map(([name, file]) => ({
    name: "icon " + name,
    files: Object.fromEntries(Object.keys(manifest.themes).map((t) => [t, file])),
  })),
];
const width = 706,
  tileW = 77,
  tileH = 68,
  n = Math.ceil(rows.length / 2),
  height = n * (tileH + 23);
const images = [],
  labels = [];
for (const [i, { name, files }] of rows.entries()) {
  const x = Math.floor(i / n) * 353,
    y = (i % n) * (tileH + 23);
  labels.push(
    `<text x="${x + 4}" y="${y + 15}" font-family="DejaVu Sans" font-size="13" fill="#39382f">${name}</text>`,
  );
  for (const [col, [theme, background]] of Object.entries(manifest.themes).entries()) {
    const input = await sharp(path.resolve(out, files[theme]))
      .resize(tileW, tileH, { fit: "contain", background })
      .flatten({ background })
      .png()
      .toBuffer();
    images.push({ input, left: x + col * tileW, top: y + 19 });
  }
}
images.push({
  input: Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${labels.join("")}</svg>`,
  ),
  left: 0,
  top: 0,
});
save(
  path.join(out, "widget-art.png"),
  await sharp({ create: { width, height, channels: 3, background: "#f3eee5" } })
    .composite(images)
    .png()
    .toBuffer(),
);
