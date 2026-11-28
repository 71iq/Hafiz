// The plates and centers in parts/ are from the Hafiz studio model and oil shader at
// 278afa4b38f036980358c656a9090526f4fc6aaa, isolated at 2x with the original orthographic camera.
// Their full-resolution pixels are embedded once. All motion below runs on the artboard.
// Node 24. Install the authoring tool in a temporary directory, outside the app's dependencies:
// npm install --prefix /tmp/zayt-author --ignore-scripts rive-mcp-server@0.12.0
// node zayt/rig/build.mjs /tmp/zayt-author
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  FIDGETS,
  FRAME_READY,
  MOMENTS,
  POSTURES,
  REQUEST_FRAME,
  TRICKS,
  ZAYT_MACHINE,
  zaytMoment,
} from "../../lib/zayt/machine.ts";
import { clamp, cos, idle, moment, sin } from "./motion.mjs";

const dir = path.dirname(fileURLToPath(import.meta.url));
const requireAuthor = createRequire(path.resolve(process.argv[2], "package.json"));
const { buildScene, writeRiv } = await import(
  pathToFileURL(requireAuthor.resolve("rive-mcp-server/dist/rivWriter.js"))
);
const centers = JSON.parse(fs.readFileSync(path.join(dir, "parts/centers.json")));
const groups = [],
  images = [],
  shapes = [],
  animations = [];
const pivots = new Map([[undefined, [0, 0]]]);
const base = new Map();
function group(id, parent, x, y, opacity = 1) {
  const [px, py] = pivots.get(parent);
  pivots.set(id, [x, y]);
  const node = { id, parent, x: x - px, y: y - py, opacity };
  groups.push(node);
  base.set(id, node);
}
function plate(id, parent, z, opacity = 1) {
  const [x, y] = centers[id],
    [px, py] = pivots.get(parent);
  const image = {
    id,
    parent,
    z,
    x: x - px,
    y: y - py,
    scale: 0.5,
    opacity,
    bytes: fs.readFileSync(path.join(dir, `parts/${id}.png`)),
  };
  images.push(image);
  base.set(id, image);
}

group("jump", undefined, 154, 235);
group("bodyPivot", "jump", 154, 356);
group("dark", "bodyPivot", 154, 239, 0);
for (const [side, x, shoulder] of [
  ["left", 123.5, 84.5],
  ["right", 184.5, 223.5],
]) {
  group(`${side}Ankle`, "jump", x, 354);
  plate(`${side}Foot`, `${side}Ankle`, 1);
  group(`${side}Shoulder`, "bodyPivot", shoulder, 283);
  plate(`${side}Arm`, `${side}Shoulder`, 3);
}
plate("body", "bodyPivot", 4);
plate("lit", "bodyPivot", 5, 0);
plate("halo", "dark", 0, 0);
group("sprig", "bodyPivot", 154, 123);
group("rustle", "sprig", 158, 114);
plate("stem", "sprig", 7);
group("longLeaf", "rustle", 161, 109);
group("shortLeaf", "rustle", 160, 116);
plate("leaf", "longLeaf", 8);
plate("smallLeaf", "shortLeaf", 9);
group("expression", "bodyPivot", 154, 275);
group("look", "expression", 154, 275);
group("eyelids", "look", 154, 274.75);
group("quickBlink", "eyelids", 154, 274.75);
plate("eyes", "quickBlink", 12);
plate("arcs", "look", 13, 0);
plate("brows", "look", 14);
plate("smile", "expression", 12);
plate("grin", "expression", 13, 0);
group("chestArm", "bodyPivot", 84, 283);
plate("chest", "chestArm", 10, 0);

