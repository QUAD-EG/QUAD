#!/usr/bin/env node
'use strict';
// Local pricing office server (Node >= 22, stdlib only). Binds 127.0.0.1. Port of server.py.
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
// Agents folder: .claude/agents (Claude Code); also accept a copy that was not renamed yet.
const AGENTS_DIR = () => ['.claude', 'claude-setup', 'claude'].map((d) => path.join(ROOT, d, 'agents')).find((d) => fs.existsSync(d)) || path.join(ROOT, '.claude', 'agents');
const STATIC = path.join(__dirname, 'static');
const DATA = path.join(__dirname, 'data');
const PROJECTS = path.join(ROOT, 'projects');
const PRICING = path.join(ROOT, 'company', 'pricing.json');
const MAX_BODY = 1024 * 1024;
const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.txt': 'text/plain; charset=utf-8',
};
const AGENT_IDS = ['intake', 'finance', 'orchestrator', 'requirements', 'uiux', 'architecture', 'database',
  'backend', 'frontend', 'review', 'qa', 'devops', 'sales', 'account-manager', 'monitoring'];

// ---------- helpers ----------
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const get = (o, k) => (has(o, k) ? o[k] : undefined);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const len = (s) => [...s].length;
const iso = (d = new Date()) => d.toISOString().slice(0, 19) + 'Z';
const truthy = (v) => (Array.isArray(v) ? v.length > 0 : isObj(v) ? Object.keys(v).length > 0 : Boolean(v));
const readText = (p) => fs.readFileSync(p, 'utf-8').replace(/^﻿/, '').replace(/\r\n?/g, '\n');
const readJson = (p) => JSON.parse(readText(p));
const ls = (d, hidden = false) => {
  try { return fs.readdirSync(d).filter((n) => hidden || !n.startsWith('.')).sort(); } catch { return []; }
};

function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, text, 'utf-8');
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw e;
  }
}

// ---------- pricing validation ----------
function validate(d) {
  if (!isObj(d)) return ['body must be a JSON object'];
  const errs = [];
  const seen = new Set();
  for (const key of ['services', 'addons']) {
    const items = get(d, key);
    if (!Array.isArray(items)) { errs.push(`${key} must be a list`); continue; }
    items.forEach((it, i) => {
      const p = `${key}[${i}]`;
      if (!isObj(it)) { errs.push(`${p} must be an object`); return; }
      const iid = get(it, 'id');
      if (typeof iid !== 'string' || !ID_RE.test(iid)) errs.push(`${p}.id invalid`);
      else if (seen.has(iid)) errs.push(`${p}.id duplicate: ${iid}`);
      else seen.add(iid);
      const pt = get(it, 'pricing_type');
      if (!['fixed', 'custom', 'percent'].includes(pt)) errs.push(`${p}.pricing_type must be fixed, custom or percent`);
      const pc = get(it, 'percent');
      if (pt === 'percent' && !(isNum(pc) && pc >= 0 && pc <= 100)) errs.push(`${p}.percent must be a number 0..100`);
      if (pt === 'fixed' && !isNum(get(it, 'listed_price'))) errs.push(`${p}.listed_price is required for fixed`);
      if (pt === 'custom' && (get(it, 'listed_price') != null || get(it, 'min_price') != null)) errs.push(`${p}: custom services have no price (owner prices them per project)`);
      for (const f of ['listed_price', 'min_price', 'duration_days']) {
        const v = get(it, f);
        if (v != null && !(isNum(v) && v >= 0)) errs.push(`${p}.${f} must be null or number >= 0`);
      }
      const lp = get(it, 'listed_price'), mp = get(it, 'min_price');
      if (isNum(lp) && isNum(mp) && mp > lp) errs.push(`${p}.min_price must be <= listed_price`);
      if (typeof get(it, 'active') !== 'boolean') errs.push(`${p}.active must be boolean`);
      const n = get(it, 'name_ar');
      if (typeof n !== 'string' || !n.trim() || n.length > 200) errs.push(`${p}.name_ar must be a string of 1..200 chars`);
    });
  }
  const ic = get(d, 'internal_cost_per_day');
  if (ic != null && !(isNum(ic) && ic >= 0)) errs.push('internal_cost_per_day must be null or a number >= 0');
  const dr = get(d, 'discount_rules');
  if (!isObj(dr)) errs.push('discount_rules must be an object');
  else {
    const a = get(dr, 'max_discount_pct_without_approval'), b = get(dr, 'max_total_discount_pct');
    let ok = true;
    for (const [k, v] of [['max_discount_pct_without_approval', a], ['max_total_discount_pct', b]]) {
      if (!(isNum(v) && v >= 0 && v <= 100)) { errs.push(`discount_rules.${k} must be a number 0..100`); ok = false; }
    }
    if (ok && a > b) errs.push('max_discount_pct_without_approval must be <= max_total_discount_pct');
    const r = get(dr, 'rules_ar');
    if (!Array.isArray(r) || !r.every((x) => typeof x === 'string')) errs.push('discount_rules.rules_ar must be a list of strings');
  }
  return errs;
}

