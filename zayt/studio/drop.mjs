import * as THREE from "three";

// The base spreads on contact, the shoulders taper into a short, rounded neck.
function profile() {
  const path = new THREE.CurvePath();
  const curves = [
    [
      [0, 0.185],
      [0.65, 0.185],
      [1.005, 0.51],
      [1.005, 1.065],
    ],
    [
      [1.005, 1.065],
      [1.005, 1.78],
      [0.427, 1.996],
      [0.224, 2.365],
    ],
    [
      [0.224, 2.365],
      [0.121, 2.552],
      [0.086, 2.661],
      [0.064, 2.723],
    ],
    [
      [0.064, 2.723],
      [0.052, 2.757],
      [0.029, 2.769],
      [0, 2.769],
    ],
  ];
  for (const c of curves) path.add(new THREE.CubicBezierCurve(...c.map((xy) => new THREE.Vector2(...xy))));
  return path.getPoints(32);
}

// Keep the visible surface and the optical cross sections in sync. Each texel
// describes one horizontal slice, including the centre offset when the tip lags.
export function oilDrop() {
  const points = profile();
  const geometry = new THREE.LatheGeometry(points, 112);
  const { position, normal } = geometry.attributes;
  const count = points.length;
  const length = 512;
  const pixels = new Uint16Array(length * 4);
  const slices = new THREE.DataTexture(pixels, length, 1, THREE.RGBAFormat, THREE.HalfFloatType);
  slices.minFilter = slices.magFilter = THREE.LinearFilter;
  const rings = points.map(() => ({ x: 0, y: 0, radius: 0, dr: 0, dy: 0, dx: 0 }));
  const directions = Array.from({ length: geometry.parameters.segments + 1 }, (_, i) => {
    const a = (2 * Math.PI * i) / geometry.parameters.segments;
    return [Math.sin(a), Math.cos(a)];
  });
  let previousPressure, previousBend;
  function shape(pressure, bend) {
    if (pressure === previousPressure && bend === previousBend) return;
    previousPressure = pressure;
    previousBend = bend;
    const bottom = points[0].y;
    const span = points.at(-1).y - bottom;
    points.forEach((point, i) => {
      const ring = rings[i],
        u = (point.y - bottom) / span;
      // Compress the lower layers and draw out the neck. A slice's area
      // changes inversely with its height so the amount of oil stays fixed.
      ring.y = point.y - pressure * span * u * (1 - u);
      ring.radius = point.x / Math.sqrt(1 - pressure * (1 - 2 * u));
      ring.x = bend * u * u;
    });
    rings.forEach((ring, i) => {
      const a = rings[Math.max(0, i - 1)],
        b = rings[Math.min(count - 1, i + 1)];
      const dy = b.y - a.y,
        dr = b.radius - a.radius;
      const scale = 1 / Math.hypot(dy, dr);
      ring.dr = dr * scale;
      ring.dy = dy * scale;
      ring.dx = (b.x - a.x) * scale;
    });
    directions.forEach(([x, z], column) => {
      for (let i = 0; i < count; i++) {
        const r = rings[i],
          index = column * count + i;
        position.setXYZ(index, r.x + x * r.radius, r.y, z * r.radius);
        normal.setXYZ(index, x * r.dy, -r.dr - x * r.dx, z * r.dy);
      }
    });
    position.needsUpdate = normal.needsUpdate = true;
    let i = 1;
    for (let k = 0; k < length; k++) {
      const y = bottom + (k * span) / (length - 1);
      while (i < count - 1 && rings[i].y < y) i++;
      const a = rings[i - 1],
        b = rings[i],
        t = (y - a.y) / (b.y - a.y);
      const sample = (l, r) => THREE.DataUtils.toHalfFloat(l + (r - l) * t);
      pixels[4 * k] = sample(a.radius, b.radius);
      pixels[4 * k + 1] = sample(a.x, b.x);
      pixels[4 * k + 2] = sample(a.dy, b.dy);
      pixels[4 * k + 3] = sample(-a.dr, -b.dr);
    }
    slices.needsUpdate = true;
  }
  shape(0, 0);
  return { geometry, slices, shape };
}
