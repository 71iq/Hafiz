import fs from "node:fs";
import path from "node:path";
import { camera } from "./capture.mjs";
import { stillPose, stillNames, sample } from "./poses.mjs";
import { appAssets, androidRes, cache, out, manifest, themes, save, json, sharp, select } from "./common.mjs";

const dir = path.join(cache, "v5", "art"),
  android = path.join(androidRes, "drawable-nodpi");
const index = { widgets: {}, props: {}, notifications: {}, stills: {}, poses: {} };
const prefix = "hafiz_widget_zayt_",
  extension = ".webp";
const drawable = (name) => path.join(android, name + extension);
const relative = (file) => path.relative(out, file);
const options = { lossless: true, effort: 3 };
const widgetSize = [600, 720];
const artNames = [...stillNames, "glow_halo", "open_halo", "warm_halo"];
function widgetPose(name) {
  if (stillNames.includes(name)) return stillPose(name);
  const p = stillPose(name.replace("_halo", ""));
  p.halo = 0.86;
  p.glow = Math.max(0.36, p.glow);
  return p;
}
// The old APK's state vocabulary remains loadable during the engagement migration.
const legacy = {
  impatient: "antsy",
  worried: "eager",
  anxious: "eager",
  panicked: "ready",
  relieved: "shimmer",
  lonely: "warm",
  fretful: "warm",
  nervous: "eager",
  frantic: "ready",
};
function loopPose(name, i) {
  const p = widgetPose(name);
  const lift = [0, 0.035, 0.16, 0.045][i];
  p.root[1] += lift;
  p.twig += [0, 6, -9, 4][i];
  p.leaf += [0, 6, -19, 12][i];
  p.leafFollower += [0, 3, -9, 15][i];
  if (name === "antsy") p.kick[0] += [0, -0.35, 0.16, -0.17][i];
  else {
    p.height += [0, -0.04, 0.036, -0.025][i];
    p.width = 1 / Math.sqrt(p.height);
  }
  return p;
}
await camera(async (capture) => {
  const memo = new Map();
  async function picture(size, pose, variant, prop) {
    const key = JSON.stringify([size, pose, variant, prop]);
    if (memo.has(key)) return memo.get(key);
    const file = path.join(dir, String(memo.size) + ".png");
    await capture(size, pose, { variant, prop }, null, file);
    const data = await sharp(file).webp(options).toBuffer();
    memo.set(key, data);
    return data;
  }
  // Each named pose has a static Metro asset. S/M/L posters can retain a
  // meaningful state under reduced motion while all animated files meet at A01.
  for (const tier of Object.keys(manifest.tiers)) {
    index.stills[tier] = {};
    const names =
      tier === "S" ? stillNames : tier === "M" ? ["rest", "wave", "warm", "shimmer", "glow"] : ["rest", "wave"];
    for (const name of names) {
      const p = stillPose(name),
        themed = p.halo > 0 || p.sparkleCount > 0;
      const files = {};
      for (const theme of themes) {
        const variant = themed ? theme : null;
        const file = name === "rest" ? "A01_rest_pose.webp" : name + (themed ? "_" + theme : "") + ".webp";
        files[theme] = tier + "/" + file;
        if (name !== "rest")
          save(path.join(appAssets, tier, file), await picture(manifest.tiers[tier].canvas_px, p, variant));
      }
      index.stills[tier][name] = files;
    }
  }
  for (const name of artNames) {
    const p = widgetPose(name),
      themed = p.halo > 0 || p.sparkleCount > 0;
    index.poses[name] = p;
    index.widgets[name] = {};
    for (const theme of themes) {
      const baseTheme = name.endsWith("_halo") ? "amoled" : "light";
      const suffix = themed && theme !== baseTheme ? "_" + theme : "";
      const file = drawable(prefix + name + suffix);
      save(file, await picture(widgetSize, p, themed ? theme : null));
      index.widgets[name][theme] = relative(file);
    }
  }
  for (const name of [
    "rest",
    "warm",
    "wave",
    "glow",
    "open",
    "glow_halo",
    "open_halo",
    "warm_halo",
    "sit",
    "sit_halo",
  ]) {
    const p = widgetPose(name);
    p.face.eyeOpen = 0.025;
    p.face.eyeArc = 0;
    save(drawable(prefix + name + "_blink"), await picture(widgetSize, p, name.endsWith("_halo") ? "amoled" : null));
    index.poses[name + "_blink"] = p;
  }
  for (const name of ["eager", "antsy", "warm"]) {
    const count = name === "warm" ? 2 : 4;
    for (let i = 0; i < count; i++) {
      const p = loopPose(name, name === "warm" ? 2 * i : i);
      const key = name + "_loop_" + String(i).padStart(2, "0");
      save(drawable(prefix + key), await picture(widgetSize, p, null));
      index.poses[key] = p;
    }
  }
  // An old timeline can still request any of these keys. Its still and all
  // the frames in its native frame list use the new, cheerful pose family.
  for (const file of fs.readdirSync(android)) {
    const match = /^hafiz_widget_zayt_(\w+?)(_halo)?(?:_loop_(\d\d))?\.webp$/.exec(file);
    if (!match || !Object.hasOwn(legacy, match[1])) continue;
    const name = legacy[match[1]],
      frame = match[3];
    const p = frame === undefined ? widgetPose(name) : loopPose(name, Number(frame));
    if (match[2]) {
      p.halo = 0.82;
      p.glow = Math.max(0.32, p.glow);
    }
    save(path.join(android, file), await picture(widgetSize, p, match[2] ? "amoled" : null));
    index.poses[file.slice(prefix.length, -extension.length)] = p;
  }
  // The launcher one-shots keep their registered timing and meet A01 at both ends.
  for (const [name, id] of [
    ["done", "A06"],
    ["done_halo", "A06"],
    ["turn", "A07"],
  ]) {
    const clip = name === "turn" ? "milestone" : name;
    const xml = fs.readFileSync(path.join(androidRes, "drawable", "hafiz_widget_anim_" + clip + ".xml"), "utf8");
    const milliseconds = [...xml.matchAll(/android:duration="(\d+)"/g)].map((m) => Number(m[1]));
    const total = milliseconds.reduce((sum, n) => sum + n, 0),
      job = select([id]).find((j) => j.tier === "S");
    let time = 0;
    for (let i = 0; i < milliseconds.length; i++) {
      const pose = sample(job, i === milliseconds.length - 1 ? job.seconds : (job.seconds * time) / total);
      if (name === "done_halo") pose.halo = 0.56 * pose.face.joy;
      const file = prefix + name + "_" + String(i).padStart(2, "0");
      save(drawable(file), await picture([400, 480], pose, name === "done" ? "beige" : "amoled"));
      index.poses[file.slice(prefix.length)] = pose;
      time += milliseconds[i];
    }
  }
  for (const name of ["wave", "warm", "eager", "ready", "shimmer"]) {
    const file = drawable("zayt_n_" + name);
    const foreground = await sharp(drawable(prefix + name))
      .trim({ background: "#00000000", threshold: 3 })
      .resize({ width: 174, height: 174, fit: "inside" })
      .png()
      .toBuffer();
    save(
      file,
      await sharp({ create: { width: 192, height: 192, channels: 4, background: "#00000000" } })
        .composite([{ input: foreground, gravity: "centre" }])
        .webp(options)
        .toBuffer(),
    );
    index.notifications[name] = relative(file);
  }
  for (const [i, name] of [...manifest.growth_props, "month_ring"].entries()) {
    index.props[name] = {};
    for (const theme of themes) {
      const file = name === "month_ring" ? "hafiz_widget_month_ring" : "hafiz_widget_prop_t" + (i + 1) + "_" + name;
      const filename = file + (theme === "light" ? "" : "_" + theme) + extension;
      const data = await picture([320, 272], stillPose("rest"), theme, name);
      save(path.join(android, filename), data);
      if (name !== "month_ring") save(path.join(appAssets, "props", filename), data);
      index.props[name][theme] = relative(path.join(android, filename));
    }
  }
});
json(path.join(out, "art.json"), index);
console.log("Wrote widget poses, notification icons, scene props, month marks and app stills.");
