'use strict';
// In-app "Update": pulls the latest main of the QUAD repo from GitHub (https only, fixed hosts) into the
// company folder as ONE zip download (pure-JS unzip, no tar/unzip needed). Works for a private repo when a
// read-only token is saved in office/data/github-token. Never touches projects/, office/data/,
// company/pricing.json or anything outside ROOT. Locked files are skipped and reported, not fatal.
const fs = require('fs');
const path = require('path');
const https = require('https');
const zlib = require('zlib');
const NEEDS_LOGIN = 'محتاج تسجيل دخول GitHub';
const REPO = 'QUAD-EG/QUAD';
const HOSTS = ['api.github.com', 'codeload.github.com', 'github.com'];
const MAX_ZIP = 200 * 1024 * 1024; // compressed download cap
const LIM = { entries: 20000, entry: 100 * 1024 * 1024, total: 500 * 1024 * 1024, ratio: 200 };
// company/pricing-internal.json is the owner's local, untracked floors file: never overwritten (the example template is updated normally).
const SKIP = [/^projects\//, /^office\/data\//, /^office\/node-runtime\//, /^company\/pricing\.json$/, /^company\/pricing-internal\.json$/, /^\.git\//, /^\.gitignore$/];
const REMOVED = ['.claude/skills/company', '.claude/skills/daily', '.claude/skills/hire', '.claude/skills/meeting'];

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
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24), nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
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
    total += data.length; if (total > lim.total) throw new Error('zip كبير زيادة');
    out.push({ name, data });
  }
  return out;
}

function createUpdater({ ROOT, iso, getFn = get, tokens = async () => [] }) {
  const st = { running: false, last: null };
  const root = path.resolve(ROOT);
  async function run() {
    if (st.running) return st; st.running = true; st.last = { at: iso(), ok: null, msg: 'شغّال…' };
    try {
      let buf = null, lastErr = null;
      for (const t of [''].concat(await tokens())) { // public first (no token), then each credential found on the PC
        try { buf = await getFn('api.github.com', `/repos/${REPO}/zipball/main`, t); break; } catch (e) { lastErr = e; if (![401, 403, 404].includes(e.status)) break; }
      }
      const auth = [401, 403, 404].includes(lastErr && lastErr.status);
      if (!buf) { st.running = false; st.last = { at: iso(), ok: false, needsLogin: auth, msg: auth ? NEEDS_LOGIN : 'التحديث فشل: ' + lastErr.message }; return st; }
      const entries = unzip(buf);
      const sha = ((entries[0] && /^[^/]*-([0-9a-f]{7,40})\//i.exec(entries[0].name)) || [])[1] || null; // zipball folder = <owner>-<repo>-<sha>
      let changed = 0, removed = 0; const locked = [];
      for (const en of entries) {
        const rel = en.name.split('/').slice(1).join('/');
        if (!rel || rel.includes('..') || SKIP.some((r) => r.test(rel))) continue;
        const dest = path.resolve(root, rel);
        if (!dest.startsWith(root + path.sep)) continue;
        let same = false; try { same = fs.readFileSync(dest).equals(en.data); } catch { /* new file */ }
        if (same) continue;
        try {
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          const tmp = dest + '.upd'; fs.writeFileSync(tmp, en.data); fs.renameSync(tmp, dest); changed++;
        } catch (err) { try { fs.rmSync(dest + '.upd', { force: true }); } catch { /* ignore */ } locked.push(rel + ' (' + (err.code || err.message) + ')'); }
      }
      for (const r of REMOVED) { const d = path.resolve(root, r); if (fs.existsSync(d) && d.startsWith(root + path.sep)) { fs.rmSync(d, { recursive: true, force: true }); removed++; } }
      const note = locked.length ? ` (${locked.length} ملف مقفول اتخطّى: ${locked.slice(0, 3).join(', ')})` : '';
      if (sha && !locked.length) { try { const vf = path.join(root, 'office', 'data', 'version.json'); fs.mkdirSync(path.dirname(vf), { recursive: true }); fs.writeFileSync(vf, JSON.stringify({ sha, at: iso() }) + '\n'); } catch { /* version is informational */ } }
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
  return { run, check, localSha, status: () => st };
}
module.exports = { createUpdater, unzip };
