import * as THREE from "three";

const pi = Math.PI;
const standard = (color, metalness = 0) =>
  new THREE.MeshStandardMaterial({ color, metalness, roughness: metalness ? 0.38 : 0.72 });
const wood = standard("#bd7b43"),
  grain = standard("#804b2b"),
  brass = standard("#d9a647", 0.42);
const ivory = standard("#ffe9bb"),
  clay = standard("#da8150"),
  teal = standard("#327a78"),
  darkTeal = standard("#255254");
const leaf = standard("#869848"),
  sage = standard("#a7ad65"),
  forest = standard("#4d7150"),
  bark = standard("#815b37");
function mesh(parent, geometry, material, x, y, z = 0) {
  const m = new THREE.Mesh(geometry, material);
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}
function oval(parent, x, y, z, rx, ry, rz, material, angle = 0) {
  const m = mesh(parent, new THREE.SphereGeometry(1, 20, 14), material, x, y, z);
  m.scale.set(rx, ry, rz);
  m.rotation.z = angle;
  return m;
}
function extrude(parent, shape, depth, bevel, mat, x = 0, y = 0, z = 0) {
  return mesh(
    parent,
    new THREE.ExtrudeGeometry(shape, {
      depth,
      bevelEnabled: true,
      bevelSize: bevel,
      bevelThickness: bevel,
      bevelSegments: 3,
      steps: 1,
      curveSegments: 20,
    }),
    mat,
    x,
    y,
    z,
  );
}
function panel(parent, x, y, z, w, h, d, mat, r = 0.045) {
  const s = new THREE.Shape(),
    a = -w / 2,
    b = -h / 2,
    c = w / 2,
    e = h / 2;
  s.moveTo(a + r, b);
  s.lineTo(c - r, b);
  s.quadraticCurveTo(c, b, c, b + r);
  s.lineTo(c, e - r);
  s.quadraticCurveTo(c, e, c - r, e);
  s.lineTo(a + r, e);
  s.quadraticCurveTo(a, e, a, e - r);
  s.lineTo(a, b + r);
  s.quadraticCurveTo(a, b, a + r, b);
  return extrude(parent, s, d, Math.min(r * 0.48, d * 0.25), mat, x, y, z);
}
function rod(parent, coords, r, mat) {
  const curve = new THREE.CatmullRomCurve3(coords.map((v) => new THREE.Vector3(...v)));
  return mesh(parent, new THREE.TubeGeometry(curve, 22, r, 9, false), mat, 0, 0, 0);
}
function ring(parent, x, y, z, r, tube, mat) {
  return mesh(parent, new THREE.TorusGeometry(r, tube, 12, 48), mat, x, y, z);
}
function wheel(parent, x, y, z, r, h, mat) {
  return mesh(parent, new THREE.CylinderGeometry(r, r * 0.92, h, 32), mat, x, y, z);
}
function shelf(g) {
  panel(g, 0, 0.0, 0.04, 2.52, 0.18, 0.43, wood, 0.065);
  for (const x of [-0.79, 0.79]) {
    panel(g, x, -0.2, -0.02, 0.14, 0.48, 0.16, grain, 0.035);
    rod(
      g,
      [
        [x, -0.4, 0.08],
        [x, -0.25, 0.31],
        [x, -0.1, 0.4],
      ],
      0.065,
      wood,
    );
    oval(g, x, 0.022, 0.48, 0.035, 0.035, 0.014, brass);
  }
  rod(
    g,
    [
      [-1.06, -0.024, 0.48],
      [-0.7, -0.03, 0.48],
      [-0.4, -0.014, 0.48],
    ],
    0.012,
    grain,
  );
  rod(
    g,
    [
      [0.19, 0.03, 0.48],
      [0.45, 0.024, 0.48],
      [0.63, 0.027, 0.48],
    ],
    0.009,
    grain,
  );
}
function sprigCup(g, second) {
  const pts = [
    [0.24, -0.78],
    [0.38, -0.71],
    [0.45, -0.37],
    [0.48, -0.15],
    [0.45, -0.12],
    [0.41, -0.17],
    [0.38, -0.27],
  ];
  mesh(
    g,
    new THREE.LatheGeometry(
      pts.map(([x, y]) => new THREE.Vector2(x, y)),
      48,
    ),
    teal,
    -0.1,
    0,
    0.02,
  );
  const rim = ring(g, -0.1, -0.135, 0.02, 0.463, 0.03, ivory);
  rim.rotation.x = pi / 2;
  const inside = wheel(g, -0.1, -0.19, 0.02, 0.41, 0.027, grain);
  inside.material = standard("#685338");
  rod(
    g,
    [
      [-0.02, -0.2, 0.04],
      [0.03, 0.16, 0.04],
      [0.25, 0.5, 0.06],
      [0.43, 0.94, 0.08],
    ],
    0.032,
    bark,
  );
  const blades = [
    [0.08, 0.18, 0.35, 0.072, -0.5],
    [0.21, 0.4, 0.32, 0.076, 0.58],
    [0.29, 0.58, 0.31, 0.069, -0.55],
    [0.38, 0.78, 0.23, 0.062, 0.59],
  ];
  blades.forEach(([x, y, len, w, a], i) => {
    oval(g, x + (a < 0 ? 0.13 : -0.15), y + 0.065, 0.07, len, w, 0.062, i % 2 ? sage : forest, -a);
  });
  rod(
    g,
    [
      [0.12, 0.31, 0.06],
      [-0.11, 0.43, 0.11],
      [-0.27, 0.33, 0.11],
    ],
    0.014,
    bark,
  );
  oval(g, -0.27, 0.22, 0.15, 0.115, 0.16, 0.1, standard("#727637"), -0.2);
  if (second) {
    rod(
      g,
      [
        [0.26, 0.53, 0.05],
        [0.47, 0.66, 0.11],
        [0.66, 0.55, 0.12],
      ],
      0.016,
      bark,
    );
    oval(g, 0.67, 0.42, 0.13, 0.14, 0.2, 0.12, standard("#55503e"), 0.22);
    oval(g, 0.64, 0.49, 0.224, 0.037, 0.052, 0.021, sage, -0.27);
  }
  for (let i = 0; i < 6; i++)
    oval(g, -0.4 + i * 0.12, -0.5 + Math.sin(i * 0.8) * 0.035, 0.39, 0.023, 0.025, 0.016, ivory);
  g.scale.setScalar(1.15);
}
function tree(g, x, y, z, k, bloom = false) {
  const t = new THREE.Group();
  g.add(t);
  t.position.set(x, y, z);
  t.scale.setScalar(k);
  rod(
    t,
    [
      [0, -0.37, 0],
      [-0.018, -0.1, 0],
      [0.11, 0.2, 0.01],
    ],
    0.057,
    bark,
  );
  rod(
    t,
    [
      [0, -0.08, 0],
      [-0.13, 0.04, 0],
      [-0.21, 0.17, 0.02],
    ],
    0.032,
    bark,
  );
  const lobes = [
    [-0.22, 0.23, 0.02, 0.25, 0.22],
    [0.04, 0.37, 0, 0.33, 0.25],
    [0.28, 0.23, 0.02, 0.23, 0.21],
    [-0.012, 0.18, 0.07, 0.31, 0.2],
  ];
  lobes.forEach(([a, b, c, rx, ry], i) => oval(t, a, b, c, rx, ry, 0.14, [forest, leaf, sage, leaf][i], 0.15 * i));
  if (bloom)
    [
      [-0.32, 0.27],
      [0.22, 0.22],
      [0.09, 0.44],
      [-0.09, 0.2],
    ].forEach(([a, b]) => {
      for (let k = 0; k < 4; k++) {
        const v = (k * pi) / 2;
        oval(t, a + 0.024 * Math.cos(v), b + 0.024 * Math.sin(v), 0.206, 0.028, 0.028, 0.018, ivory);
      }
      oval(t, a, b, 0.224, 0.018, 0.018, 0.012, brass);
    });
}
function arch(w, h) {
  const s = new THREE.Shape(),
    bottom = -h * 0.52,
    top = h * 0.13,
    r = w / 2;
  s.moveTo(-r, bottom);
  s.lineTo(r, bottom);
  s.lineTo(r, top);
  s.absellipse(0, top, r, h * 0.4, 0, pi, false, 0);
  s.lineTo(-r, bottom);
  return s;
}
function star(g, x, y, z, r, mat) {
  const s = new THREE.Shape();
  for (let i = 0; i < 8; i++) {
    const a = pi / 2 + (i * pi) / 4,
      v = i % 2 ? r * 0.3 : r;
    const px = Math.cos(a) * v,
      py = Math.sin(a) * v * 1.2;
    if (i) s.lineTo(px, py);
    else s.moveTo(px, py);
  }
  s.closePath();
  return extrude(g, s, 0.026, 0.009, mat, x, y, z);
}
function windowView(g, night, dim) {
  extrude(g, arch(1.73, 2.0), 0.17, 0.047, wood, 0, 0, -0.18);
  extrude(g, arch(1.47, 1.76), 0.038, 0.012, standard(night ? "#315768" : dim ? "#83ada5" : "#a5c7be"), 0, -0.02, 0.02);
  for (const [x, y, k] of [
    [-0.41, -0.43, 0.63],
    [0.34, -0.5, 0.69],
    [0.02, -0.64, 0.47],
  ])
    tree(g, x, y, 0.1, k);
  panel(g, 0, -0.93, 0.13, 1.87, 0.15, 0.23, wood);
  panel(g, 0, -0.8, 0.19, 1.44, 0.09, 0.1, forest);
  if (night) {
    star(g, 0.24, 0.45, 0.12, 0.22, ivory);
    oval(g, -0.3, 0.39, 0.1, 0.032, 0.032, 0.019, ivory);
  } else oval(g, -0.22, 0.4, 0.09, 0.15, 0.15, 0.032, ivory);
}
function rug(g) {
  const rug = new THREE.Group();
  g.add(rug);
  rug.rotation.set(0.38, -0.07, -0.15);
  panel(rug, 0, 0, 0, 2.26, 1.39, 0.06, clay, 0.055);
  panel(rug, 0, 0, 0.08, 2.11, 1.23, 0.025, ivory, 0.035);
  panel(rug, 0, 0, 0.12, 1.96, 1.1, 0.018, teal, 0.025);
  for (const [x, r] of [
    [-0.53, 0.2],
    [0, 0.31],
    [0.53, 0.2],
  ]) {
    const s = new THREE.Shape();
    s.moveTo(0, r);
    s.lineTo(r, 0);
    s.lineTo(0, -r);
    s.lineTo(-r, 0);
    s.closePath();
    extrude(rug, s, 0.012, 0.006, ivory, x, 0, 0.15);
    oval(rug, x, 0, 0.19, r * 0.24, r * 0.27, 0.02, clay);
  }
  for (const side of [-1, 1])
    for (let i = 0; i < 8; i++) {
      const y = -0.56 + i * 0.16;
      rod(
        rug,
        [
          [side * 1.12, y, 0],
          [side * 1.19, y + 0.01, 0],
          [side * 1.26, y - 0.03, 0.01],
        ],
        0.022,
        ivory,
      );
    }
}
function lamp(g) {
  const handle = ring(g, 0, 0.27, -0.13, 0.68, 0.075, brass);
  handle.scale.x = 0.83;
  const hull = [
    [0.26, -0.72],
    [0.52, -0.56],
    [0.56, -0.26],
    [0.46, 0.06],
    [0.33, 0.2],
    [0.31, 0.28],
  ];
  mesh(
    g,
    new THREE.LatheGeometry(
      hull.map(([x, y]) => new THREE.Vector2(x, y)),
      48,
    ),
    teal,
    0,
    0,
    0,
  );
  wheel(g, 0, -0.72, 0, 0.38, 0.09, brass);
  wheel(g, 0, 0.24, 0, 0.36, 0.09, brass);
  oval(g, 0, 0.42, 0, 0.25, 0.27, 0.24, ivory);
  for (const x of [-0.26, 0, 0.26]) oval(g, x, -0.26, 0.5 - Math.abs(x) * 0.4, 0.036, 0.14, 0.025, brass, x * 0.47);
}
function grove(g, dim) {
  oval(g, 0, -0.58, -0.04, 1.22, 0.27, 0.3, dim ? forest : sage);
  for (const [x, y, z, k] of [
    [-0.64, -0.12, -0.09, 0.86],
    [0.63, -0.14, -0.02, 0.83],
    [-0.07, -0.07, 0.2, 1.32],
  ])
    tree(g, x, y, z, k, true);
  for (const x of [-0.87, -0.69, 0.38, 0.69]) oval(g, x, -0.52, 0.26, 0.048, 0.04, 0.02, ivory);
}
function month(g) {
  ring(g, 0, 0, 0, 0.79, 0.11, teal);
  for (let i = 0; i < 12; i++) {
    const a = (i * pi) / 6;
    oval(g, 0.79 * Math.cos(a), 0.79 * Math.sin(a), 0.107, 0.026, 0.026, 0.015, ivory);
  }
  const pts = [
    [0, -0.48],
    [0.24, -0.42],
    [0.35, -0.18],
    [0.32, 0.04],
    [0.18, 0.25],
    [0.04, 0.5],
    [0, 0.58],
  ];
  mesh(
    g,
    new THREE.LatheGeometry(
      pts.map(([x, y]) => new THREE.Vector2(x, y)),
      40,
    ),
    brass,
    0,
    0,
    0.11,
  );
}
export function propStudio() {
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xfff3d6, 0xa08468, 1.9));
  const key = new THREE.DirectionalLight(0xffefd5, 2.35);
  key.position.set(-3, 5, 5);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xe0f2d5, 1.1);
  rim.position.set(3, 3, -3);
  scene.add(rim);
  const camera = new THREE.OrthographicCamera(-1.6, 1.6, 1.36, -1.36, 0.01, 20);
  camera.position.set(1.05, 0.92, 8);
  camera.lookAt(0, 0, 0);
  const groups = new Map();
  let current;
  return (renderer, name, theme) => {
    const id = name + "-" + theme;
    if (!groups.has(id)) {
      const g = new THREE.Group();
      const night = ["dark", "amoled"].includes(theme);
      switch (name) {
        case "shelf":
          shelf(g);
          break;
        case "sprig_cup":
        case "second_olive":
          sprigCup(g, name === "second_olive");
          break;
        case "grove_window":
        case "window_star":
          windowView(g, name === "window_star", night);
          break;
        case "woven_rug":
          rug(g);
          break;
        case "lantern_ring":
          lamp(g);
          break;
        case "grove_in_bloom":
          grove(g, night);
          break;
        case "month_ring":
          month(g);
          break;
        default:
          throw Error("Unknown prop " + name);
      }
      groups.set(id, g);
      scene.add(g);
    }
    if (current) current.visible = false;
    current = groups.get(id);
    current.visible = true;
    rim.intensity = { light: 0.78, beige: 0.93, dark: 1.36, amoled: 1.67 }[theme];
    renderer.render(scene, camera);
  };
}
