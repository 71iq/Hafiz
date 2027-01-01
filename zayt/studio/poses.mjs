// Coordinates are in drop-model units. Y points up. Left in these arrays is the
// viewer's left (Zayt's right). Spin, lean and roll use radians; joints use degrees.
const pi = Math.PI,
  rad = pi / 180;
const clamp = (x) => Math.max(0, Math.min(1, x));
const phase = (t, a, b) => clamp((t - a) / (b - a));
const ease = (t, a, b) => (1 - Math.cos(pi * phase(t, a, b))) / 2;
const accent = (t, a, b, c, d) => ease(t, a, b) * (1 - ease(t, c, d));
const mix = (a, b, k) => a + (b - a) * k;
function keys(t, points) {
  for (let i = 1; i < points.length; i++) {
    const [end, value] = points[i],
      [start, before] = points[i - 1];
    if (t <= end) return mix(before, value, ease(t, start, end));
  }
  return points.at(-1)[1];
}

export function rest() {
  return {
    root: [0, 0, 0],
    height: 1,
    width: 1,
    pressure: 0,
    bend: 0,
    size: 1,
    sit: 0,
    feet: 0,
    kick: [0, 0],
    spin: 0,
    lean: 0,
    roll: 0,
    arms: [29, 29],
    wrists: [0, 0],
    reach: 0,
    chest: 0,
    cheeks: 0,
    palmX: 0.48,
    palmY: 0.85,
    fullness: 1,
    sweat: 0,
    surprise: 0,
    spray: 0,
    scatter: 0,
    bead: [1.33, 1.55, 0],
    heart: [-1.1, 2.03, 0],
    twig: 0,
    twirl: 0,
    leaf: 0,
    leafFollower: 0,
    glow: 0,
    fillHeight: 3.2,
    sweep: -2,
    sweepGain: 1,
    halo: 0,
    burst: 0,
    sparkleCount: 0,
    crown: 0,
    motes: [],
    drift: 0,
    opacity: 1,
    face: {
      joy: 0,
      eyeArc: 0,
      wink: 0,
      eyeOpen: 1,
      eyeScale: 1,
      gaze: 0,
      eyeY: 0,
      browHeight: 0,
      browTilt: 0,
      browLift: 0,
      mouthCurve: 0.45,
      smile: 1,
      roundMouth: 0,
      tremble: 0,
      blush: 0.5,
      highlight: 1,
      emphasis: 0,
      sclera: 0,
      wet: 0,
      squeeze: 0,
      clench: 0,
      gape: 0,
    },
  };
}

function stretch(p, amount) {
  p.height += amount;
  p.width = 1 / Math.sqrt(p.height);
}
function happy(p, mouth, eyes = mouth) {
  p.face.joy = mouth;
  p.face.eyeArc = eyes;
  p.face.browHeight = 0.075 * mouth;
  p.face.mouthCurve = 0.45 + 0.55 * mouth;
}
function blink(p, t, start, hold = 0.035) {
  p.face.eyeOpen = 1 - 0.98 * accent(t, start, start + 0.07, start + 0.07 + hold, start + 0.18 + hold);
}
function openArms(p, left, right, amount) {
  p.arms = [mix(29, left, amount), mix(29, right, amount)];
  p.reach = amount;
}
// Secondary joints cross their neutral positions at different times on the rebound.
function foliage(p, t, curve) {
  p.twig += 0.28 * curve(t);
  p.leaf += 0.84 * curve(t - 0.022);
  p.leafFollower += 0.72 * curve(t - 0.072);
}

function hop(p, t, lift = 0.34, air = 0.34, prep = 0.15, compression = 0.14) {
  const land = prep + air,
    u = phase(t, prep, land);
  p.root[1] += 4 * lift * u * (1 - u);
  stretch(
    p,
    keys(t, [
      [0, 0],
      [prep * 0.78, -compression],
      [prep + 0.048, compression * 0.92],
      [prep + air * 0.48, -0.034],
      [land - 0.018, 0.055],
      [land + 0.048, -compression],
      [land + 0.14, compression * 0.38],
      [land + 0.22, -compression * 0.13],
      [land + 0.32, 0],
    ]),
  );
  const tuck = Math.sin(pi * u);
  p.kick[0] += 0.77 * tuck;
  p.kick[1] += 0.48 * tuck;
  foliage(p, t, (s) =>
    keys(s, [
      [0, 0],
      [prep, 12],
      [prep + air * 0.36, -29],
      [land - 0.025, 5],
      [land + 0.065, 28],
      [land + 0.17, -11],
      [land + 0.29, 4],
      [land + 0.4, 0],
    ]),
  );
}
function wave(p, t, length) {
  const u = t / length,
    lift = accent(u, 0, 0.21, 0.76, 1);
  const wag = Math.sin(2 * pi * (u - 0.2) * 3) * lift;
  p.arms[0] += 115 * lift + 14 * wag;
  p.wrists[0] = 25 * wag + 8 * lift;
  p.arms[1] += 27 * lift;
  p.reach = lift;
  p.lean += rad * (3.5 * lift + 2.8 * wag);
  p.face.gaze = -0.046 * lift;
  p.twig += 4 * wag;
  p.leaf += 8 * Math.sin(2 * pi * (u - 0.24) * 3) * lift;
}
function lightBand(p, t, a, b) {
  if (t >= a && t < b) p.sweep = mix(-0.5, 3.35, phase(t, a, b));
}
function burst(p, t, start, end, count) {
  p.burst = phase(t, start, end);
  p.sparkleCount = count;
}
function milestone(p, t, juz) {
  const launch = juz ? 0.5 : 0.32,
    apex = juz ? 1.03 : 0.74;
  const land = juz ? 1.58 : 1.16,
    air = land - launch,
    u = phase(t, launch, land);
  const height = juz ? 0.94 : 0.81,
    winding = accent(t, 0.025, launch - 0.045, launch - 0.035, launch + 0.13);
  p.root[1] = 4 * height * u * (1 - u);
  p.root[0] = 0.16 * Math.sin(2 * pi * u);
  // Counter-turn before takeoff, a fast middle, then a sustained frontal silhouette.
  p.spin = 2 * pi * ease(t, launch + 0.012, apex) - 0.35 * winding;
  p.lean = rad * (-6 * winding + 7 * Math.sin(2 * pi * u));
  stretch(
    p,
    keys(t, [
      [0, 0],
      [launch - 0.058, -0.185],
      [launch + 0.054, 0.17],
      [apex - 0.1, juz ? -0.115 : -0.08],
      [apex + 0.14, -0.068],
      [land - 0.036, 0.105],
      [land + 0.055, -0.18],
      [land + 0.165, 0.065],
      [land + 0.27, -0.027],
      [land + 0.45, 0],
    ]),
  );
  const tuck = Math.sin(pi * u);
  p.kick = [tuck * 1.25, tuck * 0.72];
  const cheer = accent(t, apex - 0.2, apex + 0.015, apex + 0.18, land + 0.49);
  const rightCheer = accent(t, apex - 0.14, apex + 0.07, apex + 0.22, land + 0.61);
  p.arms = [29 + 111 * cheer - 10 * winding, 29 + 97 * rightCheer + 7 * winding];
  p.wrists = [-16 * cheer, -10 * rightCheer];
  p.reach = Math.max(cheer, rightCheer);
  foliage(p, t, (s) =>
    keys(s, [
      [0, 0],
      [launch - 0.04, 10],
      [launch + 0.1, -43],
      [apex, -32],
      [apex + 0.2, -18],
      [land - 0.02, -10],
      [land + 0.075, 33],
      [land + 0.2, -15],
      [land + 0.36, 6],
      [land + 0.56, 0],
    ]),
  );
  const grin = accent(t, apex - 0.13, apex, land + 0.29, land + 0.62);
  happy(p, grin, accent(t, apex - 0.08, apex + 0.02, land + 0.26, land + 0.43));
  p.face.eyeY = 0.035 * winding;
  const peak = land + 0.11;
  p.glow = ease(t, 0.06, peak) * (1 - ease(t, peak + 0.23, juz ? 3.72 : 2.68));
  p.fillHeight = mix(-0.32, 3.2, ease(t, 0.08, peak));
  p.halo = accent(t, apex, peak, peak + 0.08, peak + 0.64);
  burst(p, t, land + 0.015, land + 0.78, juz ? 8 : 7);
  if (juz) {
    hop(p, t - (land + 0.1), 0.39, 0.41, 0.12, 0.075);
    p.arms[0] += 40 * accent(t, 1.7, 1.92, 2.21, 2.68);
    p.arms[1] += 54 * accent(t, 1.73, 1.98, 2.24, 2.76);
    p.motes = Array.from({ length: 5 }, (_, i) => phase(t, 2.22 + i * 0.091, 2.96 + i * 0.091));
  }
  blink(p, t, juz ? 3.43 : 2.37, 0.055);
}
// Sample a damped response to the last fraction of a second. Each frame can
// be scrubbed independently, including the sparse launcher and reduced-motion poses.
function settleOil(p, at, t, end) {
  if (t <= 0 || t >= end) return p;
  const dt = 1 / 60;
  const start = at(Math.max(0, t - 24 * dt));
  let height = start.height,
    tilt = start.lean,
    vertical = 0,
    angular = 0;
  for (let i = 23; i >= 0; i--) {
    const input = i === 0 ? p : at(Math.max(0, t - i * dt));
    vertical += (480 * (input.height - height) - 26 * vertical) * dt;
    angular += (260 * (input.lean - tilt) - 16 * angular) * dt;
    height += vertical * dt;
    tilt += angular * dt;
  }
  const settle = 1 - ease(t, end - 0.18, end);
  p.pressure = 0.19 * Math.tanh((at(0).height - height) * 5.6) * settle;
  p.bend = 0.16 * Math.tanh((p.lean - tilt) * 14) * settle;
  p.leafFollower += 56 * p.bend;
  return p;
}

