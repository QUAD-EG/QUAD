// Procedural office: floor, walls, windows, furniture, rooms, lights. No people here.
import * as THREE from 'three';
import { WORLD as W, MANAGER as MG, MEETING as MT, COFFEE, DEPTS, LAYOUT, LIGHT, meetingSpots } from './office-config.js';

const cvs = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
const mkTex = (c, rep) => {
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  if (rep) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rep[0], rep[1]); } return t;
};
let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

export function makeLabel(text, w, h, bg = 'rgba(17,24,39,.82)', fg = '#fff') {
  const cv = cvs(512, Math.max(64, Math.round(512 * h / w))), tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
  spr.scale.set(w, h, 1); spr.renderOrder = 10;
  spr.userData.set = (t) => {
    if (spr.userData.text === t) return; spr.userData.text = t;
    const g = cv.getContext('2d'); g.clearRect(0, 0, cv.width, cv.height);
    g.fillStyle = bg; g.beginPath(); g.roundRect(3, 3, cv.width - 6, cv.height - 6, cv.height * 0.3); g.fill();
    g.fillStyle = fg; g.font = `bold ${Math.round(cv.height * 0.44)}px Tahoma, Arial, sans-serif`;
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.direction = 'rtl';
    g.fillText(t, cv.width / 2, cv.height / 2 + 2, cv.width - 36); tex.needsUpdate = true;
  };
  spr.userData.set(text); return spr;
}
export function dotTexture() {
  const c = cvs(64, 64), g = c.getContext('2d'); g.fillStyle = '#fff'; g.beginPath(); g.arc(32, 32, 28, 0, 7); g.fill();
  g.strokeStyle = 'rgba(0,0,0,.35)'; g.lineWidth = 4; g.stroke(); return new THREE.CanvasTexture(c);
}

function floorTex() {
  const c = cvs(1024, 1024), g = c.getContext('2d'), rows = 16, ph = 1024 / rows;
  const rc = cvs(512, 512), rg = rc.getContext('2d'), bc = cvs(512, 512), bg = bc.getContext('2d'), hs = 0.5;
  rg.fillStyle = '#9a9a9a'; rg.fillRect(0, 0, 512, 512); bg.fillStyle = '#808080'; bg.fillRect(0, 0, 512, 512);
  for (let r = 0; r < rows; r++) {
    let x = -rnd() * 400;
    while (x < 1024) {
      const len = 320 + rnd() * 300, l = 46 + rnd() * 8, s = 40 + rnd() * 12;
      g.fillStyle = `hsl(${28 + rnd() * 6},${s}%,${l}%)`; g.fillRect(x, r * ph, len, ph);
      g.strokeStyle = 'rgba(60,30,10,.10)'; g.lineWidth = 1;
      for (let k = 0; k < 7; k++) { const yy = r * ph + rnd() * ph; g.beginPath(); g.moveTo(x, yy); g.lineTo(x + len, yy + (rnd() - .5) * 4); g.stroke(); }
      const v = 110 + rnd() * 70; rg.fillStyle = `rgb(${v},${v},${v})`; rg.fillRect(x * hs, r * ph * hs, len * hs, ph * hs);
      bg.strokeStyle = 'rgba(150,150,150,.35)'; bg.lineWidth = 1;
      for (let k = 0; k < 7; k++) { const yy = (r * ph + rnd() * ph) * hs; bg.beginPath(); bg.moveTo(x * hs, yy); bg.lineTo((x + len) * hs, yy + (rnd() - .5) * 2); bg.stroke(); }
      bg.strokeStyle = '#000'; bg.lineWidth = 2; bg.strokeRect(x * hs, r * ph * hs, len * hs, ph * hs);
      g.strokeStyle = 'rgba(40,20,5,.45)'; g.lineWidth = 2; g.strokeRect(x, r * ph, len, ph); x += len;
    }
  }
  const rep = [W.W / 4, W.D / 4], lin = (cv) => { const t = new THREE.CanvasTexture(cv); t.anisotropy = 8; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rep[0], rep[1]); return t; };
  return { map: mkTex(c, rep), roughnessMap: lin(rc), bumpMap: lin(bc) };
}
function softTex() {   // radial soft blob: contact shadows + downlight pools
  const c = cvs(128, 128), g = c.getContext('2d'), gr = g.createRadialGradient(64, 64, 4, 64, 64, 62);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}
