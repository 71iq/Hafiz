// The same olive grove seen throughout the day. All drawing happens at build time.
// Keep the upper middle clear on the tile, and both text columns clear on wide layouts.
import path from "node:path";
import { writeFile } from "node:fs/promises";
import { androidRes, sharp } from "../../zayt/studio/common.mjs";

const skies = {
  // Zenith, horizon, far ridge, terraces, foreground, sun height, sky feature.
  // Night-mode daylight keeps the same grove, white type and a moving, muted sun.
  dim_dawn: ["#261d48", "#704662", "#483252", "#36264c", "#211535", 0.59, "dim"],
  dim_morning: ["#10324e", "#39676c", "#305558", "#204450", "#132c3c", 0.34, "dim"],
  dim_day: ["#10426b", "#38607f", "#294863", "#203c5c", "#142a44", 0.14, "dim"],
  dim_golden: ["#442346", "#864834", "#623944", "#432539", "#2f1c30", 0.39, "dim"],
  dawn: ["#b9cde1", "#ffdfb9", "#d6a99b", "#aa8790", "#596076", 0.59, "sun"],
  morning: ["#afe2e6", "#fff0c1", "#c1c58e", "#8cad79", "#416953", 0.34, "sun"],
  day: ["#a2def7", "#fff3d5", "#a3c9bc", "#77aea0", "#337868", 0.14, "sun"],
  golden: ["#ffcd92", "#fff0bd", "#e6b572", "#b69655", "#58623b", 0.39, "sun"],
  dusk: ["#2c2054", "#d06357", "#823c58", "#502d4d", "#271f40", 0.635, "sunset"],
  night: ["#121c44", "#51437f", "#363263", "#262552", "#131835", 0.2, "moon"],
  midnight: ["#08142e", "#244368", "#1a3153", "#102743", "#09192f", 0.13, "moon"],
  dawn_rose: ["#efb4c7", "#ffe3b7", "#da9692", "#b76b78", "#692f53", 0.55, "sun"],
  sunrise: ["#ffd3bf", "#fff2b5", "#efbb74", "#bc905e", "#776344", 0.55, "rays"],
  radiant_high: ["#ffedaa", "#fffce2", "#f3cf7a", "#b49b5d", "#756532", 0.115, "rays"],
  radiant_late: ["#ffa767", "#ffe9ad", "#e9a969", "#b47941", "#7c4b26", 0.48, "rays"],
  dim_radiant_high: ["#312347", "#786033", "#534534", "#3a3031", "#282135", 0.115, "dim"],
  dim_radiant_late: ["#3a1d42", "#844025", "#563535", "#432a32", "#2f1e31", 0.48, "dim"],
  radiant: ["#ffe291", "#fff7cf", "#e4ba68", "#baa251", "#73622b", 0.225, "rays"],
  radiant_night: ["#191c40", "#79522d", "#4a3442", "#30273a", "#1a1831", 0.19, "moon"],
  milestone: ["#ffcd74", "#fff8d9", "#ffbd56", "#bd8b3c", "#765622", 0.24, "rays"],
  calm: ["#c9d6e2", "#f4f0dc", "#aec6bc", "#839f98", "#445f62", 0.29, "cloud"],
};

