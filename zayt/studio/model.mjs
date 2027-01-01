import { sparkTracks, sparkleAt } from "./spark-tracks.mjs";
import * as THREE from "three";
import { oilDrop } from "./drop.mjs";
import { oilMaterial, palettes, studioReflection } from "./oil.mjs";

const point = (coords) => new THREE.Vector3(...coords);
function tube(parent, path, radius, material) {
  const curve = new THREE.CatmullRomCurve3(path.map(point));
  const mesh = new THREE.Mesh(new THREE.TubeGeometry(curve, 24, radius, 10, false), material);
  parent.add(mesh);
  const end = new THREE.Mesh(new THREE.SphereGeometry(radius, 12, 8), material);
  end.position.copy(point(path.at(-1)));
  parent.add(end);
}
const armRings = 34,
  armSides = 32;
function armSurface() {
  const geometry = new THREE.BufferGeometry(),
    indices = [];
  geometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(new Float32Array((armRings + 1) * armSides * 3), 3),
  );
  for (let row = 0; row < armRings; row++)
    for (let col = 0; col < armSides; col++) {
      const first = row * armSides + col,
        next = row * armSides + ((col + 1) % armSides);
      indices.push(first, next, first + armSides, next, next + armSides, first + armSides);
    }
  geometry.setIndex(indices);
  return geometry;
}
function shapeArm(mesh, sign, angle, heart, reach, wrist, { cheeks, palmX, palmY, weight = 1 }, hand) {
  const anchor = point([sign * 0.846, 1.064, 0.09]),
    axis = point([sign * Math.sin(angle), -Math.cos(angle), 0.23]).normalize();
  const knots = [
    anchor,
    anchor.clone().addScaledVector(axis, 0.16),
    anchor.clone().addScaledVector(axis, 0.34 + 0.1 * reach),
    anchor.clone().addScaledVector(axis, 0.545 + 0.13 * reach),
  ];
  const wristAngle = angle + wrist;
  knots[3].x += sign * 0.27 * (Math.sin(wristAngle) - Math.sin(angle));
  knots[3].y -= 0.27 * (Math.cos(wristAngle) - Math.cos(angle));
  knots[1].x += sign * 0.048;
  knots[2].x += sign * 0.026;
  knots[1].y -= 0.086 * reach;
  knots[2].y -= 0.09 * reach;
  const chest = [
    [-0.715, 0.76, 0.18],
    [-0.77, 0.69, 0.46],
    [-0.45, 0.63, 0.82],
    [-0.03, 0.73, 0.85],
  ];
  if (cheeks) {
    const hands = [
      [0.75, 0.86, 0.22],
      [0.94, 0.67, 0.55],
      [0.78, palmY - 0.22, 0.78],
      [palmX, palmY, 0.91],
    ];
    knots.forEach((v, i) => {
      const [x, y, z] = hands[i];
      v.lerp(point([sign * x, y, z]), cheeks);
    });
  }
  if (hand) {
    const { x, y, z, elbowX: elbow, elbowY: bottom } = hand;
    const path = [
      [sign * 0.736, 1.03, 0.16],
      [sign * elbow, bottom, 0.49],
      [sign * elbow * 0.48 + x * 0.52, bottom * 0.4 + y * 0.6, z * 0.91],
      [x, y, z],
    ];
    path.forEach((v, i) => knots[i].lerp(point(v), weight));
  }
  const curve = new THREE.CatmullRomCurve3(knots.map((v, i) => v.lerp(point(chest[i]), heart)));
  const coords = mesh.geometry.attributes.position;
  for (let row = 0; row <= armRings; row++) {
    const u = row / armRings,
      center = curve.getPointAt(u),
      tangent = curve.getTangentAt(u);
    const side = point([0, 0, 1]).cross(tangent).normalize(),
      front = tangent.clone().cross(side);
    const cap = Math.min(1, ((1 - u) * curve.getLength()) / 0.155),
      radius =
        (hand ? 1 + (hand.thickness - 1) * weight * Math.min(1, u * 1.5) : 1) *
        (0.136 + 0.022 * Math.sin(u * Math.PI * 0.8) ** 2) *
        Math.sqrt(Math.max(0.00001, 1 - (1 - cap) ** 2));
    for (let col = 0; col < armSides; col++) {
      const rad = (2 * Math.PI * col) / armSides,
        v = center
          .clone()
          .addScaledVector(side, radius * Math.cos(rad))
          .addScaledVector(front, radius * Math.sin(rad));
      coords.setXYZ(row * armSides + col, v.x, v.y, v.z);
    }
  }
  coords.needsUpdate = true;
  mesh.geometry.computeVertexNormals();
  mesh.geometry.computeBoundingSphere();
}
function blade(length, width) {
  const positions = [],
    colors = [],
    indices = [],
    segments = 88,
    ribs = 28;
  for (let row = 0; row <= segments; row++)
    for (let col = 0; col <= ribs; col++) {
      const u = row / segments,
        v = (col / ribs) * 2 - 1,
        shape = Math.pow(Math.max(0, Math.sin(Math.PI * u)), 0.8) * (1.19 - 0.38 * u);
      const across = width * 0.5 * v * shape;
      // A folded blade with a turned-down edge and a small twist at the tip.
      const edge = Math.pow(Math.abs(v), 6);
      const curl = 0.044 * Math.sin(Math.PI * u) - 0.045 * u ** 4;
      positions.push(
        length * u,
        across + curl,
        0.082 * Math.sin(Math.PI * u) +
          width * (0.18 * (1 - Math.abs(v)) - 0.067 * edge) * shape +
          across * (u - 0.32) * 1.45,
      );
      const midrib = Math.exp(-Math.abs(v) * 29) * Math.sin(Math.PI * u) ** 0.35;
      const silver = Math.max(0, -v) * (0.48 + 0.25 * u);
      const vein = 0.064 * Math.pow(0.5 + 0.5 * Math.cos((u - 0.14 * Math.abs(v)) * Math.PI * 22), 5) * shape;
      const color = new THREE.Color("#12533b")
        .lerp(new THREE.Color("#89bc42"), 0.09 + 0.58 * u ** 1.5 + 0.14 * v)
        .lerp(new THREE.Color("#c9e6c8"), silver * 0.7 + edge * 0.205)
        .lerp(new THREE.Color("#d9dc92"), midrib * 0.88 + vein);
      colors.push(color.r, color.g, color.b);
      if (row < segments && col < ribs) {
        const start = row * (ribs + 1) + col;
        indices.push(start, start + ribs + 1, start + 1, start + 1, start + ribs + 1, start + ribs + 2);
      }
    }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
    roughness: 0.43,
  });
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <color_fragment>",
      `#include <color_fragment>
      if(!gl_FrontFacing) diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.47,.55,.34), .62);`,
    );
  };
  return new THREE.Mesh(geo, material);
}
function oliveFruit() {
  const geometry = new THREE.SphereGeometry(1, 32, 24);
  const positions = geometry.attributes.position;
  const colors = [];
  for (let i = 0; i < positions.count; i++) {
    const y = positions.getY(i);
    const skin = new THREE.Color("#52400b").lerp(new THREE.Color("#9aab21"), 0.55 + 0.42 * y);
    colors.push(skin.r, skin.g, skin.b);
  }
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  const fruit = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.26 }));
  fruit.scale.set(0.143, 0.207, 0.143);
  return fruit;
}