function screenTex(kind) {
  const c = cvs(256, 160), g = c.getContext('2d');
  if (kind === 0) {
    g.fillStyle = '#0f172a'; g.fillRect(0, 0, 256, 160); const cols = ['#60a5fa', '#34d399', '#f472b6', '#fbbf24', '#e2e8f0'];
    for (let i = 0; i < 14; i++) { g.fillStyle = cols[(rnd() * 5) | 0]; g.fillRect(14 + ((rnd() * 3) | 0) * 16, 10 + i * 10, 20 + rnd() * 120, 4); }
  } else if (kind === 1) {
    g.fillStyle = '#f1f5f9'; g.fillRect(0, 0, 256, 160); g.fillStyle = '#1e3a8a'; g.fillRect(0, 0, 50, 160);
    g.fillStyle = '#fff'; for (let i = 0; i < 4; i++) { g.fillRect(62 + (i % 2) * 96, 14 + ((i / 2) | 0) * 70, 88, 60); }
    g.fillStyle = '#3b82f6'; g.fillRect(70, 22, 40, 8); g.fillRect(166, 22, 50, 8);
  } else if (kind === 2) {
    g.fillStyle = '#111827'; g.fillRect(0, 0, 256, 160);
    for (let i = 0; i < 10; i++) { const h = 20 + rnd() * 100; g.fillStyle = i % 3 ? '#22c55e' : '#38bdf8'; g.fillRect(16 + i * 23, 150 - h, 15, h); }
  } else { g.fillStyle = '#020617'; g.fillRect(0, 0, 256, 160); g.fillStyle = '#4ade80'; for (let i = 0; i < 11; i++) g.fillRect(10, 10 + i * 13, 30 + rnd() * 160, 3); }
  return mkTex(c);
}
function skyTex() {
  const c = cvs(1024, 256), g = c.getContext('2d'), gr = g.createLinearGradient(0, 0, 0, 256);
  gr.addColorStop(0, '#5b9be0'); gr.addColorStop(0.7, '#cfe4fa'); gr.addColorStop(1, '#eaf2fb'); g.fillStyle = gr; g.fillRect(0, 0, 1024, 256);
  return mkTex(c);
}
function boardTex() {
  const c = cvs(512, 256), g = c.getContext('2d'); g.fillStyle = '#fafafa'; g.fillRect(0, 0, 512, 256);
  g.lineWidth = 3; ['#2563eb', '#dc2626', '#16a34a'].forEach((col, k) => {
    g.strokeStyle = col; g.strokeRect(30 + k * 160, 40 + (k % 2) * 60, 120, 60);
    g.beginPath(); g.moveTo(150 + k * 160, 70 + (k % 2) * 60); g.lineTo(190 + k * 160, 100); g.stroke();
    for (let i = 0; i < 3; i++) { g.beginPath(); g.moveTo(40 + k * 160, 170 + i * 25); g.lineTo(40 + k * 160 + 60 + rnd() * 70, 170 + i * 25); g.stroke(); }
  }); return mkTex(c);
}
function slideTex() {
  const c = cvs(512, 288), g = c.getContext('2d'); g.fillStyle = '#0b1b3a'; g.fillRect(0, 0, 512, 288);
  g.fillStyle = '#fff'; g.font = 'bold 34px Tahoma'; g.fillText('Project status', 30, 56);
  for (let i = 0; i < 6; i++) { g.fillStyle = ['#38bdf8', '#34d399', '#fbbf24'][i % 3]; g.fillRect(40 + i * 72, 250 - (40 + rnd() * 140), 50, 40 + rnd() * 140); }
  return mkTex(c);
}

const gcache = new Map();
const geo = (w, h, d) => { const k = `${w},${h},${d}`; if (!gcache.has(k)) gcache.set(k, new THREE.BoxGeometry(w, h, d)); return gcache.get(k); };
const M = (color, rough = 0.6, metal = 0, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, ...extra });
function box(p, w, h, d, m, x, y, z, o = {}) {
  const s = new THREE.Mesh(geo(w, h, d), m); s.position.set(x, y, z); s.castShadow = o.cast !== false; s.receiveShadow = o.recv !== false;
  if (o.flag) Object.assign(s.userData, o.flag); p.add(s); return s;
}

