'use strict';
// Update safety net shared by the updater (server) and the launcher (supervisor). Stdlib only.
// Before an update overwrites files, the old copies go to office/data/update-backup/files/ and a manifest
// office/data/update-pending.json lists every touched file. The launcher restarts the server and waits for
// its health check: confirm() drops the manifest, rollback() puts the old files back.
const fs = require('fs');
const path = require('path');

const dataDir = (root) => path.join(root, 'office', 'data');
const backupDir = (root) => path.join(dataDir(root), 'update-backup');
const pendingFile = (root) => path.join(dataDir(root), 'update-pending.json');
const lastFile = (root) => path.join(dataDir(root), 'update-last.json');
const inside = (root, p) => { const r = path.resolve(root); const x = path.resolve(p); return x.startsWith(r + path.sep); };

function writeJson(f, o) { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(o, null, 2) + '\n'); fs.renameSync(t, f); }
function readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf-8')); } catch { return null; } }

function pending(root) { const j = readJson(pendingFile(root)); return j && Array.isArray(j.files) ? j : null; }
function lastResult(root) { return readJson(lastFile(root)); }

// The new version answered its health check: keep the backup folder (last known good) but stop treating the update as unverified.
function confirm(root, info = {}) {
  const p = pending(root); if (!p) return false;
  try { fs.rmSync(pendingFile(root), { force: true }); } catch { /* ignore */ }
  writeJson(lastFile(root), { at: new Date().toISOString(), ok: true, from: p.from || null, to: p.to || null, verified: true, ...info });
  return true;
}

// Put every touched file back (or delete the ones that did not exist before) and restore version.json.
function rollback(root, reason = 'health check failed') {
  const p = pending(root); if (!p) return { ok: false, restored: 0, deleted: 0, failed: [] };
  let restored = 0, deleted = 0; const failed = [];
  for (const f of p.files) {
    const rel = String(f.rel || ''); const dest = path.resolve(root, rel);
    if (!rel || rel.includes('..') || rel.includes('\\') || !inside(root, dest) || /^(projects|office\/data)\//i.test(rel)) continue;
    try {
      if (f.existed) { fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(path.join(backupDir(root), 'files', rel), dest); restored++; }
      else if (fs.existsSync(dest)) { fs.rmSync(dest, { force: true }); deleted++; }
    } catch (e) { failed.push(rel + ' (' + (e.code || e.message) + ')'); }
  }
  try {
    const vf = path.join(dataDir(root), 'version.json');
    if (p.from) writeJson(vf, { sha: p.from, at: new Date().toISOString(), rolledBack: true }); else fs.rmSync(vf, { force: true });
  } catch { /* informational */ }
  try { fs.rmSync(pendingFile(root), { force: true }); } catch { /* ignore */ }
  writeJson(lastFile(root), { at: new Date().toISOString(), ok: false, rolledBack: true, from: p.from || null, to: p.to || null, reason, failed });
  return { ok: !failed.length, restored, deleted, failed };
}

module.exports = { pending, confirm, rollback, lastResult, backupDir, pendingFile, lastFile, writeJson, readJson };
