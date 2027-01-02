import path from "node:path";
import { appAssets, sharp } from "./common.mjs";

// Face centers in the existing 224 × 280 S stills. Each expression leans a little differently.
const centers = {
  wave: [108, 193],
  warm: [113, 189],
  eager: [115, 190],
  ready: [117, 197],
  shimmer: [107, 193],
};
const mask = Buffer.from('<svg width="192" height="192"><circle cx="96" cy="96" r="96" fill="white"/></svg>');

export function writeNotificationAvatar(name, file) {
  const [x, y] = centers[name];
  return sharp(path.join(appAssets, "S", name + ".webp"))
    .extract({ left: x - 52, top: y - 52, width: 104, height: 104 })
    .resize(192, 192)
    .composite([{ input: mask, blend: "dest-in" }])
    .webp({ lossless: true })
    .toFile(file);
}