function aura(scene, profile) {
  const outline = [
    ...profile,
    ...profile
      .slice(1, -1)
      .reverse()
      .map(({ x, y }) => new THREE.Vector2(-x, y)),
  ];
  const positions = [],
    uv = [],
    indices = [];
  for (const [index, pos] of outline.entries()) {
    const next = (index + 1) % outline.length,
      before = outline[(index + outline.length - 1) % outline.length];
    const tangent = outline[next].clone().sub(before).normalize();
    for (const distance of [-0.018, 0.215]) {
      positions.push(pos.x + distance * tangent.y, pos.y - distance * tangent.x, -1.4);
      uv.push(distance / 0.215, 0);
    }
    indices.push(index * 2, index * 2 + 1, next * 2, next * 2, index * 2 + 1, next * 2 + 1);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geometry.setIndex(indices);
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    side: THREE.DoubleSide,
    forceSinglePass: true,
    blending: THREE.CustomBlending,
    blendEquation: THREE.MaxEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    depthWrite: false,
    uniforms: { power: { value: 0 } },
    vertexShader: `varying float radius;void main(){radius=uv.x;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader: `varying float radius;uniform float power;void main(){float a=power*(1.-smoothstep(0.,1.,radius));float d=fract(52.9829189*fract(dot(floor(gl_FragCoord.xy),vec2(.06711056,.00583715))));a=floor(a*255.+d)/255.;gl_FragColor=vec4(vec3(1.,.677,.21)*a,a);}`,
  });
  const mesh = new THREE.Mesh(geometry, mat);
  mesh.renderOrder = -3;
  scene.add(mesh);
  return mesh;
}
function makeSparkles(scene) {
  const quad = new THREE.PlaneGeometry(0.285, 0.285);
  return sparkTracks.map(() => {
    const spark = new THREE.Mesh(
      quad,
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: { opacity: { value: 0 }, edged: { value: 0 } },
        vertexShader: `varying vec2 disc;void main(){disc=uv*2.-1.;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
        fragmentShader: `varying vec2 disc;uniform float opacity,edged;
        void main(){
          vec2 d=abs(disc);
          float r=pow(pow(d.x,.67)+pow(d.y,.67),1./.67);
          float a=1.-smoothstep(.46,1.,r);
          vec3 core=mix(vec3(1.,.82,.42),vec3(.97,.72,.27),edged);
          vec3 edge=mix(vec3(1.,.78,.35),vec3(.61,.32,.045),edged);
          gl_FragColor=vec4(mix(core,edge,smoothstep(.32,.58,r)),a*opacity);
        }`,
      }),
    );
    spark.renderOrder = 3;
    scene.add(spark);
    return spark;
  });
}
// Tiny teardrop-shaped beads have a dark rim, a pale belly and a single catchlight.
// Use geometry so the droplets follow the head and disappear on the back of a turn.
function splashes(torso) {
  const profile = [
    [0, -1],
    [0.43, -0.82],
    [0.58, -0.42],
    [0.51, -0.04],
    [0.32, 0.41],
    [0.11, 0.82],
    [0, 1],
  ];
  const contour = new THREE.SplineCurve(profile.map(([x, y]) => new THREE.Vector2(x, y)));
  const geometry = new THREE.LatheGeometry(contour.getPoints(24), 32);
  const material = new THREE.ShaderMaterial({
    vertexShader: `varying vec3 n; void main(){
      n=normalMatrix*normal;
      gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
    }`,
    fragmentShader: `varying vec3 n;void main(){
      vec3 v=normalize(n);
      vec3 water=mix(vec3(.036,.43,.78),vec3(.48,.975,1.),.54-.46*v.y);
      water=mix(vec3(.08,.236,.452),water,smoothstep(.14,.46,v.z));
      float glint=smoothstep(.82,.99,dot(v,normalize(vec3(-.45,.61,.67))));
      gl_FragColor=vec4(mix(water,vec3(.98,1.,1.),glint),1.);
    }`,
  });
  const drops = Array.from({ length: 4 }, () => {
    const mesh = new THREE.Mesh(geometry, material);
    torso.add(mesh);
    return mesh;
  });
  const gold = new THREE.MeshBasicMaterial({ color: 0xffd95f });
  const rays = Array.from({ length: 3 }, (_, i) => {
    const ray = new THREE.Mesh(new THREE.CapsuleGeometry(0.055, i === 1 ? 0.25 : 0.15, 6, 12), gold);
    ray.position.set(0.8 + 0.166 * i, 2.22 - 0.224 * i, 0.2);
    ray.rotation.z = -0.55 - 0.48 * i;
    torso.add(ray);
    return ray;
  });
  return ({ sweat, spray, scatter, surprise }) => {
    rays.forEach((ray) => {
      ray.visible = surprise > 0;
      ray.scale.setScalar(surprise * (0.89 + 0.36 * scatter));
    });
    for (const [i, drop] of drops.entries()) {
      const temple = i === 0;
      const amount = temple ? sweat : spray;
      drop.visible = amount > 0;
      if (!drop.visible) continue;
      const side = i === 2 ? 1 : -1;
      if (temple) {
        drop.position.set(-0.788, 1.64 - 0.49 * scatter, 0.51);
        drop.rotation.z = -0.24;
        drop.scale.setScalar(0.235 * amount);
      } else {
        const far = i === 3;
        drop.position.set(
          side * ((far ? 1.13 : 0.92) + 0.15 * scatter),
          (far ? 1.75 : 2.22) + (i === 2 ? 0.19 : 0) + 0.36 * scatter - 0.49 * scatter * scatter,
          0.44,
        );
        drop.rotation.z = side * (far ? 1.77 : 2.25);
        drop.scale.setScalar((far ? 0.148 : 0.191) * amount * (1 - 0.36 * scatter));
      }
    }
  };
}

