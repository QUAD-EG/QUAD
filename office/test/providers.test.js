'use strict';
// Providers: per-agent provider/model, NVIDIA key masking, NVIDIA client against a local mock, and the HTTP endpoints.
// CI Windows runners may lack a working DPAPI; these tests check key handling, not encryption (tokenstore.test.js covers that).
process.env.QUAD_ALLOW_PLAIN_TOKENS = '1';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { createProviders, VALID_PROVIDERS, NVIDIA_PRESETS, collectContext, applyFiles } = require('../providers.js');

const KEY = 'nvapi-SECRETKEY-abcdef-1234';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'quad-prov-'));

function mock(handler) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; });
    req.on('end', () => { seen.push({ headers: req.headers, body: b ? JSON.parse(b) : null }); handler(req, res, seen[seen.length - 1]); });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, seen, endpoint: 'http://127.0.0.1:' + srv.address().port + '/v1/chat/completions' })));
}
const withMock = (dir, m) => createProviders({ dataDir: dir, endpoint: m.endpoint, lib: http });

test('exports and https-only endpoint', () => {
  assert.deepEqual(VALID_PROVIDERS, ['claude', 'nvidia']);
  assert.equal(NVIDIA_PRESETS.length, 4);
  assert.throws(() => createProviders({ dataDir: tmp(), endpoint: 'http://integrate.api.nvidia.com/x' }), /https/);
  assert.doesNotThrow(() => createProviders({ dataDir: tmp() }));
});

test('key save, mask, delete; raw key never in status', () => {
  const dir = tmp(); const p = createProviders({ dataDir: dir });
  assert.deepEqual(p.status(), { hasNvidiaKey: false, maskedKey: '', agents: {} });
  for (const bad of ['', '   ', 'a b', 'a\nb', 'x'.repeat(301), null, 5]) assert.equal(p.setKey(bad).ok, false);
  const r = p.setKey('  ' + KEY + '  ');
  assert.equal(r.ok, true); assert.equal(r.maskedKey, 'nvapi-••••1234');
  const s = p.status();
  assert.equal(s.hasNvidiaKey, true); assert.equal(s.maskedKey, 'nvapi-••••1234');
  assert.ok(!JSON.stringify(s).includes('SECRETKEY'));
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'nvidia-key')).mode & 0o777, 0o600);
  assert.equal(p.deleteKey().ok, true); assert.equal(p.status().hasNvidiaKey, false);
  assert.equal(p.deleteKey().ok, true);
});

test('agent validation rejects bad role, provider and model', () => {
  const p = createProviders({ dataDir: tmp() });
  for (const bad of [
    { 'Bad Role': { provider: 'claude', model: 'haiku' } },
    { backend: { provider: 'openai', model: 'x' } },
    { backend: { provider: 'nvidia', model: 'bad model!' } },
    { backend: { provider: 'nvidia', model: 'a'.repeat(81) } },
    { backend: { provider: 'claude', model: 'opus' } },
    { backend: null }, { __proto__x: 1 },
  ]) assert.equal(p.setAgents(bad).ok, false, JSON.stringify(bad));
  assert.equal(p.setAgents(null).ok, false); assert.equal(p.setAgents([]).ok, false);
  assert.deepEqual(p.status().agents, {});
});

test('agents persist atomically and getForAgent routes', () => {
  const dir = tmp(); const p = createProviders({ dataDir: dir });
  const r = p.setAgents({ manager: { provider: 'nvidia', model: NVIDIA_PRESETS[0] }, finance: { provider: 'claude', model: 'sonnet' } });
  assert.equal(r.ok, true);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'agent-providers.json'), 'utf8')).agents.manager, { provider: 'nvidia', model: NVIDIA_PRESETS[0] });
  const q = createProviders({ dataDir: dir });
  assert.deepEqual(q.getForAgent('manager', 'haiku'), { provider: 'nvidia', model: NVIDIA_PRESETS[0] });
  assert.deepEqual(q.getForAgent('finance', 'haiku'), { provider: 'claude', model: 'sonnet' });
  assert.deepEqual(q.getForAgent('intake', 'haiku'), { provider: 'claude', model: 'haiku' });
  assert.deepEqual(q.getForAgent('../x', 'haiku'), { provider: 'claude', model: 'haiku' });
  fs.writeFileSync(path.join(dir, 'agent-providers.json'), '{not json');
  assert.deepEqual(q.status().agents, {});
});