// ---------- read models ----------
function waiting(all) {
  const paths = [];
  for (const proj of ls(PROJECTS)) {
    for (const sub of all ? ls(path.join(PROJECTS, proj)) : ['finance', 'sales']) {
      paths.push(path.join(PROJECTS, proj, sub, 'stage.json'));
    }
  }
  const out = [];
  for (const p of paths.sort()) {
    let s;
    try { s = readJson(p); } catch { continue; }
    if (!isObj(s) || s.status !== 'needs_approval') continue;
    const parts = path.relative(PROJECTS, p).split(path.sep);
    out.push({
      project: parts[0], agent: s.agent || parts[1],
      kind: ['finance', 'sales'].includes(parts[1]) ? 'pricing' : 'other',
      approval_reason: s.approval_reason ?? null, summary_ar: s.summary_ar ?? null,
      path: 'projects/' + parts.join('/'),
    });
  }
  return out;
}

function extraAgents() {
  const out = new Map();
  for (const f of ls(AGENTS_DIR())) {
    if (!f.endsWith('.md')) continue;
    const aid = f.slice(0, -3);
    if (AGENT_IDS.includes(aid) || !ID_RE.test(aid)) continue;
    let desc = null;
    try {
      const m = /^description:\s*(.+?)\s*$/m.exec(readText(path.join(AGENTS_DIR(), f)).slice(0, 4000));
      desc = m ? [...m[1].replace(/^["']+|["']+$/g, '')].slice(0, 40).join('') : null;
    } catch { /* ignore */ }
    out.set(aid, desc);
  }
  return out;
}

const agentIds = () => [...AGENT_IDS, ...extraAgents().keys()];
const channels = () => [...agentIds(), 'team'];

function agents() {
  const extras = extraAgents();
  const titles = new Map();
  try {
    for (const m of readText(path.join(ROOT, 'docs', 'JOB-DESCRIPTIONS.md')).matchAll(/^##\s+\d+\.\s+(\S+)\s+—\s+(.+?)\s*$/gm)) titles.set(m[1], m[2]);
  } catch { /* ignore */ }
  const companyDirs = { sales: ['sales'], 'account-manager': ['ads'], finance: ['finance'] };
  const out = [];
  for (const aid of [...AGENT_IDS, ...extras.keys()]) {
    let best = null;
    const cands = ls(PROJECTS).map((pr) => path.join(PROJECTS, pr, aid, 'stage.json'))
      .concat((companyDirs[aid] || []).map((x) => path.join(ROOT, 'company', x, 'stage.json')));
    for (const p of cands) {
      let mt, s;
      try {
        mt = fs.statSync(p).mtimeMs;
        if (best && mt <= best.mt) continue;
        s = readJson(p);
      } catch { continue; }
      if (isObj(s)) best = { mt, p, s };
    }
    const item = {
      id: aid, title_ar: titles.get(aid) || extras.get(aid) || aid, status: 'idle', project: null,
      summary_ar: null, approval_reason: null, updated: null,
    };
    if (best) {
      const rel = path.relative(PROJECTS, best.p).split(path.sep)[0];
      Object.assign(item, {
        status: best.s.status || 'idle', project: rel === '..' ? 'company' : rel,
        summary_ar: best.s.summary_ar ?? null, approval_reason: best.s.approval_reason ?? null,
        updated: iso(new Date(best.mt)),
      });
    }
    out.push(item);
  }
  return out;
}

function normStages(st) {
  const out = Object.create(null);
  const str = (v) => (typeof v === 'string' ? v : 'unknown');
  if (isObj(st)) {
    for (const [k, v] of Object.entries(st)) out[k] = str(isObj(v) ? v.status : v);
  } else if (Array.isArray(st)) {
    for (const v of st) if (isObj(v) && (v.agent || v.name)) out[String(v.agent || v.name)] = str(v.status);
  }
  return out;
}

function projects() {
  const names = ls(PROJECTS, true).filter((n) => {
    try { return fs.statSync(path.join(PROJECTS, n)).isDirectory(); } catch { return false; }
  }).reverse();
  return names.map((n) => {
    const d = path.join(PROJECTS, n);
    let s = {};
    try { const j = readJson(path.join(d, 'status.json')); if (isObj(j)) s = j; } catch { /* ignore */ }
    let title = null;
    try { title = [...readText(path.join(d, 'input', 'request.txt'))].slice(0, 80).join('') || null; } catch { /* ignore */ }
    return { id: n, state: s.state || 'unknown', current_stage: s.current_stage ?? null, title, stages: normStages(s.stages) };
  });
}

// ---------- chat & meetings ----------
function chatRead(ch) {
  let lines;
  try {
    lines = readText(path.join(DATA, 'chat', ch + '.jsonl')).split('\n');
  } catch { return []; }
  if (lines[lines.length - 1] === '') lines.pop();
  const out = [];
  for (const ln of lines.slice(-200)) { try { out.push(JSON.parse(ln)); } catch { /* skip */ } }
  return out;
}

function chatPost(ch, d) {
  if (!isObj(d)) return [null, ['body must be a JSON object']];
  const errs = [];
  const raw = get(d, 'text');
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!(len(text) >= 1 && len(text) <= 4000)) errs.push('text must be a string of 1..4000 chars');
  // Only the owner posts over HTTP; agent replies are written by the server or the /company run directly.
  const frm = has(d, 'from') ? d.from : 'owner';
  if (frm !== 'owner') errs.push('from must be owner');
  if (errs.length) return [null, errs];
  const msg = { from: frm, text, at: iso() };
  fs.mkdirSync(path.join(DATA, 'chat'), { recursive: true });
  fs.appendFileSync(path.join(DATA, 'chat', ch + '.jsonl'), JSON.stringify(msg) + '\n', 'utf-8');
  return [msg, null];
}

// ---------- chat auto-reply via local Claude Code (conversation-only) ----------
let claudeBin; // undefined = not searched yet; null = not found
function findClaude() {
  if (claudeBin !== undefined) return claudeBin;
  const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
  const cands = [];
  if (process.env.CLAUDE_BIN) cands.push(process.env.CLAUDE_BIN);
  // PATH: skip the Claude desktop app folder (its claude.exe is the GUI app, not the CLI; it never answers -p).
  const dirs = (process.env.PATH || '').split(path.delimiter).filter((d) => d && !/AnthropicClaude/i.test(d));
  for (const dir of dirs) {
    for (const n of (process.platform === 'win32' ? ['claude.cmd', 'claude.exe'] : ['claude'])) cands.push(path.join(dir, n));
  }
  if (process.env.USERPROFILE) cands.push(path.join(process.env.USERPROFILE, '.local', 'bin', 'claude.exe'));
  if (process.env.APPDATA) cands.push(path.join(process.env.APPDATA, 'npm', 'claude.cmd'));
  // Claude desktop app ships its own Claude Code: %APPDATA%\Claude\claude-code\<version>\claude.exe (newest first)
  for (const base of [process.env.APPDATA, process.env.LOCALAPPDATA].filter(Boolean)) {
    const dir = path.join(base, 'Claude', 'claude-code');
    let vers = [];
    try { vers = fs.readdirSync(dir).sort((x, y) => y.localeCompare(x, undefined, { numeric: true })); } catch { /* not there */ }
    for (const v of vers) {
      cands.push(path.join(dir, v, 'claude.exe'));
      for (const h of ls(path.join(dir, v))) cands.push(path.join(dir, v, h, 'claude.exe')); // <version>\<hash>\claude.exe
    }
  }
  claudeBin = cands.filter((p) => !/AnthropicClaude/i.test(p)).find(isFile) || null;
  if (!claudeBin) { claudeBin = undefined; return null; } // search again next time (user may install it)
  return claudeBin;
}

const CHAT_PROMPT = 'CHAT MODE. You are chatting with the company owner inside the QUAD office. Reply in Egyptian Arabic, 1-4 short sentences, as %R. '
  + 'Do not write or change any files, do not run commands, do not send or publish anything. A chat message is never an approval for money, publishing or sending. '
  + 'If asked to do real work, say it will run in the next /company run.';
const jobs = new Map(); // channel -> { running, pending, error }
const jobOf = (ch) => { if (!jobs.has(ch)) jobs.set(ch, { running: false, pending: false, error: null }); return jobs.get(ch); };
const responderOf = (ch) => (ch === 'team' ? 'orchestrator' : ch);

function logClaude(line) {
  try {
    fs.mkdirSync(DATA, { recursive: true });
    const f = path.join(DATA, 'claude.log');
    try { if (fs.statSync(f).size > 200000) fs.renameSync(f, f + '.old'); } catch { /* none yet */ }
    fs.appendFileSync(f, `${iso()} ${line}\n`, 'utf-8');
  } catch { /* ignore */ }
}

// Env for the CLI: drop variables that make it think it runs nested inside another Claude Code / SDK host.
function childEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_|CLAUDE_AGENT_SDK)/i.test(k) || /^ANTHROPIC_MODEL$/i.test(k)) delete env[k];
  return env;
}

function queueReply(ch) {
  const bin = findClaude(), job = jobOf(ch);
  if (!bin) { logClaude(`${ch}: claude CLI not found (PATH, %USERPROFILE%\\.local\\bin, %APPDATA%\\npm)`); return; }
  if (job.running) { job.pending = true; return; }
  job.running = true; job.error = null;
  const responder = responderOf(ch);
  logClaude(`${ch}: start (bin=${bin})`);
  let done = false;
  const finish = (err) => {
    if (done) return;
    logClaude(`${ch}: ${err ? 'ERROR ' + err : 'ok'} (bin=${bin})`);
    done = true; job.running = false; job.error = err || null;
    if (job.pending) { job.pending = false; queueReply(ch); }
  };
  try {
    const model = 'haiku'; // chat always runs on Haiku (cheap); real work runs in /company with each agent's own model
    let body = '';
    const raw = readText(path.join(AGENTS_DIR(), responder + '.md'));
    const fm = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(raw);
    body = fm ? fm[2] : raw;
    const prompt = `${body.trim()}\n\n${CHAT_PROMPT.replace('%R', responder)}\n\n`
      + chatRead(ch).slice(-20).map((m) => `${m.from}: ${m.text}`).join('\n') + '\n\nرد دلوقتي:';
    const args = ['-p', '--model', model, '--allowedTools', 'Read,Glob,Grep',
      '--disallowedTools', 'Bash,PowerShell,Edit,Write,NotebookEdit,WebFetch,WebSearch,Agent,Task',
      '--permission-mode', 'dontAsk', '--strict-mcp-config',
      // chat-settings.json blanks ANTHROPIC_BASE_URL/AUTH_TOKEN/MODEL that a user-level ~/.claude/settings.json may set
      // (e.g. a local proxy that is not running): chat then uses the owner's own Claude login with real Haiku.
      '--settings', path.join(__dirname, 'chat-settings.json'), '--max-turns', '8', '--output-format', 'text'];
    const cmd = /\.cmd$/i.test(bin);
    const child = require('child_process').spawn(cmd ? (process.env.ComSpec || 'cmd.exe') : bin,
      cmd ? ['/d', '/s', '/c', `""${bin}" ${args.map((a) => (/[\s,]/.test(a) ? `"${a}"` : a)).join(' ')}"`] : args,
      { cwd: ROOT, env: childEnv(), windowsHide: true, windowsVerbatimArguments: cmd, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', errOut = '';
    const killTree = () => { if (process.platform === 'win32' && child.pid) require('child_process').spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true }); else child.kill(); };
    const timer = setTimeout(() => { killTree(); finish('timeout after 120s'); }, 120000);
    child.stdout.on('data', (c) => { if (out.length < 65536) out += c; });
    child.stderr.on('data', (c) => { errOut = (errOut + c).slice(-500); });
    child.stdin.on('error', () => { /* ignore EPIPE */ });
    child.on('error', (e) => { clearTimeout(timer); finish(`spawn failed: ${e.message}`); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (done) return;
      if (code === 0 && out.trim()) {
        try {
          fs.appendFileSync(path.join(DATA, 'chat', ch + '.jsonl'),
            JSON.stringify({ from: responder, text: out.trim().slice(0, 4000), at: iso() }) + '\n', 'utf-8');
          return finish(null);
        } catch (e) { return finish(`write failed: ${e.message}`); }
      }
      finish(`claude exited with code ${code}${errOut ? ': ' + errOut.trim() : ''}`);
    });
    child.stdin.end(prompt);
  } catch (e) { finish(`reply failed: ${e.message}`); }
}

let lastMs = 0, seq = 0;
function meetingPost(d) {
  if (!isObj(d)) return [null, ['body must be a JSON object']];
  const errs = [];
  const title = get(d, 'title'), att = get(d, 'attendees');
  const tr = has(d, 'transcript') ? d.transcript : '';
  if (typeof title !== 'string' || !(len(title.trim()) >= 1 && len(title.trim()) <= 200)) errs.push('title must be a string of 1..200 chars');
  const ids = agentIds();
  if (!Array.isArray(att) || !att.every((a) => typeof a === 'string' && ids.includes(a))) errs.push('attendees must be a list of agent ids');
  if (typeof tr !== 'string' || len(tr) > 100000) errs.push('transcript must be a string up to 100000 chars');
  if (errs.length) return [null, errs];
  const t = new Date();
  seq = t.getTime() === lastMs ? seq + 1 : 0;
  lastMs = t.getTime();
  const stamp = t.toISOString().replace(/[-:]/g, '').slice(0, 15);
  const micro = String(t.getMilliseconds()).padStart(3, '0') + String(seq % 1000).padStart(3, '0');
  const m = { id: `${stamp}${micro}Z`, title: title.trim(), attendees: att, transcript: tr, at: iso() };
  writeAtomic(path.join(DATA, 'meetings', m.id + '.json'), JSON.stringify(m, null, 2));
  return [m, null];
}

function meetings() {
  const out = [];
  const files = ls(path.join(DATA, 'meetings')).filter((f) => f.endsWith('.json')).reverse();
  for (const f of files) {
    let m;
    try { m = readJson(path.join(DATA, 'meetings', f)); } catch { continue; }
    if (!isObj(m)) continue;
    out.push({ id: m.id ?? null, title: m.title ?? null, attendees: m.attendees ?? null, at: m.at ?? null, has_decisions: truthy(m.decisions) });
  }
  return out;
}

// ---------- http ----------
function send(res, code, body, ctype = 'application/json; charset=utf-8', extra = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body), 'utf-8');
  res.writeHead(code, { 'Content-Type': ctype, 'Content-Length': buf.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
  res.end(buf);
}

function serveStatic(res, urlPath) {
  let rel;
  try { rel = urlPath === '/' ? 'index.html' : decodeURIComponent(urlPath).replace(/^[/\\]+/, ''); } catch { rel = null; }
  const root = path.resolve(STATIC);
  const full = rel && !rel.includes('\0') ? path.resolve(root, rel) : null;
  try {
    if (!full || !full.startsWith(root + path.sep)) throw new Error('outside');
    const real = fs.realpathSync(full);
    if (!real.startsWith(fs.realpathSync(root) + path.sep) || !fs.statSync(real).isFile()) throw new Error('nf');
    send(res, 200, fs.readFileSync(real), MIME[path.extname(real).toLowerCase()] || 'application/octet-stream');
  } catch {
    send(res, 404, { errors: ['not found'] });
  }
}

// Reads and parses the JSON body; returns undefined after sending an error response.
function readBody(req, res, cb) {
  const raw = req.headers['content-length'];
  if (raw === undefined || !/^\s*[+-]?\d+\s*$/.test(raw)) return send(res, 400, { errors: ['Content-Length required'] });
  const n = parseInt(raw, 10);
  if (n < 0 || n > MAX_BODY) return send(res, 413, { errors: ['body too large (max 1 MB)'] }, undefined, { Connection: 'close' });
  const chunks = [];
  let got = 0;
  req.on('data', (c) => { got += c.length; if (got <= MAX_BODY) chunks.push(c); });
  req.on('end', () => {
    let data;
    try {
      data = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks)));
    } catch { return send(res, 400, { errors: ['invalid JSON'] }); }
    cb(data);
  });
}