export function sample(job, t) {
  const p = actionPose(job, t);
  // The exact hold frames of an authored bridge must match their posters.
  return job.from ? p : settleOil(p, (time) => actionPose(job, time), t, job.seconds);
}

function actionPose(job, t) {
  const p = rest();
  if (!t || t >= job.seconds || !job.seconds) return p;
  if (job.id === "A07week") {
    milestone(p, t, false);
    // The bead from day one turns to a heart as the seven sparks settle.
    const catchIt = accent(t, 1.38, 1.85, 2.37, 2.84);
    p.chest = catchIt;
    p.heart = [-1.03, 1.65 + 1.29 * ease(t, 1.61, 2.84), 0.32 * accent(t, 1.65, 1.98, 2.44, 2.81)];
    p.face.eyeArc = Math.max(p.face.eyeArc, accent(t, 1.73, 1.96, 2.25, 2.52));
    p.face.blush += 0.38 * catchIt;
    p.lean += 4 * rad * catchIt;
    p.glow += 0.25 * catchIt;
  } else if (job.id === "A07" || job.id === "A15") milestone(p, t, job.id === "A15");
  else perform(p, job, t);
  return p;
}
// The same poses drive the widget, static cards and the keyed transitions.
// Short gestures shared by Home and the launcher. Keep the silhouette legible in a still.
export const routineNames = [
  "playful",
  "droopy",
  "peeking",
  "uneasy",
  "hourglass",
  "braced",
  "jolted",
  "dashing",
  "frazzled",
];
export const practiceNames = [
  "attentive",
  "focused",
  "sleepy",
  "content",
  "worried",
  "anxious",
  "panicked",
  "hopeful",
  "curious",
  "bashful",
  "balance",
  "proud",
  "cherish",
  "wistful",
  "startled",
  "flustered",
  ...routineNames,
];
export const stillNames = [
  "rest",
  "wave",
  "warm",
  "open",
  "glow",
  "eager",
  "bounce_up",
  "lean_in",
  "antsy",
  "ready",
  "sit",
  "sit_halo",
  "shimmer",
  "shimmer_halo",
  "milestone",
];
// Posters preserve the key gesture even when motion is disabled. The loop itself
// starts in anticipation and ends on that same frame.
const posterTimes = { playful: 10 / 12, droopy: 7 / 12, hourglass: 21 / 24, braced: 7 / 12, jolted: 8 / 12 };
export function practicePoster(name, start = stillPose(name)) {
  return Object.hasOwn(posterTimes, name) ? gesture(name, posterTimes[name]) : start;
}

