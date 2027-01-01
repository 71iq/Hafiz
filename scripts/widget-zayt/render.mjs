// Run after zayt/studio/setup.mjs. All motion is rendered offline. The launcher advances
// resource IDs locally, including long holds, without waking the app for each frame.
import path from "node:path";
import { camera } from "../../zayt/studio/capture.mjs";
import { androidRes, cache, save, sharp } from "../../zayt/studio/common.mjs";
import { blend, idlePose, sample, stillPose, practicePoster, routineNames } from "../../zayt/studio/poses.mjs";

const art = {
  idle: "hopeful",
  idle_wave: "curious",
  warm: "focused",
  warm_wave: "open",
  glow: "glow",
  eager: "focused",
  lean_in: "lean_in",
  bounce_up: "bounce_up",
  ready: "ready",
  ready_set: "antsy",
  welcome: "wave",
  rest: "sleepy",
  done: "content",
  milestone: "milestone",
  worried: "worried",
  anxious: "anxious",
  panicked: "panicked",
  bashful: "bashful",
  balance: "balance",
  proud: "proud",
  cherish: "cherish",
  beaming: "shimmer",
  wistful: "wistful",
  startled: "startled",
  flustered: "flustered",
  ...Object.fromEntries(routineNames.map((name) => [name, name])),
};

// A positive expression is reserved for a greeting or an actual success. A day with
// something still to do can be interested and alert without already celebrating.
function held(name) {
  const p = stillPose(art[name]);
  if (name === "lean_in") p.root[1] += 0.045;
  if (["lean_in", "bounce_up", "ready", "ready_set"].includes(name)) {
    Object.assign(p.face, stillPose("focused").face, { gaze: p.face.gaze });
  }
  if (name === "warm_wave" || name === "glow") {
    p.face = stillPose("focused").face;
    p.lean = name === "glow" ? 0.038 : -0.05;
    p.arms = name === "glow" ? [50, 37] : [74, 54];
  }
  return p;
}

// A launcher can load hidden layers. Use at most four unique frames per reaction
// and reserve the largest images for held poses, not fast flight frames.
const reactions = new Set(["bashful", "balance", "proud", "cherish", "beaming", "wistful", "startled", "flustered"]);
const images = new Map();
const timelines = new Map();
function register(key, pose, width = 160) {
  images.set(key, { pose, width });
  return key;
}
const frame = (name) => name + "_hold";
for (const name of Object.keys(art)) {
  // Only the selected poster sizes the ImageView. Use a smaller copy in the player:
  // the launcher can inflate every hidden ViewFlipper layer at once.
  register(name, practicePoster(name, held(name)), 500);
  register(frame(name), held(name), routineNames.includes(name) ? 140 : reactions.has(name) ? 150 : 155);
}
function clip(name, frames, once = false) {
  timelines.set(name, { frames, once });
}
function blink(name) {
  const p = held(name);
  p.face.eyeOpen = 0.023;
  p.face.eyeArc = 0;
  return register(name + "_blink", p, reactions.has(name) ? 110 : 160);
}
for (const [name, layer] of [
  ["idle", "idle_loop"],
  ["idle_wave", "idle_wave_loop"],
  ["warm", "idle_warm_loop"],
]) {
  // Sample the same stretch, head tilt and nod as Home. Reuse the return frames.
  const beat = name === "idle" ? 1.12 : 1.22;
  const glance = idlePose(art[name], beat);
  const middle = register(name + "_turn", idlePose(art[name], beat * 0.69));
  const eye = blink(name);
  clip(layer, [
    [frame(name), 2400],
    [middle, 170],
    [register(name + "_glance", glance), 530],
    [middle, 190],
    [frame(name), 1000],
    [eye, 160],
    [frame(name), 3300],
    [eye, 140],
  ]);
}
clip("rest_loop", [
  [frame("rest"), 3800],
  [blink("rest"), 220],
  [frame("rest"), 5200],
  ["rest_blink", 180],
]);

