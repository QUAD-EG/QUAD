'use strict';
// In-app "Update": pulls the latest main of the QUAD repo from GitHub (https only, fixed hosts) into the
// company folder as ONE zip download (pure-JS unzip, no tar/unzip needed). Works for a private repo when a
// read-only token is saved in office/data/github-token. Never touches projects/, office/data/,
// company/pricing.json or anything outside ROOT. Locked files are skipped and reported, not fatal.
const fs = require('fs');
const path = require('path');
const https = require('https');
const zlib = require('zlib');
const vm = require('vm');
const rb = require('./rollback.js');
const NEEDS_LOGIN = 'محتاج تسجيل دخول GitHub';
const REPO = 'QUAD-EG/QUAD';
const HOSTS = ['api.github.com', 'codeload.github.com', 'github.com'];
const MAX_ZIP = 200 * 1024 * 1024; // compressed download cap
const LIM = { entries: 20000, entry: 100 * 1024 * 1024, total: 500 * 1024 * 1024, ratio: 200 };
// company/pricing-internal.json is the owner's local, untracked floors file: never overwritten (the example template is updated normally).
const SKIP = [/^projects\//i, /^office\/data\//i, /^office\/node-runtime\//i, /^company\/pricing\.json$/i, /^company\/pricing-internal\.json$/i, /^\.git\//i, /^\.gitignore$/i];
// Files and folders main no longer ships: deleted after a successful update (the updater itself never deletes otherwise). Stale office
// code and tests matter: the self-improve sandbox copies office/ and runs `node --test office/test/*.test.js`, so an old test of a removed
// module would fail there forever. Each one is backed up first and listed in the update manifest, so a rollback puts it back.
const REMOVED = ['.claude/skills/company', '.claude/skills/daily', '.claude/skills/hire', '.claude/skills/meeting',
  // Phase 3: office/coordinator.js replaced the manager chat, the reply queue and meetings
  'office/manager.js', 'office/replyqueue.js', 'office/test/manager.test.js', 'office/test/replyqueue.test.js', 'office/test/meeting-streaming.test.js'];
const filesUnder = (abs, rel) => { // regular files under a path, as repo-relative paths (symlinks are not followed)
  let st; try { st = fs.lstatSync(abs); } catch { return []; }
  if (st.isFile()) return [rel];
  if (!st.isDirectory()) return [];
  return fs.readdirSync(abs).flatMap((n) => filesUnder(path.join(abs, n), rel + '/' + n));
};

// Antivirus / company proxies re-sign HTTPS with a root that lives only in the Windows certificate store. Node ignores that
// store by default, so the update fails with "self-signed certificate in certificate chain". On such an error we retry once
// trusting the OS store (plus Node's bundled roots). Certificate checking stays ON; nothing is disabled.
const CERT_ERRS = new Set(['SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'CERT_UNTRUSTED']);
function systemCaAgent() {
  try {
    const tls = require('tls');
    if (typeof tls.getCACertificates !== 'function') return null;
    const ca = [].concat(tls.getCACertificates('default'), tls.getCACertificates('system'));
    return ca.length ? new https.Agent({ ca }) : null;
  } catch { return null; }
}
function get(host, p, token, hops = 0, agent) {
  return get1(host, p, token, hops, agent).catch((e) => {
    if (agent || !e || !CERT_ERRS.has(e.code)) throw e;
    const a = systemCaAgent(); if (!a) throw e;
    return get1(host, p, token, hops, a);
  });
}
function get1(host, p, token, hops = 0, agent) {
  return new Promise((resolve, reject) => {
    const headers = { 'User-Agent': 'quad-office', Accept: 'application/vnd.github+json' };
    if (token && host === 'api.github.com') headers.Authorization = 'Bearer ' + token;
    const req = https.get({ host, path: p, headers, agent }, (r) => {
      if ([301, 302, 307].includes(r.statusCode) && r.headers.location && hops < 5) {
        r.resume(); const u = new URL(r.headers.location);
        if (!HOSTS.includes(u.hostname)) return reject(new Error('redirect'));
        return get(u.hostname, u.pathname + u.search, token, hops + 1, agent).then(resolve, reject);
      }
      if (r.statusCode !== 200) {
        r.resume();
        const e = new Error('HTTP ' + r.statusCode + (r.statusCode === 403 ? ' (حد GitHub)' : '')); e.status = r.statusCode;
        return reject(e);
      }
      const c = []; let got = 0;
      r.on('data', (d) => { got += d.length; if (got > MAX_ZIP) return r.destroy(new Error('download too large')); c.push(d); });
      r.on('end', () => resolve(Buffer.concat(c))); r.on('error', reject); r.on('aborted', () => reject(new Error('aborted')));
    });
    req.setTimeout(120000, () => req.destroy(new Error('timeout'))); req.on('error', reject);
  });
}

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

// Minimal zip reader (central directory; stored + deflate) with zip-bomb / Zip64 limits.
function unzip(buf, lim = LIM) {
  let e = buf.length - 22; while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('zip غير صالح');
  if (e >= 20 && buf.readUInt32LE(e - 20) === 0x07064b50) throw new Error('zip64 غير مدعوم');
  const n = buf.readUInt16LE(e + 10); let p = buf.readUInt32LE(e + 16); const out = [];
  if (n === 0xffff || p === 0xffffffff) throw new Error('zip64 غير مدعوم');
  if (n > lim.entries) throw new Error('zip فيه ملفات كتير');
  let total = 0;
  for (let i = 0; i < n; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error('zip تالف');
    const method = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24), nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    if (csize === 0xffffffff || usize === 0xffffffff || off === 0xffffffff) throw new Error('zip64 غير مدعوم');
    const name = buf.toString('utf8', p + 46, p + 46 + nl); p += 46 + nl + xl + cl;
    if (name.endsWith('/')) continue;
    if (usize > lim.entry || total + usize > lim.total) throw new Error('zip كبير زيادة');
    if (csize > 0 && usize / csize > lim.ratio && usize > 1024 * 1024) throw new Error('zip نسبة الضغط مشبوهة');
    if (method !== 0 && method !== 8) throw new Error('zip طريقة ضغط غير مدعومة');
    if (off + 30 > buf.length || buf.readUInt32LE(off) !== 0x04034b50) throw new Error('zip تالف');
    const ds = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
    if (ds + csize > buf.length) throw new Error('zip تالف');
    const raw = buf.subarray(ds, ds + csize);
    const data = method === 0 ? raw : zlib.inflateRawSync(raw, { maxOutputLength: Math.max(usize, 1) });
    if (data.length > lim.entry) throw new Error('zip كبير زيادة');
    if (crc32(data) !== crc) throw new Error('zip checksum غلط: ' + name);
    total += data.length; if (total > lim.total) throw new Error('zip كبير زيادة');
    out.push({ name, data });
  }
  return out;
}

const CHECK_MS = 30 * 60 * 1000, FIRST_MS = 45 * 1000, RETRY_BUSY_MS = 60 * 1000;
// A new office/*.js that does not even compile must never reach the disk (the running version stays untouched).
function compileProblems(entries) {
  const bad = [];
  for (const en of entries) {
    const rel = en.name.split('/').slice(1).join('/');
    if (!/^office\/[^/]+\.js$/.test(rel)) continue;
    try { new vm.Script('(function(exports,require,module,__filename,__dirname){' + en.data.toString('utf8').replace(/^#!.*/, '') + '\n})', { filename: rel }); } catch (e) { bad.push(rel + ': ' + e.message); }
  }
  return bad;
}

function createUpdater({ ROOT, iso, getFn = get, tokens = async () => [], schedule = { setTimeout, clearTimeout } }) {
  const st = { running: false, last: null, auto: { enabled: true, lastCheck: null, lastResult: null, waiting: false, next: null } };
  const root = path.resolve(ROOT);
  const settingsFile = path.join(root, 'office', 'data', 'auto-update.json');
  try { const j = JSON.parse(fs.readFileSync(settingsFile, 'utf-8')); if (j && j.enabled === false) st.auto.enabled = false; } catch { /* default ON */ }
  function setEnabled(on) {
    st.auto.enabled = Boolean(on);
    try { rb.writeJson(settingsFile, { enabled: st.auto.enabled }); } catch { /* best effort */ }
    if (!st.auto.enabled) st.auto.waiting = false;
    return st.auto.enabled;
  }
  async function run() {
    if (st.running) return st;
    const pv = rb.pending(root); // an update still being verified owns the backup folder: never wipe it
    if (pv && Date.now() - Date.parse(pv.at || '') < 10 * 60 * 1000) { st.last = { at: iso(), ok: false, changed: 0, msg: 'تحديث سابق لسه بيتأكّد، جرّب بعد شوية.' }; return st; }
    st.running = true; st.last = { at: iso(), ok: null, msg: 'شغّال…' };
    try {
      let buf = null, lastErr = null;
      for (const t of [''].concat(await tokens())) { // public first (no token), then each credential found on the PC
        try { buf = await getFn('api.github.com', `/repos/${REPO}/zipball/main`, t); break; } catch (e) { lastErr = e; if (![401, 403, 404].includes(e.status)) break; }
      }
      const auth = [401, 403, 404].includes(lastErr && lastErr.status);
      if (!buf) { st.running = false; st.last = { at: iso(), ok: false, needsLogin: auth, msg: auth ? NEEDS_LOGIN : 'التحديث فشل: ' + lastErr.message }; return st; }
      const entries = unzip(buf); // also verifies every file's CRC32
      const bad = compileProblems(entries);
      if (bad.length) { st.running = false; st.last = { at: iso(), ok: false, changed: 0, msg: 'التحديث اترفض (كود مش سليم): ' + bad[0] }; return st; }
      const sha = ((entries[0] && /^[^/]*-([0-9a-f]{7,40})\//i.exec(entries[0].name)) || [])[1] || null; // zipball folder = <owner>-<repo>-<sha>
      const from = localSha();
      const bdir = rb.backupDir(root); try { fs.rmSync(bdir, { recursive: true, force: true }); } catch { /* ignore */ }
      let changed = 0, removed = 0; const locked = [], touched = [];
      for (const en of entries) {
        const rel = en.name.split('/').slice(1).join('/');
        if (!rel || rel.includes('..') || rel.includes('\\') || SKIP.some((r) => r.test(rel))) continue;
        const dest = path.resolve(root, rel);
        if (!dest.startsWith(root + path.sep)) continue;
        let same = false, existed = false; try { existed = true; same = fs.readFileSync(dest).equals(en.data); } catch { existed = false; }
        if (same) continue;
        try {
          if (existed) { const bk = path.join(bdir, 'files', rel); fs.mkdirSync(path.dirname(bk), { recursive: true }); fs.copyFileSync(dest, bk); }
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          const tmp = dest + '.upd'; fs.writeFileSync(tmp, en.data); fs.renameSync(tmp, dest); changed++; touched.push({ rel, existed });
        } catch (err) { try { fs.rmSync(dest + '.upd', { force: true }); } catch { /* ignore */ } locked.push(rel + ' (' + (err.code || err.message) + ')'); }
      }
      if (locked.length && touched.length) { // a half-applied update is worse than none: put everything back
        try { rb.writeJson(rb.pendingFile(root), { from, to: sha, at: iso(), files: touched }); rb.rollback(root, 'locked files'); } catch { /* ignore */ }
        st.last = { at: iso(), ok: false, changed: 0, removed: 0, locked, sha, msg: `التحديث اتلغى: ${locked.length} ملف مقفول (${locked.slice(0, 3).join(', ')}). النسخة القديمة رجعت.` };
        st.running = false; return st;
      }
      const shipped = new Set(entries.map((en) => en.name.split('/').slice(1).join('/')));
      for (const r of REMOVED) {
        const d = path.resolve(root, r);
        if (!d.startsWith(root + path.sep) || !fs.existsSync(d)) continue;
        if (shipped.has(r) || [...shipped].some((x) => x.startsWith(r + '/'))) continue; // main still ships it: keep
        try {
          for (const rel of filesUnder(d, r)) { const bk = path.join(bdir, 'files', rel); fs.mkdirSync(path.dirname(bk), { recursive: true }); fs.copyFileSync(path.join(root, rel), bk); touched.push({ rel, existed: true, removed: true }); }
          fs.rmSync(d, { recursive: true, force: true }); removed++;
        } catch { /* a locked old file stays; it is dead code */ }
      }
      const note = locked.length ? ` (${locked.length} ملف مقفول اتخطّى: ${locked.slice(0, 3).join(', ')})` : '';
      if (sha && !locked.length) { try { const vf = path.join(root, 'office', 'data', 'version.json'); fs.mkdirSync(path.dirname(vf), { recursive: true }); fs.writeFileSync(vf, JSON.stringify({ sha, at: iso() }) + '\n'); } catch { /* version is informational */ } }
      if (changed > 0) { try { rb.writeJson(rb.pendingFile(root), { from, to: sha, at: iso(), files: touched }); } catch { /* no rollback possible, update still applied */ } }
      st.last = { at: iso(), ok: !locked.length, changed, removed, locked, sha,
        msg: (changed || removed ? `اتحدّث ${changed} ملف${removed ? ' وإتشال ' + removed + ' قديم' : ''}. اقفل المكتب وافتحه من الأيقونة.` : locked.length ? '' : 'إنت على آخر نسخة.') + note };
    } catch (e) { st.last = { at: iso(), ok: false, msg: 'التحديث فشل: ' + e.message }; }
    st.running = false; return st;
  }
  // Which commit the running code is (saved by the last in-app update, else the git checkout) vs the newest main on GitHub.
  function localSha() {
    try { const j = JSON.parse(fs.readFileSync(path.join(root, 'office', 'data', 'version.json'), 'utf-8')); if (j && /^[0-9a-f]{7,40}$/i.test(j.sha)) return j.sha; } catch { /* none */ }
    try { return require('child_process').execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf-8', timeout: 5000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null; } catch { return null; }
  }
  async function check() {
    const local = localSha(); let remote = null, err = null;
    for (const t of [''].concat(await tokens())) {
      try { const j = JSON.parse((await getFn('api.github.com', `/repos/${REPO}/commits/main`, t)).toString('utf-8')); remote = String(j.sha || ''); break; } catch (e) { err = e; if (![401, 403, 404].includes(e.status)) break; }
    }
    const same = Boolean(local && remote && (remote.startsWith(local) || local.startsWith(remote)));
    return { local: local ? local.slice(0, 7) : null, remote: remote ? remote.slice(0, 7) : null, upToDate: remote ? (local ? same : null) : null, error: remote ? null : (err ? err.message : 'unknown') };
  }
  // Automatic updates: check on launch and every 30 min; apply only while nothing runs (else retry every minute). onUpdated(st) restarts the app.
  let timer = null, started = null;
  const plan = (ms) => { if (timer) schedule.clearTimeout(timer); st.auto.next = new Date(Date.now() + ms).toISOString(); timer = schedule.setTimeout(tick, ms); if (timer && timer.unref) timer.unref(); };
  async function tick() {
    if (!started) return;
    let wait = CHECK_MS;
    try {
      if (!st.auto.enabled || st.running) { plan(st.running ? RETRY_BUSY_MS : CHECK_MS); return; }
      const c = await check(); st.auto.lastCheck = iso();
      if (c.error) { st.auto.lastResult = 'تعذّر الفحص: ' + c.error; }
      else if (c.upToDate === true) { st.auto.lastResult = 'على آخر نسخة'; st.auto.waiting = false; }
      else if (started.isBusy()) { st.auto.waiting = true; st.auto.lastResult = 'فيه تحديث جديد، مستني الشغل الجاري يخلص'; wait = RETRY_BUSY_MS; }
      else {
        st.auto.waiting = false; const r = await run();
        st.auto.lastResult = (r.last && r.last.msg) || '';
        if (r.last && r.last.ok && r.last.changed > 0) { try { started.onUpdated(r); } catch { /* restart is best effort */ } }
        else if (r.last && r.last.needsLogin) st.auto.lastResult = NEEDS_LOGIN;
      }
    } catch (e) { st.auto.lastResult = 'خطأ: ' + e.message; }
    if (started) plan(wait);
  }
  function startAuto({ isBusy = () => false, onUpdated = () => {}, firstMs = FIRST_MS } = {}) { started = { isBusy, onUpdated }; plan(firstMs); }
  function stopAuto() { started = null; if (timer) schedule.clearTimeout(timer); timer = null; }
  return { run, check, localSha, status: () => st, setEnabled, startAuto, stopAuto, tick };
}
module.exports = { createUpdater, unzip, crc32, compileProblems };
