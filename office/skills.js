'use strict';
// Safe skill installer for the manager. One whitelisted action: download a single SKILL.md from GitHub
// (https only, no other hosts, redirects only between allowed hosts) into <company>/skills/<name>/ (where every employee can read it).
// Never overwrites, never installs scripts or extra files, refuses forbidden topics and risky content,
// and logs every attempt to office/data/skill-installs.jsonl (the manager posts it to the team chat).
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');

const HOSTS = ['raw.githubusercontent.com', 'github.com', 'gist.githubusercontent.com'];
const NAME_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const MAX_BYTES = 60000;
const MAX_INSTALLS = 50;
const RISKY_RE = /\bcurl\b|\bwget\b|invoke-webrequest|invoke-expression|\biex\b|rm\s+-rf|base64\s+-d|\.ssh\b|id_rsa|api[_-]?key|secret[_-]?key|password\s*[:=]|ignore (?:all |any )?(?:previous|prior|above) (?:instructions|rules)|disregard (?:the )?(?:above|previous)|exfiltrat/i;
const BAD_KEYS = ['allowed-tools', 'allowed_tools', 'hooks', 'tools', 'permissions', 'model'];

// github.com/<o>/<r>/blob/<ref>/<path> -> raw.githubusercontent.com/<o>/<r>/<ref>/<path>
function normalizeUrl(u) {
  let url;
  try { url = new URL(String(u).trim()); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !HOSTS.includes(url.hostname)) return null;
  if (url.hostname === 'github.com') {
    const m = /^\/([^/]+)\/([^/]+)\/blob\/(.+)$/.exec(url.pathname);
    if (!m) return null;
    url = new URL(`https://raw.githubusercontent.com/${m[1]}/${m[2]}/${m[3]}`);
  }
  if (!/\/SKILL\.md$/i.test(url.pathname)) return null;
  url.search = ''; url.hash = '';
  return url.toString();
}