export function buildRig(scene) {
  scene.add(new THREE.HemisphereLight(0xfffae0, 0xaf946d, 1.55));
  for (const [pos, power] of [
    [[-3, 5, 4], 2.2],
    [[3, 1, 3], 0.65],
    [[3, 4, -3], 1.25],
  ]) {
    const light = new THREE.DirectionalLight(0xfffaeb, power);
    light.position.copy(point(pos));
    scene.add(light);
  }
  const root = new THREE.Group(),
    torso = new THREE.Group(),
    sprig = new THREE.Group();
  scene.add(root);
  root.add(torso);
  torso.add(sprig);
  const environment = studioReflection(),
    body = oilMaterial(true, environment),
    limb = oilMaterial(false, environment);
  const liquid = oilDrop();
  const drop = new THREE.Mesh(liquid.geometry, body);
  drop.scale.z = 0.81;
  torso.add(drop);
  const bark = new THREE.MeshStandardMaterial({
    color: 0x70401e,
    roughness: 0.94,
  });
  sprig.position.set(0, 2.731, 0.012);
  tube(
    sprig,
    [
      [0, 0, 0],
      [-0.006, 0.084, 0],
      [-0.055, 0.192, -0.013],
      [-0.18, 0.29, -0.025],
    ],
    0.041,
    bark,
  );
  tube(
    sprig,
    [
      [-0.018, 0.102, 0],
      [0.044, 0.137, -0.003],
      [0.1, 0.17, -0.014],
    ],
    0.026,
    bark,
  );
  tube(
    sprig,
    [
      [-0.01, 0.077, 0.005],
      [0.054, 0.095, 0.018],
      [0.115, 0.086, 0.02],
    ],
    0.025,
    bark,
  );
  const large = blade(0.92, 0.298),
    small = blade(0.705, 0.217);
  tube(
    sprig,
    [
      [-0.058, 0.178, -0.01],
      [-0.094, 0.105, 0.049],
      [-0.123, 0.043, 0.109],
    ],
    0.021,
    bark,
  );
  const stem = new THREE.Group();
  stem.position.set(-0.123, 0.043, 0.109);
  const olive = oliveFruit();
  olive.position.y = -0.196;
  stem.add(olive);
  sprig.add(stem);
  sprig.add(large, small);
  large.position.set(0.075, 0.156, -0.008);
  small.position.set(0.071, 0.092, 0.018);
  const showDrops = splashes(torso);
  const oval = new THREE.SphereGeometry(1, 48, 32);
  const dew = new THREE.Mesh(oval, limb);
  // A bevel gives the little heart a moving highlight as it turns away.
  const outline = new THREE.Shape();
  outline.moveTo(0, -0.9);
  outline.bezierCurveTo(-0.19, -0.72, -0.95, -0.21, -0.95, 0.35);
  outline.bezierCurveTo(-0.95, 0.97, -0.29, 1, 0, 0.53);
  outline.bezierCurveTo(0.29, 1, 0.95, 0.97, 0.95, 0.35);
  outline.bezierCurveTo(0.95, -0.21, 0.19, -0.72, 0, -0.9);
  const heart = new THREE.Mesh(
    new THREE.ExtrudeGeometry(outline, {
      depth: 0.13,
      bevelThickness: 0.18,
      bevelSize: 0.12,
      bevelSegments: 8,
    }),
    new THREE.MeshStandardMaterial({ color: 0xff5053, roughness: 0.36 }),
  );
  scene.add(dew, heart);
  const feet = [-1, 1].map(() => {
    const mesh = new THREE.Mesh(oval, limb);
    root.add(mesh);
    return mesh;
  });
  const arms = [-1, 1].map(() => {
    const mesh = new THREE.Mesh(armSurface(), limb);
    torso.add(mesh);
    return mesh;
  });
  // Contact stays on the floor through spins and cartwheels. It softens with altitude.
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(2.4, 0.25),
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { altitude: { value: 0 } },
      vertexShader: `varying vec2 pos;void main(){pos=uv*2.-1.;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
      fragmentShader: `varying vec2 pos;uniform float altitude;
    void main(){
      float a=max(0.,1.-length(pos))*max(0.,1.-length(pos));
      gl_FragColor=vec4(.43,.21,.025,.39*a/(1.+4.*altitude));
    }`,
    }),
  );
  shadow.renderOrder = -4;
  scene.add(shadow);
  const halo = aura(torso, drop.geometry.parameters.points);
  const previousArms = [null, null];
  const sparks = makeSparkles(scene);
  const beads = sparkTracks.map(() => {
    const bead = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14), limb);
    scene.add(bead);
    return bead;
  });
  let seed = 0x5a617974;
  const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
  const moteQuad = new THREE.PlaneGeometry(0.157, 0.157);
  const motes = Array.from({ length: 5 }, (_, index) => {
    const mesh = new THREE.Mesh(
      moteQuad,
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: { strength: { value: 0 } },
        vertexShader: `varying vec2 disc;void main(){disc=uv*2.-1.;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
        fragmentShader: `varying vec2 disc;uniform float strength;void main(){float a=1.-smoothstep(.17,1.,length(disc));gl_FragColor=vec4(1.,.82,.45,strength*a*a);}`,
      }),
    );
    scene.add(mesh);
    return {
      mesh,
      x: (index % 2 ? -1 : 1) * (0.08 + random() * 0.31),
      raise: 0.38 + random() * 0.07,
    };
  });
  return (pose, style) => {
    const roll = pose.roll || 0,
      scale = pose.size ?? 1,
      pivot = 1.54 * scale;
    for (const [mesh, track] of [
      [heart, pose.heart],
      [dew, pose.bead],
    ]) {
      mesh.visible = !!track && track[2] > 0;
      if (!mesh.visible) continue;
      mesh.position.set(track[0], track[1], 1.04);
      mesh.scale.setScalar(track[2]);
      mesh.rotation.set(-0.11, 0.56 * Math.sin(4 * track[1]), 0.19);
    }
    shadow.position.set(pose.root[0], 0.038, -1.6);
    shadow.material.uniforms.altitude.value = Math.max(0, pose.root[1]);
    root.scale.setScalar(scale);
    root.position.set(pose.root[0] + pivot * Math.sin(roll), pose.root[1] + pivot * (1 - Math.cos(roll)), pose.root[2]);
    root.rotation.set(0, pose.spin || 0, (pose.lean || 0) + roll, "ZXY");
    const width = pose.width * pose.fullness;
    torso.scale.set(width, pose.height, 1 / (width * pose.height));
    torso.position.y = 0.19 * (1 - pose.height) - 0.177 * pose.sit;
    showDrops(pose);
    const bend = pose.bend ?? 0;
    liquid.shape(pose.pressure ?? 0, bend);
    sprig.position.x = bend;
    sprig.visible = !style.bare;
    sprig.rotation.set(
      0.34 * Math.sin(pose.twirl || 0),
      pose.twirl || 0,
      ((pose.twig || 0) * Math.PI) / 180 - 0.65 * bend,
    );
    const oil = palettes[style.color ?? "gold"];
    for (const mat of [body, limb]) mat.uniforms.oil.value.set(...oil.map((channel) => channel / 255));
    for (const [key, value] of Object.entries({
      joy: 0,
      ...pose.face,
      eyeArc: pose.face.eyeArc ?? pose.face.joy ?? 0,
      eyeScale: (style.eyes ?? 1) * pose.face.eyeScale,
      glow: pose.glow,
      fillHeight: pose.fillHeight,
      sweep: pose.sweep,
      sweepGain: pose.sweepGain ?? 1,
      drift: pose.drift,
      chest: pose.chest,
    }))
      body.uniforms[key].value = value;
    large.rotation.set(0.14, -0.09, ((39 + pose.leaf) * Math.PI) / 180);
    small.rotation.set(-0.32, 0.1, ((-12 + pose.leafFollower) * Math.PI) / 180);
    stem.rotation.set(-0.19, 0, -0.57 - 0.004 * pose.leafFollower);
    feet.forEach((foot, index) => {
      const sign = index ? 1 : -1;
      foot.scale.set(0.224 + 0.055 * pose.feet, 0.182 + 0.011 * pose.feet, 0.249 + 0.058 * pose.feet);
      foot.rotation.z = sign * (-0.2 + 0.14 * pose.feet);
      foot.rotation.y = sign * (0.27 + 0.22 * pose.feet);
      const kick = pose.kick?.[index] || 0;
      foot.rotation.z += sign * 0.43 * kick;
      foot.rotation.x = -0.35 * pose.feet + kick * 0.68;
      foot.position.set(
        sign * (0.383 + 0.2 * pose.feet + 0.13 * kick),
        0.182 + 0.034 * pose.feet + 0.15 * kick,
        0.28 + 0.48 * pose.feet,
      );
      if (pose.steps) {
        const [x, y, rot] = pose.steps[index];
        const weight = pose.weight ?? 1;
        const a = pose.lean,
          c = Math.cos(a),
          s = Math.sin(a);
        const localY = (y - pose.root[1]) / scale;
        foot.position.lerp(point([c * x + s * localY, -s * x + c * localY, 0.36]), weight);
        foot.rotation.z += weight * (rot - a - foot.rotation.z);
      }
    });
    arms.forEach((arm, index) => {
      const sign = index ? 1 : -1,
        angle = (pose.arms[index] * Math.PI) / 180,
        heart = index ? 0 : pose.chest;
      const reach = pose.arms[index] === 29 ? 0 : pose.reach || 0;
      const wrist = ((pose.wrists?.[index] || 0) * Math.PI) / 180;
      const hand = pose.hands?.[index];
      const signature = [
        JSON.stringify(hand),
        pose.weight,
        angle,
        heart,
        reach,
        wrist,
        pose.cheeks,
        pose.palmX,
        pose.palmY,
      ].join(",");
      if (signature !== previousArms[index]) shapeArm(arm, sign, angle, heart, reach, wrist, pose, hand);
      previousArms[index] = signature;
    });
    const night = style.variant === "dark" || style.variant === "amoled";
    halo.visible = night && pose.halo > 0;
    halo.material.uniforms.power.value = pose.halo * 0.39;
    sparks.forEach((spark, index) => {
      const point = sparkleAt(pose, index);
      const bead = beads[index];
      bead.visible = !!point && pose.crown > 0;
      spark.visible = !!point && !bead.visible;
      if (!point) return;
      if (bead.visible) {
        bead.position.set(point.x, point.y, 0.65);
        bead.scale.set(point.radius * 0.79, point.radius * 1.42, point.radius);
        bead.rotation.z = 0.85 * (point.theta - Math.PI / 2);
        return;
      }
      spark.position.set(point.x, point.y, 1.05);
      spark.scale.setScalar(point.scale);
      spark.rotation.z = 0.16 * ((index % 3) - 1);
      spark.material.uniforms.edged.value = night ? 0 : 1;
      spark.material.uniforms.opacity.value = point.opacity;
    });
    motes.forEach(({ mesh, x, raise }, index) => {
      const progress = pose.motes[index] ?? 0;
      mesh.visible = progress > 0 && progress < 1;
      mesh.position.set(x, 3.5 + raise * progress, -0.1);
      mesh.material.uniforms.strength.value = 0.96 * Math.sin(Math.PI * progress);
    });
  };
}