// Use the studio's lathed profile for the light band's clipping path.
const outline = [
  [0, 0.185],
  [0.51, 0.178],
  [0.853, 0.405],
  [0.863, 1.09],
  [0.879, 1.7],
  [0.482, 2.095],
  [0.248, 2.39],
  [0.111, 2.57],
  [0.046, 2.694],
  [0.035, 2.745],
  [0.027, 2.766],
  [0.011, 2.771],
  [0, 2.769],
];
const half = [];
for (let i = 0; i < outline.length - 1; i += 3)
  for (let k = 0; k <= 14; k++) {
    const u = k / 14,
      v = 1 - u;
    const xy = [0, 1].map(
      (c) =>
        outline[i][c] * v ** 3 +
        3 * outline[i + 1][c] * u * v ** 2 +
        3 * outline[i + 2][c] * u * u * v +
        outline[i + 3][c] * u ** 3,
    );
    half.push({ x: (xy[0] * 384) / 4.17, y: ((4.08 - xy[1]) * 384) / 4.17 - 356 });
  }
shapes.push({
  id: "oilOutline",
  type: "polygon",
  parent: "bodyPivot",
  x: 0,
  y: 0,
  z: 4,
  points: [
    ...half,
    ...half
      .slice(1, -1)
      .reverse()
      .map((v) => ({ x: -v.x, y: v.y })),
  ],
});
shapes.push({
  id: "shimmerBand",
  type: "ellipse",
  parent: "bodyPivot",
  x: 0,
  y: 0,
  z: 6,
  width: 198,
  height: 62,
  clipBy: "oilOutline",
  opacity: 0,
  fill: {
    gradient: {
      type: "linear",
      start: { x: 0, y: -31 },
      end: { x: 0, y: 31 },
      stops: [
        { color: "#00FFE9A0" },
        { color: "#48FFE9A0" },
        { color: "#B0FFF2B8" },
        { color: "#48FFE9A0" },
        { color: "#00FFE9A0" },
      ],
    },
  },
});
const rays = [
  [-1, -0.72],
  [0.67, -1],
  [-1, 0.32],
  [1, -0.34],
  [-0.26, -1.2],
  [0.98, 0.32],
  [0.36, -1.22],
  [-0.95, -0.18],
];
function star(id, size) {
  shapes.push({
    id,
    type: "polygon",
    x: 154,
    y: 222,
    z: 20,
    opacity: 0,
    points: [
      [0, -1],
      [0.22, -0.23],
      [0.77, 0],
      [0.22, 0.23],
      [0, 1],
      [-0.22, 0.23],
      [-0.77, 0],
      [-0.22, -0.23],
    ].map(([x, y]) => ({ x: x * size, y: y * size })),
    fill: { color: "#FFD676" },
    stroke: { color: "#B57B28", width: 0.9 },
  });
}
rays.forEach((_, i) => star(`spark${i}`, 6.6 + (i % 3)));
for (let i = 0; i < 5; i++)
  shapes.push({
    id: `mote${i}`,
    type: "ellipse",
    x: 154,
    y: 100,
    z: 0,
    width: 5,
    height: 6,
    opacity: 0,
    fill: { color: "#FFE7A1" },
  });

