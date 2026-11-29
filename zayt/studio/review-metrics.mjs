import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { out, appAssets, select, frameDir, json } from "./common.mjs";
import { decode, nominal } from "./decoded.mjs";
import { rest, sample } from "./poses.mjs";

const report = JSON.parse(fs.readFileSync(path.join(out, "review-metrics.json")));
const rig = JSON.parse(fs.readFileSync(path.join(out, "rig-poses.json")));
function channel(p, key, fallback) {
  return key.split(".").reduce((o, k) => o?.[k], p) ?? fallback;
}
for (const job of select(["all"])) {
  const clip = rig.clips[[job.id, job.level].filter(Boolean).join("-")];
  const captured = JSON.parse(fs.readFileSync(path.join(frameDir(job), "capture.json"))).poses;
  if (clip.bridge) {
    for (const [index, name] of [
      [clip.bridge.fromFrame, clip.bridge.from],
      [clip.bridge.toFrame, clip.bridge.to],
    ]) {
      const capturedPose = captured[index];
      for (const [key, value] of Object.entries(rig.stills[name]))
        assert.ok(
          Math.abs(channel(capturedPose, key, 0) - value) < 0.000002,
          job.key + " misses the named pose " + name,
        );
    }
  }
  for (const [key, neutral] of Object.entries(rig.rig.rest)) {
    const track = clip.tracks[key];
    let j = 0;
    for (let i = 0; i < clip.frameCount; i++) {
      let v = neutral;
      if (track) {
        while (j < track.length - 1 && track[j + 1][0] <= i) j++;
        const [frame, value] = track[j],
          next = track[j + 1];
        v = next ? value + ((next[1] - value) * (i - frame)) / (next[0] - frame) : value;
      }
      assert.ok(
        Math.abs(channel(captured[i], key, neutral) - v) < 0.000002,
        job.key + " rig differs at " + i + " on " + key,
      );
    }
  }
}
report.rig = {
  timelines: Object.keys(rig.clips).length,
  namedPoses: Object.keys(rig.stills).length,
  channels: Object.keys(rig.rig.rest).length,
};
const lamps = {};
for (const id of ["A07", "A15"]) {
  const group = select([id]),
    day = group.find((j) => j.variant === "beige"),
    night = group.find((j) => j.variant === "amoled");
  const light = await decode(path.join(appAssets, day.media)),
    dark = await decode(path.join(appAssets, night.media));
  const poses = JSON.parse(fs.readFileSync(path.join(frameDir(night), "capture.json"))).poses;
  const index = poses.reduce((a, p, i) => (p.glow > poses[a].glow ? i : a), 0),
    p = poses[index];
  const base = nominal(light, day, index),
    lit = nominal(dark, night, index);
  let peak = 0,
    count = 0;
  for (let i = 3; i < base.length; i += 4)
    if (!base[i] && lit[i] > 1) {
      count++;
      peak = Math.max(peak, lit[i]);
    }
  const point = (frame, pose) => {
    const y = 1.2 * pose.height + 0.19 * (1 - pose.height) + pose.root[1];
    const row = Math.round(((4.08 - y) * dark.height) / 4.17 - 0.5),
      col = Math.round(dark.width / 2 + (0.03 * dark.height) / 4.17 - 0.5);
    const offset = 4 * (row * dark.width + col);
    return "#" + frame.subarray(offset, offset + 3).toString("hex");
  };
  assert.ok(peak >= 65 && count > 100, id + " has no readable dark spill");
  lamps[id] = {
    sample: index,
    peakExteriorAlpha: peak,
    litExteriorPixels: count,
    restGold: point(dark.frames[0], rest()),
    coreAtPeak: point(lit, p),
  };
}
report.lighting = lamps;
report.weekCrest = [1, 2, 3, 4, 5, 6].map((level) => {
  const j = select(["A20"]).find((j) => j.level === level),
    p = sample(j, 0.85);
  return {
    level,
    height: Number(p.fillHeight.toFixed(3)),
    strength: Number(p.glow.toFixed(3)),
    sparks: p.sparkleCount,
  };
});
json(path.join(out, "review-metrics.json"), report);
console.log(JSON.stringify({ rig: report.rig, lighting: lamps, week: report.weekCrest }));