export function stillPose(name) {
  if (Object.hasOwn(posterTimes, name)) return gesture(name, 0);
  const p = rest();
  if (["wistful", "anxious", "startled", "panicked", "flustered"].includes(name)) p.face.eyeScale = 1.05;
  switch (name) {
    case "rest":
      break;
    case "peeking":
      p.cheeks = 1;
      p.palmX = 0.38;
      p.palmY = 1.19;
      p.lean = -7 * rad;
      p.root = [-0.11, 0.04, 0];
      p.fullness = 1.1;
      p.twig = 11;
      Object.assign(p.face, {
        eyeOpen: 1.05, eyeY: 0.11, wet: 0.69, browHeight: 0.11, browTilt: -0.104,
        smile: -0.77, mouthCurve: -0.65, emphasis: 1,
      });
      break;
    case "uneasy":
      // Half a step forward, then a second thought.
      p.spin = -0.23;
      p.lean = -9 * rad;
      p.root = [-0.14, 0.033, 0];
      p.arms = [95, 33];
      p.wrists[0] = -36;
      p.reach = 0.74;
      p.kick[1] = 0.91;
      p.twig = 24;
      Object.assign(p.face, {
        eyeY: 0.025, gaze: 0.085, eyeOpen: 0.9, browLift: 0.093, browTilt: -0.084,
        browHeight: 0.018, roundMouth: 0.88, gape: 0.08, smile: -0.47, emphasis: 0.92,
      });
      break;
    case "dashing":
      p.trails = dashTrails(0);
      p.size = 0.91;
      // A long stride, a trailing hand, and a sprig swept back by the rush.
      p.lean = -17 * rad;
      p.root = [-0.278, 0.163, 0];
      p.kick = [0.95, 0.22];
      p.spin = 0.22;
      p.twig = 55;
      p.leaf = 30;
      p.spray = 1.04;
      openArms(p, 105, 35, 0.97);
      p.wrists = [19, 35];
      stretch(p, -0.066);
      Object.assign(p.face, {
        emphasis: 1, eyeScale: 1.09, eyeY: 0.086, sclera: 0.95, gaze: 0.075,
        browHeight: 0.15, browTilt: -0.113, roundMouth: 1, gape: 1.37, smile: 0, blush: 0.64,
      });
      break;
    case "frazzled":
      p.cheeks = 1;
      p.palmX = 0.69;
      p.palmY = 1.32;
      p.sweat = 1.09;
      p.spray = 0.76;
      p.surprise = 1.12;
      p.feet = 0.8;
      p.sit = 0.41;
      p.twig = -24;
      p.leafFollower = -28;
      stretch(p, -0.129);
      Object.assign(p.face, {
        emphasis: 1, eyeScale: 1.14, squeeze: 1, eyeY: 0.105, browHeight: 0.056,
        browTilt: -0.087, clench: 1, smile: 0, mouthCurve: 1, blush: 1,
      });
      break;
    case "bashful":
      p.cheeks = 1;
      p.lean = 5 * rad;
      p.root[1] = 0.022;
      p.leaf = -14;
      p.twig = -9;
      p.face.browHeight = 0.088;
      p.face.gaze = 0.052;
      p.face.eyeY = 0.059;
      p.face.mouthCurve = -0.7;
      p.face.blush = 1;
      p.palmX = 0.49;
      p.palmY = 1.22;
      p.fullness = 1.17;
      p.face.emphasis = 0.94;
      p.face.browTilt = -0.043;
      stretch(p, -0.068);
      break;
    case "balance":
      openArms(p, 48, 107, 1);
      p.bead = [1.367, 1.616, 0.173];
      p.face.gaze = 0.088;
      p.face.eyeY = 0.051;
      p.face.browLift = 0.065;
      p.face.browHeight = 0.088;
      p.face.emphasis = 0.8;
      p.face.joy = 0.6;
      p.leafFollower = -17;
      p.kick[0] = 0.51;
      break;
    case "proud":
      openArms(p, 38, 157, 1);
      p.wrists[1] = -18;
      p.kick[1] = 0.68;
      p.lean = -5 * rad;
      p.root[1] = 0.025;
      p.face.wink = 1;
      p.face.emphasis = 1;
      p.face.eyeY = 0.041;
      p.face.blush = 1;
      p.fullness = 1.064;
      happy(p, 0.97, 0);
      p.twig = 10;
      break;
    case "cherish":
      p.heart = [-1.109, 2.22, 0.32];
      p.face.emphasis = 1;
      p.face.eyeY = 0.06;
      p.face.gaze = -0.075;
      p.face.browHeight = 0.092;
      p.face.blush = 0.89;
      p.face.joy = 0.77;
      p.lean = 3 * rad;
      openArms(p, 142, 37, 1);
      p.kick[0] = 0.38;
      break;
    case "wistful":
      // The palms frame a small frown. The gaze stays up even in a still.
      p.cheeks = 1;
      p.palmX = 0.19;
      p.palmY = 0.617;
      p.lean = rad * -3;
      p.twig = -31;
      p.leaf = -18;
      p.leafFollower = -7;
      p.root[1] = 0.031;
      p.sit = 0.52;
      p.feet = 0.79;
      stretch(p, -0.127);
      p.fullness = 1.17;
      Object.assign(p.face, {
        emphasis: 1,
        eyeY: 0.085,
        eyeOpen: 1.17,
        wet: 1,
        browHeight: 0.129,
        browTilt: -0.166,
        smile: -1.06,
        mouthCurve: -0.44,
        blush: 0.81,
      });
      break;
    case "startled":
      p.surprise = 1;
      p.fullness = 1.065;
      p.lean = rad * 8;
      p.root = [0.12, 0.05, 0];
      p.kick = [0.74, 0.13];
      p.twig = 17;
      p.leafFollower = -25;
      p.chest = 1;
      p.arms[1] = 136;
      p.wrists[1] = 28;
      Object.assign(p.face, {
        emphasis: 1,
        eyeY: 0.042,
        eyeOpen: 1.03,
        sclera: 0.36,
        gaze: -0.064,
        browHeight: 0.104,
        browTilt: -0.075,
        browLift: -0.105,
        smile: 0,
        roundMouth: 1,
        gape: 0.36,
        blush: 0.05,
      });
      break;
    case "flustered":
      p.spray = 1;
      p.fullness = 1.014;
      openArms(p, 154, 149, 1);
      p.wrists = [37, 19];
      p.lean = -4 * rad;
      p.root = [-0.112, 0.076, 0];
      p.twig = 25;
      p.leaf = 6;
      p.leafFollower = -37;
      p.kick = [0.23, 0.82];
      stretch(p, -0.097);
      Object.assign(p.face, {
        emphasis: 1,
        squeeze: 1,
        eyeY: 0.122,
        browHeight: 0.041,
        browTilt: 0.084,
        smile: 0,
        roundMouth: 1,
        gape: 1.59,
        blush: 1,
      });
      break;
    case "hopeful":
      // Weight on the front foot, the first breath of a stretch.
      openArms(p, 61, 74, 0.94);
      p.kick[1] = 0.43;
      p.lean = 3.2 * rad;
      p.twig = 7;
      p.leaf = 13;
      p.face.browHeight = 0.096;
      p.face.browTilt = -0.033;
      p.face.eyeOpen = 1.075;
      p.face.eyeY = 0.059;
      p.face.emphasis = 0.75;
      p.face.joy = 0.59;
      p.face.blush = 0.78;
      break;
    case "curious":
      // Hold the head tilt in silhouette, even when the launcher stops motion.
      p.lean = -10 * rad;
      p.root = [-0.12, 0.044, 0];
      p.spin = 0.075;
      p.twig = -13;
      p.leafFollower = -11;
      p.kick[0] = 0.44;
      openArms(p, 105, 41, 0.95);
      p.wrists[0] = 24;
      p.face.browHeight = 0.038;
      p.face.browLift = -0.121;
      p.face.emphasis = 0.84;
      p.face.eyeY = 0.026;
      p.face.gaze = -0.054;
      p.face.smile = 0.56;
      p.face.mouthCurve = -0.65;
      break;
    case "attentive":
      p.face.smile = 0.06;
      p.face.eyeY = 0.025;
      p.face.browHeight = 0.038;
      p.face.gaze = -0.035;
      p.lean = 2.5 * rad;
      p.twig = -8;
      break;
    case "focused":
      p.face.smile = 0;
      p.face.emphasis = 0.66;
      p.face.browTilt = 0.036;
      p.face.eyeOpen = 0.89;
      p.face.gaze = 0.042;
      p.lean = -4 * rad;
      p.leaf = 12;
      p.kick[1] = 0.31;
      openArms(p, 42, 65, 0.84);
      break;
    case "sleepy":
      Object.assign(p, stillPose("sit"));
      p.face.emphasis = 0.91;
      p.face.eyeOpen = 0.32;
      p.face.browTilt = -0.064;
      p.face.browHeight = -0.09;
      p.face.smile = 0.55;
      p.face.eyeY = -0.035;
      p.twig = -36;
      p.leaf = -14;
      p.leafFollower = 8;
      break;
    case "content":
      openArms(p, 38, 43, 0.78);
      p.chest = 1;
      p.lean = 3 * rad;
      p.face.eyeArc = 1;
      p.face.emphasis = 1;
      p.fullness = 1.09;
      p.face.blush = 1;
      p.face.mouthCurve = 1.07;
      p.glow = 0.37;
      p.leaf = 6;
      break;
    case "worried":
      // A slumped sprig and a sideways check, one hand across the chest.
      p.lean = rad * 8;
      p.root = [0.105, 0.043, 0];
      p.twig = -37;
      p.leaf = -26;
      p.leafFollower = -12;
      p.chest = 0.77;
      p.arms[1] = 11;
      p.fullness = 1.12;
      stretch(p, -0.091);
      Object.assign(p.face, {
        emphasis: 1,
        eyeY: 0.019,
        eyeOpen: 0.89,
        gaze: -0.056,
        browHeight: -0.028,
        browTilt: -0.115,
        smile: -1.09,
        blush: 0.21,
      });
      break;
    case "anxious":
      p.sweat = 1;
      p.fullness = 1.112;
      p.lean = rad * -6;
      p.twig = -21;
      p.root = [-0.096, 0.017, 0];
      p.kick = [0, 0.81];
      p.arms = [26, 18];
      p.wrists = [-46, -27];
      stretch(p, -0.062);
      Object.assign(p.face, {
        emphasis: 1,
        eyeY: 0.045,
        sclera: 0.42,
        gaze: 0.09,
        browLift: 0.044,
        browTilt: -0.108,
        browHeight: 0.075,
        smile: -0.45,
        clench: 1,
        blush: 0.18,
      });
      break;
    case "panicked":
      // Hands shoot up to the cheeks. Keep the mouth clear of both wrists.
      p.cheeks = 1;
      p.palmX = 0.68;
      p.palmY = 0.952;
      p.spray = 1;
      p.fullness = 1.15;
      p.leaf = 17;
      p.leafFollower = -36;
      p.twig = 5;
      p.kick = [0.39, 0.05];
      Object.assign(p.face, {
        emphasis: 1,
        eyeY: 0.122,
        eyeOpen: 1.03,
        sclera: 1,
        browHeight: 0.167,
        browTilt: -0.093,
        smile: 0,
        roundMouth: 1,
        gape: 1.16,
        blush: 0.48,
      });
      break;
    case "wave":
      openArms(p, 139, 46, 1);
      p.wrists[0] = 17;
      p.lean = 3 * rad;
      p.leaf = 12;
      p.face.gaze = -0.025;
      p.face.eyeY = 0.064;
      p.face.emphasis = 0.91;
      p.face.blush = 1;
      happy(p, 0.86, 0);
      break;
    case "warm":
      openArms(p, 48, 40, 1);
      p.leaf = 9;
      p.lean = -2.4 * rad;
      p.spin = -0.065;
      p.face.emphasis = 0.64;
      p.face.mouthCurve = 1.2;
      p.face.eyeY = 0.064;
      break;
    case "open":
      openArms(p, 89, 84, 1);
      happy(p, 0.78, 0.08);
      p.leaf = 13;
      break;
    case "glow":
      p.glow = 0.64;
      p.leaf = 8;
      openArms(p, 56, 50, 0.8);
      happy(p, 0.51, 0.09);
      break;
    case "eager":
      p.lean = -5 * rad;
      p.root[0] = -0.07;
      stretch(p, 0.045);
      p.twig = 9;
      p.leaf = 23;
      p.kick = [0.12, 0.69];
      openArms(p, 62, 70, 1);
      happy(p, 0.94, 0);
      p.face.eyeY = 0.032;
      p.face.gaze = 0.036;
      break;
    case "bounce_up":
      p.root[1] = 0.34;
      p.kick = [0.68, 1.1];
      stretch(p, -0.053);
      p.lean = 4 * rad;
      openArms(p, 103, 89, 1);
      p.leaf = -25;
      happy(p, 1, 0.93);
      break;
    case "lean_in":
      p.lean = -11 * rad;
      p.root[0] = -0.15;
      p.kick = [0.46, 0.09];
      p.twig = -9;
      p.leaf = 17;
      openArms(p, 51, 82, 0.94);
      happy(p, 0.85, 0);
      p.face.gaze = 0.065;
      break;
    case "antsy":
      p.spin = -0.13;
      p.lean = 3 * rad;
      p.kick = [0.92, 0];
      p.twig = -8;
      p.face.gaze = -0.088;
      p.face.eyeY = 0.022;
      happy(p, 0.46, 0);
      openArms(p, 51, 40, 0.84);
      break;
    case "ready":
      stretch(p, -0.17);
      p.lean = -9 * rad;
      p.root[0] = -0.12;
      p.root[1] = 0.035;
      p.feet = 0.53;
      p.kick = [0.24, 0];
      p.twig = -11;
      p.leaf = -7;
      p.leafFollower = 21;
      openArms(p, 77, 42, 1);
      p.face.gaze = 0.052;
      p.face.eyeY = 0.045;
      happy(p, 0.94, 0);
      break;
    case "sit":
    case "sit_halo":
      p.sit = p.feet = 1;
      stretch(p, -0.12);
      p.leaf = -9;
      p.leafFollower = 7;
      p.arms = [39, 42];
      p.face.mouthCurve = 1.05;
      if (name === "sit_halo") {
        p.halo = 0.78;
        p.glow = 0.32;
      }
      break;
    case "shimmer":
    case "shimmer_halo":
      openArms(p, 140, 138, 1);
      p.face.emphasis = 1;
      p.face.blush = 1;
      p.kick[0] = 0.65;
      p.lean = rad * 4;
      p.root[1] = 0.024;
      p.glow = 0.5;
      p.sweep = 0.93;
      p.leaf = 16;
      happy(p, 1, 1);
      p.halo = name === "shimmer_halo" ? 0.95 : 0;
      break;
    case "milestone":
      openArms(p, 130, 118, 1);
      p.wrists = [-12, -8];
      p.burst = 0.47;
      p.sparkleCount = 7;
      p.glow = 0.85;
      p.halo = 0.88;
      happy(p, 1, 1);
      p.face.emphasis = 1;
      p.face.blush = 0.97;
      p.leaf = 18;
      break;
    default:
      throw Error("Unknown Zayt still " + name);
  }
  return p;
}

