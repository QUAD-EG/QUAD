'use strict';
// QUAD_ENGINE wiring: mock Paperclip on 127.0.0.1:0; no real model, no real network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { createPipeline } = require('../pipeline.js');
const { createBridge } = require('../paperclip-bridge.js');
const { FORBIDDEN_RE } = require('../manager.js');

const rj = (f) => JSON.parse(fs.readFileSync(f, 'utf-8'));
let clock = 0;
const iso = () => new Date(Date.UTC(2026, 11, 8, 10, 0, clock++)).toISOString();

function mockPaperclip(statusFor) {
  const hits = []; const tasks = {};
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => { b += d; });
    req.on('end', () => {
      hits.push({ method: req.method, url: req.url, body: b ? JSON.parse(b) : null });
      const send = (o, c = 200) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      const CID = '11111111-1111-1111-1111-111111111111', PID = '22222222-2222-2222-2222-222222222222';
      if (req.url === '/api/health') return send({ ok: true });
      if (req.url === '/api/companies') return send([{ id: CID }]);
      if (req.url === '/api/companies/' + CID + '/projects') return send(req.method === 'POST' ? { id: PID, name: JSON.parse(b).name } : [{ id: PID, name: 'P-001' }]);
      if (req.method === 'POST' && req.url === '/api/companies/' + CID + '/issues') {
        const j = JSON.parse(b); const agent = /^\[([a-z-]+)\]/.exec(j.title)[1]; tasks[agent] = 'T-' + agent; return send({ id: 'T-' + agent, status: 'backlog' }, 201);
      }
      if (req.method === 'GET' && req.url.startsWith('/api/companies/' + CID + '/issues')) return send(Object.keys(tasks).map((a) => ({ id: tasks[a], projectId: PID, title: '[' + a + '] x', status: statusFor(a) })).concat(Object.keys(tasks).map((a) => ({ id: 'OLD-' + a, projectId: PID, title: '[' + a + '] old', status: 'done' }))));
      if (/^\/api\/issues\/[^/]+\/approvals$/.test(req.url)) return send([{ id: 'AP1', status: 'pending' }]);
      if (/^\/api\/approvals\/AP1\/(approve|reject|request-revision)$/.test(req.url)) return send({ ok: true });
      if (req.url === '/api/companies/' + CID + '/budgets/overview') return send({ policies: [{ agent: 'backend', spent: 3, budget: 10 }] });
      send({ error: 'nf' }, 404);
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, hits, url: 'http://127.0.0.1:' + srv.address().port })));
}

function setup(engine, bridge, runAgent) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-pc-')), PROJECTS = path.join(root, 'projects');
  fs.mkdirSync(path.join(PROJECTS, 'P-001', 'input'), { recursive: true });
  fs.writeFileSync(path.join(PROJECTS, 'P-001', 'input', 'request.txt'), 'موقع بسيط');
  fs.writeFileSync(path.join(PROJECTS, 'P-001', 'status.json'), JSON.stringify({ project_id: 'P-001', state: 'queued', stages: [], pending_approval: null }));
  fs.writeFileSync(path.join(PROJECTS, 'P-001', 'log.md'), '# P-001\n');
  fs.mkdirSync(path.join(root, 'company'), { recursive: true });
  fs.writeFileSync(path.join(root, 'company', 'pricing.json'), '{}');
  const pl = createPipeline({ PROJECTS, DATA: path.join(root, 'data'), iso, agentBody: (a) => 'You are ' + a, say: () => {}, chatAppend: () => {}, chatRead: () => [],
    forbidden: FORBIDDEN_RE, pricingFile: path.join(root, 'company', 'pricing.json'), runAgent, engine, bridge, paperclipPollMs: 10 });
  const idle = async () => { for (let i = 0; i < 400 && pl.isRunning('P-001'); i++) await new Promise((r) => setTimeout(r, 10)); };
  return { pl, idle, PROJECTS, st: () => rj(path.join(PROJECTS, 'P-001', 'status.json')) };
}

test('local engine never calls Paperclip', async (t) => {
  const pc = await mockPaperclip(() => 'done'); t.after(() => pc.srv.close());
  const calls = [];
  const runAgent = async (prompt, o) => {
    const name = /المخرج المطلوب: \S*[\\/]([\w-]+)[\\/] \+ stage\.json/.exec(prompt)[1]; calls.push(name);
    fs.mkdirSync(path.join(o.cwd, name), { recursive: true });
    fs.writeFileSync(path.join(o.cwd, name, 'stage.json'), JSON.stringify({ agent: name, status: name === 'finance' ? 'needs_approval' : 'done', summary_ar: 'x' }));
    return { ok: true, tokens: 1 };
  };
  const old = process.env.QUAD_ENGINE; delete process.env.QUAD_ENGINE; t.after(() => { if (old !== undefined) process.env.QUAD_ENGINE = old; });
  const x = setup(undefined, createBridge({ baseUrl: pc.url }), runAgent);
  assert.ok(x.pl.start('P-001').ok); await x.idle();
  assert.deepEqual(calls, ['intake', 'finance']);
  assert.equal(pc.hits.length, 0);
});

