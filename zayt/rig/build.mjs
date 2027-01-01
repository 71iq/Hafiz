// node zayt/rig/build.mjs /path/to/rive-author /path/to/scratch
// Install rive-mcp-server@0.12.0 in rive-author. The prepared v5 studio cache is read-only.
// Each independent performance loads only its own textures, including on a 40 pt card.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { sharp, appAssets, androidRes, manifest, jobs, sha, out } from "../studio/common.mjs";
import { sparkleAt, sparkTracks } from "../studio/spark-tracks.mjs";
import { camera } from "../studio/capture.mjs";
import { arrivalPose, stillPose, practicePoster, sample, idlePose, practiceNames } from "../studio/poses.mjs";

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
            const alpha = data[4 * (y * info.width + x) + 3];
            if (!alpha) continue;
            // Allow the soft edge of a night glow, never a clipped hand or leaf.
            if (alpha > 52 && (x === 0 || y === 0 || x === info.width - 1 || y === info.height - 1))
              throw Error(`${name} ${label} frame ${frame} touches the edge at ${x},${y}`);
            left = Math.min(x, left);
            right = Math.max(x, right);
            top = Math.min(y, top);
            bottom = Math.max(y, bottom);
          }
        if (right < left || bottom < top) throw Error(`Empty ${name} ${label} frame ${frame}`);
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
        contents.push(await crop.webp({ quality: 86, alphaQuality: 100, smartSubsample: true, effort: 4 }).toBuffer());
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
  S: ["rest", "warm", "wave", "eager", "sit", "shimmer", "milestone", ...practiceNames],
  M: ["rest", "warm", "wave", "shimmer", "glow", "eager", "sit", "milestone"],
  L: [], // The large welcome has posters but no idle player.
};
const art = JSON.parse(fs.readFileSync(path.join(out, "art.json")));
const themes = Object.keys(manifest.themes);
const lightRig = (theme) => (theme === "dark" || theme === "amoled" ? "dark" : "light");
const greetings = ["A17b", "A17c"].map((id) => ({
  id,
  key: id + "-S",
  tier: "S",
  seconds: 1.625,
  size: manifest.tiers.S.canvas_px,
}));
const events = jobs.filter((j) => /^[AG]/.test(j.id) && !["A01", "A02", "A19"].includes(j.id));

for (const job of jobs.filter((j) => j.id === "A07")) {
  events.push({
    ...job,
    id: "A07week",
    key: job.key.replace("A07", "A07week"),
  });
}