export function blend(a, b, factor) {
  if (typeof a === "number") return mix(a, b, factor);
  if (Array.isArray(a)) return a.map((v, i) => mix(v, b[i], factor));
  return Object.fromEntries(Object.keys(a).map((k) => [k, blend(a[k], b[k], factor)]));
}

// Ease optional wrist and foot targets in from the rest joints. The same
// weight brings in props during arrival and fades them on the reverse clip.
export function arrivalPose(target, weight) {
  const pose = blend(rest(), target, weight);
  const { hands, steps, glass, trails } = target;
  if (hands || steps || glass || trails) Object.assign(pose, { hands, steps, glass, trails, weight });
  return pose;
}

export function bridgeFrames(job) {
  const last = job.nominal_samples - 1;
  return {
    fromFrame: Math.round(0.23 * last),
    toFrame: Math.round(0.69 * last),
  };
}
function transition(job, t) {
  const { fromFrame, toFrame } = bridgeFrames(job);
  const last = job.nominal_samples - 1,
    frame = (t * last) / job.seconds;
  const from = stillPose(job.from),
    to = stillPose(job.to);
  if (Math.abs(frame - fromFrame) < 1e-8) return from;
  if (Math.abs(frame - toFrame) < 1e-8) return to;
  if (frame < fromFrame) return blend(rest(), from, ease(frame, 0, fromFrame));
  if (frame > toFrame) return blend(to, rest(), ease(frame, toFrame, last));
  const p = blend(from, to, ease(frame, fromFrame, toFrame));
  const pass = Math.sin(pi * phase(frame, fromFrame, toFrame)) ** 2;
  stretch(p, (job.to === "sit" ? -0.032 : 0.026) * pass);
  p.twig -= 4 * pass;
  p.leafFollower += 11 * pass;
  return p;
}

