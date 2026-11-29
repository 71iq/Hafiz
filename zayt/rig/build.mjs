// node zayt/rig/build.mjs /path/to/rive-author /path/to/scratch
// Install rive-mcp-server@0.12.0 in rive-author. The prepared v5 studio cache is read-only.
// Each independent performance loads only its own textures, including on a 40 pt card.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { sharp, appAssets, manifest, jobs, sha, out, cache } from "../studio/common.mjs";
import { sparkleAt, sparkTracks } from "../studio/spark-tracks.mjs";
import { camera } from "../studio/capture.mjs";
import { blend, rest, stillPose } from "../studio/poses.mjs";

const writer = createRequire(path.resolve(process.argv[2], "package.json"));
const { buildScene, writeRiv } = await import(pathToFileURL(writer.resolve("rive-mcp-server/dist/rivWriter.js")));
const scratch = path.resolve(process.argv[3]);
const output = path.join(appAssets, "rive");
fs.mkdirSync(output, { recursive: true });
fs.mkdirSync(scratch, { recursive: true });

const tintedFiles = new Set();
async function writePerformance(name, size, sequences, sparks) {
  const images = [],
    contents = [],
    animations = [],
    stateMachines = [];
  const seen = new Map();
  for (const { label, samples, fps, loop } of sequences) {
    const keyframes = [];
    for (const [frame, source] of samples.entries()) {
      const input = typeof source === "string" ? fs.readFileSync(source) : source;
      const hash = sha(input);
      let ref = seen.get(hash);
      if (!ref) {
        ref = "frame" + images.length;
        seen.set(hash, ref);
        // Trim only fully transparent rows and columns. Keep even faint halo pixels.
        const { data, info } = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        let left = info.width,
          top = info.height,
          right = 0,
          bottom = 0;
        for (let y = 0; y < info.height; y++)
          for (let x = 0; x < info.width; x++) {
            if (!data[4 * (y * info.width + x) + 3]) continue;
            left = Math.min(x, left);
            right = Math.max(x, right);
            top = Math.min(y, top);
            bottom = Math.max(y, bottom);
          }
        // Transparent guard texels keep bilinear sampling inside the original canvas.
        left = Math.max(0, left - 2);
        top = Math.max(0, top - 2);
        right = Math.min(info.width - 1, right + 2);
        bottom = Math.min(info.height - 1, bottom + 2);
        const width = right - left + 1,
          height = bottom - top + 1;
        const crop = sharp(data, { raw: info }).extract({ left, top, width, height });
        const scale = size[1] / info.height;
        images.push({
          id: ref,
          parent: "frames",
          scale,
          x: (left + width / 2) * scale,
          y: (top + height / 2) * scale,
          bytes: await crop.clone().png().toBuffer(),
        });
        contents.push(await crop.webp({ lossless: true, effort: 1 }).toBuffer());
      }
      if (keyframes.at(-1)?.ref !== ref) keyframes.push({ frame, ref });
    }
    animations.push({
      name: label,
      duration: samples.length - 1,
      fps,
      loop: loop ? "loop" : "oneShot",
      tracks: [{ target: "frames", property: "soloActive", keyframes }],
    });
    stateMachines.push({
      name: label,
      states: [{ name: "play", animation: label }],
      transitions: [{ from: "entry", to: "play" }],
    });
  }
  const shapes = [];
  if (sparks) {
    const scale = size[1] / 4.17;
    for (let index = 0; index < sparkTracks.length; index++) {
      const points = sparks.map((pose) => sparkleAt(pose, index));
      if (!points.some(Boolean)) continue;
      const id = "glint" + index;
      shapes.push({
        id,
        type: "polygon",
        x: 0,
        y: 0,
        z: 10000,
        opacity: 0,
        points: [
          { x: 0, y: -1 },
          { x: 0.28, y: -0.28 },
          { x: 1, y: 0 },
          { x: 0.28, y: 0.28 },
          { x: 0, y: 1 },
          { x: -0.28, y: 0.28 },
          { x: -1, y: 0 },
          { x: -0.28, y: -0.28 },
        ],
        fill: { color: "#00000000", bind: { source: "color" } },
      });
      const track = (property, select) => ({
        target: id,
        property,
        keyframes: points.map((p, frame) => ({ frame, value: p ? select(p) : 0, easing: "hold" })),
      });
      const radius = (p) => (p.radius ?? p.scale * 0.085) * scale;
      for (const animation of animations)
        animation.tracks.push(
          track("x", (p) => size[0] / 2 + p.x * scale),
          track("y", (p) => (4.08 - p.y) * scale),
          track("scaleX", radius),
          track("scaleY", radius),
          track("opacity", (p) => p.opacity),
        );
    }
  }
  const colorBinding = shapes.length
    ? {
        viewModels: [{ name: "Sparkles", properties: [{ name: "color", type: "color" }] }],
        viewModelInstances: [{ name: "Original", viewModel: "Sparkles", values: { color: "#00000000" } }],
        viewModel: "Sparkles",
        viewModelInstance: "Original",
      }
    : {};
  const { objects, warnings } = buildScene({
    artboard: { name: "Zayt", width: size[0], height: size[1] },
    ...colorBinding,
    shapes,
    groups: [{ id: "frames", solo: true, x: 0, y: 0, active: images[0].id }],
    images,
    animations,
    stateMachine: stateMachines,
  });
  if (warnings.length) throw Error(warnings.join("\n"));
  let i = 0;
  for (const object of objects) if (object.type === "FileAssetContents") object.props.bytes = contents[i++];
  const filename = name === "S_rest" ? path.join(appAssets, "zayt.riv") : path.join(output, name + ".riv");
  fs.writeFileSync(filename, writeRiv(objects));
  console.log(name, images.length, fs.statSync(filename).size);
  const relative = path.relative(appAssets, filename);
  if (shapes.length) tintedFiles.add(relative);
  return relative;
}

