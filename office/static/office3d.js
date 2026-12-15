import * as THREE from 'three';
import { OrbitControls } from './vendor/OrbitControls.js';
import { ST, stKey, ROSTER, setRoster, TUNE, CAMERA, LIGHT, homeSpot } from './office-config.js';
import { buildWorld } from './office-world.js';
import { loadAssets, Person } from './office-people.js';
import { Brain } from './office-brain.js';

const $ = (id) => document.getElementById(id);
const sec = $('tab-office3d'), wrap = $('o3Wrap'), stateEl = $('o3State'), panel = $('o3Panel'), viewBtn = $('o3View');
const V3 = (a) => new THREE.Vector3(...a);
const VIEW3D = { pos: V3(CAMERA.view3d.pos), tgt: V3(CAMERA.view3d.tgt) }, VIEWTOP = { pos: V3(CAMERA.top.pos), tgt: V3(CAMERA.top.tgt) };

let hoverId = null, renderer, scene, camera, controls, world, brain, clock = new THREE.Clock();
let inited = false, failed = false, running = false, top = false, anim = null, T = 0;
let data = new Map(), timer = null, selected = null, loadingData = false, dataErr = false;
let assetsState = 'idle', assetsErr = '', people = new Map(), roomPick = [], personPick = [];
let ctxLost = false, meetingOn = false, pendingMeeting = null;

Object.values(ST).forEach(([n, c]) => { const li = document.createElement('li'), i = document.createElement('i'); i.style.background = c; li.append(i, document.createTextNode(n)); $('o3Legend').appendChild(li); });

// extra toolbar buttons

function showState(msg, retry) {
  if (!msg) { stateEl.hidden = true; return; }
  stateEl.hidden = false; stateEl.textContent = msg;
  if (retry) { const b = document.createElement('button'); b.type = 'button'; b.textContent = 'حاول تاني'; b.onclick = retry; stateEl.append(b); }
}
function refreshState() {
  if (assetsState === 'loading') return showState('بنجهّز المكتب…');
  if (assetsState === 'error') return showState(assetsErr || 'حصلت مشكلة وإحنا بنجهّز المكتب.', loadPeople);
  if (!data.size && dataErr) return showState('حصلت مشكلة وإحنا بنحمّل بيانات الموظفين.', load);
  if (!data.size && loadingData) return showState('جارٍ تحميل الموظفين…');
  showState('');
}

function resize() {
  if (!renderer) return;
  const w = wrap.clientWidth, h = wrap.clientHeight; if (!w || !h) return;
  renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix();
}

function disposeTemp(s) {   // free the throw-away env scene (geometries, materials, textures) once PMREM has baked it
  s.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    (Array.isArray(o.material) ? o.material : o.material ? [o.material] : []).forEach((m) => { if (m.map) m.map.dispose(); m.dispose(); });
  });
}
function setEnv() {
  let pm = null, es = null;
  try { pm = new THREE.PMREMGenerator(renderer); es = world.envScene(); if (scene.environment) scene.environment.dispose(); scene.environment = pm.fromScene(es, 0.04).texture; scene.environmentIntensity = LIGHT.env; } catch (e) { /* env is optional */ }
  if (es) disposeTemp(es);
  if (pm) pm.dispose();
}
function onContextLost(e) {
  e.preventDefault(); ctxLost = true; running = false; showState('اتقطع عرض الـ3D (الجهاز فقد WebGL). بنحاول نرجّعه…');
}
function onContextRestored() {
  ctxLost = false; setEnv(); showState(''); resize(); sync();
}
function teardown() {
  running = false; clearInterval(timer); timer = null;
  people.forEach((p) => p.dispose()); people.clear();
  if (controls) controls.dispose();
  if (renderer) { renderer.dispose(); renderer.domElement.remove(); }
  renderer = null;
}
window.addEventListener('pagehide', (e) => { if (!e.persisted) teardown(); });

function init() {
  inited = true;
  try { renderer = new THREE.WebGLRenderer({ antialias: true }); } catch (e) { renderer = null; }
  if (!renderer) { failed = true; showState('المتصفح أو الجهاز ده مش بيدعم WebGL، فمش هينفع نعرض المكتب 3D.'); return; }
  const phone = matchMedia('(max-width:760px)').matches;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, phone ? 1 : LIGHT.pixelRatioCap));
  renderer.shadowMap.enabled = !phone; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = LIGHT.exposure; renderer.outputColorSpace = THREE.SRGBColorSpace;
  wrap.prepend(renderer.domElement);
  scene = new THREE.Scene(); scene.background = new THREE.Color(0xcfd8e3);
  camera = new THREE.PerspectiveCamera(CAMERA.fov, 1, 0.1, 250); camera.position.copy(VIEW3D.pos);
  controls = new OrbitControls(camera, renderer.domElement); controls.target.copy(VIEW3D.tgt);
  Object.assign(controls, { enableDamping: true, dampingFactor: 0.08, minDistance: CAMERA.minDist, maxDistance: CAMERA.maxDist, maxPolarAngle: CAMERA.maxPolar });
  window.__o3 = { camera, controls };
  controls.update();
  world = buildWorld(scene);
  setEnv();
  renderer.domElement.addEventListener('webglcontextlost', onContextLost);
  renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);
  roomPick = world.pickables;
  resize(); new ResizeObserver(resize).observe(wrap); setupPicking(); loadPeople();
}