export function buildWorld(scene) {
  const phone = matchMedia('(max-width:760px)').matches;
  scene.fog = new THREE.FogExp2(0xcfd8e3, 0.012);
  const mats = {
    wall: M(0xf3f1ec, 0.9), wood: M(0xb98a5c, 0.5), darkWood: M(0x5a3a22, 0.45), metal: M(0x2b2f36, 0.4, 0.7), white: M(0xf4f4f5, 0.5),
    glass: new THREE.MeshPhysicalMaterial({ color: 0xaed8f0, roughness: 0.06, metalness: 0.05, clearcoat: 1.0, clearcoatRoughness: 0.08, transparent: true, opacity: 0.22, depthWrite: false }), black: M(0x15181d, 0.4, 0.3),
    fabric: M(0x3b4a63, 0.9), leather: M(0x2a1d16, 0.45), couch: M(0x6b7f8f, 0.9), pot: M(0xc2704d, 0.8), leaf: M(0x2f7d3b, 0.7),
    carpetM: M(0x8d99a8, 1), carpetT: M(0x6f8f93, 1), pad: M(0x23272e, 0.95), light: M(0xfff1d6, 0.5, 0, { emissive: 0xfff1d6, emissiveIntensity: 1.6 }),
  };
  const pickables = [], screens = new Map(), root = new THREE.Group(); scene.add(root);

  // lights
  scene.add(new THREE.HemisphereLight(0xdfeaff, 0x8a6f55, LIGHT.hemi), new THREE.AmbientLight(0xffffff, LIGHT.ambient));
  const sun = new THREE.DirectionalLight(0xfff2dd, LIGHT.sun); sun.position.set(7, 14, -12); sun.target.position.set(0, 0, 0);
  sun.castShadow = true; sun.shadow.mapSize.set(LIGHT.shadowSize, LIGHT.shadowSize);
  Object.assign(sun.shadow.camera, { left: -15, right: 15, top: 11, bottom: -11, near: 1, far: 50 });
  sun.shadow.camera.updateProjectionMatrix(); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.03; scene.add(sun, sun.target);

  // floor + walls
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(W.W, W.D), M(0xffffff, 0.55, 0, floorTex()));
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; root.add(floor);
  box(root, W.W + 0.4, 0.2, W.D + 0.4, mats.darkWood, 0, -0.11, 0, { cast: false });
  box(root, 0.2, W.WALL_H, W.D, mats.wall, -W.W / 2 - 0.1, W.WALL_H / 2, 0);
  // window wall (back, z=-10)
  const zb = -W.D / 2;
  box(root, W.W, 0.8, 0.25, mats.wall, 0, 0.4, zb - 0.1); box(root, W.W, 0.45, 0.25, mats.wall, 0, W.WALL_H - 0.22, zb - 0.1);
  const gl = box(root, W.W, W.WALL_H - 1.25, 0.04, mats.glass, 0, 0.8 + (W.WALL_H - 1.25) / 2, zb, { cast: false });
  for (let x = -W.W / 2; x <= W.W / 2 + 0.01; x += 2.5) box(root, 0.09, W.WALL_H - 1.2, 0.12, mats.metal, x, 0.8 + (W.WALL_H - 1.2) / 2, zb + 0.02, { cast: false });
  box(root, W.W, 0.06, 0.12, mats.metal, 0, 1.9, zb + 0.02, { cast: false });
  const sky = new THREE.Mesh(new THREE.PlaneGeometry(260, 90), new THREE.MeshBasicMaterial({ map: skyTex(), toneMapped: false, fog: false }));
  sky.position.set(0, 20, zb - 90); root.add(sky); gl.userData.win = true;
  // 3D city skyline: one InstancedMesh of low-poly towers at varied depths (real parallax when orbiting)
  {
    const N = phone ? 60 : 76, wc = cvs(64, 128), wg = wc.getContext('2d');
    wg.fillStyle = '#9aa4b2'; wg.fillRect(0, 0, 64, 128);
    for (let y = 4; y < 124; y += 8) for (let x = 4; x < 60; x += 8) { wg.fillStyle = rnd() > 0.35 ? '#2b3a4f' : '#f3d9a0'; wg.fillRect(x, y, 5, 5); }
    const wt = new THREE.CanvasTexture(wc); wt.colorSpace = THREE.SRGBColorSpace;
    const bm = new THREE.MeshStandardMaterial({ color: 0xffffff, map: wt, emissive: 0xffe2a8, emissiveMap: wt, emissiveIntensity: 0.12, roughness: 0.85, metalness: 0 });
    const city = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), bm, N), dm = new THREE.Object3D(), cc = new THREE.Color();
    for (let i = 0; i < N; i++) {
      const w = 3 + rnd() * 6, d = 3 + rnd() * 6, h = 6 + Math.pow(rnd(), 1.8) * 24, x = -90 + (i / N) * 180 + (rnd() - .5) * 4, z = zb - 16 - rnd() * 70;
      dm.position.set(x, h / 2 - 1, z); dm.scale.set(w, h, d); dm.updateMatrix(); city.setMatrixAt(i, dm.matrix);
      cc.setHSL(0.58 + rnd() * 0.05, 0.14 + rnd() * 0.12, 0.3 + rnd() * 0.3); city.setColorAt(i, cc);
    }
    city.instanceMatrix.needsUpdate = true; city.instanceColor.needsUpdate = true; root.add(city);
  }

  // ceiling light panels (hung, no ceiling so the camera can look in)
  for (const x of [-9, -3, 3]) for (const z of [-6, 0, 6]) {
    box(root, 2.4, 0.05, 0.5, mats.light, x, 3.25, z, { cast: false });
    box(root, 0.02, 0.2, 0.02, mats.metal, x - 1, 3.4, z, { cast: false }); box(root, 0.02, 0.2, 0.02, mats.metal, x + 1, 3.4, z, { cast: false });
  }

  // soft contact shadows + warm downlight pools (flat, depthWrite off)
  const softT = softTex(), shadowM = new THREE.MeshBasicMaterial({ map: softT, color: 0x000000, transparent: true, opacity: 0.22, depthWrite: false, fog: false });
  const poolM = new THREE.MeshBasicMaterial({ map: softT, color: 0xffd9a0, transparent: true, opacity: 0.16, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
  const flat = (p, m, w, d, x, z, y = 0.012) => { const f = new THREE.Mesh(geo2(w, d), m); f.rotation.x = -Math.PI / 2; f.position.set(x, y, z); f.renderOrder = 1; p.add(f); return f; };
  const g2 = new Map(); const geo2 = (w, d) => { const k = w + ',' + d; if (!g2.has(k)) g2.set(k, new THREE.PlaneGeometry(w, d)); return g2.get(k); };
  if (!phone) for (const x of [-9, -3, 3]) for (const z of [-6, 0, 6]) flat(root, poolM, 3.6, 2.4, x, z, 0.015);

  // shared furniture parts
  const hub = new THREE.CylinderGeometry(0.035, 0.035, 0.3, 8), wheel = new THREE.SphereGeometry(0.03, 6, 6);
  function chair(m, big = false) {
    const g = new THREE.Group(), s = big ? 1.2 : 1;
    box(g, 0.46 * s, 0.07, 0.46 * s, m, 0, 0.47, 0); box(g, 0.44 * s, 0.5 * s, 0.06, m, 0, 0.78, -0.22 * s);
    const h = new THREE.Mesh(hub, mats.metal); h.position.y = 0.28; h.castShadow = true; g.add(h);
    for (let i = 0; i < 5; i++) {
      const a = i * Math.PI * 2 / 5; const l = box(g, 0.3, 0.03, 0.05, mats.metal, Math.cos(a) * 0.15, 0.1, Math.sin(a) * 0.15); l.rotation.y = -a;
      const w = new THREE.Mesh(wheel, mats.black); w.position.set(Math.cos(a) * 0.3, 0.04, Math.sin(a) * 0.3); g.add(w);
    }
    if (big) { box(g, 0.05, 0.05, 0.4, m, -0.3, 0.62, -0.05); box(g, 0.05, 0.05, 0.4, m, 0.3, 0.62, -0.05); }
    return g;
  }
  function desk(g, w, d, wood) {
    box(g, w, 0.04, d, wood, 0, 0.74, 0);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) box(g, 0.05, 0.72, 0.05, mats.metal, sx * (w / 2 - 0.05), 0.36, sz * (d / 2 - 0.05));
    box(g, w - 0.1, 0.25, 0.02, wood, 0, 0.6, -d / 2 + 0.05);
  }
  function monitor(g, id, tex, z) {
    const sm = M(0x111111, 0.3, 0, { map: tex, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.9 });
    box(g, 0.6, 0.36, 0.025, mats.black, 0, 1.08, z); box(g, 0.04, 0.2, 0.04, mats.metal, 0, 0.84, z); box(g, 0.22, 0.015, 0.14, mats.metal, 0, 0.765, z);
    const s = new THREE.Mesh(new THREE.PlaneGeometry(0.56, 0.32), sm); s.position.set(0, 1.08, z + 0.014); g.add(s);
    if (id) screens.set(id, sm); return sm;
  }
  const mugG = new THREE.CylinderGeometry(0.04, 0.035, 0.09, 12), mugM = M(0xe8e8ea, 0.4), tex4 = [0, 1, 2, 3].map(screenTex);

  // workstations
  const plants = [];
  DEPTS.forEach(([name, ids], r) => {
    const lc = cvs(512, 96), lg = lc.getContext('2d'); lg.fillStyle = 'rgba(30,64,175,.85)'; lg.beginPath(); lg.roundRect(2, 2, 508, 92, 20); lg.fill();
    lg.fillStyle = '#fff'; lg.font = 'bold 44px Tahoma'; lg.textAlign = 'center'; lg.textBaseline = 'middle'; lg.direction = 'rtl'; lg.fillText(name, 256, 50, 480);
    const dm = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 0.41), new THREE.MeshBasicMaterial({ map: mkTex(lc), transparent: true, opacity: 0.9 }));
    dm.rotation.x = -Math.PI / 2; dm.position.set(-13.1, 0.02, W.ROW_Z[r] + 0.6); root.add(dm);
    ids.forEach((id, i) => {
      const L = LAYOUT.get(id), g = new THREE.Group(); g.position.set(L.x, 0, L.z); root.add(g);
      flat(g, shadowM, 2.4, 1.7, 0, 0.35); desk(g, 1.6, 0.75, mats.wood); monitor(g, id, tex4[(r + i) % 4], -0.17);
      box(g, 0.56, 0.004, 0.26, mats.pad, 0, 0.762, 0.12, { cast: false }); box(g, 0.42, 0.015, 0.14, mats.black, 0, 0.77, 0.13); box(g, 0.06, 0.02, 0.1, mats.black, 0.35, 0.77, 0.13);
      if (rnd() > 0.45) { const mug = new THREE.Mesh(mugG, mugM); mug.position.set(0.6, 0.8, 0.0); mug.castShadow = true; g.add(mug); }
      const c = chair(i % 2 ? mats.fabric : M(0x2f3a4f, 0.9)); c.position.set(0, 0, W.CHAIR_DZ); c.rotation.y = Math.PI; g.add(c);
      if (i < ids.length - 1) box(g, 0.03, 0.5, 1.0, mats.glass, W.DESK_DX / 2, 0.99, 0, { cast: false });
    });
  });

  function plant(x, z, s = 1) {
    const g = new THREE.Group(); g.position.set(x, 0, z); g.scale.setScalar(s); root.add(g);
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.18, 0.42, 14), mats.pot); pot.position.y = 0.21; pot.castShadow = true; g.add(pot);
    for (let i = 0; i < 9; i++) {
      const l = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.8 + (i % 3) * 0.2, 6), mats.leaf), a = i * 2.4;
      l.position.set(Math.cos(a) * 0.08, 0.85, Math.sin(a) * 0.08); l.rotation.set(Math.sin(a) * 0.45, 0, -Math.cos(a) * 0.45); l.castShadow = true; g.add(l);
    }
  }
  [[-14.2, -9.2], [-14.2, 9.2], [2.4, -9.2], [8.2, 9.2], [8.2, -9.6], [14.3, -1.2, 1.2], [7.8, 1.0], [-6.2, 9.3]].forEach((p) => plant(p[0], p[1], p[2] || 1));

  // lounge
  const lg = new THREE.Group(); lg.position.set(5.8, 0, 8.6); root.add(lg);
  box(lg, 3, 0.02, 2.4, mats.carpetT, 0, 0.01, -1.1, { cast: false });
  box(lg, 2.4, 0.4, 0.9, mats.couch, 0, 0.3, 0); box(lg, 2.4, 0.5, 0.2, mats.couch, 0, 0.7, 0.4);
  box(lg, 0.2, 0.3, 0.9, mats.couch, -1.2, 0.55, 0); box(lg, 0.2, 0.3, 0.9, mats.couch, 1.2, 0.55, 0);
  box(lg, 0.7, 0.12, 0.7, M(0xd9a441, 0.9), -0.6, 0.56, -0.05).rotation.y = 0.3; box(lg, 0.7, 0.12, 0.7, M(0xc2554a, 0.9), 0.6, 0.56, -0.05).rotation.y = -0.2;
  box(lg, 1.1, 0.04, 0.6, mats.white, 0, 0.4, -1.4); for (const sx of [-0.45, 0.45]) for (const sz of [-1.15, -1.65]) box(lg, 0.04, 0.38, 0.04, mats.metal, sx, 0.19, sz);
  flat(lg, shadowM, 3.2, 1.8, 0, 0.1, 0.02);
  lg.rotation.y = Math.PI; lg.position.z = 7.4;

  // coffee corner + water cooler
  box(root, 0.6, 0.9, 1.8, mats.white, -14.6, 0.45, COFFEE.z); box(root, 0.64, 0.04, 1.84, mats.darkWood, -14.6, 0.92, COFFEE.z);
  box(root, 0.35, 0.4, 0.4, mats.black, -14.6, 1.14, COFFEE.z - 0.4); box(root, 0.3, 0.25, 0.3, mats.metal, -14.6, 1.04, COFFEE.z + 0.4);
  box(root, 0.4, 0.95, 0.4, mats.white, -14.5, 0.48, 8.7); const bt = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.4, 16), M(0x7cc4f2, 0.2, 0, { transparent: true, opacity: 0.7 }));
  bt.position.set(-14.5, 1.15, 8.7); root.add(bt);
  // whiteboard
  box(root, 0.06, 1.3, 2.5, mats.metal, -14.9, 1.5, -2.2);
  const wb = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 1.2), new THREE.MeshStandardMaterial({ map: boardTex(), roughness: 0.3 }));
  wb.rotation.y = Math.PI / 2; wb.position.set(-14.86, 1.5, -2.2); root.add(wb);

  // rooms
  function room(c, label, flag, lblColor, carpet, eastGlass) {
    const g = new THREE.Group(); g.position.set(c.x, 0, c.z); root.add(g); const f = { flag };
    const cp = box(g, c.w, 0.03, c.d, carpet, 0, 0.015, 0, { cast: false, flag: flag }); pickables.push(cp);
    const H = 2.7, w2 = c.w / 2, d2 = c.d / 2, add = (w, d, x, z, m = mats.glass) => { const s = box(g, w, H, d, m, x, H / 2, z, { cast: false, flag: flag }); pickables.push(s); return s; };
    add(c.w, 0.05, 0, -d2); add(c.w, 0.05, 0, d2);
    if (eastGlass) add(0.05, c.d, w2, 0); else { const e = add(0.12, c.d, w2, 0, mats.wall); e.castShadow = true; }
    const gap = 1.5, dz = c.doorZ - c.z, a = dz - gap / 2 + d2, b = d2 - (dz + gap / 2);
    add(0.05, a, -w2, -d2 + a / 2); add(0.05, b, -w2, d2 - b / 2);
    box(g, 0.08, H, 0.08, mats.metal, -w2, H / 2, dz - gap / 2); box(g, 0.08, H, 0.08, mats.metal, -w2, H / 2, dz + gap / 2); box(g, 0.08, 0.08, gap, mats.metal, -w2, H, dz);
    for (const [x, z] of [[-w2, -d2], [w2, -d2], [-w2, d2], [w2, d2]]) box(g, 0.1, H, 0.1, mats.metal, x, H / 2, z);
    box(g, c.w, 0.05, 0.06, mats.metal, 0, H, -d2); box(g, c.w, 0.05, 0.06, mats.metal, 0, H, d2);
    const l = makeLabel(label, 3.6, 0.8, lblColor); l.position.set(0, 3.3, 0); g.add(l); return g;
  }
  const mg = room(MG, 'مكتب المدير', { office: true }, 'rgba(120,53,15,.9)', mats.carpetM, true);
  const md = new THREE.Group(); md.position.set(0.9, 0, -0.6); mg.add(md); desk(md, 2.2, 0.95, mats.darkWood); box(md, 2.2, 0.06, 0.02, mats.black, 0, 0.74, 0.45, { cast: false });
  monitor(md, null, tex4[1], -0.2);
  const lc = chair(mats.leather, true); lc.position.set(0.9, 0, 0.35); lc.rotation.y = Math.PI; mg.add(lc);
  for (const x of [-0.2, 1.6]) { const gc = chair(mats.fabric); gc.position.set(x, 0, -2.0); mg.add(gc); }
  box(mg, 0.4, 2.2, 2.4, mats.darkWood, 2.75, 1.1, 1.2);
  for (let i = 0; i < 14; i++) box(mg, 0.3, 0.28, 0.06, M(Math.floor(rnd() * 0xffffff), 0.8), 2.52, 0.4 + (i % 4) * 0.5, 0.3 + Math.floor(i / 4) * 0.55);

  const mr = room(MT, 'غرفة الاجتماعات', { meeting: true }, 'rgba(15,118,110,.9)', mats.carpetT, false);
  const tbl = box(mr, MT.tableW, 0.06, MT.tableL, mats.wood, 0, 0.74, 0, { flag: { meeting: true } }); pickables.push(tbl);
  box(mr, 0.12, 0.7, MT.tableL - 0.6, mats.metal, 0, 0.36, 0);
  meetingSpots().forEach((sp) => { const c = chair(mats.fabric); c.position.set(sp.pos.x - MT.x, 0, sp.pos.z - MT.z); c.rotation.y = sp.yaw; mr.add(c); });
  const tvTex = slideTex(), tv = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 1.35), M(0x111111, 0.3, 0, { map: tvTex, emissive: 0xffffff, emissiveMap: tvTex, emissiveIntensity: 0.8 }));
  tv.rotation.y = -Math.PI / 2; tv.position.set(MT.w / 2 - 0.1, 1.6, 0); mr.add(tv); box(mr, 0.05, 1.45, 2.5, mats.black, MT.w / 2 - 0.07, 1.6, 0);

  return {
    pickables, root,
    setScreen(id, on) { const L = LAYOUT.get(id), m = screens.get(L ? L.id : id); if (m) m.emissiveIntensity = on ? 1 : 0.3; },
    envScene() {   // studio interior baked by PMREM: warm floor bounce, cool window panel, dark framing, ceiling strips
      const s = new THREE.Scene(), c = cvs(1024, 512), g = c.getContext('2d'), gr = g.createLinearGradient(0, 0, 0, 512);
      gr.addColorStop(0, '#d9dde3'); gr.addColorStop(0.42, '#6d7078'); gr.addColorStop(0.5, '#4a4a4c'); gr.addColorStop(0.58, '#8a6a4c'); gr.addColorStop(1, '#c79a68');
      g.fillStyle = gr; g.fillRect(0, 0, 1024, 512);
      g.fillStyle = '#bfe0ff'; g.fillRect(300, 150, 360, 150);            // cool window sky panel
      g.fillStyle = '#1b1d22'; for (let x = 300; x <= 660; x += 60) g.fillRect(x - 4, 140, 8, 170); g.fillRect(296, 140, 368, 10); g.fillRect(296, 300, 368, 10);
      g.fillStyle = '#fff4dc'; for (let k = 0; k < 6; k++) g.fillRect(40 + k * 170, 60, 110, 14);   // ceiling light strips
      g.fillStyle = '#16181c'; g.fillRect(0, 240, 1024, 6); for (let k = 0; k < 4; k++) g.fillRect(k * 256 + 120, 100, 10, 150);   // structure
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.mapping = THREE.EquirectangularReflectionMapping;
      s.add(new THREE.Mesh(new THREE.SphereGeometry(10, 32, 16), new THREE.MeshBasicMaterial({ side: THREE.BackSide, map: t })));
      const p = new THREE.Mesh(new THREE.PlaneGeometry(10, 4), new THREE.MeshBasicMaterial({ color: 0xffffff })); p.position.y = 7; p.rotation.x = Math.PI / 2; s.add(p); return s; },
  };
}
