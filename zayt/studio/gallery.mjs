import fs from "node:fs";
import path from "node:path";
import { out, studio, manifest, jobs, themes, posterName, save } from "./common.mjs";

const art = JSON.parse(fs.readFileSync(path.join(out, "art.json")));
const clips = jobs.map((j) => ({
  id: j.id,
  name: j.name,
  tier: j.tier,
  level: j.level,
  variant: j.variant,
  seconds: j.seconds,
  media: j.media,
  rest: j.tier + "/A01_rest_pose.webp",
  poster: Object.fromEntries(themes.map((t) => [t, "../../assets/zayt/" + art.stills[j.tier][posterName(j)][t]])),
  sheet: "contacts/" + [j.id, j.tier, j.level].filter(Boolean).join("-") + ".png",
}));
const assets = {
  poses: art.widgets,
  props: art.props,
  icons: Object.fromEntries(
    Object.entries(art.notifications).map(([name, file]) => [name, Object.fromEntries(themes.map((t) => [t, file]))]),
  ),
};
const template = fs.readFileSync(path.join(studio, "gallery-template.html"), "utf8");
save(
  path.join(out, "gallery.html"),
  template.replace(
    "/* STUDIO_DATA */",
    `const clips = ${JSON.stringify(clips)};\nconst assets = ${JSON.stringify(assets)};\nconst themes = ${JSON.stringify(manifest.themes)};`,
  ),
);
