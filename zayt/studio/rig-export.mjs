import path from "node:path";
import fs from "node:fs";
import { manifest, jobs, out, save } from "./common.mjs";
import { rest, sample, bridgeFrames } from "./poses.mjs";

function flatten(value, prefix = "", result = {}) {
  if (typeof value === "number") result[prefix] = Number(value.toFixed(6));
  else for (const [key, child] of Object.entries(value)) flatten(child, prefix ? prefix + "." + key : key, result);
  return result;
}
const defaults = flatten(rest());
for (let i = 0; i < 5; i++) defaults["motes." + i] = 0;
const art = JSON.parse(fs.readFileSync(path.join(out, "art.json")));
const table = {
  version: 1,
  fps: manifest.fps,
  units:
    "World units. Y up, camera at positive Z. Spin, lean, roll and twirl in radians. Arm, wrist, twig and leaf angles in degrees. Index 0 is the character's right, on the viewer's left.",
  rig: {
    camera: { bottom: -0.09, top: 4.08, aspect: 0.8 },
    oilHeight: 2.58,
    rollPivotY: 1.54,
    shoulders: [
      [-0.755, 1.006, 0.09],
      [0.755, 1.006, 0.09],
    ],
    twigPivot: [0, 2.731, 0.012],
    faceOn: "front of rotating torso",
    rest: defaults,
  },
  sampling:
    "Each track is [frame, value]. Missing channels use rest. Interpolate linearly between adjacent samples; for rotations use shortest-arc interpolation. Last frame is a full rest pose. Time in seconds is frame * duration / (frameCount - 1).",
  stills: Object.fromEntries(Object.entries(art.poses).map(([name, p]) => [name, flatten(p)])),
  clips: {},
};
for (const job of jobs) {
  const key = [job.id, job.level].filter(Boolean).join("-");
  if (table.clips[key]) continue;
  const count = job.nominal_samples,
    records = Array.from({ length: count }, (_, i) =>
      flatten(sample(job, count === 1 ? 0 : (i * job.seconds) / (count - 1))),
    );
  const tracks = {};
  for (const [name, neutral] of Object.entries(defaults)) {
    const values = records.map((frame) => frame[name] ?? neutral);
    if (values.every((value) => value === neutral)) continue;
    const curve = [];
    for (let i = 0; i < count; i++)
      if (i === 0 || i === count - 1 || values[i] !== values[i - 1] || values[i] !== values[i + 1])
        curve.push([i, values[i]]);
    tracks[name] = curve;
  }
  table.clips[key] = { name: job.name, duration: job.seconds, frameCount: count, tracks };
  if (job.from) table.clips[key].bridge = { from: job.from, to: job.to, ...bridgeFrames(job) };
}
const jsonLines = Object.entries(table.clips)
  .map(([key, clip]) => `    "${key}": ${JSON.stringify(clip)}`)
  .join(",\n");
const header = JSON.stringify({ ...table, clips: undefined }, null, 2).slice(0, -2);
save(path.join(out, "rig-poses.json"), header + ',\n  "clips": {\n' + jsonLines + "\n  }\n}\n");
console.log(Object.keys(table.clips).length, "timelines,", Object.keys(table.stills).length, "named poses");