async function loadPeople() {
  assetsState = 'loading'; refreshState();
  try {
    const assets = await loadAssets();
    peopleAssets = assets; rosterKey = ''; await rebuildPeople();
    assetsState = 'ready'; applyData(true);
    if (pendingMeeting) { brain.startMeeting(pendingMeeting); pendingMeeting = null; }
  } catch (e) { console.error(e); assetsState = 'error'; assetsErr = 'حصلت مشكلة وإحنا بنحمّل موديلات الموظفين: ' + (e && e.message ? e.message : ''); }
  refreshState();
}

// Only active hired agents (from /api/roster) are rendered; the people are rebuilt whenever the roster changes.
let peopleAssets = null, rosterKey = '';
async function fetchRoster() {
  try { const r = await fetch('/api/roster', { cache: 'no-store' }); if (!r.ok) return null; const l = await r.json(); return Array.isArray(l) ? l : null; } catch (e) { return null; }
}
async function rebuildPeople() {
  if (!peopleAssets) return;
  const list = await fetchRoster(); if (!list) { if (people.size) return; setRoster([]); }
  else { const key = JSON.stringify(list.map((a) => [a.id, a.deskIndex, a.name])); if (key === rosterKey && people.size) return; rosterKey = key; setRoster(list); }
  const picked = selected; if (picked && !ROSTER.has(picked)) closePanel();
  people.forEach((p) => { scene.remove(p.root); p.dispose(); }); people = new Map(); personPick = [];
  brain = new Brain(people); let idx = 0;
  ROSTER.forEach((a, id) => { const p = new Person(id, idx++, peopleAssets, brain); p.placeAt(homeSpot(id)); scene.add(p.root); people.set(id, p); personPick.push(p.proxy); });
  applyData(true);
}
let rosterEs = null;
function watchRoster() { // live roster updates over SSE; the 5 s poll in load() is the fallback
  if (rosterEs || typeof EventSource === 'undefined') return;
  try { rosterEs = new EventSource('/api/roster/stream'); rosterEs.addEventListener('roster', () => { rebuildPeople(); load(); }); rosterEs.onerror = () => { /* auto-retry */ }; } catch (e) { rosterEs = null; }
}

function setupPicking() {
  const ray = new THREE.Raycaster(), mouse = new THREE.Vector2(), cv = renderer.domElement; let down = null;
  const owner = (o) => { while (o) { if (o.userData && o.userData.id) return o.userData.id; o = o.parent; } return null; };
  const pick = (e) => {
    const r = cv.getBoundingClientRect(); mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(mouse, camera);
    const ph = ray.intersectObjects(personPick, false)[0]; if (ph) { const id = owner(ph.object); if (id) return { id }; }
    const rh = ray.intersectObjects(roomPick, false)[0]; return rh ? rh.object.userData : null;
  };
  cv.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
  cv.addEventListener('pointermove', (e) => { if (e.buttons) return; const u = pick(e); hoverId = u && u.id ? u.id : null; cv.style.cursor = u ? 'pointer' : 'grab'; });
  cv.addEventListener('pointerleave', () => { hoverId = null; });
  cv.addEventListener('click', (e) => {
    if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
    const u = pick(e); if (!u) return closePanel();
    if (u.id) { if (window.QuadFocus && ROSTER.has(u.id)) window.QuadFocus.open(u.id); else openPanel(u.id); }
    else if (u.office) document.querySelector('[data-tab="pricing"]').click();
    else if (u.meeting) document.querySelector('[data-tab="coordinator"]').click();
    else closePanel();
  });
}

function toggleView() {
  top = !top; const v = top ? VIEWTOP : VIEW3D;
  anim = { t0: performance.now(), p0: camera.position.clone(), t0v: controls.target.clone(), v };
  viewBtn.textContent = top ? 'منظور 3D' : 'منظور علوي';
}
viewBtn.addEventListener('click', () => { if (camera) toggleView(); });