function grove([top, horizon, far, middle, near, y, sky], wide, phase, compact = false) {
  const w = compact ? 960 : wide ? 1500 : 900,
    h = compact ? 240 : wide ? 600 : 900;
  const x = wide ? 0.505 : 0.867,
    r = compact ? 16 : wide ? 46 : 48;
  const night = sky === "moon",
    dark = night || sky === "sunset" || sky === "dim";
  // Keep the arc between both reading directions on wide cards and clear
  // of the centered count and line on the square card.
  const sunX = (phase == null ? x : wide ? 0.403 + 0.194 * phase : 0.785 + 0.117 * phase) * w;
  // Short cards center-crop aggressively. Lower their arc so even the
  // highest sun clears the top edge on the 210 x 40 strip.
  const arc = (2 * (phase ?? 0.5) - 1) ** 2;
  const height = compact ? 0.26 + 0.13 * arc : wide ? 0.114 + 0.244 * arc : 0.114 + 0.065 * arc;
  const sunY = (phase == null ? (!wide && night ? 0.13 : y) : height) * h;
  const tree = (x, y, s) => `<use xlink:href="#tree" transform="translate(${x * w} ${y * h}) scale(${s})"/>`;
  const disc = (cx, cy, radius, fill, opacity) =>
    `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="${fill}" opacity="${opacity}"/>`;
  const rays = Array.from(
    { length: 16 },
    (_, i) => `<path transform="rotate(${i * 22.5})" d="M0 0L-92 -1100H92Z"/>`,
  ).join("");
  const stars = Array.from({ length: 59 }, (_, i) => {
    const u = (((Math.sin(i * 85 + 7) * 976.3) % 1) + 1) % 1,
      v = ((((Math.cos(i * 42) * 235.7) % 1) + 1) % 1) * 0.66;
    const size = i % 8 ? 1.9 : 4.4;
    return `<path transform="translate(${u * w} ${v * h}) scale(${size})" d="M0 -2Q.2 -.2 1.5 0Q.2 .2 0 2Q-.2 .2 -1.5 0Q-.2 -.2 0 -2" fill="#fff9d1" opacity=".58"/>`;
  }).join("");
  const light = night ? "#fff5d3" : dark ? "#ffb674" : "#ffffe7";
  const shift = phase == null ? 0 : 35 * Math.sin(Math.PI * (phase - 0.5));
  const clearance = wide ? 0.7 : 0.645;
  // A low ridge keeps the silhouette legible and leaves space for the count in either direction.
  const hills = `<g transform="translate(0 ${clearance * h}) scale(${w / 1000} ${((1 - clearance) * h) / 320})">
    <path fill="${far}" d="M0 32L66 -4L97 6L149 -18L272 41L362 18L412 45L492 12L548 47L617 11L645 20L721 -23L780 16L811 6L873 34L939 -12L1000 9V320H0Z"/>
    <path fill="${middle}" d="M0 65Q72 2 265 102T579 87T850 41T1000 25V320H0Z"/>
    <path fill="${far}" opacity=".65" d="M0 145Q120 13 370 119T710 105T1000 59V320H0Z"/>
    <path fill="${middle}" d="M0 121Q130 62 381 147T760 134T1000 107V320H0Z"/>
    <path fill="${near}" opacity=".27" d="M0 149Q233 123 426 202T800 187T1000 125V320H0Z"/>
    <path fill="${light}" opacity="${night ? 0.12 : 0.36}" d="M686 144Q448 159 622 196T570 320H418Q704 253 590 209T686 144Z"/>
    <path fill="${near}" d="M0 212Q237 155 445 320H0ZM1000 183Q874 141 581 320H1000Z"/>
  </g>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${w}" height="${h}">
    <defs>
      <linearGradient id="sky" x2="0" y2="1"><stop stop-color="${top}"/><stop offset=".76" stop-color="${horizon}"/></linearGradient>
      <radialGradient id="aura"><stop stop-color="${light}" stop-opacity="${night ? 0.37 : 0.85}"/><stop offset="1" stop-color="${light}" stop-opacity="0"/></radialGradient>
      <linearGradient id="veil" x2="0" y2="1"><stop stop-color="${dark ? "#13172f" : horizon}" stop-opacity="0"/><stop offset=".56" stop-color="${dark ? "#13172f" : horizon}" stop-opacity="${wide ? 0.52 : 0.07}"/><stop offset="1" stop-color="${dark ? "#13172f" : horizon}" stop-opacity="${wide ? 0.62 : 0.12}"/></linearGradient>
      <g id="tree" fill="${near}">
        <path d="M-13 2 Q-2 -16 -8 -34 Q-13 -50 -41 -70 L-12 -55 L-18 -90 L0 -57 L27 -85 L9 -46 L33 -55 L5 -30 Q1 -10 11 1Z"/>
        <path d="M-28 -53 Q-58 -47 -52 -70 Q-62 -90 -36 -94 Q-35 -114 -6 -109 Q9 -124 25 -105 Q43 -113 48 -91 Q70 -85 54 -68 Q59 -50 35 -54 Q23 -41 10 -59 Q-11 -45 -28 -53Z"/>
        <path fill="${middle}" opacity=".68" d="M-53 -77Q-55 -93 -36 -94Q-30 -113 -6 -109Q9 -124 25 -105Q43 -113 48 -91Q32 -100 19 -88Q8 -101 -9 -88Q-33 -100 -53 -77Z"/>
      </g>
    </defs>
    <rect width="100%" height="100%" fill="url(#sky)"/>
    ${dark && sky !== "dim" ? `<g transform="translate(${shift} 0)">${stars}</g>` : ""}
    ${sky === "rays" ? `<g transform="translate(${sunX} ${sunY})" fill="#fff9cc" opacity=".25">${rays}</g>` : ""}
    ${disc(sunX, sunY, r * 4.3, "url(#aura)", 1)}
    ${disc(sunX, sunY, r * 1.36, light, 0.18)}
    ${disc(sunX, sunY, r, light, sky === "cloud" ? 0.45 : 1)}
    ${night ? disc(sunX - (compact ? 4 : 11), sunY + (compact ? 6 : 18), r * 0.17, "#f5dcaa", 0.44) + disc(sunX + (compact ? 5 : 16), sunY - (compact ? 5 : 16), r * 0.12, "#f5dcaa", 0.5) : ""}
    ${
      dark
        ? ""
        : `<g fill="white" opacity=".44" transform="translate(${shift} 0) scale(${w / 1000} ${h / 600})">
      <path d="M-25 118 Q21 98 43 107 Q90 58 132 105 Q164 95 198 118Z"/>
      <path d="M675 176 Q704 149 739 161 Q773 129 809 161 Q873 141 896 176Z"/>
    </g>`
    }
    ${hills}
    ${tree(0.109, 0.896, compact ? 0.24 : wide ? 0.56 : 0.93)}${tree(0.88, 0.84, compact ? 0.22 : wide ? 0.5 : 0.82)}${tree(0.946, 0.867, compact ? 0.31 : wide ? 0.75 : 1.01)}
    ${tree(0.22, 0.93, compact ? 0.16 : 0.39)}${tree(0.687, 0.826, compact ? 0.13 : 0.28)}${tree(0.314, 0.842, compact ? 0.11 : 0.25)}
    <rect width="100%" height="100%" fill="url(#veil)"/>
  </svg>`;
}
for (const [name, theme] of Object.entries(skies)) {
  for (const wide of [false, true]) {
    const file = path.join(androidRes, "drawable-nodpi", `hafiz_widget_scene_${name}_${wide ? "wide" : "sq"}.webp`);
    await sharp(Buffer.from(grove(theme, wide)))
      .webp({ quality: 93, effort: 5 })
      .toFile(file);
  }
}

