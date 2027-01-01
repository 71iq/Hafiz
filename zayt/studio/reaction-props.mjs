import * as THREE from "three";
const pi = Math.PI;
export function buildReactionProps(scene) {
  const add = (g, o) => {
    g.add(o);
    return o;
  };
  const group = () => add(scene, new THREE.Group());
  const mat = (color) => new THREE.MeshStandardMaterial({ color, roughness: 0.39, metalness: 0.07 });
  const ball = (g, m, x, y, z, sx, sy = sx, sz = sx) => {
    const o = add(g, new THREE.Mesh(new THREE.SphereGeometry(1, 32, 24), m));
    o.position.set(x, y, z);
    o.scale.set(sx, sy, sz);
    return o;
  };
  const lathe = (g, m, points) => {
    const path = new THREE.SplineCurve(points.map((q) => new THREE.Vector2(...q))).getPoints(32);
    return add(g, new THREE.Mesh(new THREE.LatheGeometry(path, 48), m));
  };
  // The speed trails are physically behind the rig at all times.
  const streaks = Array.from({ length: 3 }, (_, index) => {
    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { weight: { value: 1 }, bright: { value: index === 1 ? 1 : 0.42 } },
      vertexShader: "varying vec2 p; void main(){p=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}",
      fragmentShader: `varying vec2 p;uniform float bright; uniform float weight;
   void main(){
    float q=abs(2.*p.y-1.);
    float radius=.28+.69*smoothstep(.0,.53,p.x);
    float shade=smoothstep(.0,.095,p.x)*(1.-smoothstep(radius-.17,radius,q));
    vec3 tone=mix(vec3(1.,.60,.07),vec3(1.,.84,.20),smoothstep(.02,.55,p.x));
    tone=mix(tone,vec3(1.,1.,.89),(.70+.30*bright)*smoothstep(.0,.305,p.x)*(1.-smoothstep(.15,.52,q)));
    gl_FragColor=vec4(tone,shade * 0.55 * weight);
   }`,
    });
    return add(scene, new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material));
  });
  const glass = group();
  const oak = mat(0xe0963e),
    cream = mat(0xffefb2),
    teal = mat(0x168d7d),
    fillet = mat(0x8de9cd);
  const surface = new THREE.MeshPhysicalMaterial({
    color: 0xb3efff,
    roughness: 0.13,
    transparent: true,
    opacity: 0.36,
    depthWrite: false,
    clearcoat: 0.75,
    side: THREE.DoubleSide,
  });
  lathe(glass, surface, [
    [0.205, -0.35],
    [0.219, -0.27],
    [0.18, -0.157],
    [0.068, -0.038],
    [0.058, 0],
    [0.068, 0.038],
    [0.18, 0.157],
    [0.219, 0.27],
    [0.205, 0.35],
  ]);
  for (let i of [-1, 1]) {
    const ring = add(glass, new THREE.Group());
    ring.rotation.z = i === 1 ? 0 : pi;
    lathe(ring, teal, [
      [0, 0.3],
      [0.2, 0.302],
      [0.285, 0.315],
      [0.29, 0.38],
      [0.25, 0.413],
      [0, 0.416],
    ]);
    lathe(ring, fillet, [
      [0.283, 0.319],
      [0.296, 0.332],
      [0.292, 0.344],
    ]);
    const post = add(glass, new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.026, 0.633, 12), oak));
    post.position.set(0.241 * i, 0, 0);
  }
  const sand = mat(0xffad20);
  sand.emissive.setHex(0x713503);
  lathe(glass, sand, [
    [0, -0.314],
    [0.19, -0.307],
    [0.184, -0.239],
    [0.105, -0.205],
    [0, -0.148],
  ]);
  lathe(glass, sand, [
    [0, 0.045],
    [0.08, 0.082],
    [0.158, 0.158],
    [0.16, 0.184],
    [0, 0.179],
  ]);
  const shine = mat(0xffffff);
  shine.emissive.setHex(0xbbd6e4);
  for (let sg of [-1, 1]) ball(glass, shine, -0.128, sg * 0.224, 0.166, 0.016, 0.053, 0.016).rotation.z = sg * 0.27;
  const stream = Array.from({ length: 4 }, () => ball(glass, cream, 0, 0, 0, 0.02, 0.032, 0.02));
  return (p) => {
    const weight = p.weight ?? 1;
    streaks.forEach((o, i) => {
      o.visible = !!p.trails;
      if (!o.visible) return;
      o.material.uniforms.weight.value = weight;
      const [x0, x1, y, h, angle] = p.trails[i];
      o.position.set((x0 + x1) / 2, y, -1.2);
      o.rotation.z = angle;
      o.scale.set(x1 - x0, h, 1);
    });
    glass.visible = !!p.glass;
    if (glass.visible) {
      const { x, y, theta, time: t } = p.glass;
      glass.scale.setScalar(1.159 * weight);
      glass.position.set(x, y + 0.042, 1.36);
      glass.rotation.z = theta;
      stream.forEach((o, i) => {
        const q = (t * 2 + i / 4) % 1;
        o.position.y = 0.052 - 0.213 * q * q;
        o.position.x = 0.055 * q * q * theta;
      });
    }
  };
}
