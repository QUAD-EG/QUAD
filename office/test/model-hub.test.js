'use strict';
// Model hub: OpenAI / Gemini / OpenCode next to NVIDIA: per-provider keys, request shapes, live model lists, fallback order, routes.
process.env.QUAD_ALLOW_PLAIN_TOKENS = '1';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createProviders, HTTP_PROVIDERS, VALID_PROVIDERS } = require('../providers.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'quad-hub-'));
async function hub(handler) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; });
    req.on('end', () => { const rec = { url: req.url, method: req.method, auth: req.headers.authorization, body: b ? JSON.parse(b) : null }; seen.push(rec); handler(req, res, rec); });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + srv.address().port;
  const dir = tmp();
  const p = createProviders({ dataDir: dir, lib: http, endpoint: base + '/nv/v1/chat/completions', endpoints: { openai: base + '/oa/v1/chat/completions', gemini: base + '/gm/v1beta/openai/chat/completions', opencode: base + '/oc/v1/chat/completions' } });
  return { p, seen, srv, dir };
}
const json = (res, o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };

test('registry: the four HTTPS providers are https-only by default and have presets', () => {
  assert.deepEqual(Object.keys(HTTP_PROVIDERS), ['nvidia', 'openai', 'gemini', 'opencode']);
  for (const id of Object.keys(HTTP_PROVIDERS)) { assert.ok(HTTP_PROVIDERS[id].chat.startsWith('https://') && HTTP_PROVIDERS[id].models.startsWith('https://') && HTTP_PROVIDERS[id].presets.length, id); }
  assert.deepEqual(VALID_PROVIDERS.slice(0, 2), ['claude', 'nvidia']);
  assert.throws(() => createProviders({ dataDir: tmp(), endpoints: { openai: 'http://evil.example/v1/chat/completions' } }), /https/);
});

test('keys are per provider, masked, never in status, and unknown ids are refused', async (t) => {
  const { p, srv, dir } = await hub(() => {}); t.after(() => srv.close());
  assert.equal(p.setProviderKey('openai', 'sk-OPENAI-SECRET-1234').ok, true);
  assert.equal(p.setProviderKey('gemini', 'AIza-GEMINI-SECRET-5678').ok, true);
  const s = p.status();
  assert.deepEqual([s.providers.openai.hasKey, s.providers.gemini.hasKey, s.providers.opencode.hasKey, s.providers.nvidia.hasKey], [true, true, false, false]);
  assert.ok(!JSON.stringify(s).includes('SECRET-1234') && !JSON.stringify(s).includes('SECRET-5678'));
  assert.ok(fs.existsSync(path.join(dir, 'openai-key')) && fs.existsSync(path.join(dir, 'gemini-key')));
  assert.equal(p.setProviderKey('../x', 'k').ok, false); assert.equal(p.setProviderKey('grok', 'k').ok, false);
  assert.equal(p.deleteProviderKey('openai').ok, true); assert.equal(p.status().providers.openai.hasKey, false); assert.equal(p.status().providers.gemini.hasKey, true);
});

test('callHttp: right endpoint, Bearer key, OpenAI uses max_completion_tokens, others max_tokens', async (t) => {
  const { p, seen, srv } = await hub((req, res, rec) => json(res, { choices: [{ message: { content: 'hi from ' + req.url.split('/')[1] } }], usage: { total_tokens: 3 } })); t.after(() => srv.close());
  assert.equal((await p.callHttp('openai', { model: 'gpt-4.1-mini', prompt: 'x' })).ok, false, 'no key');
  assert.equal(seen.length, 0);
  for (const id of ['openai', 'gemini', 'opencode']) p.setProviderKey(id, id + '-key-0000');
  const o = await p.callHttp('openai', { model: 'gpt-4.1-mini', system: 's', prompt: 'x' });
  assert.deepEqual([o.ok, o.text], [true, 'hi from oa']);
  assert.equal(seen[0].auth, 'Bearer openai-key-0000'); assert.ok(seen[0].body.max_completion_tokens && !('max_tokens' in seen[0].body) && !('temperature' in seen[0].body));
  const g = await p.callHttp('gemini', { model: 'gemini-2.5-flash', prompt: 'x' });
  assert.equal(g.text, 'hi from gm'); assert.equal(seen[1].auth, 'Bearer gemini-key-0000'); assert.ok(seen[1].body.max_tokens);
  assert.equal((await p.callHttp('opencode', { model: 'kimi-k2.5', prompt: 'x' })).text, 'hi from oc');
  assert.equal((await p.callHttp('nope', { model: 'm', prompt: 'x' })).ok, false);
  assert.equal((await p.callHttp('openai', { model: 'bad model', prompt: 'x' })).ok, false);
});

test('fetchModels: Gemini style names are cleaned, per-provider cache, auth errors redacted', async (t) => {
  let hits = 0;
  const { p, srv } = await hub((req, res) => {
    if (req.method === 'GET' && req.url.startsWith('/gm/')) { hits++; return json(res, { data: [{ id: 'models/gemini-2.5-pro' }, { id: 'models/gemini-2.5-flash' }] }); }
    if (req.method === 'GET') return json(res, { error: { message: 'bad key openai-key-0000' } }, 401);
    json(res, { choices: [{ message: { content: 'ok' } }] });
  }); t.after(() => srv.close());
  p.setProviderKey('gemini', 'gem-key-1111'); p.setProviderKey('openai', 'openai-key-0000');
  const a = await p.fetchModels('gemini'); assert.deepEqual(a.models, ['gemini-2.5-flash', 'gemini-2.5-pro']);
  await p.fetchModels('gemini'); assert.equal(hits, 1);
  const b = await p.fetchModels('openai'); assert.equal(b.ok, false); assert.equal(b.status, 401); assert.ok(!JSON.stringify(b).includes('openai-key-0000'));
  const tr = await p.testHttp('gemini', {}); assert.deepEqual([tr.ok, tr.keyValid, tr.model], [true, true, 'gemini-2.5-flash']);
  assert.equal((await p.testHttp('opencode', {})).ok, false, 'no key');
});

