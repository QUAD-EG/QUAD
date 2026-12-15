'use strict';
// Providers: per-agent provider/model, NVIDIA key masking, NVIDIA client against a local mock, and the HTTP endpoints.
// These tests check key handling; tokenstore.test.js covers the encryption.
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
  assert.deepEqual(VALID_PROVIDERS, ['claude', 'nvidia', 'openai', 'gemini', 'opencode', 'opencode-cli']);
  assert.equal(NVIDIA_PRESETS.length, 2);
  assert.ok(!NVIDIA_PRESETS.some((m) => /llama-3\.3-70b|qwen2\.5-coder/.test(m)), 'EOL presets removed');
  assert.throws(() => createProviders({ dataDir: tmp(), endpoint: 'http://integrate.api.nvidia.com/x' }), /https/);
  assert.doesNotThrow(() => createProviders({ dataDir: tmp() }));
});

test('key save, mask, delete; raw key never in status', () => {
  const dir = tmp(); const p = createProviders({ dataDir: dir });
  { const s0 = p.status(); assert.deepEqual([s0.hasNvidiaKey, s0.maskedKey, s0.agents, s0.fallback], [false, '', {}, []]); assert.deepEqual(Object.keys(s0.providers), ['nvidia', 'openai', 'gemini', 'opencode']); }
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
    { backend: { provider: 'grok', model: 'x' } },
    { backend: { provider: 'nvidia', model: 'bad model!' } },
    { backend: { provider: 'nvidia', model: 'a'.repeat(81) } },
    { backend: { provider: 'claude', model: 'opus' } },
    { backend: null }, { __proto__x: 1 },
  ]) assert.equal(p.setAgents(bad).ok, false, JSON.stringify(bad));
  assert.equal(p.setAgents(null).ok, false); assert.equal(p.setAgents([]).ok, false);
  assert.deepEqual(p.status().agents, {});
});

test('roster provider of a hired agent is honoured, agent-providers.json is the fallback', () => {
  const dir = tmp(); const p = createProviders({ dataDir: dir });
  const nv = { provider: 'nvidia' };
  // no key: the roster choice is skipped, the Models tab entry (or Claude on the default model) runs
  assert.deepEqual(p.getForAgent('dev-1', 'haiku', nv), { provider: 'claude', model: 'haiku' });
  assert.equal(p.setAgents({ 'dev-1': { provider: 'claude', model: 'sonnet' }, 'dev-2': { provider: 'nvidia', model: NVIDIA_PRESETS[1] } }).ok, true);
  assert.deepEqual(p.getForAgent('dev-1', 'haiku', nv), { provider: 'claude', model: 'sonnet' });
  assert.equal(p.setKey(KEY).ok, true);
  // roster nvidia wins over the Models tab claude entry; the model is the provider preset when the Models tab names another provider
  assert.deepEqual(p.getForAgent('dev-1', 'haiku', nv), { provider: 'nvidia', model: NVIDIA_PRESETS[0] });
  // same provider in both: the Models tab model is used
  assert.deepEqual(p.getForAgent('dev-2', 'haiku', nv), { provider: 'nvidia', model: NVIDIA_PRESETS[1] });
  // roster "claude" (the roster default) or no roster entry: agent-providers.json decides as before
  assert.deepEqual(p.getForAgent('dev-2', 'haiku', { provider: 'claude' }), { provider: 'nvidia', model: NVIDIA_PRESETS[1] });
  assert.deepEqual(p.getForAgent('dev-1', 'haiku', { provider: 'claude' }), { provider: 'claude', model: 'sonnet' });
  assert.deepEqual(p.getForAgent('dev-3', 'haiku', null), { provider: 'claude', model: 'haiku' });
  // a roster provider without a key falls to the fallback list, then Claude
  assert.deepEqual(p.getForAgent('dev-3', 'haiku', { provider: 'openai' }), { provider: 'claude', model: 'haiku' });
  assert.equal(p.setAgents({}, [{ provider: 'nvidia', model: NVIDIA_PRESETS[0] }]).ok, true);
  assert.deepEqual(p.getForAgent('dev-3', 'haiku', { provider: 'openai' }), { provider: 'nvidia', model: NVIDIA_PRESETS[0] });
  // run-time fallback walk starts after the roster provider
  assert.deepEqual(p.nextRoutes('dev-1', ['nvidia'], 'haiku', nv), [{ provider: 'claude', model: 'haiku' }]);
  assert.deepEqual(p.nextRoutes('dev-1', [], 'haiku', nv)[0], { provider: 'nvidia', model: NVIDIA_PRESETS[0] });
  assert.deepEqual(p.getForAgent('dev-1', 'haiku', { provider: 'bogus' }), { provider: 'claude', model: 'haiku' });
});

test('agents persist atomically and getForAgent routes', () => {
  const dir = tmp(); const p = createProviders({ dataDir: dir });
  const r = p.setAgents({ manager: { provider: 'nvidia', model: NVIDIA_PRESETS[0] }, finance: { provider: 'claude', model: 'sonnet' } });
  assert.equal(r.ok, true);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'agent-providers.json'), 'utf8')).agents.manager, { provider: 'nvidia', model: NVIDIA_PRESETS[0] });
  const q = createProviders({ dataDir: dir });
  assert.deepEqual(q.getForAgent('manager', 'haiku'), { provider: 'claude', model: 'haiku' }); // no key yet: Claude Haiku, never a broken route
  assert.equal(q.setKey(KEY).ok, true);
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
    if (req.method === 'GET') return res.end(JSON.stringify({ data: [] }));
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
  const tr = await p.testNvidia({ model: 'm/x' });
  assert.deepEqual([tr.ok, tr.keyValid, tr.model, tr.modelOk], [true, true, 'm/x', true]);
  assert.equal((await p.testNvidia({ apiKey: 'a b' })).ok, false);
});

