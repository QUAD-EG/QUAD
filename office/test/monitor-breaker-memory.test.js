'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { createMonitor } = require('../monitor.js');
const { createBreaker } = require('../breaker.js');
const { searchMemory } = require('../memory.js');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

test('breaker: trips after 3 failures in window, blocks over budget, resets daily, manual reset', () => {
  let t = Date.UTC(2026, 11, 15, 10, 0, 0); const events = [];
  const b = createBreaker({ file: path.join(tmp('quad-brk-'), 'limits.json'), now: () => t, notify: (e) => events.push(e) });
  assert.deepStrictEqual(b.beforeRun('backend'), { allowed: true });
  b.recordFailure('backend', 'boom'); b.recordFailure('backend', 'boom');
  assert.strictEqual(b.beforeRun('backend').allowed, true);
  assert.strictEqual(b.recordFailure('backend', 'boom').tripped, true);
  assert.deepStrictEqual(b.beforeRun('backend'), { allowed: false, reason: 'circuit_open' });
  assert.strictEqual(events.length, 1); assert.strictEqual(events[0].event, 'fail');
  assert.strictEqual(b.beforeRun('qa').allowed, true, 'other agents unaffected');
  b.reset('backend'); assert.strictEqual(b.beforeRun('backend').allowed, true);
  // failures outside the window do not trip
  b.recordFailure('qa', 'x'); b.recordFailure('qa', 'x'); t += 700000; assert.strictEqual(b.recordFailure('qa', 'x').tripped, false);
  // budget
  b.setLimits('frontend', { maxDailyTokens: 1000, maxDailyUsd: 1 });
  b.recordSuccess('frontend', { tokensIn: 600, tokensOut: 500, costUsd: 0.1 });
  assert.deepStrictEqual(b.beforeRun('frontend'), { allowed: false, reason: 'budget_exceeded' });
  b.recordSuccess('review', { tokensIn: 1, tokensOut: 1, costUsd: 5.5 });
  assert.strictEqual(b.beforeRun('review').reason, 'budget_exceeded');
  t += 24 * 3600 * 1000; // next UTC day
  assert.strictEqual(b.beforeRun('frontend').allowed, true); assert.strictEqual(b.beforeRun('review').allowed, true);
  // persisted atomically and reloadable
  const f = path.join(tmp('quad-brk2-'), 'limits.json'); const b1 = createBreaker({ file: f, now: () => t });
  b1.setLimits('uiux', { maxDailyUsd: 2 }); assert.strictEqual(createBreaker({ file: f, now: () => t }).limitsOf('uiux').maxDailyUsd, 2);
  assert.ok(!fs.readdirSync(path.dirname(f)).some((x) => x.endsWith('.tmp')));
});

test('monitor: 300-line ring buffer, stop, stopAfterStep, steeringNote cap, subscriber cap', () => {
  const m = createMonitor();
  const run = m.begin({ projectId: 'P-001', role: 'backend', model: 'sonnet' });
  for (let i = 0; i < 450; i++) run.onDelta({ type: 'delta', text: 'line ' + i + '\n' });
  run.onDelta({ type: 'tool', tool: 'Read' });
  const ls = m.lines('backend'); assert.strictEqual(ls.length, 300); assert.strictEqual(ls[ls.length - 1].text, '▶ Read'); assert.ok(ls[0].text !== 'line 0');
  assert.strictEqual(m.setStopAfterStep('backend', true), true); assert.strictEqual(m.takeStopAfter('backend'), true); assert.strictEqual(m.takeStopAfter('backend'), false);
  assert.strictEqual(m.steer('backend', 'x'.repeat(5000)).length, 1000);
  assert.strictEqual(m.takeSteering('backend').length, 1000); assert.strictEqual(m.takeSteering('backend'), '');
  assert.strictEqual(m.stop('backend'), 1); assert.strictEqual(run.signal.aborted, true);
  m.finish(run.runId, { ok: false, stopped: true });
  assert.strictEqual(m.summary(['backend'])[0].status, 'stopped');
  const finance = m.begin({ role: 'finance' }); finance.onDelta({ type: 'delta', text: 'min_price 100\n' });
  assert.ok(!m.lines('finance').some((l) => /min_price/.test(l.text)), 'finance text is hidden');
  const unsubs = []; for (let i = 0; i < 20; i++) unsubs.push(m.subscribe(() => {}));
  assert.ok(unsubs.every(Boolean)); assert.strictEqual(m.subscribe(() => {}), null);
});

