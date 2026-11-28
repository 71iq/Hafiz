import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
export const studio = path.dirname(fileURLToPath(import.meta.url)),
  out = path.resolve(studio, "../animations");
export const cache = process.env.ZAYT_CACHE || path.join(os.homedir(), ".cache/hafiz-zayt-studio");
export const dependency = createRequire(path.join(cache, "package.json")),
  sharp = dependency("sharp");
sharp.concurrency(1);
export const bin = path.join(cache, "libwebp-1.6.0-linux-x86-64/bin");
export const manifest = JSON.parse(fs.readFileSync(path.join(studio, "animations.json")));
export const sha = (data) => crypto.createHash("sha256").update(data).digest("hex");
export const mkdir = (dir) => fs.mkdirSync(dir, { recursive: true });
export const save = (file, data) => {
  mkdir(path.dirname(file));
  fs.writeFileSync(file, data);
};
export const json = (file, data) => save(file, JSON.stringify(data, null, 2) + "\n");
export const flags = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"];
export const appAssets = path.resolve(studio, "../../assets/zayt");
export const androidRes = path.resolve(studio, "../../android/app/src/main/res");
export const themes = Object.keys(manifest.themes);
export const jobs = manifest.animations.flatMap((anim) =>
  anim.tiers.flatMap((tier) =>
    (anim.levels || [null]).flatMap((level) =>
      (anim.lighting || anim.lightingLevels?.includes(level) ? themes : [null]).map((variant) => {
        const stem = [anim.id, anim.name, level && `day${level}`, variant].filter(Boolean).join("_");
        return {
          ...anim,
          tier,
          level,
          variant,
          stem,
          key: [anim.id, tier, level && `day${level}`, variant].filter(Boolean).join("-"),
          mode: anim.seconds === 0 ? "still" : anim.loop_count ? "loop" : "once",
          size: manifest.tiers[tier].canvas_px,
          nominal_samples: Math.max(1, Math.round(anim.seconds * manifest.fps)),
          media: `${tier}/${stem}.webp`,
          poster: anim.seconds ? `${tier}/A01_rest_pose.webp` : null,
        };
      }),
    ),
  ),
);
export const pilot = jobs.filter((job) => job.id === "A07").map((job) => job.key);
export function select(keys) {
  return jobs.filter((job) =>
    keys.some(
      (key) =>
        key === "all" ||
        (key === "remaining" && job.id !== "A07") ||
        (key === "pilot" && job.id === "A07") ||
        key === job.key ||
        key === job.id,
    ),
  );
}
export const frameDir = (job) => path.join(process.env.ZAYT_WORK || path.join(cache, "v5"), "frames", job.key);
export const nameFrame = (index) => String(index).padStart(3, "0") + ".png";
export const surfaces = ["#FFF8F1", "#F9F3EB", "#FFFFFF", "#F8FAFC", "#0A0A0A", "#141414", "#000000", "#030303"];

const clipPoster = {
  A02: "rest",
  A04: "wave",
  A06: "shimmer",
  A06b: "warm",
  A06c: "shimmer",
  A07: "milestone",
  A08: "open",
  A08s: "milestone",
  A10: "warm",
  A11: "sit",
  A15: "glow",
  A17: "warm",
  A19: "wave",
  A20: "shimmer",
  A21: "wave",
};
export function posterName(job) {
  return clipPoster[job.id] || job.to || "rest";
}