// Animate from the held pose, with a loaded takeoff, an asymmetric kick and a delayed sprig.
for (const name of ["warm", "warm_wave", "glow", "eager", "lean_in", "bounce_up"]) {
  const eager = ["eager", "lean_in", "bounce_up"].includes(name);
  const up = [];
  for (const [index, height] of [-0.04, 0.074, 0.176, 0.218].entries()) {
    const p = held(name);
    if (height < 0) p.height += height;
    else p.root[1] += height * (name === "bounce_up" ? 0.46 : eager ? 1 : 0.66);
    // Spread at contact and pull the waist back in as the drop rises.
    p.pressure = [0.108, 0.065, -0.041, -0.06][index];
    p.kick[1] += Math.max(0, height) * 1.3;
    p.leaf -= [-9, 8, 16, 19][index];
    p.leafFollower -= index * 3;
    if (name === "warm_wave") p.wrists[0] += index * 11;
    up.push([register(name + "_lift_" + index, p), [92, 68, 70, 82][index]]);
  }
  const arc = [...up, ...up.slice(0, -1).reverse()];
  clip(name + "_loop", [[frame(name), eager ? 1880 : 2750], ...arc, ...(eager ? [[frame(name), 145], ...arc] : [])]);
}

const sharedHop = [];
// The same clips serve as the tail of a one-shot. WidgetWork restores the normal
// idle loop after 12 seconds, so neither a hop nor a spin repeats with each breath.
for (const name of ["done", "milestone"]) {
  const rising = [0.65, 1.13, 1.58, 2].map((t, i) => {
    const p = idlePose(art[name], t);
    if (name === "done" && i === 0) p.face.eyeArc = 0;
    return [register(name + "_breath_" + i, p), [375, 345, 455, 465][i]];
  });
  const breath = [
    [frame(name), 1100],
    ...rising,
    ...rising.slice(0, -1).reverse(),
    [frame(name), 880],
    [blink(name), 150],
  ];
  clip(name + "_loop", breath);
  const spin = name === "milestone";
  const event = spin ? "turn" : "hop";
  const job = { id: spin ? "A07" : "A06", seconds: spin ? 3 : 1.6 };
  const length = spin ? 1.9 : 1.24;
  const n = spin ? 32 : 21;
  const action = [[frame(name), 70]];
  for (let i = 1; i < n; i++) {
    const t = i / n;
    const p = sample(job, t * length);
    // End a full turn facing forward. Never unwind it during the settle.
    if (p.spin > Math.PI) p.spin -= 2 * Math.PI;
    const weight = Math.min(1, t * 7, (1 - t) * 5);
    const pose = blend(held(name), p, weight);
    pose.sparkleCount = p.sparkleCount;
    pose.burst = p.burst;
    action.push([register(event + "_" + i, pose, spin ? 120 : 145), Math.round((1000 * length) / n)]);
  }
  // Share flight through the landing, then use the selected idle rather than
  // spending the rest of the one-shot in the generic hand-on-heart pose.
  if (!spin) sharedHop.push(...action.slice(1, -3));
  clip(event, [...action, ...breath, ...breath, [frame(name), 1000]], true);
}

const wave = [[frame("welcome"), 140]];
for (let i = 1; i < 17; i++) {
  const p = held("welcome");
  const t = i / 17,
    turn = Math.sin(t * 4 * Math.PI) * Math.sin(Math.PI * t);
  p.arms[0] += 19 * turn;
  p.wrists[0] += 35 * turn;
  p.lean += 0.056 * turn;
  p.bend = 0.064 * Math.cos(t * 4 * Math.PI) * Math.sin(Math.PI * t);
  p.leaf -= 12 * turn;
  p.face.wink = Math.min(1, Math.max(0, 4 - Math.abs(i - 10) * 1.65));
  wave.push([register("wave_" + i, p, 145), 74]);
}
clip("wave", [...wave, [frame("welcome"), 1000]], true);

// Start with the readable poster. Let a glance, lift or flinch land early
// enough to catch a short look at the launcher. Leave a longer rest between beats.
for (const [name, times, delays] of [
  ["worried", [0.62, 1.12, 1.77], [780, 170, 610, 260, 2900]],
  ["anxious", [0.71, 1.46, 1.82], [620, 180, 230, 320, 2320]],
  ["panicked", [0.67, 0.97, 1.37], [440, 140, 280, 180, 1710]],
]) {
  const keys = times.map((t, i) => register(name + "_look_" + i, idlePose(art[name], t)));
  clip(
    name + "_loop",
    [frame(name), ...keys, frame(name)].map((key, i) => [key, delays[i]]),
  );
}

