'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { createManager } = require('../manager.js');
const { createTokenStore } = require('../tokenstore.js');

const SRC = path.join(__dirname, '..');
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });
const get = (port, p) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: p }, (res) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(c).toString() })); }).on('error', reject);
});

test('project file API rejects symlinks escaping the project; security headers present', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-hard-'));
  const off = path.join(root, 'office');
  fs.mkdirSync(path.join(off, 'static'), { recursive: true });
  for (const f of fs.readdirSync(SRC)) if (f.endsWith('.js') || f.endsWith('.json')) fs.copyFileSync(path.join(SRC, f), path.join(off, f));
  fs.writeFileSync(path.join(off, 'static', 'index.html'), '<!doctype html><script type="importmap">{"imports":{}}</script>');
  fs.mkdirSync(path.join(root, 'company')); fs.writeFileSync(path.join(root, 'company', 'pricing.json'), '{}');
  const proj = path.join(root, 'projects', 'P-001'); fs.mkdirSync(path.join(proj, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'ok.md'), 'inside');
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-out-')); fs.writeFileSync(path.join(outside, 'secret.md'), 'TOPSECRET');
  let linked = true;
  try { fs.symlinkSync(path.join(outside, 'secret.md'), path.join(proj, 'link.md')); fs.symlinkSync(outside, path.join(proj, 'sub', 'dir'), 'junction'); } catch { linked = false; }
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(off, 'server.js'), '--port', String(port)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  t.after(() => child.kill());
  for (let i = 0; i < 100 && !/Serving on/.test(log) && child.exitCode === null; i++) await new Promise((r) => setTimeout(r, 50));
  assert.match(log, /Serving on/);

  const ok = await get(port, '/api/projects/P-001/file?path=ok.md');
  assert.strictEqual(ok.status, 200); assert.strictEqual(JSON.parse(ok.body).text, 'inside');
  if (linked) {
    for (const p of ['link.md', 'sub/dir/secret.md']) {
      const r = await get(port, '/api/projects/P-001/file?path=' + encodeURIComponent(p));
      assert.ok(r.status >= 400, p + ' must be rejected, got ' + r.status);
      assert.ok(!/TOPSECRET/.test(r.body));
    }
  }
  assert.strictEqual(ok.headers['x-frame-options'], 'DENY');
  const csp = ok.headers['content-security-policy'];
  assert.match(csp, /frame-ancestors 'none'/); assert.match(csp, /object-src 'none'/);
  assert.match(csp, /script-src 'self' 'sha256-/); assert.ok(!/unsafe-eval/.test(csp));
  assert.strictEqual(ok.headers['x-content-type-options'], 'nosniff');
  const home = await get(port, '/');
  assert.strictEqual(home.headers['x-frame-options'], 'DENY');
});

function mgrSetup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-atom-'));
  const mgr = createManager({ DATA: path.join(root, 'data'), PROJECTS: path.join(root, 'projects'), iso: () => 't', runOnce: async () => ({ ok: false }), agentIds: () => [], agentInfo: () => [], chatRead: () => [], chatAppend() {}, say() {}, projectList: () => [] });
  return { mgr, root };
}
test('createProject writes atomically: a failing rename leaves no partial files', () => {
  const { mgr, root } = mgrSetup();
  const real = fs.renameSync; fs.renameSync = () => { throw new Error('crash'); };
  try { assert.throws(() => mgr.createProject('Build a small website for a dental clinic', 't')); } finally { fs.renameSync = real; }
  const leftovers = fs.existsSync(path.join(root, 'projects')) ? fs.readdirSync(path.join(root, 'projects'), { recursive: true }).filter((f) => /request\.txt$|status\.json$|log\.md$/.test(f)) : [];
  assert.deepStrictEqual(leftovers, []);
  const r = mgr.createProject('Build a small website for a dental clinic', 't');
  assert.ok(r.ok, JSON.stringify(r));
  const files = fs.readdirSync(path.join(root, 'projects', r.id), { recursive: true });
  assert.ok(files.some((f) => /status\.json$/.test(f)));
  assert.ok(!files.some((f) => /\.tmp$/.test(f)), 'no temp files left');
});