// Sample the pose curves into Rive transform tracks. Remove points within a subpixel tolerance.
// Every body state also keys its neutral channels, so an interrupted gesture can always blend out.
function channels(p) {
  const yawCos = cos(p.yaw),
    yawSin = sin(p.yaw),
    front = clamp((yawCos + 0.02) * 4.8);
  const result = {};
  const set = (id, values) => {
    result[id] = values;
  };
  const normal = (id, key) => base.get(id)[key];
  const wheel = Math.abs(p.lean) > 10 ? Math.abs(sin(p.lean)) : 0;
  set("jump", { y: 235 - p.jump, rotation: p.lean % 360, scaleX: 1 - 0.25 * wheel, scaleY: 1 - 0.25 * wheel });
  // Tuck at the apex to keep the olive leaves inside the fixed card viewport.
  const tuck = 0.14 * clamp((p.jump - 14) / 42);
  const sy = 1 + p.stretch - 0.102 * p.sit - tuck;
  set("bodyPivot", {
    y: normal("bodyPivot", "y") + 7 * p.sit,
    scaleY: sy,
    scaleX: (0.92 + 0.08 * yawCos ** 2) / Math.sqrt(sy),
  });
  for (const [s, sign] of [
    ["left", -1],
    ["right", 1],
  ]) {
    const shoulder = `${s}Shoulder`,
      ankle = `${s}Ankle`;
    set(shoulder, {
      x: normal(shoulder, "x") * yawCos,
      rotation: -sign * p[s] * yawCos,
      scaleY: 1 + 0.18 * clamp(p[s] / 110),
      opacity: s === "left" ? 1 - p.chest : 1,
    });
    set(ankle, {
      x: (normal(ankle, "x") + sign * 13 * p.sit) * yawCos,
      y: normal(ankle, "y") + 1.5 * p.sit,
      scaleX: 1 + 0.26 * p.sit,
      rotation: -sign * (6 * p.sit + p.jump * 0.095),
    });
  }
  set("sprig", { rotation: p.twig % 360, scaleX: yawCos });
  set("longLeaf", { rotation: -p.leaf });
  set("shortLeaf", { rotation: -p.smallLeaf });
  set("expression", {
    x: normal("expression", "x") + 65 * yawSin + p.gaze,
    scaleX: Math.max(0.025, yawCos),
    opacity: front,
  });
  set("eyelids", { scaleY: 1 - 0.89 * p.blink });
  set("eyes", { opacity: 1 - p.joy });
  set("arcs", { opacity: p.joy });
  set("smile", { opacity: 1 - p.joy });
  set("grin", { opacity: p.joy });
  set("brows", { y: normal("brows", "y") - p.brow });
  set("chest", { opacity: p.chest });
  set("chestArm", { rotation: (1 - p.chest) * 38 });
  set("lit", { opacity: p.glow });
  set("halo", { opacity: p.halo });
  set("shimmerBand", {
    y: 10 - 252 * p.sweep,
    opacity: 0.78 * Math.sin(p.sweep * Math.PI) * (1 - 0.37 * Math.exp(-((p.sweep - 0.4) ** 2) / 0.023)),
  });
  for (const [i, [dx, dy]] of rays.entries()) {
    const crown = p.crown > 0 && p.crown < 1,
      u = crown ? p.crown : p.burst;
    const spread = 1 - (1 - u) ** 2,
      power = clamp(u * 6) * (1 - u ** 2);
    const angle = -160 + i * 20;
    set(`spark${i}`, {
      x: 154 + (crown ? cos(angle) * (37 + 65 * spread) : dx * (62 + 50 * spread)),
      y: crown ? 155 - p.jump + sin(angle) * (18 + 40 * spread) : 222 + dy * (46 + 40 * spread) + 8 * u * u,
      opacity: crown || i < p.count ? power : 0,
      scaleX: 0.65 + 0.55 * power,
      scaleY: 0.65 + 0.55 * power,
      rotation: ((i % 3) - 1) * 14 + 15 * u,
    });
  }
  for (let i = 0; i < 5; i++) {
    const u = clamp((p.motes - i * 0.065) / 0.72);
    set(`mote${i}`, { x: 154 + (i - 2) * 12, y: 115 - 47 * u + (i % 2) * 8, opacity: Math.sin(Math.PI * u) * 0.92 });
  }
  return result;
}
function simplify(keys, tolerance) {
  const keep = new Set([0, keys.length - 1]);
  function visit(a, b) {
    if (b - a <= 1) return;
    let error = tolerance,
      split = -1;
    for (let i = a + 1; i < b; i++) {
      const expected = keys[a] + ((keys[b] - keys[a]) * (i - a)) / (b - a);
      const diff = Math.abs(keys[i] - expected);
      if (diff > error) {
        error = diff;
        split = i;
      }
    }
    if (split !== -1) {
      keep.add(split);
      visit(a, split);
      visit(split, b);
    }
  }
  visit(0, keys.length - 1);
  return [...keep].sort((a, b) => a - b).map((frame) => ({ frame, value: +keys[frame].toFixed(5) }));
}
function timeline(name, ms, sample, loop = "oneShot") {
  const duration = Math.round((ms * 60) / 1000),
    tracks = [];
  const frames = Array.from({ length: duration + 1 }, (_, i) => sample(i / 60));
  for (const [target, props] of Object.entries(frames[0]))
    for (const property of Object.keys(props)) {
      const values = frames.map((frame) => frame[target][property]);
      const tolerance = ["opacity", "scaleX", "scaleY"].includes(property) ? 0.0018 : 0.12;
      const keyframes = simplify(values, tolerance);
      if (keyframes.length === 2 && keyframes[0].value === keyframes[1].value) keyframes.pop();
      if (property === "rotation")
        for (let i = 1; i < keyframes.length; i++)
          if (Math.abs(keyframes[i].value - keyframes[i - 1].value) > 180) keyframes[i].easing = "hold";
      tracks.push({ target, property, keyframes });
    }
  animations.push({ name, duration, fps: 60, loop, tracks });
  return { name, animation: name };
}
const inputs = [
  { name: "posture", type: "number" },
  { name: "dark", type: "bool" },
  { name: "sparkle", type: "number" },
];
const states = [],
  transitions = [{ from: "entry", to: "rest" }];