const catalog = [];
const entry = (key, file, ms) => catalog.push([key, file, ms]);
const poses = {
  S: ["rest", "warm", "wave", "eager", "sit", "shimmer", "milestone"],
  M: ["rest", "warm", "wave", "shimmer", "glow"],
};
const art = JSON.parse(fs.readFileSync(path.join(out, "art.json")));
await camera(async (capture) => {
  for (const [tier, names] of Object.entries(poses))
    for (const name of names) {
      const size = manifest.tiers[tier].canvas_px;
      const variants = new Map();
      for (const [theme, filename] of Object.entries(art.stills[tier][name])) {
        const poster = path.join(appAssets, filename);
        const signature = sha(fs.readFileSync(poster));
        if (!variants.has(signature)) {
          const id = tier + "_" + name + (variants.size ? "_" + theme : "");
          const draw = async (pose, suffix) => {
            const file = path.join(scratch, id + "_" + suffix + ".png");
            await capture(size, pose, { variant: theme }, null, file);
            return file;
          };
          // The first and last samples are the shipped poster, including its original lighting.
          const target = stillPose(name);
          const idle = [poster];
          for (let i = 1; i < 48; i++) {
            const t = i / 12;
            const p = stillPose(name);
            const breath = Math.sin((Math.PI * t) / 4) ** 2;
            p.height *= 1 + 0.027 * breath;
            p.width *= 1 - 0.012 * breath;
            p.leaf += 7 * breath;
            const glance = Math.max(0, 1 - Math.abs(t - 1.2) / 0.55);
            p.face.gaze += 0.07 * glance;
            const blink = Math.max(0, 1 - Math.abs(t - 2.75) / 0.19);
            p.face.eyeOpen *= 1 - 0.98 * blink;
            p.face.eyeArc *= 1 - blink;
            idle.push(await draw(p, "idle_" + i));
          }
          idle.push(poster);
          const arrival = [path.join(appAssets, tier, "A01_rest_pose.webp")];
          for (let i = 1; i < 6; i++) arrival.push(await draw(blend(rest(), target, i / 6), "arrive_" + i));
          arrival.push(poster);
          const file = await writePerformance(id, size, [
            { label: "Zayt", samples: idle, fps: 12, loop: true },
            { label: "arrive", samples: arrival, fps: 24 },
            { label: "leave", samples: [...arrival].reverse(), fps: 24 },
          ]);
          variants.set(signature, file);
        }
        entry([tier, name, theme], variants.get(signature), 4000);
      }
    }
}, path.join(scratch, "tools.json"));

