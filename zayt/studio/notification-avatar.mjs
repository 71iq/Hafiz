import path from "node:path";
import { appAssets, sharp } from "./common.mjs";

// The existing 224 × 280 S stills lean and stretch differently. Keep each sprig
// and round off the portrait under the smile, above the feet.
const frames = {
  wave: { x: 108, bottom: 246 },
  warm: { x: 113, bottom: 236 },
  eager: { x: 115, bottom: 237 },
  ready: { x: 118, bottom: 243 },
  shimmer: { x: 107, bottom: 247 },
};

export async function writeNotificationAvatar(name, file) {
  const { x, bottom } = frames[name];
  const { data, info } = await sharp(path.join(appAssets, "S", name + ".webp"))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  // Android tints the small icon from its alpha channel. Keep the leaf intact
  // and cut the dark facial features out of the gold using its red channel.
  for (let i = 0; i < data.length; i += 4) {
    const row = Math.floor(i / 4 / info.width);
    const col = (i / 4) % info.width;
    if (row >= 140) {
      const distance = Math.hypot(col - x, Math.max(0, row - (bottom - 64)));
      const edge = Math.min(1, Math.max(0, 64 - distance));
      const gold = Math.min(1, Math.max(0, (data[i] - 105) / 60));
      data[i + 3] = Math.round(data[i + 3] * edge * gold);
    }
    data[i] = data[i + 1] = data[i + 2] = 255;
  }
  return sharp(data, { raw: info })
    .trim({ background: "#00000000", threshold: 3 })
    .resize(192, 192, { fit: "contain", background: "#00000000" })
    .webp({ lossless: true })
    .toFile(file);
}
