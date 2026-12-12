'use strict';
// Live app preview (Node stdlib only): at most ONE preview at a time, bound to 127.0.0.1:9100-9199.
// A workspace with a package.json "start" script runs that script; anything else is served by a small
// read-only static server. The child gets a whitelisted environment (no office/data secrets, no API keys).
const fs = require('fs');
const path = require('path');
const http = require('http');
const net = require('net');
const { spawn, spawnSync } = require('child_process');

const ID_RE = /^P-\d+$/;
const PORT_MIN = 9100, PORT_MAX = 9199;
const IDLE_MS = 15 * 60 * 1000;
const ENV_KEEP = ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'windir', 'COMSPEC', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'LANG', 'TZ'];
const MIME = { '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.woff2': 'font/woff2', '.woff': 'font/woff' };

function cleanEnv(src, extra) {
  const env = {};
  for (const k of ENV_KEEP) if (src[k] != null) env[k] = src[k];
  return Object.assign(env, extra);
}
const portFree = (p) => new Promise((res) => { const s = net.createServer(); s.once('error', () => res(false)); s.listen(p, '127.0.0.1', () => s.close(() => res(true))); });
const portUp = (p) => new Promise((res) => { const c = net.connect(p, '127.0.0.1'); c.once('connect', () => { c.destroy(); res(true); }); c.once('error', () => res(false)); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function createPreview({ projectsDir, idleMs = IDLE_MS, env = process.env, startTimeoutMs = 20000, portRange = [PORT_MIN, PORT_MAX], spawnFn = spawn } = {}) {
  let cur = null; // { id, port, kind, close(), timer }
  let busy = false;

  function workspaceOf(id) {
    if (typeof id !== 'string' || !ID_RE.test(id)) return { err: 'bad project id' };
    let root, ws;
    try { root = fs.realpathSync(projectsDir); ws = fs.realpathSync(path.join(projectsDir, id, 'workspace')); } catch { return { err: 'مفيش workspace للمشروع ده' }; }
    if (ws !== root && !ws.startsWith(root + path.sep)) return { err: 'workspace خارج مجلد المشاريع' };
    let st; try { st = fs.statSync(ws); } catch { return { err: 'مفيش workspace للمشروع ده' }; }
    if (!st.isDirectory()) return { err: 'مفيش workspace للمشروع ده' };
    if (!fs.readdirSync(ws).length) return { err: 'الـ workspace فاضي' };
    return { ws };
  }

  function killTree(child) {
    if (!child || child.pid == null) return;
    try {
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 8000 });
      else { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }
    } catch { /* already gone */ }
  }

  function staticServer(ws, onHit) {
    const server = http.createServer((req, res) => {
      onHit();
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
      let rel; try { rel = decodeURIComponent(req.url.split('?')[0].split('#')[0]); } catch { res.writeHead(400); return res.end(); }
      if (rel.includes('\0')) { res.writeHead(400); return res.end(); }
      let f = path.join(ws, rel);
      try {
        f = fs.realpathSync(f);
        if (f !== ws && !f.startsWith(ws + path.sep)) throw new Error('out');
        if (fs.statSync(f).isDirectory()) f = fs.realpathSync(path.join(f, 'index.html'));
        if (!f.startsWith(ws + path.sep)) throw new Error('out');
        const base = path.basename(f).toLowerCase();
        if (base.startsWith('.env') || base === 'stage.json' || base === 'log.md') throw new Error('hidden');
        if (path.relative(ws, f).split(path.sep).some((x) => ['node_modules', '.git', 'intake', 'finance'].includes(x.toLowerCase()))) throw new Error('hidden');
      } catch { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('not found'); }
      const body = fs.readFileSync(f);
      res.writeHead(200, { 'Content-Type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Content-Length': body.length });
      res.end(req.method === 'HEAD' ? undefined : body);
    });
    return server;
  }

  function stop() {
    const c = cur; cur = null;
    if (!c) return { ok: true, running: false };
    clearTimeout(c.timer);
    try { c.close(); } catch { /* ignore */ }
    return { ok: true, running: false };
  }
  function arm(c) {
    clearTimeout(c.timer);
    c.timer = setTimeout(() => { if (cur === c) stop(); }, idleMs); c.timer.unref();
  }

  async function start(id) {
    const w = workspaceOf(id); if (w.err) return { ok: false, code: id && ID_RE.test(String(id)) ? 404 : 400, err: w.err };
    if (busy) return { ok: false, code: 409, err: 'في معاينة بتبدأ دلوقتي' };
    busy = true;
    try {
      if (cur && cur.id === id) { arm(cur); return { ok: true, url: 'http://127.0.0.1:' + cur.port, port: cur.port, id }; }
      stop();
      let port = 0;
      for (let p = portRange[0]; p <= portRange[1]; p++) if (await portFree(p)) { port = p; break; }
      if (!port) return { ok: false, code: 503, err: 'مفيش بورت فاضي للمعاينة' };
      let pkg = null;
      try { pkg = JSON.parse(fs.readFileSync(path.join(w.ws, 'package.json'), 'utf8')); } catch { /* static */ }
      const c = { id, port, kind: 'static', close() {}, timer: null };
      if (pkg && pkg.scripts && typeof pkg.scripts.start === 'string') {
        c.kind = 'node';
        const win = process.platform === 'win32';
        const child = spawnFn(win ? 'npm.cmd' : 'npm', ['start', '--silent'], { cwd: w.ws, env: cleanEnv(env, { PORT: String(port), HOST: '127.0.0.1', NODE_ENV: 'development' }), shell: win, windowsHide: true, detached: !win, stdio: 'ignore' });
        let dead = false; child.on('exit', () => { dead = true; }); child.on('error', () => { dead = true; });
        c.close = () => killTree(child);
        const t0 = Date.now(); let up = false;
        while (Date.now() - t0 < startTimeoutMs && !dead) { if (await portUp(port)) { up = true; break; } await sleep(250); }
        if (!up) { killTree(child); return { ok: false, code: 500, err: dead ? 'التطبيق وقف بعد ما بدأ' : 'التطبيق ما فتحش البورت ' + port + ' (لازم يقرا PORT)' }; }
        child.on('exit', () => { if (cur === c) { clearTimeout(c.timer); cur = null; } });
      } else {
        const wsReal = w.ws;
        const server = staticServer(wsReal, () => arm(c));
        await new Promise((res, rej) => { server.once('error', rej); server.listen(port, '127.0.0.1', res); }).catch(() => { port = 0; });
        if (!port) return { ok: false, code: 500, err: 'تعذر فتح المعاينة' };
        c.close = () => { try { server.closeAllConnections(); } catch { /* old node */ } server.close(); };
      }
      cur = c; arm(c);
      return { ok: true, url: 'http://127.0.0.1:' + port, port, id, kind: c.kind };
    } finally { busy = false; }
  }
  function status(id) {
    if (cur && (!id || cur.id === id)) return { ok: true, running: true, id: cur.id, port: cur.port, url: 'http://127.0.0.1:' + cur.port, kind: cur.kind };
    return { ok: true, running: false, activeProject: cur ? cur.id : null };
  }
  return { start, stop, status, hasWorkspace: (id) => !workspaceOf(id).err, cleanEnv: (extra) => cleanEnv(env, extra || {}) };
}
module.exports = { createPreview, cleanEnv, ID_RE };
