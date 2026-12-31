// The same olive grove seen throughout the day. All drawing happens at build time.
// Keep the upper middle clear on the tile, and both text columns clear on wide layouts.
import path from "node:path";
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

function grove([top, horizon, far, middle, near, y, sky], wide) {
  const w = wide ? 1500 : 900,
    h = wide ? 600 : 900;
  const x = wide ? 0.505 : 0.867,
    r = wide ? 46 : 48;
  const night = sky === "moon",
    dark = night || sky === "sunset" || sky === "dim";
  const sunX = x * w,
    sunY = (!wide && night ? 0.13 : y) * h;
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
    ${dark && sky !== "dim" ? stars : ""}
    ${sky === "rays" ? `<g transform="translate(${sunX} ${sunY})" fill="#fff9cc" opacity=".25">${rays}</g>` : ""}
    ${disc(sunX, sunY, r * 4.3, "url(#aura)", 1)}
    ${disc(sunX, sunY, r * 1.36, light, 0.18)}
    ${disc(sunX, sunY, r, light, sky === "cloud" ? 0.45 : 1)}
    ${night ? disc(sunX - 11, sunY + 18, r * 0.17, "#f5dcaa", 0.44) + disc(sunX + 16, sunY - 16, r * 0.12, "#f5dcaa", 0.5) : ""}
    ${
      dark
        ? ""
        : `<g fill="white" opacity=".44" transform="scale(${w / 1000} ${h / 600})">
      <path d="M-25 118 Q21 98 43 107 Q90 58 132 105 Q164 95 198 118Z"/>
      <path d="M675 176 Q704 149 739 161 Q773 129 809 161 Q873 141 896 176Z"/>
    </g>`
    }
    ${hills}
    ${tree(0.109, 0.896, wide ? 0.56 : 0.93)}${tree(0.88, 0.84, wide ? 0.5 : 0.82)}${tree(0.946, 0.867, wide ? 0.75 : 1.01)}
    ${tree(0.22, 0.93, 0.39)}${tree(0.687, 0.826, 0.28)}${tree(0.314, 0.842, 0.25)}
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
