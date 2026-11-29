// Seconds, artboard pixels and degrees. The feet plant at y=361 on a 308 × 384 artboard.
export const clamp = (n) => Math.max(0, Math.min(1, n));
const phase = (t, a, b) => clamp((t - a) / (b - a));
const ease = (t, a, b) => (1 - Math.cos(Math.PI * phase(t, a, b))) / 2;
const lift = (t, a, b, c, d) => ease(t, a, b) * (1 - ease(t, c, d));
const radians = (x) => (x * Math.PI) / 180;
const wave = (t) => Math.sin(t * 2 * Math.PI);

function rest() {
  return {
    jump: 0,
    stretch: 0,
    lean: 0,
    yaw: 0,
    left: 0,
    right: 0,
    leaf: 0,
    smallLeaf: 0,
    twig: 0,
    joy: 0,
    blink: 0,
    brow: 0,
    gaze: 0,
    sit: 0,
    chest: 0,
    glow: 0,
    halo: 0,
    sweep: 0,
    burst: 0,
    count: 0,
    motes: 0,
    crown: 0,
  };
}

export function idle(pose, t) {
  const p = rest();
  const breath = (1 - Math.cos((t * Math.PI) / 2.4)) / 2;
  p.stretch = 0.022 * breath;
  p.leaf = 6 * breath;
  p.smallLeaf = 3.5 * breath;
  if (pose === "wave") {
    p.left = 111 + 6 * breath;
    p.lean = -2;
    p.brow = 1.5;
  }
  if (pose === "warm") {
    p.brow = 0.8;
    p.lean = 0.8 * breath;
  }
  if (pose === "eager") {
    p.lean = -3.5;
    p.stretch += 0.022 * (1 - Math.cos((t * Math.PI) / 1.2));
    p.brow = 4;
    p.left = 15;
    p.right = 20;
    p.joy = 0.55;
  }
  if (pose === "sit") {
    p.sit = 1;
    p.stretch *= 0.55;
  }
  if (pose === "shimmer") p.glow = 0.16;
  if (pose === "milestone") p.glow = 0.35;
  return p;
}

// Each hop has an anticipation, a parabolic flight and a damped landing. Leaf tips trail the body.
function hop(p, t, takeoff, landing, height, squash) {
  const air = phase(t, takeoff, landing);
  const arc = 4 * air * (1 - air);
  p.jump += height * arc;
  p.stretch +=
    -squash * lift(t, takeoff - 0.16, takeoff - 0.045, takeoff - 0.035, takeoff + 0.035) +
    squash * 0.78 * lift(t, takeoff - 0.012, takeoff + 0.065, landing - 0.095, landing) -
    squash * 1.12 * lift(t, landing - 0.04, landing + 0.045, landing + 0.055, landing + 0.15);
  const settle = phase(t, landing + 0.08, landing + 0.64);
  p.stretch += squash * 0.62 * Math.sin(settle * Math.PI * 4) * (1 - settle) ** 2;
  const flick = (s) =>
    -19 * lift(s, takeoff - 0.07, takeoff + 0.06, landing - 0.05, landing + 0.1) +
    21 * lift(s, landing - 0.04, landing + 0.09, landing + 0.11, landing + 0.32);
  p.leaf += flick(t);
  p.smallLeaf += flick(t - 0.055) * 0.72;
}
function hello(p, t, from, to) {
  const arm = lift(t, from, from + 0.28, to - 0.27, to);
  p.left += arm * (113 + 16 * wave((t - from - 0.21) / 0.38));
  p.lean += arm * (1 + 3.5 * wave((t - from - 0.12) / 0.62));
}
function sparkles(p, t, start, count) {
  p.burst = phase(t, start, start + 0.7);
  p.count = count;
}
function trick(p, name, t) {
  const beat = lift(t, 0, 0.28, 0.62, 1.03);
  if (["hop", "spin", "cartwheel", "float", "splashCrown"].includes(name))
    hop(p, t, 0.18, 0.84, name === "float" ? 39 : 30, 0.1);
  if (name === "spin") p.yaw = 360 * ease(t, 0.16, 0.85);
  if (name === "cartwheel") {
    p.lean = 360 * ease(t, 0.12, 0.92);
    p.left = 95 * beat;
    p.right = 108 * beat;
  }
  if (name === "float") {
    p.jump += 14 * beat;
    p.left = p.right = 77 * beat;
  }
  if (name === "doubleFlick") p.leaf = 37 * beat * wave(t * 2.45);
  if (name === "twigTwirl") p.twig = 360 * ease(t, 0.03, 0.94);
  if (name === "leafSalute") {
    p.leaf = -48 * beat;
    p.smallLeaf = 19 * beat;
    p.left = 116 * beat;
    p.lean = 5 * beat;
  }
  if (name === "splashCrown") {
    p.crown = phase(t, 0.25, 1.03);
    p.left = p.right = 93 * beat;
  }
  p.joy = beat;
  p.brow = beat * 3;
}