function daily(p, id, t, level) {
  const turn = id === "A06b",
    leaf = id === "A06c",
    week = id === "A20";
  const launch = 0.16,
    land = turn ? 0.66 : 0.52;
  if (!week || level !== 2) hop(p, t, turn ? 0.37 : leaf ? 0.285 : week ? 0.28 : 0.31, land - launch, launch);
  const act = accent(t, 0.07, 0.29, land - 0.03, land + 0.34);
  p.lean = rad * (turn ? 6 : -3.5) * act;
  openArms(p, turn ? 88 : leaf ? 58 : 65, turn ? 53 : leaf ? 88 : 63, act);
  happy(p, accent(t, 0.12, 0.27, land + 0.07, land + 0.39), accent(t, 0.17, 0.28, land + 0.01, land + 0.23));
  if (turn) {
    p.root[0] += 0.074 * act;
    stretch(p, -0.025 * accent(t, 0.15, 0.21, 0.38, 0.52));
    p.spin = keys(t, [
      [0, 0],
      [0.115, -0.21],
      [0.35, pi / 2],
      [0.43, pi / 2],
      [0.66, -0.13],
      [0.83, 0.046],
      [1, 0],
    ]);
    p.face.gaze = -0.038 * accent(t, 0.06, 0.12, 0.65, 0.84);
  } else {
    lightBand(p, t, land - 0.018, 1.19);
    if (leaf) {
      p.face.eyeY = 0.067 * accent(t, 0.58, 0.76, 0.97, 1.21);
      p.lean -= 5 * rad * accent(t, 0.55, 0.77, 0.97, 1.2);
      p.arms[1] += 38 * accent(t, 0.57, 0.79, 0.98, 1.22);
      foliage(p, t, (s) =>
        keys(s, [
          [0, 0],
          [0.56, 0],
          [0.69, -16],
          [0.82, 46],
          [1, -11],
          [1.16, 5],
          [1.35, 0],
        ]),
      );
    }
    if (week) {
      // The visible tide line measures the week even at 56 pt; brightness
      // alone makes the first few days almost indistinguishable on beige.
      const crest = 0.39 + 0.36 * level;
      p.fillHeight = mix(-0.28, crest, ease(t, 0.22, 0.78));
      p.sweep = p.fillHeight;
      p.sweepGain = accent(t, 0.25, 0.53, 0.9, 1.36);
      p.glow = (0.6 + 0.061 * level) * accent(t, 0.21, 0.68, 0.99, 1.49);
      p.arms[1] += (level - 1) * 4.5 * accent(t, 0.2, 0.43, 0.67, 0.97);
      // The fill still marks the day. A different bit of acting carries each return.
      const beat = accent(t, 0.53, 0.83, 1.16, 1.49);
      if (level === 1) {
        p.bead = [0.641, 2.68 - 0.16 * beat, 0.157 * beat];
        p.face.eyeY = 0.106 * beat;
        p.face.gaze = 0.077 * beat;
        p.leafFollower -= 16 * beat;
        p.arms[1] += 48 * beat;
      } else if (level === 2) {
        greet(p, "A17b", t);
        p.face.wink = accent(t, 1.29, 1.4, 1.46, 1.56);
      } else if (level === 4) {
        p.twirl = 2 * pi * ease(t, 0.55, 1.42);
        p.face.eyeY = 0.09 * beat;
        p.arms[0] += 78 * beat;
        p.face.wink = accent(t, 1.16, 1.25, 1.32, 1.48);
      } else if (level === 5) {
        const u = phase(t, 0.47, 1.39);
        p.bead = [-1.23 * Math.cos(pi * u), 1.62 + 1.78 * Math.sin(pi * u), 0.17 * accent(t, 0.27, 0.48, 1.39, 1.6)];
        p.face.eyeY = 0.09 * beat;
        p.face.gaze = 0.102 * (2 * u - 1) * accent(t, 0.27, 0.51, 1.39, 1.59);
        p.arms[0] += 72 * accent(t, 0.26, 0.44, 0.55, 0.93);
        p.arms[1] += 86 * accent(t, 0.84, 1.22, 1.4, 1.64);
      } else if (level === 6) {
        burst(p, t, 0.69, 1.28, 1);
        p.chest = beat;
        p.face.eyeArc = Math.max(p.face.eyeArc, beat);
        p.bead = [-1.05, 1.33 + 1.11 * ease(t, 0.64, 1.38), 0.175 * beat];
        p.face.blush += 0.4 * beat;
      }
    }
  }
  if (leaf || turn) blink(p, t, 1.16, 0.025);
}
function twoHops(p, t, success) {
  hop(p, t, 0.29, 0.29, 0.13, 0.115);
  hop(p, t - 0.43, 0.52, 0.42, 0.115, 0.14);
  stretch(p, -0.065 * accent(t, 0.47, 0.56, 0.74, 0.96));
  p.twig -= 16 * accent(t, 0.46, 0.57, 0.71, 0.9);
  const open = accent(t, 0.47, 0.73, 1.05, 1.53);
  openArms(p, 106, 91, open);
  p.wrists = [-13 * open, 10 * open];
  p.lean = rad * (-5 * accent(t, 0.08, 0.22, 0.33, 0.45) + 5 * open);
  p.root[0] =
    -0.085 * accent(t, 0.12, 0.25, 0.3, 0.44) +
    0.11 * accent(t, 0.55, 0.71, 0.8, 1) +
    0.074 * accent(t, 0.82, 0.99, 1.23, 1.54);
  happy(p, accent(t, 0.46, 0.66, 1.1, 1.42), accent(t, 0.55, 0.69, 0.99, 1.27));
  if (success) {
    burst(p, t, 0.73, 1.46, 7);
    p.halo = 0.68 * accent(t, 0.68, 0.86, 0.92, 1.3);
  }
  blink(p, t, 1.57);
}
function growth(p, id, t, seconds) {
  const u = t / seconds;
  switch (id) {
    case "G01":
      hop(p, t, 0.32, 0.31, 0.12, 0.126);
      openArms(p, 77, 60, accent(t, 0.07, 0.27, 0.4, 0.72));
      break;
    case "G02":
      hop(p, t, 0.61, 0.53, 0.16, 0.16);
      stretch(p, -0.077 * accent(t, 0.14, 0.21, 0.5, 0.66));
      p.spin = 2 * pi * ease(t, 0.18, 0.64) - 0.27 * accent(t, 0, 0.12, 0.14, 0.24);
      openArms(p, 98, 89, accent(t, 0.28, 0.59, 0.71, 0.97));
      break;
    case "G03":
      foliage(p, t, (s) =>
        keys(s, [
          [0, 0],
          [0.12, -19],
          [0.23, 42],
          [0.38, -22],
          [0.53, 47],
          [0.71, -13],
          [0.83, 5],
          [0.96, 0],
        ]),
      );
      p.face.eyeY = 0.062 * accent(t, 0.035, 0.14, 0.7, 0.94);
      p.lean =
        rad *
        keys(t, [
          [0, 0],
          [0.13, -4],
          [0.24, 6],
          [0.38, -5],
          [0.53, 7],
          [0.73, -3],
          [0.97, 0],
        ]);
      p.arms[1] += 38 * accent(t, 0.1, 0.24, 0.57, 0.83);
      stretch(p, 0.045 * accent(t, 0.17, 0.23, 0.24, 0.34) + 0.052 * accent(t, 0.44, 0.52, 0.54, 0.68));
      break;
    case "G04":
      p.twirl = 2 * pi * ease(t, 0.13, 0.83);
      p.twig = 15 * Math.sin(2 * pi * phase(t, 0.12, 0.86));
      p.leaf = 21 * accent(t, 0.06, 0.19, 0.5, 0.82);
      p.leafFollower = -17 * accent(t, 0.13, 0.26, 0.62, 0.94);
      p.face.eyeY = 0.064 * accent(t, 0.03, 0.15, 0.82, 1);
      p.face.gaze = 0.064 * Math.sin(2 * pi * phase(t, 0.08, 0.96));
      openArms(p, 48, 55, accent(t, 0.13, 0.34, 0.8, 1.04));
      break;
    case "G05": {
      hop(p, t, 0.64, 0.69, 0.16, 0.14);
      const air = phase(t, 0.16, 0.85);
      p.roll = -2 * pi * ease(t, 0.17, 0.82);
      p.root[0] = 0.075 * Math.sin(2 * pi * air);
      p.size = 1 - 0.32 * Math.sin(pi * air);
      openArms(p, 94, 108, accent(t, 0.08, 0.3, 0.73, 0.96));
      break;
    }
    case "G06":
      p.root[1] = 0.56 * accent(u, 0.13, 0.4, 0.61, 0.84);
      p.twig -= 12 * accent(u, 0.23, 0.4, 0.67, 0.85);
      p.root[0] = 0.105 * Math.sin(2 * pi * phase(u, 0.16, 0.84));
      stretch(
        p,
        keys(u, [
          [0, 0],
          [0.1, -0.11],
          [0.27, 0.11],
          [0.46, -0.04],
          [0.69, 0.02],
          [0.86, -0.1],
          [0.94, 0.036],
          [1, 0],
        ]),
      );
      p.kick = [0.6, 0.98].map((v) => v * accent(u, 0.15, 0.39, 0.61, 0.84));
      openArms(p, 87, 92, accent(u, 0.11, 0.36, 0.69, 0.94));
      foliage(p, t, (s) =>
        keys(s, [
          [0, 0],
          [0.12, 11],
          [0.34, -28],
          [0.76, 14],
          [0.94, -6],
          [1.07, 0],
        ]),
      );
      break;
    case "G07":
      foliage(p, t, (s) =>
        keys(s, [
          [0, 0],
          [0.13, 17],
          [0.34, -54],
          [0.61, -59],
          [0.76, 24],
          [0.9, -6],
          [1, 0],
        ]),
      );
      p.lean = -10 * rad * accent(t, 0.13, 0.31, 0.62, 0.91);
      p.root[0] = -0.095 * accent(t, 0.13, 0.31, 0.62, 0.91);
      p.arms[0] += 32 * accent(t, 0.1, 0.32, 0.61, 0.89);
      p.face.eyeY = 0.052 * accent(t, 0.04, 0.16, 0.68, 0.92);
      p.face.gaze = 0.061 * accent(t, 0.08, 0.19, 0.67, 0.92);
      break;
    case "G08":
      hop(p, t, 0.4, 0.34, 0.16, 0.165);
      stretch(p, -0.06 * accent(t, 0.14, 0.208, 0.35, 0.53));
      openArms(p, 111, 108, accent(t, 0.14, 0.36, 0.63, 0.94));
      burst(p, t, 0.34, 1.03, 8);
      p.crown = 1;
      p.glow = 0.68 * accent(t, 0.12, 0.5, 0.62, 1.06);
      p.halo = 0.76 * accent(t, 0.28, 0.53, 0.63, 0.94);
      break;
  }
  const leafAct = ["G03", "G04", "G07"].includes(id);
  happy(p, 0.89 * accent(u, 0.11, 0.33, 0.63, 0.87), leafAct ? 0 : 0.95 * accent(u, 0.18, 0.34, 0.58, 0.8));
}
// A greeting is a little exchange. The eyes find the moving object before the wrist follows.
function greet(p, id, t) {
  if (id === "A17") {
    hop(p, t, 0.235, 0.29, 0.12, 0.105);
    const greet = accent(t, 0.05, 0.3, 0.58, 0.93);
    openArms(p, 142, 44, greet);
    p.wrists[0] = 32 * Math.sin(4 * pi * phase(t, 0.23, 0.76)) * greet;
    p.lean = 6 * rad * greet;
    p.face.wink = accent(t, 0.24, 0.33, 0.51, 0.65);
    happy(p, 0.91 * greet, 0);
    return;
  }
  if (id === "A17b") {
    // A bead rolls off the sprig, rebounds from one palm and settles on the other.
    const drop = phase(t, 0.15, 0.56);
    const flight = phase(t, 0.56, 1.15);
    const catchIt = accent(t, 0.04, 0.38, 1.23, 1.59);
    const x = 0.67 + 0.757 * drop - 2.854 * flight;
    const y = 2.74 - 1.455 * drop ** 2 + 7.83 * flight * (1 - flight) + 0.245 * ease(t, 1.15, 1.28);
    p.bead = [x, y, 0.167 * accent(t, 0.05, 0.21, 1.19, 1.39)];
    const follow = 2 * ease(t, 0.58, 1.04) - 1;
    p.spin = -0.22 * follow * catchIt;
    p.face.gaze = -0.096 * follow * catchIt;
    p.face.eyeY = 0.09 * accent(t, 0, 0.14, 0.31, 0.56) + 0.113 * Math.sin(pi * flight);
    p.lean = follow * rad * 3 * catchIt;
    const impact = (at) => accent(t, at - 0.078, at, at + 0.016, at + 0.13);
    const right = impact(0.56),
      left = impact(1.15);
    stretch(p, -0.06 * (left + right));
    openArms(p, 122, 122, catchIt);
    p.arms[0] -= 19 * left + 51 * accent(t, 0.15, 0.32, 0.66, 0.96);
    p.arms[1] -= 19 * right + 51 * accent(t, 0.78, 1.07, 1.26, 1.59);
    p.leafFollower -= 21 * accent(t, 0, 0.16, 0.19, 0.39);
    happy(p, 0.79 * accent(t, 0.44, 0.72, 1.24, 1.55), 0.95 * accent(t, 1.12, 1.19, 1.28, 1.44));
    return;
  }
  const hand = accent(t, 0.02, 0.4, 1.09, 1.54);
  p.chest = hand;
  p.lean = 4.3 * rad * hand;
  p.arms[1] += 31 * hand;
  const rise = ease(t, 0.37, 1.41);
  p.heart = [
    -1.07 - 0.14 * Math.sin(pi * rise),
    1.74 + 1.34 * rise,
    0.28 * accent(t, 0.35, 0.62, 1.04, 1.41) * (1 + 0.19 * Math.sin(4 * pi * rise)),
  ];
  p.glow = 0.4 * hand;
  p.leaf += 12 * hand;
  p.face.blush += 0.42 * hand;
  happy(p, 0.23 * hand, accent(t, 0.19, 0.42, 0.89, 1.15));
  stretch(p, -0.084 * accent(t, 0.11, 0.43, 0.52, 0.77) + 0.033 * accent(t, 0.56, 0.78, 0.86, 1.21));
  foliage(p, t, (s) => -25 * accent(s, 0.16, 0.45, 0.49, 0.88) + 12 * accent(s, 0.5, 0.83, 0.87, 1.21));
}