const poseEntries = Object.entries(POSTURES);
function returnToPose(from, exitTimeMs) {
  for (const [to, value] of poseEntries)
    if (from !== to)
      transitions.push({
        from,
        to,
        condition: { input: "posture", value },
        durationMs: 210,
        ...(exitTimeMs === undefined ? {} : { exitTimeMs }),
      });
}
for (const [pose] of poseEntries) {
  states.push(timeline(pose, 4800, (t) => channels(idle(pose, t)), "loop"));
  returnToPose(pose);
}
for (const [id, { ms }] of Object.entries(MOMENTS)) {
  const variants =
    id === "A20"
      ? Array.from({ length: 6 }, (_, i) => ({ day: i + 1 }))
      : ["A07", "A15"].includes(id)
        ? [{}, ...TRICKS.map((growth, i) => ({ growth, tier: i + 1 }))]
        : [{}];
  for (const { day, growth, tier } of variants) {
    const action = zaytMoment(id, day, tier);
    inputs.push({ name: action.trigger, type: "trigger" });
    states.push(timeline(action.trigger, action.ms, (t) => channels(moment(id, t, ms / 1000, day, growth))));
    // Rive skips transitions to the current state. A second event with the same action
    // can mix into a fresh instance of the very same timeline.
    const replay = `${action.trigger} again`;
    states.push({ name: replay, animation: action.trigger });
    transitions.push(
      { from: "any", to: action.trigger, condition: { input: action.trigger }, durationMs: 110 },
      { from: action.trigger, to: replay, condition: { input: action.trigger }, durationMs: 110 },
    );
    returnToPose(action.trigger, action.ms - 140);
    returnToPose(replay, action.ms - 140);
  }
}
// Independent layers never overwrite the pose channels. Fidgets have their own transform parents.
const quiet = { look: { x: 0, y: 0 }, quickBlink: { scaleY: 1 }, rustle: { rotation: 0 } };
const fidgetStates = [timeline("quiet", 16, () => quiet)],
  fidgetTransitions = [{ from: "entry", to: "quiet" }];