const motion = jobs.filter((j) => /^[AG]/.test(j.id) && !["A01", "A02", "A19"].includes(j.id));
const byHash = new Map();
for (const j of motion) {
  const webp = path.join(appAssets, j.media);
  const hash = sha(fs.readFileSync(webp));
  if (!byHash.has(hash)) {
    const frames = path.join(process.env.ZAYT_WORK || path.join(cache, "v5"), "frames", j.key);
    const count = Math.round(j.seconds * 24);
    const samples = Array.from({ length: count + 1 }, (_, i) =>
      path.join(frames, String(Math.round((i * (j.nominal_samples - 1)) / count)).padStart(3, "0") + ".png"),
    );
    samples[0] = samples[count] = path.join(appAssets, j.tier, "A01_rest_pose.webp");
    const otherTier = j.tier === "M" ? "S" : "M";
    const other = [...samples];
    other[0] = other[count] = path.join(appAssets, otherTier, "A01_rest_pose.webp");
    const poses = JSON.parse(fs.readFileSync(path.join(frames, "capture.json"))).poses;
    const sampledPoses = samples.map((_, i) => poses[Math.round((i * (poses.length - 1)) / count)]);
    const file = await writePerformance(
      j.key.replaceAll("-", "_"),
      j.size,
      [
        { label: "Zayt", samples, fps: 24 },
        { label: otherTier, samples: other, fps: 24 },
      ],
      sampledPoses.some((p) => p.sparkleCount > 0) ? sampledPoses : null,
    );
    byHash.set(hash, file);
  }
  for (const theme of j.variant ? [j.variant] : Object.keys(manifest.themes))
    entry(
      [j.tier, j.id + (j.level ? "_" + j.level : ""), theme],
      byHash.get(hash),
      Math.round((Math.round(j.seconds * 24) * 1000) / 24),
    );
}
const groups = {};
const files = [...new Set(catalog.map(([, file]) => file))];
for (const [[tier, name, theme], file, ms] of catalog) {
  const group = (groups[tier] ??= {});
  const perf = (group[name] ??= { ms });
  perf[theme] = files.indexOf(file);
  if (tintedFiles.has(file)) perf.glints = true;
}
const ts =
  "// Generated by zayt/rig/build.mjs from the v5 studio renders.\n" +
  "export const files = [\n" +
  files.map((file) => '  require("../../assets/zayt/' + file + '") as number,').join("\n") +
  "\n];\n" +
  'type Performance = Readonly<Record<"ms" | "light" | "beige" | "dark" | "amoled", number> & {glints?: boolean}>;\n' +
  "export const performances: Record<'S' | 'M', Record<string, Performance>> = " +
  "{\n" +
  Object.entries(groups)
    .map(
      ([tier, entries]) =>
        "  " +
        tier +
        ": {\n" +
        Object.entries(entries)
          .map(([name, perf]) => "    " + name + ": " + JSON.stringify(perf) + ",")
          .join("\n") +
        "\n  },",
    )
    .join("\n") +
  "\n}" +
  ";\n";
fs.writeFileSync(new URL("../../lib/zayt/performances.ts", import.meta.url), ts);