export function idlePose(name, t) {
  if (Object.hasOwn(posterTimes, name)) return gesture(name, t);
  return settleOil(breathPose(name, t), (time) => breathPose(name, time), t, 4);
}
function breathPose(name, t) {
  const p = stillPose(name);
  const breath = Math.sin((pi * t) / 4) ** 2;
  const look = accent(t, 0.47, 0.78, 1.34, 1.92);
  const sit = name === "sit" || name === "sleepy";
  const curious = name === "eager" || name === "wave";
  stretch(p, (sit ? 0.019 : 0.032) * breath);
  foliage(p, t, (s) => 9 * accent(s, 0, 1.46, 1.55, 3.8) - 11 * accent(s, 0.35, 0.81, 0.86, 1.37));
  p.drift = 0.042 * breath;
  if (name !== "milestone" && name !== "shimmer") {
    p.face.gaze += (sit ? -0.03 : 0.076) * look;
    p.face.eyeY += (sit ? -0.034 : 0.042) * look;
    p.spin += (sit ? -0.047 : 0.105) * accent(t, 0.64, 1, 1.42, 2.3);
    p.lean -= rad * (curious ? 2.4 : 1.6) * look;
    const open = p.face.eyeOpen;
    blink(p, t, 2.59, sit ? 0.31 : 0.054);
    p.face.eyeOpen *= open;
  } else {
    p.glow += 0.11 * breath;
    const laugh = accent(t, 0.69, 0.98, 2.41, 2.73);
    p.face.eyeArc = 1 - laugh;
  }
  // One small thought per breath. The eyes lead the action, the sprig settles last.
  if (name === "peeking") {
    p.palmY -= 0.39 * look;
    p.palmX += 0.25 * look;
    p.face.gaze -= 0.162 * look;
    p.lean += 13 * rad * look;
    p.twig -= 18 * look;
    p.face.wet += 0.29 * look;
  } else if (name === "uneasy") {
    p.kick[1] -= 0.85 * look;
    p.lean += 10 * rad * look;
    p.face.gaze -= 0.239 * look;
    p.face.browLift -= 0.18 * look;
    p.arms[0] -= 54 * look;
    p.chest += 0.86 * look;
  } else if (name === "dashing") {
    p.trails = dashTrails(t);
    const stride = Math.sin(2 * pi * phase(t, 0.22, 1.95)) ** 2;
    p.kick[0] -= 0.86 * stride;
    p.kick[1] += 0.86 * stride;
    p.arms[0] -= 76 * stride;
    p.arms[1] += 74 * stride;
    p.root[1] += 0.092 * stride;
    p.twig -= 20 * stride;
    p.scatter = stride;
    p.face.gaze -= 0.077 * look;
    p.face.gape -= 0.59 * stride;
  } else if (name === "frazzled") {
    const recoil = Math.sin(4 * pi * phase(t, 0.3, 1.92));
    p.palmY -= 0.19 * look;
    p.face.squeeze -= look;
    p.face.sclera = look;
    p.lean += 8 * rad * recoil;
    p.root[1] += 0.103 * Math.abs(recoil);
    p.twig -= 21 * recoil;
    p.scatter = recoil * recoil;
    p.face.clench -= look;
    p.face.roundMouth = look;
    p.face.gape = 1.26 * look;
  } else if (name === "bashful" || name === "wistful") {
    const peek = accent(t, 0.35, 0.75, 1.35, 1.95);
    p.cheeks -= 0.15 * peek;
    p.palmY += (name === "bashful" ? -0.32 : 0.032) * peek;
    p.palmX += (name === "bashful" ? 0.18 : -0.032) * peek;
    p.face.gaze -= 0.165 * peek;
    p.lean -= (name === "bashful" ? 7 : 0) * rad * peek;
    if (name === "wistful") {
      p.lean += 0.105 * peek;
      p.face.browHeight += 0.052 * peek;
      p.face.eyeOpen += 0.063 * peek;
    }
    stretch(p, 0.045 * peek);
    p.leaf += 16 * peek;
    if (name === "bashful") p.face.joy = 0.58 * peek;
  } else if (name === "balance") {
    // Watch the little bead leave the palm, then catch it with a soft wrist.
    const flight = phase(t, 0.69, 1.51),
      catchIt = accent(t, 1.4, 1.54, 1.6, 1.91);
    p.bead[1] += 3.57 * flight * (1 - flight) + 0.045 * breath - 0.085 * catchIt;
    p.bead[0] -= 0.13 * Math.sin(pi * flight);
    p.face.gaze -= 0.062 * look;
    p.face.eyeY += 0.038 * look;
    p.arms[1] += 11 * accent(t, 0.51, 0.72, 0.8, 1.03) - 9 * catchIt;
    p.wrists[1] += 19 * look;
    p.spin -= 0.09 * look;
    stretch(p, -0.054 * catchIt);
  } else if (name === "proud") {
    p.face.wink = 1 - accent(t, 0.75, 1.02, 2.97, 3.18);
    p.arms[1] += 11 * look;
    p.wrists[1] += 31 * Math.sin(4 * pi * phase(t, 0.41, 1.64));
    p.kick[1] += 0.46 * look;
  } else if (name === "cherish") {
    p.heart[1] += 0.36 * breath;
    p.heart[2] *= 1 + 0.16 * Math.sin(4 * pi * phase(t, 0.53, 1.59));
    p.face.gaze -= 0.08 * look;
    p.face.eyeArc = accent(t, 1.66, 1.91, 2.48, 2.95);
    p.arms[0] += 17 * look;
  } else if (name === "startled") {
    p.face.gaze += 0.093 * look;
    p.arms[1] += 17 * look;
    p.scatter = look;
    p.face.gape += 0.44 * look;
    p.lean -= 8.7 * rad * look;
    p.twig -= 21 * look;
  } else if (name === "flustered") {
    const shift = Math.sin(4 * pi * phase(t, 0.4, 1.86));
    p.scatter = shift * shift;
    p.face.gape -= 0.53 * shift * shift;
    p.lean += rad * (6 * look + 5 * shift);
    p.arms[0] -= 10 * shift;
    p.arms[1] += 9 * shift;
    p.kick[0] += 0.7 * look;
    p.kick[1] -= 0.59 * look;
    p.twig -= 22 * look;
    p.leafFollower += 22 * shift;
  } else if (name === "hopeful") {
    const rise = accent(t, 0.35, 1.05, 1.23, 2.24);
    const settle = accent(t, 1.4, 1.83, 1.94, 2.34);
    stretch(p, 0.046 * rise - 0.047 * settle);
    p.arms[0] += 49 * rise;
    p.arms[1] += 47 * accent(t, 0.46, 1.18, 1.33, 2.29);
    p.face.joy += 0.39 * rise;
    p.face.eyeArc = accent(t, 0.77, 1.03, 1.35, 1.63);
    p.lean -= rad * 4 * rise;
    foliage(p, t, (s) => -22 * accent(s, 0.41, 1, 1.12, 1.62) + 12 * accent(s, 1.21, 1.73, 1.82, 2.34));
  } else if (name === "curious") {
    const tilt = accent(t, 0.58, 1.23, 1.67, 2.49);
    p.face.gaze += 0.065 * accent(t, 0.45, 0.66, 1.53, 2.1);
    p.lean += rad * 17 * tilt;
    p.root[0] += 0.22 * tilt;
    p.face.browLift += 0.178 * tilt;
    p.arms[0] -= 57 * tilt;
    p.arms[1] += 31 * tilt;
    p.wrists[0] -= 39 * tilt;
    p.twig += 19 * tilt;
  } else if (name === "focused") {
    const nod = accent(t, 0.94, 1.21, 1.24, 1.64);
    stretch(p, -0.069 * nod);
    p.face.eyeY -= 0.086 * nod;
    p.kick[1] *= 1 - nod;
    p.arms[1] += 15 * look;
    foliage(p, t, (s) => -15 * accent(s, 1.03, 1.3, 1.35, 1.74));
  } else if (name === "content") {
    const exhale = accent(t, 0.91, 1.91, 2.19, 3.53);
    p.face.eyeArc = 1 - accent(t, 0.1, 0.37, 0.77, 1.1);
    p.lean -= 4 * rad * exhale;
    p.glow += 0.33 * exhale;
    p.arms[1] -= 17 * exhale;
    stretch(p, -0.093 * exhale);
    p.twig -= 14 * exhale;
    p.leafFollower -= 19 * accent(t, 1.07, 2.1, 2.3, 3.72);
  } else if (name === "worried") {
    p.face.gaze += 0.078 * look;
    p.face.browLift += 0.046 * look;
    p.face.eyeY -= 0.086 * look;
    p.lean -= 6 * rad * look;
    p.arms[0] += 13 * look;
    p.leafFollower -= 16 * look;
  } else if (name === "anxious") {
    const check = accent(t, 1.36, 1.59, 1.92, 2.25);
    p.scatter = accent(t, 0.26, 1.42, 1.71, 2.35);
    p.face.gaze -= 0.194 * look - 0.023 * check;
    p.lean += rad * (10 * look - 2 * check);
    p.kick[0] += 0.41 * check;
    p.arms[1] += 19 * check;
  } else if (name === "panicked") {
    const gasp = accent(t, 0.54, 0.82, 1.04, 1.73);
    p.scatter = accent(t, 0.49, 0.965, 1.11, 1.73);
    p.palmY += 0.104 * gasp;
    p.palmX += 0.06 * gasp;
    p.face.gape -= 0.45 * gasp;
    p.face.eyeY += 0.037 * gasp;
    p.face.browHeight += 0.04 * gasp;
    stretch(p, 0.051 * gasp);
    p.twig -= 12 * gasp;
    p.leafFollower += 28 * accent(t, 0.65, 0.96, 1.22, 1.92);
  }
  if (name === "sleepy") {
    const yawn = accent(t, 0.61, 1.13, 1.54, 2.29);
    p.face.roundMouth = yawn;
    p.face.gape = 0.33 * yawn;
    p.face.eyeOpen *= 1 - 0.9 * yawn;
    p.twig -= 10 * yawn;
    p.cheeks = yawn;
    p.palmY = 0.82;
    p.palmX = 0.45;
  }
  if (name === "wave") p.wrists[0] += 25 * Math.sin(4 * pi * phase(t, 1.62, 2.62));
  if (name === "eager") p.kick[1] += 0.31 * accent(t, 0.31, 0.63, 0.81, 1.31);
  return p;
}