// Pre-render an arc rather than duplicating a day of full timeline entries.
// Each palette stop specifies the sky, horizon and three layers of the grove.
const colors = (name) => skies[name].slice(0, 5);
const palettes = {
  sun: [
    [0, colors("sunrise")],
    [3, colors("morning")],
    [11, colors("day")],
    [16, ["#91cde9", "#fff0db", "#a4b9a6", "#739d88", "#375f5f"]],
    [20, colors("golden")],
    [23, ["#f9a6a4", "#ffe6b7", "#e19885", "#b77c62", "#73463e"]],
  ],
  dimSun: [
    [0, colors("dim_dawn")],
    [4, colors("dim_morning")],
    [11, colors("dim_day")],
    [17, ["#20395f", "#625473", "#413361", "#342c4e", "#211737"]],
    [21, colors("dim_golden")],
    [23, ["#391937", "#944045", "#6a2d44", "#402032", "#29142c"]],
  ],
  goldSun: [
    [0, ["#ffbc80", "#fff3cd", "#f6ab57", "#d8954a", "#966035"]],
    [5, colors("radiant")],
    [11, colors("radiant_high")],
    [19, colors("radiant_late")],
    [23, ["#f89e89", "#ffde96", "#d88959", "#b05c40", "#723832"]],
  ],
  dimGoldSun: [
    [0, ["#491d35", "#825138", "#613440", "#47222a", "#321b27"]],
    [11, colors("dim_radiant_high")],
    [20, colors("dim_radiant_late")],
    [23, ["#411731", "#8d3a31", "#652033", "#41202d", "#321829"]],
  ],
  moon: [
    [0, colors("dusk")],
    [3, colors("night")],
    [11, colors("midnight")],
    [16, ["#101735", "#253654", "#27305a", "#161e44", "#0b1530"]],
    [21, colors("dim_dawn")],
    [23, ["#362449", "#96545e", "#553555", "#3b2445", "#271735"]],
  ],
  goldMoon: [
    [0, ["#482543", "#9a5035", "#723946", "#51263b", "#361e30"]],
    [5, colors("radiant_night")],
    [11, ["#101834", "#4d392c", "#433031", "#281924", "#140e1d"]],
    [19, colors("radiant_night")],
    [23, ["#3a273e", "#925239", "#6c453d", "#442333", "#241a2a"]],
  ],
};

