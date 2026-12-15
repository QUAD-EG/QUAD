// Shared constants + layout for the 3D office. All tunables live here.
import * as THREE from 'three';

export const ST = {
  idle: ['خامل', '#9ca3af'], in_progress: ['شغال', '#3b82f6'], done: ['خلّص', '#22c55e'],
  failed: ['فشل', '#ef4444'], needs_approval: ['محتاج موافقتك', '#f59e0b'], other: ['حالة أخرى', '#a855f7'],
};
export const stKey = (s) => (ST[s] ? s : (s ? 'other' : 'idle'));
// Active hired agents, in desk order (filled by setRoster from /api/roster). Brain uses it for door order and handoffs.
export const PIPELINE = [];
export const ROSTER = new Map();
// 5 rows x 4 desk slots; a hired agent's deskIndex picks the slot. Desk furniture is built once per slot, people only for the roster.
export const SLOT_COLS = 4;
const ROW_LABELS = ['الصف الأول', 'الصف الثاني', 'الصف الثالث', 'الصف الرابع', 'الصف الخامس'];
export const DEPTS = ROW_LABELS.map((n, r) => [n, Array.from({ length: SLOT_COLS }, (_, i) => 'slot' + (r * SLOT_COLS + i))]);

// ---- layout (metres; floor spans x -15..15, z -10..10; window wall at z=-10) ----
export const WORLD = {
  W: 30, D: 20, WALL_H: 3.4,
  ROW_Z: [-7.4, -3.8, -0.2, 3.4, 7.0], DESK_X0: -11, DESK_DX: 3.4,
  SEAT_DZ: 0.78,      // seated hips are this far behind the desk centre (+z)
  CHAIR_DZ: 0.68,     // chair mesh offset
  FRONT_DZ: 1.55,     // standing point behind the chair
  AISLE_DZ: 2.0,      // walkway line behind each row
  CORR_X: 4,          // vertical corridor between desks and rooms
};
export const MANAGER = { x: 12, z: -6.2, w: 6, d: 6, doorZ: -6.2 };
export const MEETING = { x: 12, z: 5.6, w: 6, d: 8, doorZ: 5.6, tableW: 1.4, tableL: 5 };
export const COFFEE = { x: -13.4, z: 5.5, yaw: -Math.PI / 2 };
export const DOOR_SPOTS_X = 7.8;

export const TUNE = {
  walkSpeed: 1.3, turnRate: 7, fade: 0.25, sitBlend: 0.4,
  heights: { man: 1.75, woman: 1.68 },
  talkDur: 5, segment: 2.4,            // handoff talk length / seconds per speaker turn
  ambientMin: 20, ambientMax: 40, pollMs: 5000,
  meetingTurn: 6,                      // seconds between meeting speakers
  tagY: 1.95, bubbleY: 2.35,
};

// Procedural seated pose (degrees). Direction-based: pitch = angle from straight down toward forward.
export const SIT_POSE = {
  hipsY: 0.55,                          // world height of hips when seated
  thighPitch: 88, thighSplay: 5, shinPitch: 4, headCounter: 0.5, upperSplay: 8,
  typeHz: 8, breathAmp: 0.012, breathHz: 0.25,
  type: { lean: 9, upperPitch: 28, forePitch: 80, foreIn: 14, typeAmp: 3.5 },
  idle: { lean: 3, upperPitch: 22, forePitch: 70, foreIn: 10, typeAmp: 0 },
  done: { lean: -10, upperPitch: 12, forePitch: 55, foreIn: 8, typeAmp: 0 },
};

export const CAMERA = {
  view3d: { pos: [15.5, 9.2, 24.5], tgt: [1.5, 0.8, 0] },
  top: { pos: [0, 34, 0.01], tgt: [0, 0, 0] },
  fov: 45, minDist: 4, maxDist: 48, maxPolar: 1.48, bounds: 16, animMs: 800,
};
export const LIGHT = { exposure: 1.0, sun: 2.8, hemi: 0.62, ambient: 0.1, env: 0.45, pixelRatioCap: 2, shadowSize: 2048 };
export const TINTS = [0xffffff, 0xd6e4ff, 0xffdcd2, 0xd8f0d8, 0xf0e2c0, 0xe0d4f2, 0xc9d6df, 0xf5d0e0];
export const BUBBLE_LINES = ['تمام، هبعتلك الملف', 'خلّصت الجزء بتاعي', 'محتاج مراجعة سريعة', 'ممتاز، كمّل', 'ثواني وأرجعلك',
  'الموضوع ده مهم', 'شكلها كده تمام', 'نظبط التفاصيل بعدين'];

export const V = (x, z, y = 0) => new THREE.Vector3(x, y, z);

// ---- derived spots ----
export const LAYOUT = new Map();
DEPTS.forEach(([name, ids], r) => ids.forEach((id, i) => LAYOUT.set(id,
  { id, row: r, i, dept: name, x: WORLD.DESK_X0 + i * WORLD.DESK_DX, z: WORLD.ROW_Z[r], count: ids.length })));
export const AISLES = WORLD.ROW_Z.map((z) => z + WORLD.AISLE_DZ);

export function homeSpot(id) {
  const d = LAYOUT.get(id);
  return { pos: V(d.x, d.z + WORLD.SEAT_DZ), front: V(d.x, d.z + WORLD.FRONT_DZ), yaw: Math.PI };
}
export const deskSide = (id) => { const d = LAYOUT.get(id); return V(d.x + 0.95, d.z + 0.9); };
export const visitSpot = (id) => { const d = LAYOUT.get(id); return V(d.x + 0.95, d.z + 0.55); };
export function doorSpot(k) { return V(DOOR_SPOTS_X, MANAGER.doorZ - 1.6 + (k % 5) * 0.8); }
export function meetingSpots() {
  const out = [];
  for (let i = 0; i < 5; i++) {
    const z = MEETING.z - 2 + i;
    out.push({ pos: V(MEETING.x - 1.15, z), front: V(MEETING.x - 1.85, z), yaw: Math.PI / 2, side: 'L' });
    out.push({ pos: V(MEETING.x + 1.15, z), front: V(MEETING.x + 1.85, z), yaw: -Math.PI / 2, side: 'R' });
  }
  return out;
}

// Point each active agent's id at its desk slot (LAYOUT.get(agentId) === LAYOUT.get('slotN')); stale aliases are dropped.
export function setRoster(list) {
  for (const id of [...LAYOUT.keys()]) if (!id.startsWith('slot')) LAYOUT.delete(id);
  ROSTER.clear(); PIPELINE.length = 0;
  const sorted = (Array.isArray(list) ? list : []).filter((a) => a && typeof a.id === 'string' && LAYOUT.has('slot' + a.deskIndex)).sort((a, b) => a.deskIndex - b.deskIndex);
  for (const a of sorted) { LAYOUT.set(a.id, LAYOUT.get('slot' + a.deskIndex)); ROSTER.set(a.id, a); PIPELINE.push(a.id); }
}