function perform(p, job, t) {
  const { id, seconds } = job;
  if (job.from) {
    Object.assign(p, transition(job, t));
    return;
  }
  if (id.startsWith("G")) {
    growth(p, id, t, seconds);
    return;
  }
  switch (id) {
    case "A02": {
      const breath = accent(t, 0, 1.97, 2.08, 4.77);
      stretch(p, 0.053 * breath);
      p.arms = [29 + 3 * breath, 29 + 2 * breath];
      foliage(p, t, (s) => -14 * accent(s, 0, 2.09, 2.18, 4.6));
      p.face.eyeY = 0.021 * breath;
      blink(p, t, 3.19, 0.075);
      break;
    }
    case "A04":
      hop(p, t, 0.29, 0.3, 0.14, 0.12);
      wave(p, t - 0.38, 1.4);
      p.spin = 0.24 * accent(t, 0, 0.125, 0.164, 0.33) - 0.23 * accent(t, 0.15, 0.4, 0.72, 1.07);
      p.face.wink = accent(t, 1.05, 1.16, 1.31, 1.49);
      foliage(p, t, (s) => 22 * accent(s, 0.8, 1.14, 1.19, 1.49) - 9 * accent(s, 1.29, 1.53, 1.58, 1.88));
      happy(p, accent(t, 0.13, 0.29, 1.36, 1.72), 0.92 * accent(t, 0.19, 0.32, 0.64, 0.87));
      blink(p, t, 1.73, 0.02);
      break;
    case "A06":
    case "A06b":
    case "A06c":
    case "A20":
      daily(p, id, t, job.level || 1);
      break;
    case "A08":
    case "A08s":
      twoHops(p, t, id === "A08s");
      break;
    case "A10": {
      const hand = accent(t, 0.07, 0.61, 1.24, 1.84);
      p.chest = hand;
      p.lean = rad * 1.8 * hand;
      stretch(p, 0.027 * hand);
      p.face.mouthCurve += 0.64 * hand;
      p.arms[1] += 8 * hand;
      foliage(p, t, (s) => -10 * accent(s, 0.18, 0.68, 1.22, 1.84));
      blink(p, t, 0.66, 0.12);
      break;
    }
    case "A11": {
      const seated = accent(t, 0.09, 0.73, 1.3, 1.99);
      Object.assign(p, blend(rest(), stillPose("sit"), seated));
      stretch(
        p,
        -0.039 * accent(t, 0.65, 0.77, 0.78, 0.93) +
          0.018 * accent(t, 0.87, 0.99, 1.01, 1.17) +
          0.037 * accent(t, 1.54, 1.71, 1.76, 1.98),
      );
      foliage(p, t, (s) => -15 * accent(s, 0.28, 0.74, 0.79, 1.11) + 9 * accent(s, 1.5, 1.72, 1.76, 2.04));
      blink(p, t, 0.28, 0.085);
      break;
    }
    case "A17":
    case "A17b":
    case "A17c":
      greet(p, id, t);
      break;
    case "A19":
      hop(p, t, 0.46, 0.49, 0.19, 0.12);
      wave(p, t - 0.78, 1.56);
      happy(p, accent(t, 0.21, 0.39, 1.9, 2.28), 0.88 * accent(t, 0.34, 0.51, 0.91, 1.12));
      break;
    case "A21": {
      hop(p, t, 0.55, 0.68, 0.17, 0.15);
      stretch(p, -0.042 * accent(t, 0.17, 0.24, 0.42, 0.65));
      wave(p, t - 0.095, 0.85);
      const spread = accent(t, 0.66, 0.89, 1.17, 1.59);
      openArms(p, mix(p.arms[0], 106, spread), mix(p.arms[1], 97, spread), Math.max(p.reach, spread));
      p.wrists[1] = -13 * spread;
      happy(p, accent(t, 0.12, 0.33, 1.17, 1.65), accent(t, 0.24, 0.38, 0.86, 1.17));
      blink(p, t, 1.66, 0.025);
      break;
    }
    default:
      throw Error("No performance for " + id);
  }
}

// Per-hand control points let the palms follow the bead or rest against the brow.
function hand(x, y, elbowX, elbowY, thickness, z = 1.03) {
  return { x, y, z, elbowX, elbowY, thickness };
}
function steps(left, right, leftRise = 0, rightRise = 0, leftAngle = -0.15, rightAngle = 0.15) {
  return [
    [left, 0.187 + leftRise, leftAngle],
    [right, 0.187 + rightRise, rightAngle],
  ];
}

function dashTrails(t) {
  const wave = (phase) => Math.sin(2 * pi * (2 * t + phase));
  return [
    [-1.566 + 0.047 * wave(0.2), -0.214, 1.919 + 0.031 * wave(0), 0.184, 0.042],
    [-1.655 + 0.051 * (1 + wave(0.59)), -0.185, 1.531 + 0.03 * wave(0), 0.202, 0.052],
    [-1.46 + 0.104 * wave(0.89), -0.345, 1.069 + 0.04 * wave(0), 0.125, 0.056],
  ];
}