test('callNvidia and testNvidia against a mock: success, auth header, errors redacted', async (t) => {
  const m = await mock((req, res, rec) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'مرحبا ' + rec.body.model } }], usage: { total_tokens: 7 } }));
  });
  t.after(() => m.srv.close());
  const p = withMock(tmp(), m);
  assert.equal((await p.callNvidia({ model: 'm/x', prompt: 'hi' })).ok, false, 'no key yet');
  assert.equal(m.seen.length, 0);
  p.setKey(KEY);
  const r = await p.callNvidia({ model: 'meta/llama-3.3-70b-instruct', system: 'sys', prompt: 'hi' });
  assert.deepEqual([r.ok, r.text, r.tokens], [true, 'مرحبا meta/llama-3.3-70b-instruct', 7]);
  assert.equal(m.seen[0].headers.authorization, 'Bearer ' + KEY);
  assert.deepEqual(m.seen[0].body.messages.map((x) => x.role), ['system', 'user']);
  assert.equal((await p.callNvidia({ model: 'bad model', prompt: 'x' })).ok, false);
  assert.deepEqual(await p.testNvidia({ model: 'm/x' }), { ok: true, model: 'm/x' });
  assert.equal((await p.testNvidia({ apiKey: 'a b' })).ok, false);
});

test('NVIDIA errors never leak the key; timeout and 2 MB cap', async (t) => {
  let mode = 'err';
  const m = await mock((req, res) => {
    if (mode === 'err') { res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'bad key ' + KEY } })); }
    if (mode === 'big') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('"' + 'a'.repeat(2 * 1024 * 1024 + 10) + '"'); }
    if (mode === 'html') return res.end('<html>');
    // 'hang': never answer
  });
  t.after(() => { m.srv.closeAllConnections(); m.srv.close(); });
  const p = withMock(tmp(), m); p.setKey(KEY);
  const e = await p.callNvidia({ model: 'm/x', prompt: 'hi' });
  assert.equal(e.ok, false); assert.match(e.err, /HTTP 401/); assert.ok(!e.err.includes('SECRETKEY'));
  mode = 'big'; assert.equal((await p.callNvidia({ model: 'm/x', prompt: 'hi' })).err, 'Response too large');
  mode = 'html'; assert.equal((await p.callNvidia({ model: 'm/x', prompt: 'hi' })).ok, false);
  mode = 'hang'; assert.equal((await p.callNvidia({ model: 'm/x', prompt: 'hi', timeoutMs: 80 })).err, 'Timeout');
  const dead = createProviders({ dataDir: tmp(), endpoint: 'http://127.0.0.1:1/x', lib: http }); dead.setKey(KEY);
  const n = await dead.callNvidia({ model: 'm/x', prompt: 'hi' }); assert.equal(n.ok, false); assert.ok(!n.err.includes('SECRETKEY'));
});

test('collectContext hides the secret price file unless allowed; applyFiles stays inside allowed dirs', () => {
  const d = tmp(); fs.mkdirSync(path.join(d, 'input')); fs.mkdirSync(path.join(d, 'workspace'));
  fs.writeFileSync(path.join(d, 'input', 'request.txt'), 'hello'); fs.writeFileSync(path.join(d, 'input', 'pricing-internal.json'), '{"floor":1}');
  fs.writeFileSync(path.join(d, 'workspace', 'big.json'), '{}');
  const c = collectContext(d); assert.match(c, /hello/); assert.ok(!c.includes('floor')); assert.ok(!c.includes('big.json'));
  assert.match(collectContext(d, { allowSecret: true }), /floor/);
  const out = path.join(d, 'out'); fs.mkdirSync(out);
  const txt = '```quad-files\n' + JSON.stringify({ files: [{ path: 'out/a.json', content: '{"ok":1}' }, { path: '../evil.txt', content: 'x' }, { path: 'out/pricing-internal.json', content: 'x' }, { path: 'other/b.txt', content: 'x' }] }) + '\n```';
  assert.deepEqual(applyFiles(txt, d, [out]), [path.join('out', 'a.json')]);
  assert.ok(!fs.existsSync(path.join(path.dirname(d), 'evil.txt')) && !fs.existsSync(path.join(d, 'other')));
  assert.deepEqual(applyFiles('no block', d, [out]), []);
});

// ---- HTTP endpoints (server started in a scratch copy; no network) ----
function freePort() { return new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); }); }
function req(port, method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const h = Object.assign({ Host: '127.0.0.1:' + port }, data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}, headers);
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: h }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b }));
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
async function boot(t) {
  const SRC = path.join(__dirname, '..');
  const root = tmp(), off = path.join(root, 'office');
  fs.mkdirSync(path.join(off, 'static'), { recursive: true });
  for (const f of fs.readdirSync(SRC)) if (f.endsWith('.js')) fs.copyFileSync(path.join(SRC, f), path.join(off, f));
  if (fs.existsSync(path.join(SRC, 'chat-settings.json'))) fs.copyFileSync(path.join(SRC, 'chat-settings.json'), path.join(off, 'chat-settings.json'));
  fs.writeFileSync(path.join(off, 'static', 'index.html'), '<!doctype html><title>stub</title>');
  fs.mkdirSync(path.join(root, 'company')); fs.writeFileSync(path.join(root, 'company', 'pricing.json'), '{}');
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(off, 'server.js'), '--port', String(port)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: Object.assign({}, process.env, { QUAD_NO_TUNNEL: '1', PORT: String(port) }) });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  t.after(() => child.kill());
  for (let i = 0; i < 100 && !/Serving on/.test(log) && child.exitCode === null; i++) await new Promise((r) => setTimeout(r, 50));
  assert.match(log, /Serving on/);
  return { port, root };
}