// ---- statuses (real or simulated) ----
const view = (id) => data.get(id) || { id };
function applyData(force) {
  if (!people.size) return;
  const m = new Map();
  people.forEach((p, id) => { const a = view(id); m.set(id, stKey(a.status || 'idle')); p.setTitle((ROSTER.get(id) || {}).name || (data.get(id) || {}).title_ar || id); world.setScreen(id, m.get(id) === 'in_progress'); });
  brain.setStatuses(m);
  { const n = [...m.values()].filter((k) => k === 'in_progress').length, lv = $('o3Live');
    if (lv) { lv.hidden = n === 0; lv.textContent = n > 1 ? 'بيشتغلوا بالتوازي الآن: ' + n : 'شغّال الآن: ' + n; lv.classList.toggle('par', n > 1); } }
  data.forEach((a, id) => { if (window.OfficeChat) window.OfficeChat.titles[id] = a.title_ar || id; });
  if (selected) fillPanel(selected);
}
// ---- meetings (driven by the real meeting flow, no simulated meetings) ----
function setMeeting(on) { meetingOn = on; }
window.office3dMeeting = (ids) => {
  ids = Array.isArray(ids) ? ids : []; setMeeting(true);
  if (brain) brain.startMeeting(ids); else pendingMeeting = ids;
};
window.office3dGender = (id) => { const p = people.get(id); return p ? p.gender : null; };
window.office3dMeetingSpeak = (id) => {
  try {
    const p = people.get(id); if (!p || !p.inMeeting) return;
    people.forEach((q) => { if (q !== p && q.talk && q.inMeeting) { q.talk = null; q.bubble.visible = false; } });
    people.forEach((q) => { if (q !== p && q.inMeeting && q.loc === 'meeting') q.beginTalk(null, 6, 1, 'listen'); });
    p.beginTalk(null, 6, 0, 'solo'); if (brain) brain.meetT = 6;
  } catch (e) { /* keep meeting playback safe */ }
};
window.office3dEndMeeting = () => { setMeeting(false); pendingMeeting = null; if (brain) brain.endMeeting(); };

function frame() {
  if (!running) return; requestAnimationFrame(frame);
  const dt = Math.min(clock.getDelta(), 0.1); T += dt;
  if (brain) { brain.update(dt); people.forEach((p) => { p.update(dt, T); const near = camera.position.distanceTo(p.root.position) < 11; p.setLabelFull(near || p.id === hoverId || p.id === selected || p.status === 'needs_approval'); }); }
  if (anim) {
    const f = Math.min(1, (performance.now() - anim.t0) / CAMERA.animMs), e = f * f * (3 - 2 * f);
    camera.position.lerpVectors(anim.p0, anim.v.pos, e); controls.target.lerpVectors(anim.t0v, anim.v.tgt, e); if (f >= 1) anim = null;
  }
  const t = controls.target, B = CAMERA.bounds; t.x = Math.max(-B, Math.min(B, t.x)); t.z = Math.max(-B, Math.min(B, t.z)); t.y = Math.max(0, Math.min(3, t.y));
  if (camera.position.y < 0.4) camera.position.y = 0.4;
  controls.update(); renderer.render(scene, camera);
}

async function load() {
  if (loadingData || failed) return; loadingData = true;
  try {
    const r = await fetch('/api/agents', { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status);
    const list = await r.json(); if (!Array.isArray(list)) throw new Error('bad');
    data = new Map(list.map((a) => [a.id, a])); dataErr = false;
    applyData(); rebuildPeople();
  } catch (e) { dataErr = true; }
  finally { loadingData = false; refreshState(); }
}

function fillPanel(id) {
  const a = view(id), s = stKey(a.status);
  const dash = (v) => v || '—', up = a.updated ? new Date(a.updated) : null;
  $('o3Panel').dataset.agent = id; $('o3Title').textContent = a.title_ar || id;
  $('o3Status').textContent = ST[s][0]; $('o3Status').style.color = ST[s][1] === '#9ca3af' ? '#4b5563' : '';
  $('o3Project').textContent = dash(a.project); $('o3Summary').textContent = dash(a.summary_ar);
  $('o3Approval').textContent = dash(a.approval_reason);
  $('o3Updated').textContent = up && !isNaN(up) ? up.toLocaleString('ar-EG') : dash(a.updated);
}
let thread = null;
function openPanel(id) {
  if (selected !== id) {
    if (thread) thread.stop();
    thread = window.OfficeChat ? window.OfficeChat.mount($('o3Chat'), id) : null;
  }
  selected = id; fillPanel(id); panel.hidden = false; $('o3Close').focus({ preventScroll: true });
  if (thread) thread.start();
}
function closePanel() { selected = null; panel.hidden = true; if (thread) { thread.stop(); thread = null; } }
window.office3dOpen = (id) => { openPanel(id); };
// Read-only hooks (used by the browser checks): which hired agents are rendered, and where one is on screen.
window.office3dAgents = () => [...people.keys()];
window.office3dScreen = (id) => {
  const p = people.get(id); if (!p || !camera || !renderer) return null;
  const v = p.root.position.clone(); v.y += 1.0; v.project(camera);
  const r = renderer.domElement.getBoundingClientRect();
  return { x: r.left + (v.x + 1) / 2 * r.width, y: r.top + (1 - v.y) / 2 * r.height };
};
$('o3Close').addEventListener('click', closePanel);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && selected) closePanel(); });

function sync() {
  const vis = !sec.hidden && !document.hidden;
  if (vis && !inited) init();
  if (vis && !failed && !ctxLost && renderer) {
    if (selected && thread) thread.start();
    if (!running) { running = true; clock.getDelta(); resize(); requestAnimationFrame(frame); }
    watchRoster();
    if (!timer) { load(); timer = setInterval(load, TUNE.pollMs); }
  } else {
    running = false; clearInterval(timer); timer = null;
    if (thread) thread.stop();
  }
}
new MutationObserver(sync).observe(sec, { attributes: true, attributeFilter: ['hidden'] });
document.addEventListener('visibilitychange', sync);
sync();