for (const name of FIDGETS) {
  inputs.push({ name, type: "trigger" });
  fidgetStates.push(
    timeline(name, 1200, (t) => {
      const envelope = (a, b, c, d) =>
        (((1 - cos(180 * clamp((t - a) / (b - a)))) / 2) * (1 + cos(180 * clamp((t - c) / (d - c))))) / 2;
      const glance = envelope(0, 0.17, 0.72, 1.02),
        blink = envelope(0.02, 0.09, 0.16, 0.29);
      return {
        look: {
          x: (name === "lookLeft" ? -6 : name === "lookRight" ? 6 : 0) * glance,
          y: name.startsWith("look") ? -1.7 * glance : 0,
        },
        quickBlink: { scaleY: name === "blink" ? 1 - 0.93 * blink : 1 },
        rustle: { rotation: name === "leafRustle" ? 13 * Math.sin(t * 11) * envelope(0, 0.18, 0.24, 1.11) : 0 },
      };
    }),
  );
  fidgetTransitions.push(
    { from: "quiet", to: name, condition: { input: name }, durationMs: 45 },
    { from: name, to: "quiet", exitTimeMs: 1150, durationMs: 60 },
  );
}
const theme = {
  name: "Halo",
  states: [0, 1].map((value) => timeline(`halo${value}`, 16, () => ({ dark: { opacity: value } }))),
  transitions: [
    { from: "entry", to: "halo0" },
    { from: "halo0", to: "halo1", condition: { input: "dark", value: true }, durationMs: 120 },
    { from: "halo1", to: "halo0", condition: { input: "dark", value: false }, durationMs: 120 },
  ],
};
const swatches = ["#FFD676", "#FFE0A5", "#DAEDAB", "#FFD0AC", "#FFF3C8", "#FFE0A5"];
const tint = {
  name: "Sparkle color",
  states: [
    {
      name: "tint",
      blend1d: {
        input: "sparkle",
        animations: swatches.map((color, value) => {
          const name = `tint${value}`;
          animations.push({
            name,
            duration: 1,
            fps: 60,
            loop: "oneShot",
            tracks: rays.map((_, i) => ({
              target: `spark${i}`,
              property: "fillColor",
              keyframes: [{ frame: 0, color }],
            })),
          });
          return { animation: name, value };
        }),
      },
    },
  ],
  transitions: [{ from: "entry", to: "tint" }],
};
// Native can construct a view before its drawing surface advances. Acknowledge the
// first advance after the listener attaches, even on a slow cold start.
inputs.push({ name: REQUEST_FRAME, type: "trigger" });
const handshake = {
  name: "Surface",
  states: [
    { name: "waiting", animation: "surface" },
    { name: "painted", animation: "surface", fireEvent: FRAME_READY },
  ],
  transitions: [
    { from: "entry", to: "waiting" },
    { from: "waiting", to: "painted", condition: { input: REQUEST_FRAME } },
  ],
};
// This layer owns no pose properties.
animations.push({ name: "surface", duration: 1, fps: 60, loop: "oneShot", tracks: [] });
const stateMachine = {
  name: ZAYT_MACHINE,
  inputs,
  layers: [
    { name: "Body", states, transitions },
    { name: "Fidgets", states: fidgetStates, transitions: fidgetTransitions },
    theme,
    tint,
    handshake,
  ],
};
const { objects, warnings } = buildScene({
  artboard: { name: "Zayt", width: 308, height: 384 },
  groups,
  images,
  shapes,
  animations,
  stateMachine,
  events: [{ id: FRAME_READY, type: "general" }],
});
if (warnings.length) throw new Error(warnings.join("\n"));
// A new event may arrive while the resting posture is still mixing in. Rive's
// EnableEarlyExit flag lets Any State consume that trigger on this very frame.
for (const obj of objects)
  if (obj.type === "StateTransition" && obj.props.duration) obj.props.flags = (obj.props.flags ?? 0) | 32;
const bytes = writeRiv(objects);
fs.writeFileSync(path.join(dir, "../../assets/zayt/zayt.riv"), bytes);
console.log(`Wrote ${bytes.length} bytes, ${states.length} body states, ${FIDGETS.length} independent fidgets.`);