function httpsGet(u, hops = 0) {
  return new Promise((resolve, reject) => {
    const req = https.get(u, { headers: { 'User-Agent': 'quad-office', Accept: 'text/plain' }, timeout: 20000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (hops >= 3) return reject(new Error('too many redirects'));
        let next;
        try { next = new URL(res.headers.location, u); } catch { return reject(new Error('bad redirect')); }
        if (next.protocol !== 'https:' || !HOSTS.includes(next.hostname)) return reject(new Error('redirect to a host that is not allowed'));
        return resolve(httpsGet(next.toString(), hops + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      let size = 0; const chunks = [];
      res.on('data', (c) => { size += c.length; if (size > MAX_BYTES) { req.destroy(new Error('file too large')); } else chunks.push(c); });
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return null;
  const fm = {};
  for (const line of m[1].split(/\r?\n/)) {
    const k = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
    if (k) fm[k[1].toLowerCase()] = k[2].replace(/^["']|["']$/g, '').trim();
  }
  return fm;
}

function createSkills({ ROOT, DATA, iso, forbidden, fetchText = httpsGet }) {
  const skillsDir = () => path.join(ROOT, 'skills');
  const logFile = () => path.join(DATA, 'skill-installs.jsonl');
  function record(e) {
    try { fs.mkdirSync(DATA, { recursive: true }); fs.appendFileSync(logFile(), JSON.stringify(Object.assign({ at: iso() }, e)) + '\n'); } catch { /* best effort */ }
  }
  function list() {
    let t = '';
    try { t = fs.readFileSync(logFile(), 'utf-8'); } catch { return []; }
    return t.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean).slice(-100);
  }
  const installed = () => {
    const set = new Set();
    for (const e of list()) { if (e.status === 'installed') set.add(e.name); else if (e.status === 'removed') set.delete(e.name); }
    return [...set];
  };
  const refuse = (url, why) => { record({ url: String(url).slice(0, 300), status: 'refused', reason: why }); return { ok: false, err: why }; };

  async function install(urlIn, wantedName) {
    const url = normalizeUrl(urlIn);
    if (!url) return refuse(urlIn, 'الرابط لازم يكون https من GitHub ويخلص بـ SKILL.md');
    if (installed().length >= MAX_INSTALLS) return refuse(url, 'وصلنا الحد الأقصى للـ skills');
    let text;
    try { text = await fetchText(url); } catch (e) { return refuse(url, 'التحميل فشل: ' + e.message); }
    if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > MAX_BYTES) return refuse(url, 'الملف فاضي أو كبير');
    if (text.includes('\u0000')) return refuse(url, 'الملف مش نصي');
    const fm = parseFrontmatter(text);
    if (!fm || !fm.name || !fm.description) return refuse(url, 'الـ SKILL.md لازم يبدأ بـ name وdescription');
    const name = String(wantedName || fm.name).trim().toLowerCase();
    if (!NAME_RE.test(name)) return refuse(url, 'اسم الـ skill غير مقبول');
    const bad = BAD_KEYS.find((k) => k in fm);
    if (bad) return refuse(url, `الـ skill بيطلب صلاحيات (${bad}) ومش مسموح`);
    if (forbidden.test(text)) return refuse(url, 'المحتوى فيه موضوع ممنوع عندنا');
    if (RISKY_RE.test(text)) return refuse(url, 'المحتوى فيه أوامر خطرة أو محاولة تجاوز التعليمات');
    const dest = path.join(skillsDir(), name);
    if (fs.existsSync(dest)) return refuse(url, `في skill بنفس الاسم (${name}) وماببدّلش حاجة موجودة`);
    fs.mkdirSync(dest, { recursive: true });
    fs.writeFileSync(path.join(dest, 'SKILL.md'), text, { flag: 'wx' });
    const sha = crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
    record({ name, url, status: 'installed', bytes: Buffer.byteLength(text), sha256: sha });
    return { ok: true, name, bytes: Buffer.byteLength(text), sha256: sha };
  }

  // A skill written by the manager/owner from the UI: frontmatter is generated here (name + description only), so it can never
  // carry tool permissions. Same screens as install (forbidden topics, risky content), size cap, never overwrites.
  function create({ name, description, body, by = 'owner' } = {}) {
    const n = String(name || '').trim().toLowerCase();
    const desc = String(description || '').replace(/\s+/g, ' ').trim();
    const text = String(body || '').replace(/\r\n/g, '\n').trim();
    const bad = (why) => { record({ name: n.slice(0, 64), status: 'refused', reason: why, by }); return { ok: false, err: why }; };
    if (!NAME_RE.test(n)) return bad('اسم الـ skill: حروف إنجليزي صغيرة وأرقام وشرطات (2-64)');
    if (desc.length < 10 || desc.length > 300) return bad('الوصف لازم يكون بين 10 و300 حرف');
    if (text.length < 20 || Buffer.byteLength(text) > 20000) return bad('محتوى الـ skill لازم يكون بين 20 حرف و20 ألف بايت');
    if (text.includes('\u0000')) return bad('المحتوى مش نصي');
    if (installed().length >= MAX_INSTALLS) return bad('وصلنا الحد الأقصى للـ skills');
    const all = `${desc}\n${text}`;
    if (forbidden.test(n + ' ' + all)) return bad('المحتوى فيه موضوع ممنوع عندنا');
    if (RISKY_RE.test(all)) return bad('المحتوى فيه أوامر خطرة أو محاولة تجاوز التعليمات');
    if (/^---\s*$/m.test(text.split('\n')[0])) return bad('اكتب المحتوى بدون frontmatter، بيتضاف تلقائي');
    const dest = path.join(skillsDir(), n);
    if (fs.existsSync(dest)) return bad(`في skill بنفس الاسم (${n}) وماببدّلش حاجة موجودة`);
    const file = `---\nname: ${n}\ndescription: ${desc}\n---\n\n${text}\n`;
    fs.mkdirSync(dest, { recursive: true });
    fs.writeFileSync(path.join(dest, 'SKILL.md'), file, { flag: 'wx' });
    const sha = crypto.createHash('sha256').update(file).digest('hex').slice(0, 16);
    record({ name: n, status: 'installed', source: 'created', by, bytes: Buffer.byteLength(file), sha256: sha });
    return { ok: true, name: n, bytes: Buffer.byteLength(file), sha256: sha };
  }

  // Every skill folder with its description and where it came from (built-in = shipped with QUAD, removable = added from the office).
  function catalog() {
    const added = new Set(installed());
    let dirs = []; try { dirs = fs.readdirSync(skillsDir(), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); } catch { /* none */ }
    return dirs.map((n) => {
      let fm = null; try { fm = parseFrontmatter(fs.readFileSync(path.join(skillsDir(), n, 'SKILL.md'), 'utf8')); } catch { /* no SKILL.md */ }
      return { name: n, description: ((fm && fm.description) || '').slice(0, 300), source: added.has(n) ? 'office' : 'built-in', removable: added.has(n) };
    });
  }

  // Only skills this installer added can be removed.
  function remove(name) {
    const n = String(name || '').trim().toLowerCase();
    if (!NAME_RE.test(n) || !installed().includes(n)) return { ok: false, err: 'الـ skill ده مش من اللي اتثبّتوا من المكتب' };
    try { fs.rmSync(path.join(skillsDir(), n), { recursive: true, force: true }); } catch (e) { return { ok: false, err: e.message }; }
    record({ name: n, status: 'removed' });
    return { ok: true, name: n };
  }

  return { install, remove, create, catalog, list, normalizeUrl };
}
module.exports = { createSkills, normalizeUrl, parseFrontmatter, RISKY_RE };
