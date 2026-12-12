'use strict';
// Clean client deliverable (Node stdlib only): copies projects/P-NNN/workspace/ into projects/P-NNN/deliverable/
// without any internal files (stage/log/intake/finance/pricing/office data, secrets, dependencies, VCS).
const fs = require('fs');
const path = require('path');

const ID_RE = /^P-\d+$/;
const SKIP_DIRS = new Set(['node_modules', '.git', 'intake', 'finance', 'office', 'data', '.claude']);
const SKIP_FILES = new Set(['stage.json', 'status.json', 'log.md', 'skill-proposals.json']);
const skipFile = (n) => { const l = n.toLowerCase(); return SKIP_FILES.has(l) || l.startsWith('.env') || l.startsWith('pricing-internal') || /\.db-(wal|shm)$/.test(l) || l.endsWith('.pem') || l.endsWith('.key'); };
const MAX_FILES = 5000, MAX_BYTES = 200 * 1024 * 1024;

function exportDeliverable(projectsDir, id) {
  if (typeof id !== 'string' || !ID_RE.test(id)) return { ok: false, code: 400, err: 'bad project id' };
  let root, ws;
  try { root = fs.realpathSync(projectsDir); ws = fs.realpathSync(path.join(projectsDir, id, 'workspace')); } catch { return { ok: false, code: 404, err: 'مفيش workspace للمشروع ده' }; }
  if (!ws.startsWith(root + path.sep)) return { ok: false, code: 400, err: 'workspace خارج مجلد المشاريع' };
  const pdir = path.join(root, id);
  const tmp = path.join(pdir, `.deliverable-${process.pid}-${Date.now()}.tmp`);
  let count = 0, bytes = 0;
  const copyDir = (src, dst, top) => {
    fs.mkdirSync(dst, { recursive: true });
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
      if (e.isSymbolicLink()) continue; // never follow links out of the workspace
      const s = path.join(src, e.name), t = path.join(dst, e.name);
      if (e.isDirectory()) { if (SKIP_DIRS.has(e.name.toLowerCase())) continue; copyDir(s, t, false); }
      else if (e.isFile()) {
        if (skipFile(e.name)) continue;
        if (top && e.name === 'README-CLIENT.md') continue; // copied last below
        const sz = fs.statSync(s).size; bytes += sz;
        if (++count > MAX_FILES || bytes > MAX_BYTES) throw Object.assign(new Error('المشروع كبير على التصدير'), { code: 'ESIZE' });
        fs.copyFileSync(s, t);
      }
    }
  };
  try {
    copyDir(ws, tmp, true);
    for (const cand of [path.join(ws, 'README-CLIENT.md'), path.join(pdir, 'README-CLIENT.md'), path.join(pdir, 'devops', 'README-CLIENT.md')]) {
      try { if (fs.lstatSync(cand).isFile()) { fs.copyFileSync(cand, path.join(tmp, 'README-CLIENT.md')); count++; break; } } catch { /* next */ }
    }
    if (!count) { fs.rmSync(tmp, { recursive: true, force: true }); return { ok: false, code: 400, err: 'مفيش ملفات تتصدّر' }; }
    const out = path.join(pdir, 'deliverable');
    const old = out + '.old-' + process.pid + '-' + Date.now();
    let had = false; try { fs.renameSync(out, old); had = true; } catch { /* none yet */ }
    fs.renameSync(tmp, out);
    if (had) fs.rmSync(old, { recursive: true, force: true });
    return { ok: true, path: `projects/${id}/deliverable`, filesCount: count };
  } catch (e) {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
    return { ok: false, code: e.code === 'ESIZE' ? 413 : 500, err: e.code === 'ESIZE' ? e.message : 'فشل التصدير' };
  }
}
module.exports = { exportDeliverable, ID_RE };