test('tokenstore: DPAPI path on win32, safe fallback, legacy plain upgrade', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-tok-')); const file = path.join(dir, 'github-token');
  const calls = [];
  const exec = (cmd, args, input) => { calls.push(cmd); if (cmd === 'icacls') return { status: 0, stdout: '' }; const s = args[args.length - 1]; return /AsPlainText/.test(s) ? { status: 0, stdout: 'ab12cd\n' + '' } : { status: 0, stdout: 'tok_secret\n' }; };
  const w = createTokenStore({ file, platform: 'win32', exec });
  assert.strictEqual(w.save('tok_secret'), 'dpapi');
  assert.ok(!fs.readFileSync(file, 'utf8').includes('tok_secret'), 'plain token must not hit disk');
  assert.strictEqual(w.read(), 'tok_secret');
  // PowerShell failure -> refuses plaintext by default, falls back to the file only when explicitly allowed
  assert.throws(() => createTokenStore({ file, platform: 'win32', exec: () => ({ status: 1, stdout: '' }) }).save('t2'), /refusing to store token in plaintext/);
  const bad = createTokenStore({ file, platform: 'win32', exec: () => ({ status: 1, stdout: '' }), allowPlainFallback: true, warn: () => {} });
  assert.strictEqual(bad.save('t2'), 'file'); assert.strictEqual(bad.read(), 't2');
  // legacy plain file gets upgraded on read
  fs.writeFileSync(file, 'legacy_tok');
  assert.strictEqual(w.read(), 'legacy_tok');
  assert.ok(fs.readFileSync(file, 'utf8').startsWith('dpapi:'));
  // posix: plain file, 0600
  const p = createTokenStore({ file: path.join(dir, 'posix'), platform: 'linux', exec });
  assert.strictEqual(p.save('x'), 'file'); assert.strictEqual(p.read(), 'x');
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(path.join(dir, 'posix')).mode & 0o777, 0o600);
  assert.throws(() => p.save('  '));
});

test('wiring: shell+guard runs keep the SAFE_SH allowlist, BAD_SH still denied, guard gets QUAD_GUARD_SHELL', () => {
  const srv = require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
  assert.ok(!/\? 'Bash'/.test(srv), 'no bare Bash grant');
  assert.ok(/'PowerShell,NotebookEdit,Agent,Task,' \+ BAD_SH/.test(srv));
  assert.ok(/QUAD_GUARD_SHELL: shell && write && !secret/.test(srv));
  const { BAD_SH } = require('../shellrules.js');
  for (const c of ['curl', 'git push', 'powershell']) assert.ok(BAD_SH.includes(`Bash(${c}:*)`), c);
});

test('UI wiring: /pricing-calc.js is served; dock has providers + remote; pricing-calc loads before pricing.js; chat has no innerHTML', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-wire-'));
  const off = path.join(root, 'office');
  fs.mkdirSync(path.join(off, 'static'), { recursive: true });
  for (const f of fs.readdirSync(SRC)) if (f.endsWith('.js') || f.endsWith('.json')) fs.copyFileSync(path.join(SRC, f), path.join(off, f));
  fs.writeFileSync(path.join(off, 'static', 'index.html'), '<!doctype html><title>stub</title>');
  fs.mkdirSync(path.join(root, 'company')); fs.writeFileSync(path.join(root, 'company', 'pricing.json'), '{}');
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(off, 'server.js'), '--port', String(port)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, QUAD_NO_TUNNEL: '1' } });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  t.after(() => child.kill());
  for (let i = 0; i < 100 && !/Serving on/.test(log) && child.exitCode === null; i++) await new Promise((r) => setTimeout(r, 50));
  assert.match(log, /Serving on/);
  const js = await get(port, '/pricing-calc.js');
  assert.strictEqual(js.status, 200);
  assert.match(js.headers['content-type'], /^(application|text)\/javascript/);
  assert.strictEqual(js.headers['x-content-type-options'], 'nosniff'); assert.strictEqual(js.headers['cache-control'], 'no-store');
  assert.match(js.body, /PricingCalc/);

  const html = fs.readFileSync(path.join(SRC, 'static', 'index.html'), 'utf-8');
  assert.match(html, /data-tab="providers"/); assert.match(html, /data-tab="remote"[^>]*data-ico="phone"/);
  assert.ok(html.indexOf('src="pricing-calc.js"') > 0 && html.indexOf('src="pricing-calc.js"') < html.indexOf('src="pricing.js"'), 'pricing-calc.js must load before pricing.js');
  assert.ok((html.match(/<button data-tab=/g) || []).length >= 9);
  assert.match(fs.readFileSync(path.join(SRC, 'static', 'desk.js'), 'utf-8'), /\bphone:\s*'/);
  assert.match(fs.readFileSync(path.join(SRC, 'static', 'office.css'), 'utf-8'), /#dock\{max-width:calc\(100vw - 24px\);overflow-x:auto/);
  assert.ok(!/innerHTML|insertAdjacentHTML|document\.write/.test(fs.readFileSync(path.join(SRC, 'static', 'chat.js'), 'utf-8')), 'chat.js must build DOM nodes only');
});

