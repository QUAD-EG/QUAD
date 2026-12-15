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
  let block = null; // YAML block scalar (key: > or |): the indented lines that follow are its value
  for (const line of m[1].split(/\r?\n/)) {
    if (block && /^\s+\S/.test(line)) { fm[block] = (fm[block] ? fm[block] + ' ' : '') + line.trim(); continue; }
    block = null;
    const k = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
    if (!k) continue;
    const key = k[1].toLowerCase(), v = k[2].trim();
    if (/^[>|][+-]?$/.test(v)) { fm[key] = ''; block = key; continue; }
    fm[key] = v.replace(/^["']|["']$/g, '').trim();
  }
  return fm;
}

// ---- search (Arabic + English) over skills/**/SKILL.md and .claude/skills/*/SKILL.md ----
// Every file is realpath-bounded inside its base folder (a symlink escaping it is ignored); read-only, never executes anything.
const MAX_SEARCH = 50;
const MAX_SKILL_FILE = 256 * 1024;
const normText = (s) => String(s).toLowerCase().replace(/[\u064b-\u0670\u065f\u0640]/g, '').replace(/[\u0623\u0625\u0622]/g, '\u0627').replace(/\u0629/g, '\u0647').replace(/\u0649/g, '\u064a');
const queryWords = (q) => Array.from(new Set(normText(String(q || '').slice(0, 120)).split(/[\s,.;:!?\u061f\u060c"'()\[\]{}\/\\]+/).filter((w) => w.length >= 2))).slice(0, 8);

function skillFiles(rootDir) {
  const out = [];
  const ls = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; } };
  const walk = (base, dir, depth, source) => {
    for (const e of ls(dir)) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const p = path.join(dir, e.name);
      if (e.isFile() && e.name === 'SKILL.md') out.push({ file: p, base, source });
      else if (e.isDirectory() && depth < 4) walk(base, p, depth + 1, source);
    }
  };
  const sk = path.join(rootDir, 'skills');
  walk(sk, sk, 0, 'skills');
  const cs = path.join(rootDir, '.claude', 'skills');
  for (const e of ls(cs)) if (e.isDirectory() && !e.name.startsWith('.')) out.push({ file: path.join(cs, e.name, 'SKILL.md'), base: cs, source: 'claude' });
  return out;
}

// [{ name, description, path, source, score, snippet }] best first; an empty query lists every skill (by name).
function searchSkills(rootDir, query, opts = {}) {
  const limit = Math.min(MAX_SEARCH, Math.max(1, opts.limit || MAX_SEARCH));
  const words = queryWords(query);
  if (String(query || '').trim() && !words.length) return [];
  let rootReal; try { rootReal = fs.realpathSync(rootDir); } catch { return []; }
  const hits = [], seen = new Set();
  for (const { file, base, source } of skillFiles(rootDir)) {
    let real, baseReal;
    try { real = fs.realpathSync(file); baseReal = fs.realpathSync(base); } catch { continue; }
    if (!real.startsWith(baseReal + path.sep) || !real.startsWith(rootReal + path.sep) || seen.has(real)) continue;
    let text; try { const st = fs.statSync(real); if (!st.isFile() || st.size > MAX_SKILL_FILE) continue; text = fs.readFileSync(real, 'utf-8'); } catch { continue; }
    if (text.includes('\u0000')) continue;
    seen.add(real);
    const rel = path.relative(rootReal, real).split(path.sep).join('/');
    const fm = parseFrontmatter(text) || {};
    const folder = path.basename(path.dirname(real));
    const name = String(fm.name || folder).slice(0, 64);
    const description = String(fm.description || '').slice(0, 300);
    const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
    let score = 0, snippet = '';
    if (words.length) {
      const nName = normText(name + ' ' + folder), nDesc = normText(description);
      for (const w of words) {
        if (nName.includes(w)) score += 5;
        if (nDesc.includes(w)) score += 3;
      }
      for (const ln of body.split(/\r?\n/)) {
        const n = normText(ln); let s = 0;
        for (const w of words) if (n.includes(w)) s++;
        if (s) { score += s; if (!snippet) snippet = ln.trim().slice(0, 200); }
      }
      if (!score) continue;
    }
    hits.push({ name, folder, description, path: rel, source, score, snippet });
  }
  hits.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
  return hits.slice(0, limit);
}

// Skill names an agent may be given: the folder name (or frontmatter name) of an existing SKILL.md.
function knownSkill(rootDir, name) {
  const n = String(name || '').trim();
  if (!n || n.length > 80) return null;
  return searchSkills(rootDir, '', { limit: MAX_SEARCH }).concat(searchSkills(rootDir, n, { limit: MAX_SEARCH }))
    .find((s) => s.folder === n || s.name === n) || null;
}

// Assigned skills injected into an agent prompt: [{name, text}] read from the existing SKILL.md files only (realpath-checked by
// searchSkills), each capped at perCap chars and all of them at totalCap; unknown names are skipped.
function skillTexts(rootDir, names, { perCap = 6000, totalCap = 16000 } = {}) {
  const out = []; let used = 0;
  let rootReal; try { rootReal = fs.realpathSync(rootDir); } catch { return out; }
  for (const n of (Array.isArray(names) ? names : []).slice(0, 50)) {
    if (used >= totalCap) break;
    const k = typeof n === 'string' ? knownSkill(rootDir, n) : null; if (!k) continue;
    let text; try { const real = fs.realpathSync(path.join(rootReal, k.path)); if (!real.startsWith(rootReal + path.sep)) continue; text = fs.readFileSync(real, 'utf-8'); } catch { continue; }
    text = text.replace(/\r\n/g, '\n').slice(0, Math.min(perCap, totalCap - used));
    used += text.length; out.push({ name: k.folder, text });
  }
  return out;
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

  const search = (q, opts) => searchSkills(ROOT, q, opts);
  // Validates a skill list for one agent (roster): unique, existing skills only, max 50.
  function validateAssignment(names) {
    if (!Array.isArray(names)) return { ok: false, errors: ['skills لازم تكون list'] };
    if (names.length > 50) return { ok: false, errors: ['أقصى عدد 50 skill'] };
    const out = [], errors = [];
    for (const n of names) {
      const k = typeof n === 'string' ? knownSkill(ROOT, n) : null;
      if (!k) { errors.push('skill مش موجود: ' + String(n).slice(0, 64)); continue; }
      if (!out.includes(k.folder)) out.push(k.folder);
    }
    return errors.length ? { ok: false, errors } : { ok: true, skills: out };
  }

  return { install, remove, create, catalog, list, normalizeUrl, search, validateAssignment, texts: (names, opts) => skillTexts(ROOT, names, opts) };
}
module.exports = { createSkills, normalizeUrl, parseFrontmatter, searchSkills, knownSkill, skillTexts, RISKY_RE, BAD_KEYS, MAX_BYTES };