// Directly sample the editable 3D scene at the player's frame rate. No gallery export is required.
await camera(
  async (capture) => {
    for (const [tier, names] of Object.entries(poses)) {
      const size = manifest.tiers[tier].canvas_px;
      for (const name of new Set([...names, ...Object.keys(art.stills[tier])])) {
        const target = stillPose(name);
        const variants = new Map();
        const files = art.stills[tier][name];
        for (const [theme, filename] of Object.entries(files)) {
          const variant = target.halo || target.sparkleCount ? lightRig(theme) : "light";
          const poster = path.join(appAssets, filename);
          if (!variants.has(variant)) {
            const id = tier + "_" + name + (variants.size ? "_" + theme : "");
            const draw = async (pose, suffix) => {
              const file = path.join(scratch, id + "_" + suffix + ".png");
              await capture(size, pose, { variant }, null, file);
              return file;
            };
            const data = await sharp(await draw(target, "still"))
              .webp({ lossless: true })
              .toBuffer();
            let file;
            if (names.includes(name)) {
              const idle = [data];
              for (let i = 1; i < 48; i++) idle.push(await draw(idlePose(name, i / 12), "idle_" + i));
              idle.push(data);
              const arrival = [name === "rest" ? data : path.join(appAssets, tier, "A01_rest_pose.webp")];
              for (let i = 1; i < 6; i++)
                arrival.push(await draw(arrivalPose(target, (1 - Math.cos((Math.PI * i) / 6)) / 2), "arrive_" + i));
              arrival.push(data);
              file = await writePerformance(id, size, [
                { label: "Zayt", samples: idle, fps: 12, loop: true },
                { label: "arrive", samples: arrival, fps: 24 },
                { label: "leave", samples: [...arrival].reverse(), fps: 24 },
              ]);
            }
            const keyPose = practicePoster(name, target);
            const posterData =
              keyPose === target
                ? data
                : await sharp(await draw(keyPose, "poster"))
                    .webp({ lossless: true })
                    .toBuffer();
            variants.set(variant, { data: posterData, file });
          }
          const { data, file } = variants.get(variant);
          fs.writeFileSync(poster, data);
          if (file) entry([tier, name, theme], file, 4000);
        }
      }
    }
    // Preserve the key gesture when the player is unavailable or the action has
    // already played. Days 2, 3 and 7 have dedicated poses in the regular catalog.
    const firstWeekFrames = { 1: 24, 4: 24, 5: 21, 6: 22 };
    const byLighting = new Map();
    for (const job of [...events, ...greetings]) {
      const key = [job.id, job.tier, job.level, lightRig(job.variant)].join("-");
      const count = Math.round(job.seconds * 24);
      if (!byLighting.has(key)) {
        const name = job.key.replaceAll("-", "_");
        const poses = Array.from({ length: count + 1 }, (_, i) => sample(job, (i * job.seconds) / count));
        const samples = [];
        for (let i = 0; i <= count; i++) {
          const file = path.join(scratch, name + "_" + i + ".png");
          if (i === 0 || i === count) samples.push(path.join(appAssets, job.tier, "A01_rest_pose.webp"));
          else {
            await capture(job.size, poses[i], { variant: job.variant }, null, file);
            samples.push(file);
          }
        }
        if (job.id === "A20" && firstWeekFrames[job.level] && lightRig(job.variant) === "light") {
          await sharp(samples[firstWeekFrames[job.level]])
            .webp({ lossless: true })
            .toFile(path.join(appAssets, "S", "first_week_" + job.level + ".webp"));
        }
        const otherTier = job.tier === "M" ? "S" : "M";
        const other = [...samples];
        other[0] = other[count] = path.join(appAssets, otherTier, "A01_rest_pose.webp");
        const file = await writePerformance(
          name,
          job.size,
          [
            { label: "Zayt", samples, fps: 24 },
            { label: otherTier, samples: other, fps: 24 },
          ],
          poses.some((p) => p.sparkleCount > 0) ? poses : null,
        );
        byLighting.set(key, file);
      }
      for (const theme of job.variant ? [job.variant] : themes)
        entry(
          [job.tier, job.id + (job.level ? "_" + job.level : ""), theme],
          byLighting.get(key),
          Math.round((count * 1000) / 24),
        );
    }
  },
  path.join(scratch, "tools.json"),
);
const placeholder = await sharp(path.join(appAssets, "S/A01_rest_pose.webp"))
  .resize({ height: 96 })
  .webp({ quality: 90 })
  .toBuffer();
fs.writeFileSync(
  path.join(appAssets, "rest-placeholder.json"),
  JSON.stringify({ uri: "data:image/webp;base64," + placeholder.toString("base64") }) + "\n",
);
// Keep both reminder surfaces in the same pose with identical transparent margins.
for (const name of ["wave", "warm", "eager", "ready", "shimmer"]) {
  const foreground = await sharp(path.join(appAssets, "S", name + ".webp"))
    .trim({ background: "#00000000", threshold: 3 })
    .resize({ width: 174, height: 174, fit: "inside" })
    .png()
    .toBuffer();
  const icon = sharp({ create: { width: 192, height: 192, channels: 4, background: "#00000000" } }).composite([
    { input: foreground, gravity: "centre" },
  ]);
  await icon
    .clone()
    .webp({ lossless: true })
    .toFile(path.join(androidRes, "drawable-nodpi", "zayt_n_" + name + ".webp"));
  await icon.png().toFile(path.join(appAssets, "../../public/notification", "zayt-" + name + ".png"));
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
  "// Generated by zayt/rig/build.mjs from the 3D studio renders.\n" +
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