test('memory: finds Arabic and English matches, never secrets', () => {
  const root = tmp('quad-mem-');
  const w = (rel, txt) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, txt, 'utf-8'); };
  w('projects/P-001/monitoring/lessons.md', 'Lesson: always pin the node version\nالدرس: لازم نختبر الدفع قبل التسليم\n');
  w('projects/P-001/input/constraints.md', 'constraint: api_key = sk-abc123456 node\n');
  w('projects/P-002/requirements/spec.md', 'requirement for payment gateway\n');
  w('skills/demo/SKILL.md', '# Demo\nUse postgres migrations carefully\n');
  w('company/pricing-internal.json', '{"note":"node floor secret-floor-777"}');
  w('office/data/secret.md', 'node office data secret-data-888');
  w('projects/P-001/workspace/notes.md', 'node workspace secret-ws-999');
  const hit = (q) => searchMemory(root, q);
  assert.ok(hit('NODE version').some((r) => r.path === 'projects/P-001/monitoring/lessons.md' && r.line === 1));
  assert.ok(hit('الدفع').some((r) => /lessons\.md$/.test(r.path)), 'Arabic');
  assert.ok(hit('postgres').some((r) => r.path === 'skills/demo/SKILL.md'));
  const all = JSON.stringify(hit('node secret floor data workspace'));
  assert.ok(!/secret-floor-777|secret-data-888|secret-ws-999|pricing-internal|office\/data|workspace/.test(all), all);
  assert.ok(!/sk-abc123456/.test(JSON.stringify(hit('api_key'))), 'secret-looking values are masked');
  assert.deepStrictEqual(hit(''), []); assert.ok(hit('a node').length <= 25);
  // symlink escaping the root is ignored
  const outside = tmp('quad-out-'); fs.writeFileSync(path.join(outside, 'x.md'), 'outsideword node');
  try { fs.mkdirSync(path.join(root, 'skills', 'evil')); fs.symlinkSync(path.join(outside, 'x.md'), path.join(root, 'skills', 'evil', 'SKILL.md')); assert.ok(!hit('outsideword').length); } catch (e) { if (e.code !== 'EPERM') throw e; }
});

const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });
function req(port, method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const h = Object.assign(body ? { 'Content-Type': 'application/json' } : {}, headers);
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: h }, (res) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(c).toString() })); });
    r.on('error', reject); r.end(body);
  });
}