export function moment(id, t, seconds, day, growth) {
  const p = rest();
  if (growth && t >= seconds) {
    p.glow = 0.35;
    trick(p, growth, t - seconds);
    return p;
  }
  if (["A04", "A06", "A06b", "A06c", "A17", "A20", "A21"].includes(id)) {
    const tap = id === "A17",
      welcome = id === "A04" || id === "A21";
    hop(p, t, 0.17, welcome ? 0.56 : 0.48, tap ? 15 : id === "A21" ? 37 : 26, tap ? 0.075 : 0.105);
    p.joy = lift(t, 0.18, 0.27, welcome ? 1.21 : 0.62, welcome ? 1.39 : 0.81);
    if (welcome) hello(p, t, 0.43, id === "A21" ? 1.63 : 1.83);
    if (id === "A21") {
      const open = lift(t, 1.15, 1.57, 1.92, 2.34);
      p.left += 56 * open;
      p.right += 75 * open;
      p.joy = Math.max(p.joy, open);
    }
    if (!tap && !welcome) {
      p.sweep = phase(t, 0.49, 1.16);
      p.glow = 0.16 * ease(t, 0.55, 1.03);
    }
    if (id === "A06b") p.yaw = 73 * lift(t, 0.12, 0.36, 0.41, 0.78);
    if (id === "A06c") {
      p.leaf += 48 * lift(t, 0.4, 0.72, 0.83, 1.17);
      p.smallLeaf += 16 * lift(t, 0.45, 0.76, 0.84, 1.2);
    }
    if (id === "A20") {
      p.glow += (day / 6) * 0.82 * lift(t, 0.18, 0.66, 0.98, 1.68);
      if (day === 6) sparkles(p, t, 0.72, 1);
    }
  } else if (id === "A08" || id === "A08s") {
    hop(p, t, 0.16, 0.46, 27, 0.1);
    hop(p, t, 0.61, 1.09, 45, 0.13);
    const open = lift(t, 0.48, 0.82, 1.3, 1.81);
    p.left = p.right = 76 * open;
    p.joy = lift(t, 0.54, 0.68, 1.28, 1.43);
    p.leaf += 31 * lift(t, 0.58, 0.85, 0.89, 1.19);
    if (id === "A08s") sparkles(p, t, 0.8, 5);
  } else if (id === "A10") {
    p.chest = lift(t, 0.03, 0.53, 1.4, 1.96);
    p.blink = lift(t, 0.55, 0.75, 1.15, 1.37);
  } else if (id === "A11") {
    p.sit = ease(t, 0, 1.0);
    p.stretch = 0.016 * wave((t - 1) / 0.35) * lift(t, 0.95, 1.06, 1.12, 1.6);
    p.blink = lift(t, 0.4, 0.48, 0.62, 0.77);
  } else if (id === "A07" || id === "A15") {
    const juz = id === "A15",
      launch = juz ? 0.57 : 0.35,
      top = juz ? 1.14 : 0.81,
      land = juz ? 1.73 : 1.26;
    hop(p, t, launch, land, juz ? 50 : 43, 0.16);
    p.jump += (juz ? 26 : 17) * lift(t, launch, top, top + 0.13, land);
    p.yaw = 360 * ease(t, launch - 0.02, top);
    p.leaf -= 46 * lift(t, launch, top - 0.04, top + 0.16, land + 0.09);
    const cheer = lift(t, launch, top, land + 0.16, juz ? 2.91 : 2.02);
    p.left = p.right = 104 * cheer;
    p.joy = lift(t, top - 0.13, top, land + 0.4, juz ? 2.98 : 2.03);
    p.glow = ease(t, 0.06, land) * (1 - 0.65 * ease(t, land + 0.38, seconds - 0.38));
    p.halo = lift(t, land - 0.26, land + 0.04, land + 0.18, land + 0.58);
    sparkles(p, t, land + 0.02, juz ? 8 : 6);
    if (juz) {
      hop(p, t, 1.92, 2.4, 28, 0.085);
      p.motes = phase(t, 2.34, 3.42);
    }
  }
  p.brow += p.joy * 3.2;
  return p;
}
export const sin = (deg) => Math.sin(radians(deg));
export const cos = (deg) => Math.cos(radians(deg));