test('paperclip engine submits tasks, records taskId, reaches gate and forwards approval', async (t) => {
  let fin = 'in_progress';
  const pc = await mockPaperclip((a) => (a === 'finance' ? fin : 'done')); t.after(() => pc.srv.close());
  setTimeout(() => { fin = 'blocked'; }, 80);
  const runAgent = async () => { throw new Error('local runAgent must not be used'); };
  const x = setup('paperclip', createBridge({ baseUrl: pc.url }), runAgent);
  assert.ok(x.pl.start('P-001').ok); await x.idle();
  assert.equal(x.st().state, 'waiting_approval');
  assert.equal(x.st().pending_approval.stage, 'finance:quote');
  const sj = rj(path.join(x.PROJECTS, 'P-001', 'finance', 'stage.json'));
  assert.equal(sj.taskId, 'T-finance'); assert.equal(sj.status, 'needs_approval');
  assert.equal(rj(path.join(x.PROJECTS, 'P-001', 'intake', 'stage.json')).taskId, 'T-intake');
  const sub = pc.hits.find((h) => h.method === 'POST' && h.url.endsWith('/issues'));
  assert.equal(sub.body.projectId, '22222222-2222-2222-2222-222222222222'); assert.ok(sub.body.description.includes('P-001'));
  x.pl.approve('P-001', 'approve', 'تمام', 'test');
  for (let i = 0; i < 50 && !pc.hits.some((h) => h.url.startsWith('/api/approvals/')); i++) await new Promise((r) => setTimeout(r, 10));
  const ap = pc.hits.find((h) => h.url === '/api/approvals/AP1/approve');
  assert.ok(ap, 'approval forwarded'); assert.equal(ap.body.decisionNote, 'تمام');
  await x.idle();
});

test('paperclip engine fails the stage clearly when Paperclip is unreachable', async (t) => {
  const bridge = createBridge({ baseUrl: 'http://127.0.0.1:1' });
  const x = setup('paperclip', bridge, async () => { throw new Error('no local'); });
  assert.ok(x.pl.start('P-001').ok); await x.idle();
  const sj = rj(path.join(x.PROJECTS, 'P-001', 'intake', 'stage.json'));
  assert.equal(sj.status, 'failed');
  assert.match(sj.summary_ar, /Paperclip server unreachable at http:\/\/127\.0\.0\.1:1/);
});

const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
function get(port, p) {
  return new Promise((resolve, reject) => { http.get({ host: '127.0.0.1', port, path: p }, (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b })); }).on('error', reject); });
}
async function bootServer(t, env) {
  const SRC = path.join(__dirname, '..');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-pcs-')), off = path.join(root, 'office');
  fs.mkdirSync(path.join(off, 'static'), { recursive: true });
  for (const f of fs.readdirSync(SRC)) if (f.endsWith('.js')) fs.copyFileSync(path.join(SRC, f), path.join(off, f));
  if (fs.existsSync(path.join(SRC, 'chat-settings.json'))) fs.copyFileSync(path.join(SRC, 'chat-settings.json'), path.join(off, 'chat-settings.json'));
  fs.writeFileSync(path.join(off, 'static', 'index.html'), '<!doctype html><title>stub</title>');
  fs.mkdirSync(path.join(root, 'company')); fs.writeFileSync(path.join(root, 'company', 'pricing.json'), '{}');
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(off, 'server.js'), '--port', String(port)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: Object.assign({}, process.env, { QUAD_NO_TUNNEL: '1' }, env) });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  t.after(() => child.kill());
  for (let i = 0; i < 100 && !/Serving on/.test(log) && child.exitCode === null; i++) await new Promise((r) => setTimeout(r, 50));
  assert.match(log, /Serving on/);
  return port;
}

test('GET /api/paperclip/status: local mode and paperclip mode', async (t) => {
  const pc = await mockPaperclip(() => 'done'); t.after(() => pc.srv.close());
  const lp = await bootServer(t, { QUAD_ENGINE: '', PAPERCLIP_URL: pc.url });
  const a = await get(lp, '/api/paperclip/status');
  assert.equal(a.status, 200); assert.equal(a.headers['cache-control'], 'no-store'); assert.equal(a.headers['x-content-type-options'], 'nosniff');
  const aj = JSON.parse(a.body); assert.equal(aj.engine, 'local'); assert.deepEqual(aj.budgets, { ok: false, agents: [] });
  assert.equal(pc.hits.length, 0, 'local mode must not call Paperclip');
  const pp = await bootServer(t, { QUAD_ENGINE: 'paperclip', PAPERCLIP_URL: pc.url });
  const b = await get(pp, '/api/paperclip/status');
  assert.equal(b.headers['cache-control'], 'no-store'); assert.equal(b.headers['x-content-type-options'], 'nosniff');
  const bj = JSON.parse(b.body); assert.equal(bj.engine, 'paperclip'); assert.equal(bj.health.ok, true); assert.equal(bj.budgets.agents[0].agent, 'backend');
  const dp = await bootServer(t, { QUAD_ENGINE: 'paperclip', PAPERCLIP_URL: 'http://127.0.0.1:1' });
  const dj = JSON.parse((await get(dp, '/api/paperclip/status')).body);
  assert.equal(dj.health.ok, false); assert.deepEqual(dj.budgets, { ok: false, agents: [] });
});