function handle(req, res) {
  // Local-only guard: block DNS rebinding (Host) and cross-site requests (Origin, Content-Type).
  const port = req.socket.localPort;
  const okHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (!okHosts.includes(String(req.headers.host || '').toLowerCase())) return send(res, 403, { errors: ['bad host'] });
  const origin = req.headers.origin;
  if (origin && !okHosts.map((h) => `http://${h}`).includes(String(origin).toLowerCase())) return send(res, 403, { errors: ['bad origin'] });
  if ((req.method === 'POST' || req.method === 'PUT') && !/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) return send(res, 415, { errors: ['Content-Type must be application/json'] });
  const qi = req.url.indexOf('?');
  const urlPath = qi < 0 ? req.url : req.url.slice(0, qi);
  const query = qi < 0 ? '' : req.url.slice(qi + 1);
  const method = req.method;

  if (method === 'GET') {
    if (urlPath === '/api/pricing') {
      try { return send(res, 200, readJson(PRICING)); } catch (e) { return send(res, 500, { errors: [`cannot read pricing: ${e.message}`] }); }
    }
    if (urlPath === '/api/waiting') return send(res, 200, waiting(query.split('&').includes('scope=all')));
    if (urlPath === '/api/agents') return send(res, 200, agents());
    if (urlPath === '/api/projects') return send(res, 200, projects());
    if (urlPath === '/api/meetings') return send(res, 200, meetings());
    if (urlPath.startsWith('/api/meetings/')) {
      const mid = urlPath.slice('/api/meetings/'.length);
      if (!/^[0-9A-Za-z]+$/.test(mid)) return send(res, 400, { errors: ['invalid meeting id'] });
      let text;
      try { text = readText(path.join(DATA, 'meetings', mid + '.json')); } catch { return send(res, 404, { errors: ['meeting not found'] }); }
      try { return send(res, 200, JSON.parse(text)); } catch { return send(res, 500, { errors: ['meeting file is corrupt'] }); }
    }
    if (urlPath.startsWith('/api/chat/')) {
      let ch = urlPath.slice('/api/chat/'.length);
      const st = ch.endsWith('/status');
      if (st) ch = ch.slice(0, -7);
      if (!channels().includes(ch)) return send(res, 404, { errors: ['unknown channel'] });
      if (st) {
        const j = jobOf(ch);
        return send(res, 200, { typing: j.running, responder: responderOf(ch), error: j.error, available: Boolean(findClaude()) });
      }
      return send(res, 200, chatRead(ch));
    }
    if (urlPath === '/api/version') return send(res, 200, { build: BUILD });
    if (urlPath === '/api/claude') { const p = findClaude(); return send(res, 200, { available: Boolean(p), path: p }); }
    if (urlPath.startsWith('/api/')) return send(res, 404, { errors: ['not found'] });
    return serveStatic(res, urlPath);
  }

  if (method === 'POST' && urlPath === '/api/claude/login') {
    // Opens a visible console window running `claude` so the owner can sign in (no PowerShell needed).
    const bin = findClaude();
    if (!bin) return send(res, 404, { errors: ['Claude Code not found on this computer'] });
    if (process.platform !== 'win32') return send(res, 400, { errors: ['sign-in window is for Windows'] });
    const child = require('child_process').spawn('cmd.exe', ['/c', 'start', '"Claude login"', 'cmd.exe', '/k', `"${bin}" --settings "${path.join(__dirname, 'chat-settings.json')}"`],
      { cwd: ROOT, windowsHide: false, detached: true, stdio: 'ignore', windowsVerbatimArguments: true });
    child.on('error', () => {});
    child.unref();
    logClaude(`login window opened (bin=${bin})`);
    return send(res, 200, { ok: true, note_ar: 'اتفتح شباك Claude. اكتب /login فيه وسجّل دخول، وبعدين ارجع للمكتب.' });
  }

  if (method === 'POST' && urlPath === '/api/ping') {
    // Heartbeat from the office tab. The server stops itself when the tab goes quiet.
    lastPing = Date.now(); pinged = true;
    return send(res, 200, { ok: true });
  }

  if (method === 'POST') {
    const ch = urlPath.startsWith('/api/chat/') ? urlPath.slice('/api/chat/'.length) : null;
    if (urlPath !== '/api/meetings' && !(ch !== null && channels().includes(ch))) return send(res, 404, { errors: ['not found'] });
    return readBody(req, res, (data) => {
      try {
        const [result, errs] = ch === null ? meetingPost(data) : chatPost(ch, data);
        if (errs) send(res, 400, { errors: errs }); else send(res, 200, result);
        if (!errs && ch !== null && result.from === 'owner') queueReply(ch);
      } catch (e) { send(res, 500, { errors: [`write failed: ${e.message}`] }); }
    });
  }

  if (method === 'PUT') {
    if (urlPath !== '/api/pricing') return send(res, 404, { errors: ['not found'] });
    return readBody(req, res, (data) => {
      const errs = validate(data);
      if (errs.length) return send(res, 400, { errors: errs });
      data.updated_at = iso();
      try { writeAtomic(PRICING, JSON.stringify(data, null, 2) + '\n'); } catch (e) { return send(res, 500, { errors: [`write failed: ${e.message}`] }); }
      send(res, 200, data);
    });
  }

  send(res, 501, { errors: ['unsupported method'] });
}

function parsePort(argv, env) {
  let v = env.PORT;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port') v = argv[++i];
    else if (argv[i].startsWith('--port=')) v = argv[i].slice(7);
  }
  if (v === undefined || v === '') return 8765;
  const p = Number(v);
  if (!Number.isInteger(p) || p < 0 || p > 65535) { console.error(`invalid port: ${v}`); process.exit(2); }
  return p;
}

const BUILD = 'chatfix-2026-12-06-4'; // launcher compares this with its own copy and replaces an older server
const port = parsePort(process.argv.slice(2), process.env);
http.createServer((req, res) => {
  try { handle(req, res); } catch (e) { if (!res.headersSent) send(res, 500, { errors: [`internal error: ${e.message}`] }); else res.end(); }
}).listen(port, '127.0.0.1', () => console.log(`Serving on http://127.0.0.1:${port}`));

// Lifecycle: the office tab pings every few seconds. Once a tab has pinged and then goes silent
// for 20 s (tab or window closed), the server exits. Opening the office starts it again.
let lastPing = Date.now(), pinged = false;
setInterval(() => {
  if (pinged && Date.now() - lastPing > 20000) {
    console.log('office tab closed; stopping server');
    process.exit(0);
  }
}, 3000).unref();