for (const name of reactions) {
  const urgent = ["wistful", "startled", "flustered"].includes(name);
  const beat = name === "flustered" ? 0.62 : 1.1;
  const gesture = register(name + "_gesture", idlePose(art[name], beat), 125);
  if (urgent) {
    const follow = register(name + "_follow", idlePose(art[name], name === "flustered" ? 0.95 : 1.7), 125);

    if (name === "flustered") {
      // The eyes are already squeezed shut. A second recoil replaces the blink.
      const recoil = register(name + "_blink", idlePose(art[name], 1.31), 110);
      clip(name + "_loop", [
        [frame(name), 440],
        [gesture, 155],
        [follow, 170],
        [recoil, 155],
        [follow, 145],
        [frame(name), 1800],
      ]);
    } else {
      const wait = name === "wistful" ? 860 : 540;
      clip(name + "_loop", [
        [frame(name), wait],
        [gesture, 460],
        [follow, 235],
        [frame(name), 540],
        [blink(name), 135],
        [frame(name), 2210],
      ]);
    }
    continue;
  }
  const idle = [
    [frame(name), name === "bashful" ? 820 : 1340],
    [gesture, 640],
    [frame(name), 1610],
    [blink(name), 150],
    [frame(name), 2700],
  ];
  clip(name + "_loop", idle);
  if (["proud", "cherish", "beaming"].includes(name)) {
    clip("hop_" + name, [[frame(name), 70], ...sharedHop, ...idle, ...idle, [frame(name), 1000]], true);
  }
}
// A launcher can decode the whole player. The fast turn and the brief transitions
// use smaller frames, keeping the full-size static artwork and the 18 MiB ceiling.
// Sample the same gesture as Home, including the return through its middle poses.
for (const [name, times, delays] of [
  ["playful", [10 / 12, 18 / 12, 31 / 12], [900, 190, 380, 170, 1900]],
  ["droopy", [6 / 12, 12 / 12, 19 / 12], [840, 250, 640, 260, 2000]],
  ["peeking", [0.63, 1.07, 1.65], [780, 160, 610, 230, 2010]],
  ["uneasy", [0.6, 1.19, 1.62], [800, 170, 490, 190, 2020]],
  ["hourglass", [9 / 24, 21 / 24, 35 / 24], [560, 160, 280, 320, 1940]],
  ["braced", [4 / 12, 8 / 12, 16 / 12], [500, 170, 440, 210, 1780]],
  ["jolted", [4 / 12, 8 / 12, 13 / 12], [540, 120, 240, 180, 1840]],
  ["dashing", [0.44, 0.66, 1.08], [410, 110, 160, 140, 1550]],
  ["frazzled", [0.51, 0.91, 1.33], [410, 150, 170, 130, 1490]],
]) {
  const beats = times.map((time, i) => register(name + "_beat_" + i, idlePose(name, time), [110, 115, 90][i]));
  const steps = [frame(name), ...beats, frame(name)].map((key, i) => [key, delays[i]]);
  if (name === "dashing") steps.splice(4, 0, ...steps.slice(1, 4));
  clip(name + "_loop", steps);
}

const prefix = "hafiz_zayt_";
const target = path.join(androidRes, "drawable-nodpi");
await camera(async (draw) => {
  for (const [name, { pose, width }] of images) {
    const size = [width, (width * 6) / 5];
    const file = path.join(cache, "widget", name + ".png");
    await draw(size, pose, { variant: "light" }, null, file);
    const bitmap = sharp(file);
    const pixels = await bitmap.clone().extractChannel(3).raw().toBuffer();
    if (
      !pixels.some((v) => v > 240) ||
      pixels.some(
        (v, i) => v > 52 && (i < width || i >= pixels.length - width || i % width === 0 || i % width === width - 1),
      )
    )
      throw Error("Empty or clipped widget frame " + name);
    save(
      path.join(target, prefix + name + ".webp"),
      await bitmap.webp({ quality: 95, smartSubsample: true }).toBuffer(),
    );
  }
});
for (const [name, { frames, once }] of timelines) {
  const items = frames
    .map(([key, ms]) => {
      if (!images.has(key)) throw Error("Unknown frame " + key);
      return `    <item android:drawable="@drawable/${prefix}${key}" android:duration="${ms}"/>`;
    })
    .join("\n");
  save(
    path.join(androidRes, "drawable", prefix + name + ".xml"),
    `<?xml version="1.0" encoding="utf-8"?>
<!-- Generated by scripts/widget-zayt/render.mjs -->
<animation-list xmlns:android="http://schemas.android.com/apk/res/android" android:oneshot="${once}">
${items}
</animation-list>
`,
  );
}
console.log(images.size, "renders,", timelines.size, "launcher clips");