function palette(stops, i) {
  const right = stops.findIndex(([end]) => i <= end);
  if (!right) return stops[0][1];
  const [start, a] = stops[right - 1],
    [end, b] = stops[right];
  const t = (i - start) / (end - start);
  return a.map((from, layer) => {
    const channel = (hex, at) => parseInt(hex.slice(at, at + 2), 16);
    return (
      "#" +
      [1, 3, 5]
        .map((at) =>
          Math.round(channel(from, at) * (1 - t) + channel(b[layer], at) * t)
            .toString(16)
            .padStart(2, "0"),
        )
        .join("")
    );
  });
}

// Typed resource references keep the release shrinker from dropping a frame.
// Only the selected pair of images is passed to the launcher.
const registry = [
  "// Generated by scripts/widget-zayt/skies.mjs.",
  "package com.anonymous.hafiz.widget",
  "",
  "import com.anonymous.hafiz.R.drawable",
  "",
  "internal object GroveImages {",
  "  class Crops(val square: Int, val wide: Int, val compact: Int)",
];
for (const [name, stops] of Object.entries(palettes)) {
  registry.push("", "  val " + name + " = arrayOf(");
  for (let i = 0; i < 24; i++) {
    const stem = "hafiz_grove_" + name.toLowerCase() + "_" + String(i).padStart(2, "0");
    const feature = name.toLowerCase().endsWith("moon")
      ? "moon"
      : name.startsWith("dim")
        ? "dim"
        : name === "goldSun" || i < 2
          ? "rays"
          : "sun";
    for (const crop of ["sq", "wide", "compact"]) {
      const svg = grove([...palette(stops, i), 0, feature], crop !== "sq", i / 23, crop === "compact");
      const file = path.join(androidRes, "drawable-nodpi", stem + "_" + crop + ".webp");
      await sharp(Buffer.from(svg)).webp({ quality: 91, effort: 5 }).toFile(file);
    }
    registry.push(`    Crops(drawable.${stem}_sq, drawable.${stem}_wide, drawable.${stem}_compact),`);
  }
  registry.push("  )");
}
registry.push("}", "");
await writeFile(path.join(androidRes, "../java/com/anonymous/hafiz/widget/GroveImages.kt"), registry.join("\n"));