test('fetchNvidiaModels: parses /v1/models, filters bad ids, sorts, caches 10 min, invalidates on key change', async (t) => {
  let hits = 0;
  const m = await mock((req, res, rec) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      hits++;
      if (rec.headers.authorization !== 'Bearer ' + KEY) { res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'bad key' } })); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id: 'z/live-b' }, { id: 'a/live-a' }, { id: 'bad id' }, { id: 'a/live-a' }, { id: 5 }, {}, { id: 'x'.repeat(81) }, { id: 'nvidia/nv-embed-v1' }] }));
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'ok ' + rec.body.model } }] }));
  });
  t.after(() => m.srv.close());
  const p = withMock(tmp(), m);
  assert.equal((await p.fetchNvidiaModels()).ok, false, 'no key');
  p.setKey(KEY);
  const a = await p.fetchNvidiaModels();
  assert.deepEqual(a.models, ['a/live-a', 'nvidia/nv-embed-v1', 'z/live-b']);
  await p.fetchNvidiaModels(); assert.equal(hits, 1, 'cached');
  p.setKey(KEY); await p.fetchNvidiaModels(); assert.equal(hits, 2, 'setKey invalidates');
  p.deleteKey(); assert.equal((await p.fetchNvidiaModels()).ok, false);
  const bad = await p.fetchNvidiaModels('nvapi-WRONG-key-0000'); assert.equal(bad.ok, false); assert.equal(bad.status, 401);
});

test('testKey validates via /v1/models and never fails a valid key on an EOL model', async (t) => {
  const m = await mock((req, res, rec) => {
    if (req.method === 'GET') {
      if (rec.headers.authorization !== 'Bearer ' + KEY) { res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end('{"error":"nope"}'); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id: 'nvidia/nv-embed-v1' }, { id: 'live/chat-1' }] }));
    }
    if (rec.body.model === 'old/eol-model') { res.writeHead(410, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ detail: 'end of life' })); }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'hi' } }] }));
  });
  t.after(() => m.srv.close());
  const p = withMock(tmp(), m);
  const r = await p.testKey({ apiKey: KEY });
  assert.deepEqual([r.ok, r.keyValid, r.model, r.modelOk], [true, true, 'live/chat-1', true]);
  assert.equal(m.seen.find((x) => x.body).body.max_tokens, 8);
  const e = await p.testKey({ apiKey: KEY, model: 'old/eol-model' });
  assert.deepEqual([e.ok, e.keyValid, e.modelOk], [true, true, false]); assert.match(e.warn, /410/);
  const w = await p.testKey({ apiKey: 'nvapi-WRONG-key-0000' });
  assert.equal(w.ok, false); assert.match(w.err, /401/); assert.ok(!JSON.stringify(w).includes('SECRETKEY'));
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
  assert.ok(!fs.readFileSync(path.join(root, 'office', 'data', 'nvidia-key'), 'utf8').includes('SECRETKEY'), 'file exists');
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
  const nm = await req(port, 'GET', '/api/providers/nvidia-models'); assert.equal(nm.status, 200); assert.deepEqual(JSON.parse(nm.body).models, []);
  assert.equal((await req(port, 'GET', '/api/providers/nvidia-models', undefined, { 'X-Forwarded-For': '203.0.113.9' })).status, 403);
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

test('validateAgents rejects haiku/sonnet under provider nvidia', () => {
  const p = createProviders({ dataDir: tmp() });
  const bad = p.validateAgents({ manager: { provider: 'nvidia', model: 'haiku' }, intake: { provider: 'nvidia', model: 'sonnet' } });
  assert.equal(bad.ok, false); assert.equal(bad.errors.length, 2);
  assert.equal(p.setAgents({ manager: { provider: 'nvidia', model: 'haiku' } }).ok, false);
  assert.equal(p.validateAgents({ manager: { provider: 'nvidia', model: 'meta/llama-3.1-8b-instruct' }, intake: { provider: 'claude', model: 'haiku' } }).ok, true);
});

test('testNvidia skips non-chat ids, falls through a 404 candidate, returns testedModel; stops after 5 probes', async (t) => {
  const ids = ['bigcode/starcoder2-15b', 'google/codegemma-7b', 'zzz/other-chat', 'qwen/qwen2.5-7b-instruct', 'meta/llama-3.1-8b-instruct'];
  let failAll = false;
  const m = await mock((req, res, rec) => {
    if (req.method === 'GET') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ data: ids.map((id) => ({ id })) })); }
    if (failAll || rec.body.model === 'meta/llama-3.1-8b-instruct') {
      res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end('{"error":"not found"}');
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"choices":[{"message":{"content":"hi"}}]}');
  });
  t.after(() => m.srv.close());
  const p = withMock(tmp(), m);
  const r = await p.testNvidia({ apiKey: KEY });
  assert.deepEqual([r.ok, r.keyValid, r.modelOk, r.testedModel], [true, true, true, 'qwen/qwen2.5-7b-instruct']);
  const probed = m.seen.filter((x) => x.body).map((x) => x.body.model);
  assert.deepEqual(probed, ['meta/llama-3.1-8b-instruct', 'qwen/qwen2.5-7b-instruct']);
  assert.ok(Array.isArray(r.models) && r.models.includes('bigcode/starcoder2-15b'));
  failAll = true; m.seen.length = 0;
  const f = await p.testNvidia({ apiKey: KEY });
  assert.equal(f.ok, true); assert.equal(f.modelOk, false);
  assert.ok(m.seen.filter((x) => x.body).length <= 5);
  assert.ok(!m.seen.some((x) => x.body && /starcoder|codegemma/.test(x.body.model)));
});