test('HTTP: key lifecycle, masking, validation and persistence', async (t) => {
  const { port, root } = await boot(t);
  const g0 = await req(port, 'GET', '/api/providers');
  assert.equal(g0.status, 200); assert.equal(g0.headers['cache-control'], 'no-store'); assert.equal(g0.headers['x-content-type-options'], 'nosniff');
  const j0 = JSON.parse(g0.body); assert.equal(j0.hasNvidiaKey, false); assert.deepEqual(j0.presets, NVIDIA_PRESETS);
  assert.equal((await req(port, 'POST', '/api/providers/nvidia-key', { apiKey: 'a b' })).status, 400);
  const s = await req(port, 'POST', '/api/providers/nvidia-key', { apiKey: KEY });
  assert.equal(s.status, 200); assert.equal(JSON.parse(s.body).maskedKey, 'nvapi-••••1234'); assert.ok(!s.body.includes('SECRETKEY'));
  const g1 = await req(port, 'GET', '/api/providers');
  assert.ok(!g1.body.includes('SECRETKEY')); assert.equal(JSON.parse(g1.body).hasNvidiaKey, true);
  assert.ok(!fs.readFileSync(path.join(root, 'office', 'data', 'nvidia-key'), 'utf8').includes('xx'), 'file exists');
  const ok = await req(port, 'POST', '/api/providers/agents', { agents: { backend: { provider: 'claude', model: 'sonnet' }, manager: { provider: 'nvidia', model: NVIDIA_PRESETS[1] } } });
  assert.equal(ok.status, 200);
  assert.equal((await req(port, 'POST', '/api/providers/agents', { agents: { Bad: { provider: 'claude', model: 'haiku' } } })).status, 400);
  assert.equal((await req(port, 'POST', '/api/providers/agents', { agents: { backend: { provider: 'x', model: 'haiku' } } })).status, 400);
  assert.equal((await req(port, 'POST', '/api/providers/agents', { agents: { backend: { provider: 'nvidia', model: 'a b' } } })).status, 400);
  assert.equal(JSON.parse((await req(port, 'GET', '/api/providers')).body).agents.manager.model, NVIDIA_PRESETS[1]);
  assert.ok(fs.existsSync(path.join(root, 'office', 'data', 'agent-providers.json')));
  const d = await req(port, 'DELETE', '/api/providers/nvidia-key');
  assert.equal(d.status, 200); assert.equal(JSON.parse((await req(port, 'GET', '/api/providers')).body).hasNvidiaKey, false);
  const tr = JSON.parse((await req(port, 'POST', '/api/providers/test', {})).body); assert.equal(tr.ok, false);
});

test('HTTP: remote requests are refused (403) on every write endpoint', async (t) => {
  const { port } = await boot(t);
  const remote = { 'X-Forwarded-For': '203.0.113.9' };
  for (const [m, p, b] of [['POST', '/api/providers/nvidia-key', { apiKey: KEY }], ['DELETE', '/api/providers/nvidia-key'], ['POST', '/api/providers/agents', { agents: {} }], ['POST', '/api/providers/test', {}]]) {
    const r = await req(port, m, p, b, remote);
    assert.equal(r.status, 403, m + ' ' + p); assert.ok(!r.body.includes('SECRETKEY'));
  }
  assert.equal(JSON.parse((await req(port, 'GET', '/api/providers')).body).hasNvidiaKey, false);
});

test('NVIDIA context/files honour the guard deny list and symlinks', () => {
  const d = tmp(); fs.mkdirSync(path.join(d, 'finance')); fs.mkdirSync(path.join(d, 'input'));
  fs.writeFileSync(path.join(d, 'finance', 'owner-margin.json'), '{"margin":30}'); fs.writeFileSync(path.join(d, 'input', 'pricing.json'), '{"p":1}'); fs.writeFileSync(path.join(d, 'input', 'request.txt'), 'req');
  const deny = [path.join(d, 'finance', 'owner-margin.json'), path.join(d, 'input', 'pricing.json')];
  const c = collectContext(d, { deny }); assert.match(c, /req/); assert.ok(!c.includes('margin') && !c.includes('"p"'));
  const out = path.join(d, 'out'); fs.mkdirSync(out); const outside = tmp();
  try { fs.symlinkSync(outside, path.join(out, 'link')); } catch (_) { return; }
  const txt = '```quad-files\n' + JSON.stringify({ files: [{ path: 'out/link/hit.txt', content: 'x' }, { path: 'out/ok.txt', content: 'y' }] }) + '\n```';
  assert.deepEqual(applyFiles(txt, d, [out], { deny }), [path.join('out', 'ok.txt')]);
  assert.ok(!fs.existsSync(path.join(outside, 'hit.txt')));
});