test('HTTP: /api/monitor/* and /api/memory/search', async (t) => {
  const root = tmp('quad-mon-srv-'); const off = path.join(root, 'office');
  fs.mkdirSync(path.join(off, 'static'), { recursive: true });
  const SRC = path.join(__dirname, '..');
  for (const f of fs.readdirSync(SRC)) if (f.endsWith('.js')) fs.copyFileSync(path.join(SRC, f), path.join(off, f));
  fs.copyFileSync(path.join(SRC, 'chat-settings.json'), path.join(off, 'chat-settings.json'));
  fs.writeFileSync(path.join(off, 'static', 'index.html'), '<!doctype html><title>stub</title>');
  fs.mkdirSync(path.join(root, 'company')); fs.writeFileSync(path.join(root, 'company', 'pricing.json'), '{}');
  fs.mkdirSync(path.join(root, 'skills', 'demo'), { recursive: true }); fs.writeFileSync(path.join(root, 'skills', 'demo', 'SKILL.md'), 'unique-skillword here');
  fs.mkdirSync(path.join(root, 'projects', 'P-001', 'monitoring'), { recursive: true }); fs.writeFileSync(path.join(root, 'projects', 'P-001', 'monitoring', 'lessons.md'), 'الدرس unique-skillword');
  fs.writeFileSync(path.join(root, 'company', 'pricing-internal.json'), '{"x":"unique-skillword leaked"}');
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(off, 'server.js'), '--port', String(port)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env } });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  t.after(() => { child.kill(); });
  for (let i = 0; i < 100 && !/Serving on/.test(log) && child.exitCode === null; i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(/Serving on/.test(log), log);

  const ag = await req(port, 'GET', '/api/monitor/agents'); assert.strictEqual(ag.status, 200);
  const j = JSON.parse(ag.body); assert.strictEqual(j.agents.length, 18); // 15 employees + coordinator + manager (office runs) + selftest
  assert.ok(j.agents.every((a) => a.breaker && a.breaker.circuitOpen === false && a.status === 'idle'));
  assert.strictEqual(ag.headers['cache-control'], 'no-store'); assert.strictEqual(ag.headers['x-content-type-options'], 'nosniff');

  const s = await req(port, 'GET', '/api/memory/search?q=' + encodeURIComponent('unique-skillword'));
  assert.strictEqual(s.status, 200); assert.strictEqual(s.headers['cache-control'], 'no-store');
  const res = JSON.parse(s.body).results; assert.strictEqual(res.length, 2); assert.ok(!/leaked|pricing-internal/.test(s.body));
  assert.strictEqual((await req(port, 'GET', '/api/memory/search', null, { Host: 'evil.example' })).status, 403);

  assert.strictEqual(JSON.parse((await req(port, 'POST', '/api/monitor/backend/stop', '{}')).body).stopped, 0);
  assert.strictEqual(JSON.parse((await req(port, 'POST', '/api/monitor/backend/steer', JSON.stringify({ note: 'y'.repeat(2000) }))).body).steeringNote.length, 1000);
  assert.strictEqual(JSON.parse((await req(port, 'POST', '/api/monitor/backend/stop-after-step', '{}')).body).stopAfterStep, true);
  const after = JSON.parse((await req(port, 'GET', '/api/monitor/agents')).body).agents.find((a) => a.role === 'backend');
  assert.strictEqual(after.stopAfterStep, true); assert.strictEqual(after.steeringNote.length, 1000);
  assert.strictEqual((await req(port, 'POST', '/api/monitor/nobody/stop', '{}')).status, 404);
  assert.strictEqual((await req(port, 'POST', '/api/monitor/backend/stop', '{}', { 'Content-Type': 'text/plain' })).status, 415);

  const lim = await req(port, 'POST', '/api/monitor/backend/limits', JSON.stringify({ maxDailyTokens: 1234, maxDailyUsd: 0.5 }));
  assert.strictEqual(lim.status, 200); assert.strictEqual(JSON.parse(lim.body).breaker.maxDailyTokens, 1234);
  assert.strictEqual((await req(port, 'POST', '/api/monitor/backend/limits', '{}', { 'X-Forwarded-For': '1.2.3.4' })).status, 403, 'remote must not change limits');
  assert.strictEqual((await req(port, 'POST', '/api/monitor/backend/reset-breaker', '{}')).status, 200);

  // SSE stream opens and carries state events
  const ev = await new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: '/api/monitor/stream' }, (res) => {
      assert.match(res.headers['content-type'], /text\/event-stream/);
      res.setEncoding('utf8'); let buf = '';
      res.on('data', (d) => { buf += d; if (/"type":"state"/.test(buf)) { r.destroy(); resolve(buf); } });
      req(port, 'POST', '/api/monitor/qa/steer', JSON.stringify({ note: 'hi' }));
    }); r.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); }); r.end();
  });
  assert.match(ev, /"type":"state"/);
});

test('static UI: monitor.js builds DOM nodes only; page has the tab and no inline script/style', () => {
  const SRC = path.join(__dirname, '..', 'static');
  const js = fs.readFileSync(path.join(SRC, 'monitor.js'), 'utf-8');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/.test(js));
  const html = fs.readFileSync(path.join(SRC, 'index.html'), 'utf-8');
  assert.match(html, /id="tab-monitor"/); assert.match(html, /src="monitor\.js"/);
});
