'use strict';
// Phase 4: Telegram event wiring + redaction (mock HTTP only), preview env/port/id rules, export exclusions.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createTelegram, redact } = require('../telegram.js');
const { cleanEnv } = require('../preview.js');
const { exportDeliverable } = require('../deliver.js');

const TOKEN = '123456789:AAEhBP0av18Wg7CYGGq_abcdefghijklmnopq';
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const w = (f, t) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); };
function mock() {
  return new Promise((res) => {
    const hits = [];
    const srv = http.createServer((rq, rs) => { const c = []; rq.on('data', (d) => c.push(d)); rq.on('end', () => { hits.push(Buffer.concat(c).toString()); rs.writeHead(200, { 'Content-Type': 'application/json' }); rs.end('{"ok":true}'); }); });
    srv.listen(0, '127.0.0.1', () => res({ srv, hits, base: 'http://127.0.0.1:' + srv.address().port }));
  });
}

test('notifyEvent: task/ask/fail events are delivered, never throw, and never leak min_price or the token', async () => {
  const m = await mock(); const tg = createTelegram({ dataDir: tmp('quad-tg4-'), allowPlainFallback: true, opts: { baseUrl: m.base } });
  assert.ok(tg.configure({ token: TOKEN, chatId: '12345' }).ok);
  const evs = [
    { event: 'approval', kind: 'task', title: 'Approve spend?', agent: 'coordinator', reason: 'min_price: 5000 and pricing-internal.json ' + TOKEN },
    { event: 'done', kind: 'task', title: 'Build page', agent: 'dev1' },
    { event: 'fail', projectId: '-', stage: 'dev1', reason: 'breaker open min_price=900' },
    { event: 'done', projectId: 'P-001', title: 'Shop' },
  ];
  for (const e of evs) assert.strictEqual((await tg.notifyEvent(e)).ok, true);
  assert.strictEqual(m.hits.length, 4);
  const all = m.hits.join('\n');
  assert.ok(!/min_price|pricing-internal|AAEhBP0av18|5000|900/.test(all.replace(/"chat_id":"12345"/, '')), all);
  assert.match(m.hits[1], /مهمة خلصت/);
  assert.match(m.hits[3], /المشروع خلص/);
  for (const bad of [null, undefined, 5, { event: 'nope' }, { event: 'done', get title() { throw new Error('x'); } }]) await assert.doesNotReject(async () => { const p = tg.notifyEvent(bad); assert.ok(p && typeof p.then === 'function'); await p; });
  m.srv.close();
});

test('notifyEvent with unreachable network resolves ok:false without throwing', async () => {
  const tg = createTelegram({ dataDir: tmp('quad-tg5-'), allowPlainFallback: true, opts: { baseUrl: 'http://127.0.0.1:1' } });
  tg.configure({ token: TOKEN, chatId: '12345' });
  const r = await tg.notifyEvent({ event: 'fail', projectId: 'P-001' }); assert.strictEqual(r.ok, false);
  assert.ok(!JSON.stringify(r).includes('AAEhBP0av18'));
  assert.strictEqual(redact('x min_price: 12 y').includes('12'), false);
});

test('server wires Ask Me, task done/failure into telegram', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  for (const k of ['onAsk:', 'onTaskDone:', 'onTaskFail:']) assert.ok(src.includes(k), k);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'coordinator.js'), 'utf8'), /deps\.onTaskFail/);
  assert.match(src, /notify: \(ev\) => telegram\.notifyEvent\(ev\)/);
});

test('preview child env is stripped of every secret-looking variable', () => {
  const src = { PATH: '/bin', HOME: '/h', ANTHROPIC_API_KEY: 'a', GITHUB_TOKEN: 'b', MY_SECRET: 'c', DB_PASSWORD: 'd', NVIDIA_KEY: 'e', FIGMA_ACCESS_TOKEN: 'f' };
  const e = cleanEnv(src, { PORT: '9100', HOST: '127.0.0.1' });
  assert.deepStrictEqual(Object.keys(e).sort(), ['HOME', 'HOST', 'PATH', 'PORT']);
  assert.ok(!Object.keys(e).some((k) => /TOKEN|SECRET|KEY|PASSWORD|ANTHROPIC|GITHUB/i.test(k)));
});

test('export excludes internal files at any depth and never follows symlinks out of workspace', () => {
  const P = tmp('quad-ex4-'); const ws = path.join(P, 'P-007', 'workspace'); const out = tmp('quad-out4-'); w(path.join(out, 'secret.txt'), 's');
  w(path.join(ws, 'index.html'), 'ok'); w(path.join(ws, 'src', 'a.js'), '1'); w(path.join(ws, 'node_modules', 'x', 'i.js'), '1'); w(path.join(ws, '.git', 'HEAD'), 'x');
  w(path.join(ws, '.env'), 'K=1'); w(path.join(ws, '.env.local'), 'K=1'); w(path.join(ws, 'stage.json'), '{}'); w(path.join(ws, 'log.md'), 'l');
  w(path.join(ws, 'a', 'b', 'pricing-internal.json'), '{"min_price":1}'); w(path.join(ws, 'a', 'b', 'keep.txt'), 'k');
  try { fs.symlinkSync(out, path.join(ws, 'link'), 'dir'); fs.symlinkSync(path.join(out, 'secret.txt'), path.join(ws, 'f.txt')); } catch { /* no symlinks */ }
  const r = exportDeliverable(P, 'P-007'); assert.ok(r.ok, JSON.stringify(r));
  const d = path.join(P, 'P-007', 'deliverable'); const files = [];
  (function walk(x) { for (const e of fs.readdirSync(x, { withFileTypes: true })) e.isDirectory() ? walk(path.join(x, e.name)) : files.push(path.relative(d, path.join(x, e.name)).split(path.sep).join('/')); })(d);
  assert.deepStrictEqual(files.sort(), ['a/b/keep.txt', 'index.html', 'src/a.js']);
  assert.strictEqual(exportDeliverable(P, '../x').ok, false);
  assert.strictEqual(exportDeliverable(P, 'P-1; rm').ok, false);
});