function gesture(name, t) {
  const p = gestureAt(name, t);
  const glass = name === "hourglass";
  const earlier = gestureAt(name, (t + (glass ? 3.84 : 3.85)) % 4);
  p.pressure = (glass ? 0.132 : 0.12) * Math.tanh((earlier.height - p.height) * (glass ? 9 : 8));
  p.bend = (glass ? 0.083 : 0.074) * Math.tanh((p.lean - earlier.lean) * (glass ? 7 : 6));
  p.leafFollower += (earlier.twig - p.twig) * (glass ? 0.5 : 0.45);
  return p;
}

function gestureAt(name, t) {
  const p = rest(),
    f = p.face;
  const breathe = Math.sin((pi * t) / 4) ** 2;
  const beat = (...times) => accent(t, ...times);
  p.size = 0.96;
  Object.assign(f, { emphasis: 1, blush: 0.47, browHeight: 0.07, eyeY: 0.046, eyeScale: 1.034 });
  if (name === "playful") {
    // Follow the bead from left to right and back, giving at each catch.
    const u = phase(t, 0.24, 1.41) - phase(t, 2.02, 3.19),
      arc = 4 * u * (1 - u);
    const left = beat(0.03, 0.14, 0.22, 0.42) + beat(3.08, 3.27, 3.35, 3.64),
      right = beat(1.32, 1.49, 1.67, 1.94);
    p.size = 0.89;
    p.hands = [
      hand(-1.31, 1.04 - 0.21 * left + 0.16 * arc, 1.07, 0.89, 1.19, 0.45),
      hand(1.31, 1.04 - 0.21 * right + 0.16 * arc, 1.07, 0.89, 1.19, 0.45),
    ];
    p.bead = [-1.16 + 2.32 * u, 1.24 + 2.46 * arc - 0.17 * (left + right), 0.188];
    Object.assign(f, {
      gaze: 0.099 * (2 * u - 1),
      eyeY: 0.025 + 0.14 * arc,
      joy: 0.5 + 0.42 * arc,
      blush: 0.9,
      browHeight: 0.09,
      eyeScale: 1.02,
    });
    p.height = 1 - 0.078 * (left + right) - 0.035 * arc;
    p.twig = -10 + 20 * u;
    p.leaf = -17 * arc;
    p.root[0] = 0.065 * (2 * u - 1);
    p.lean = rad * 4 * (1 - 2 * u);
    p.steps = steps(-0.49, 0.49);
  } else if (name === "droopy") {
    const sink = beat(0.35, 0.77, 1.13, 1.75),
      look = beat(0.21, 0.47, 1.25, 1.81);
    p.hands = [hand(-0.62, 1.07 + 0.06 * sink, 0.96, 0.53, 1.31), null];
    p.arms[1] = 9;
    p.lean = rad * (11 + 5 * sink);
    p.root[0] = 0.18;
    p.sit = 0.37;
    p.feet = 0.83;
    p.twig = -38 - 13 * sink;
    p.height = 0.9 - 0.04 * sink;
    Object.assign(f, {
      smile: -0.94,
      browTilt: -0.104,
      blush: 0.24,
      eyeOpen: 0.83 - 0.14 * sink,
      browLift: 0.036,
      gaze: 0.075 - 0.136 * look,
      eyeY: 0.07 - 0.066 * sink,
      browHeight: 0.018,
      mouthCurve: -0.3,
    });
    p.steps = steps(-0.46, 0.49, 0.028, 0.03);
  } else if (name === "hourglass") {
    // Lift the hourglass, glance at the learner and lower it again.
    const lift = beat(0.28, 0.89, 1.57, 2.25),
      glance = beat(0.99, 1.28, 2.15, 2.46);
    const theta = rad * (-4 + 14 * lift - 10 * beat(1.02, 1.21, 1.36, 1.63));
    const palmY = 0.84 + 0.253 * lift;
    p.hands = [hand(-1.246, palmY, 0.93, 0.62, 1.24, 0.86), hand(0.536, 0.674, 0.93, 0.54, 0.99, 1.04)];
    p.scatter = beat(1.04, 1.98, 2.04, 2.44);
    p.size = 0.959;
    p.leaf = 7 * breathe;
    p.leafFollower = 11 * beat(0.6, 1.64, 1.78, 3.72);
    p.root = [0.126, 0.01, 0];
    p.lean = rad * (3.3 + 2.81 * lift);
    p.twig = -4 - 16 * lift;
    p.height = 0.964 + 0.021 * breathe + 0.029 * lift;
    p.glass = {
      x: -1.064 - 0.061 * lift - 0.38 * Math.sin(theta),
      y: palmY * p.height * p.size - 0.045 + 0.4 * Math.cos(theta),
      theta,
      time: t % 4,
    };
    Object.assign(f, {
      eyeScale: 1.065,
      browHeight: 0.096,
      browTilt: -0.1,
      blush: 0.3,
      gaze: -0.096 + 0.103 * glance,
      eyeY: 0.027 + 0.077 * lift,
      browLift: -0.058 + 0.087 * glance,
      sclera: 0.74,
      tremble: 0.68,
      mouthCurve: -0.25,
      eyeOpen: (1.08 + 0.086 * glance) * (1 - 0.97 * beat(2.6, 2.695, 2.73, 2.815)),
      smile: -0.64,
      clench: glance,
    });
    p.width = 1 / Math.sqrt(p.height);
    return p;
  } else if (name === "braced") {
    const duck = beat(0.15, 0.62, 0.98, 1.54),
      peek = beat(0.84, 1.29, 1.5, 2.26);
    p.height = 0.896 - 0.133 * duck;
    p.feet = 0.91;
    p.sit = 0.45 + 0.29 * duck;
    p.fullness = 1.08;
    p.steps = steps(-0.54, 0.54, 0.03, 0.03, -0.29, 0.29);
    p.hands = [
      hand(-0.57, 1.72 + 0.09 * duck, 0.99, 1.25, 1.24, 0.91),
      hand(0.57, 1.76 + 0.09 * duck, 0.99, 1.25, 1.24, 0.91),
    ];
    p.twig = -34 - 18 * duck;
    p.leaf = -21;
    Object.assign(f, {
      eyeY: 0.068,
      blush: 0.74,
      browTilt: -0.018,
      squeeze: 1 - peek,
      eyeOpen: 0.83,
      sclera: 0.45,
      browHeight: 0.04,
      smile: -1,
      mouthCurve: 0.62,
      tremble: 0.71,
      gaze: 0.05 * peek,
    });
  } else if (name === "jolted") {
    // Compress, clear the ground, then let the leaves settle after the feet.
    const load = beat(0.04, 0.31, 0.35, 0.57),
      u = phase(t, 0.36, 1),
      air = 4 * u * (1 - u),
      hit = beat(0.86, 1.06, 1.14, 1.47);
    p.size = 0.926;
    p.height = 0.97 - 0.175 * load + 0.056 * air - 0.194 * hit;
    p.surprise = 0.64 + 0.6 * air - 0.42 * load;
    p.twig = -18 * air + 29 * hit;
    p.root[1] = 0.4 * air;
    p.arms = [61 + 83 * air - 22 * load, 57 + 85 * air - 20 * load];
    Object.assign(f, {
      smile: 0,
      browTilt: -0.104,
      eyeY: 0.094,
      roundMouth: 1,
      blush: 0.3,
      eyeScale: 1.095,
      gape: 0.43 + 0.57 * air,
      browHeight: 0.12 + 0.006 * air,
      browLift: 0.027,
      eyeOpen: 1.08 - 0.88 * load - 0.79 * hit,
      sclera: 0.66 + 0.33 * air,
    });
    p.leaf -= 17 * air - 24 * hit;
    p.leafFollower -= 18 * air;
    p.steps = steps(
      -0.445 - 0.1 * air,
      0.445 + 0.096 * air,
      0.5 * air,
      0.55 * air,
      -0.1 - 0.66 * air,
      0.1 + 0.57 * air,
    );
  }
  p.height += 0.022 * breathe;
  p.width = 1 / Math.sqrt(p.height);
  p.twig += 2.3 * breathe;
  p.leaf += 4.5 * beat(0.1, 0.6, 0.87, 1.49);
  p.leafFollower += 5 * beat(0.28, 0.86, 1.03, 1.85);
  f.eyeOpen *= 1 - 0.945 * beat(2.78, 2.87, 2.91, 3.04);
  return p;
}