test('brief API end to end: draft not auto-started, edit, 409 running, forbidden rejected, attach meeting', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-brief-'));
  const off = path.join(root, 'office');
  fs.mkdirSync(path.join(off, 'static'), { recursive: true });
  for (const f of fs.readdirSync(SRC)) if (f.endsWith('.js') || f.endsWith('.json')) fs.copyFileSync(path.join(SRC, f), path.join(off, f));
  fs.writeFileSync(path.join(off, 'static', 'index.html'), '<!doctype html>');
  fs.mkdirSync(path.join(root, 'company')); fs.writeFileSync(path.join(root, 'company', 'pricing.json'), '{}');
  fs.mkdirSync(path.join(off, 'data', 'meetings'), { recursive: true });
  fs.writeFileSync(path.join(off, 'data', 'meetings', 'm1.json'), JSON.stringify({ id: 'm1', title: 'خطة', status: 'closed', attendees: [], minutes: { summary: 'ملخص الاجتماع', decisions: ['نستخدم Node'], tasks: [] } }));
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(off, 'server.js'), '--port', String(port)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  t.after(() => child.kill());
  for (let i = 0; i < 100 && !/Serving on/.test(log) && child.exitCode === null; i++) await new Promise((r) => setTimeout(r, 50));
  assert.match(log, /Serving on/);
  const call = (method, p, body) => new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const rq = http.request({ host: '127.0.0.1', port, path: p, method, headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} }, (res) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => { const s = Buffer.concat(c).toString(); let j = null; try { j = JSON.parse(s); } catch { /* not json */ } resolve({ status: res.statusCode, json: j }); }); });
    rq.on('error', reject); if (data) rq.write(data); rq.end();
  });
  const st = () => JSON.parse(fs.readFileSync(path.join(root, 'projects', 'P-001', 'status.json'), 'utf-8'));
  const n = await call('POST', '/api/projects/new', { request: 'Website for a dental clinic with booking' });
  assert.strictEqual(n.status, 200); assert.strictEqual(n.json.started, false); assert.strictEqual(n.json.draft, true);
  assert.strictEqual(st().state, 'queued');
  const g = await call('GET', '/api/projects/P-001/brief'); assert.strictEqual(g.status, 200); assert.match(g.json.request, /dental/);
  const put = await call('PUT', '/api/projects/P-001/brief', { request: 'Edited summary of the clinic site', constraints: 'RTL only' });
  assert.strictEqual(put.status, 200);
  assert.strictEqual(fs.readFileSync(path.join(root, 'projects', 'P-001', 'input', 'request.txt'), 'utf-8').trim(), 'Edited summary of the clinic site');
  assert.strictEqual((await call('PUT', '/api/projects/P-001/brief', { request: 'forex signals bot' })).status, 400);
  assert.strictEqual((await call('PUT', '/api/projects/P-001/brief', { request: 'x' })).status, 400);
  assert.strictEqual((await call('PUT', '/api/projects/P-099/brief', { request: 'abc def' })).status, 404);
  const at = await call('POST', '/api/projects/P-001/attach-meeting', { meetingId: 'm1', replan: true });
  assert.strictEqual(at.status, 200);
  for (const f of ['constraints.md', 'meeting-context.md']) assert.match(fs.readFileSync(path.join(root, 'projects', 'P-001', 'input', f), 'utf-8'), /نستخدم Node/);
  assert.strictEqual((await call('POST', '/api/projects/P-001/attach-meeting', { meetingId: 'zzz' })).status, 404);
  const s = st(); s.state = 'running'; fs.writeFileSync(path.join(root, 'projects', 'P-001', 'status.json'), JSON.stringify(s));
  assert.strictEqual((await call('PUT', '/api/projects/P-001/brief', { request: 'edit during run' })).status, 409);
  assert.strictEqual((await call('POST', '/api/projects/P-001/attach-meeting', { meetingId: 'm1' })).status, 409);
});