test('fallback order: validation, routing without a key, runtime next routes, Claude Haiku last', async (t) => {
  const { p, srv } = await hub(() => {}); t.after(() => srv.close());
  assert.equal(p.validateFallback([{ provider: 'claude', model: 'opus' }]).ok, false);
  assert.equal(p.validateFallback([{ provider: 'grok', model: 'x' }]).ok, false);
  assert.equal(p.validateFallback('x').ok, false);
  assert.equal(p.validateFallback(new Array(9).fill({ provider: 'openai', model: 'm' })).ok, false);
  assert.deepEqual(p.validateFallback([{ provider: 'openai', model: 'a' }, { provider: 'openai', model: 'b' }]).fallback, [{ provider: 'openai', model: 'a' }]);
  assert.equal(p.setAgents({ backend: { provider: 'gemini', model: 'gemini-2.5-pro' } }, [{ provider: 'openai', model: 'gpt-4.1-mini' }, { provider: 'opencode', model: 'kimi-k2.5' }]).ok, true);
  assert.deepEqual(p.getForAgent('backend', 'haiku'), { provider: 'claude', model: 'haiku' }, 'nothing has a key');
  p.setProviderKey('opencode', 'oc-key-2222');
  assert.deepEqual(p.getForAgent('backend', 'haiku'), { provider: 'opencode', model: 'kimi-k2.5' }, 'first fallback with a key');
  p.setProviderKey('gemini', 'gem-key-3333');
  assert.deepEqual(p.getForAgent('backend', 'haiku'), { provider: 'gemini', model: 'gemini-2.5-pro' });
  p.setProviderKey('openai', 'oa-key-4444');
  assert.deepEqual(p.nextRoutes('backend', ['gemini'], 'haiku'), [{ provider: 'openai', model: 'gpt-4.1-mini' }, { provider: 'opencode', model: 'kimi-k2.5' }, { provider: 'claude', model: 'haiku' }]);
  assert.deepEqual(p.nextRoutes('backend', ['gemini', 'openai', 'opencode'], 'haiku'), [{ provider: 'claude', model: 'haiku' }]);
  // a Claude employee is never moved, and setAgents without a fallback keeps the saved one
  assert.equal(p.setAgents({ qa: { provider: 'claude', model: 'sonnet' } }).ok, true);
  assert.equal(p.status().fallback.length, 2);
  assert.deepEqual(p.getForAgent('qa', 'haiku'), { provider: 'claude', model: 'sonnet' });
});

const net = require('net'); const { spawn } = require('child_process');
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

test('HTTP: generic key routes, status shape, fallback saved, unknown provider refused, no key leak', async (t) => {
  const { port, root } = await boot(t);
  const OAI = 'sk-OPENAI-TOPSECRET-9999';
  assert.equal((await req(port, 'POST', '/api/providers/key/openai', { apiKey: 'a b' })).status, 400);
  assert.equal((await req(port, 'POST', '/api/providers/key/grok', { apiKey: OAI })).status, 400);
  const s = await req(port, 'POST', '/api/providers/key/openai', { apiKey: OAI });
  assert.equal(s.status, 200); assert.ok(!s.body.includes('TOPSECRET'));
  const g = await req(port, 'GET', '/api/providers'); const j = JSON.parse(g.body);
  assert.ok(!g.body.includes('TOPSECRET')); assert.equal(j.providers.openai.hasKey, true); assert.equal(j.providers.gemini.hasKey, false); assert.ok(Array.isArray(j.fallback));
  assert.ok(!fs.readFileSync(path.join(root, 'office', 'data', 'openai-key'), 'utf8').includes('TOPSECRET'));
  const ok = await req(port, 'POST', '/api/providers/agents', { agents: { backend: { provider: 'openai', model: 'gpt-4.1-mini' } }, fallback: [{ provider: 'gemini', model: 'gemini-2.5-flash' }] });
  assert.equal(ok.status, 200); assert.equal(JSON.parse(ok.body).fallback.length, 1);
  assert.equal((await req(port, 'POST', '/api/providers/agents', { agents: {}, fallback: [{ provider: 'claude', model: 'opus' }] })).status, 400);
  assert.equal(JSON.parse((await req(port, 'GET', '/api/providers')).body).agents.backend.provider, 'openai');
  assert.equal((await req(port, 'GET', '/api/providers/models/grok')).status, 200); // unknown provider: empty list, no crash
  assert.equal((await req(port, 'DELETE', '/api/providers/key/openai')).status, 200);
  assert.equal(JSON.parse((await req(port, 'GET', '/api/providers')).body).providers.openai.hasKey, false);
  assert.equal((await req(port, 'POST', '/api/providers/key/openai', { apiKey: OAI }, { Host: 'evil.example' })).status, 403, 'foreign Host refused');
});
