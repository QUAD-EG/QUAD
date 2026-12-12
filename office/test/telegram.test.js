'use strict';
// Telegram: validation, token masking, mock-server delivery (no real network), non-blocking pipeline hooks, remote 403.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { createTelegram } = require('../telegram.js');
const { createPipeline } = require('../pipeline.js');

const TOKEN = '123456789:AAEhBP0av18Wg7CYGGq_abcdefghijklmnopq';
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
function mock(handler) {
  return new Promise((res) => {
    const hits = [];
    const srv = http.createServer((rq, rs) => { const c = []; rq.on('data', (d) => c.push(d)); rq.on('end', () => { const h = { url: rq.url, body: Buffer.concat(c).toString() }; hits.push(h); handler ? handler(rq, rs, h) : (rs.writeHead(200, { 'Content-Type': 'application/json' }), rs.end('{"ok":true}')); }); });
    srv.listen(0, '127.0.0.1', () => res({ srv, hits, base: 'http://127.0.0.1:' + srv.address().port }));
  });
}

test('validates token and chat id, masks the token, never returns it', () => {
  const dir = tmp('quad-tg-'); const tg = createTelegram({ dataDir: dir, allowPlainFallback: true });
  assert.strictEqual(tg.configure({ token: 'bad', chatId: '12345' }).ok, false);
  assert.strictEqual(tg.configure({ token: TOKEN, chatId: 'abc' }).ok, false);
  assert.strictEqual(tg.configure({ chatId: '12345' }).ok, false, 'token required first time');
  const r = tg.configure({ token: TOKEN, chatId: '-1001234567', events: { done: false } });
  assert.ok(r.ok);
  const st = tg.status();
  assert.deepStrictEqual([st.enabled, st.hasToken, st.chatId, st.events.done, st.events.fail], [true, true, '-1001234567', false, true]);
  assert.ok(!JSON.stringify(st).includes('AAEhBP0av18'), 'raw token leaked');
  assert.ok(!JSON.stringify(r).includes('AAEhBP0av18'));
  assert.match(st.maskedToken, /^123••••nopq$/);
  assert.ok(!fs.readFileSync(path.join(dir, 'telegram.json'), 'utf8').includes('AAEhBP0av18'), 'token in config json');
  // update without a token keeps the stored one
  assert.ok(tg.configure({ chatId: '99999' }).ok); assert.ok(tg.status().hasToken);
  assert.ok(tg.deleteToken().ok); const after = tg.status();
  assert.deepStrictEqual([after.hasToken, after.enabled, after.maskedToken], [false, false, '']);
});

test('send posts to the bot API, caps text at 3500, and errors never contain the token', async () => {
  const m = await mock(); const dir = tmp('quad-tg-');
  const tg = createTelegram({ dataDir: dir, allowPlainFallback: true, opts: { baseUrl: m.base } });
  assert.ok(tg.configure({ token: TOKEN, chatId: '12345' }).ok);
  const r = await tg.send('x'.repeat(9000));
  assert.ok(r.ok);
  assert.strictEqual(m.hits[0].url, '/bot' + TOKEN + '/sendMessage');
  const b = JSON.parse(m.hits[0].body); assert.strictEqual(b.chat_id, '12345'); assert.strictEqual(b.text.length, 3500);
  m.srv.close();
  const dead = await tg.send('hi'); assert.strictEqual(dead.ok, false);
  assert.ok(!JSON.stringify(dead).includes('AAEhBP0av18'));
  const m2 = await mock((rq, rs) => { rs.writeHead(401, { 'Content-Type': 'application/json' }); rs.end('{"ok":false,"description":"Unauthorized"}'); });
  const tg2 = createTelegram({ dataDir: tmp('quad-tg-'), allowPlainFallback: true, opts: { baseUrl: m2.base } }); tg2.configure({ token: TOKEN, chatId: '12345' });
  const bad = await tg2.send('hi'); assert.deepStrictEqual([bad.ok, bad.err], [false, 'Unauthorized']); m2.srv.close();
});

test('notifyEvent formats Arabic alerts, honours event switches and never throws', async () => {
  const m = await mock(); const tg = createTelegram({ dataDir: tmp('quad-tg-'), allowPlainFallback: true, opts: { baseUrl: m.base } });
  assert.strictEqual((await tg.notifyEvent({ event: 'done', projectId: 'P-001' })).ok, false, 'disabled before config');
  tg.configure({ token: TOKEN, chatId: '12345', events: { fail: false } });
  await tg.notifyEvent({ event: 'approval', projectId: 'P-001', title: 'عيادة', stage: 'finance', reason: 'عرض السعر min_price 5000 جاهز' });
  await tg.notifyEvent({ event: 'fail', projectId: 'P-001' });
  await tg.notifyEvent({ event: 'done', projectId: 'P-001', title: 'عيادة' });
  assert.strictEqual(m.hits.length, 2, 'fail switched off');
  const t = JSON.parse(m.hits[0].body).text; assert.match(t, /محتاج موافقتك/); assert.match(t, /P-001/);
  assert.match(JSON.parse(m.hits[1].body).text, /خلص/);
  assert.strictEqual((await tg.notifyEvent(null)).ok, false); assert.strictEqual((await tg.notifyEvent({ event: 'x' })).ok, false);
  m.srv.close();
});

test('pipeline fires approval/fail/done alerts and a throwing or hanging notifier never blocks it', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'pipeline.js'), 'utf8');
  assert.ok(/event: 'approval'/.test(src) && /event: 'fail'/.test(src) && /event: 'done'/.test(src));
  const root = tmp('quad-tgp-'), PROJECTS = path.join(root, 'projects'); fs.mkdirSync(path.join(PROJECTS, 'P-001'), { recursive: true });
  const events = [];
  const mk = (notify) => createPipeline({ PROJECTS, DATA: root, iso: () => 'T', runAgent: async () => ({ ok: false, err: 'boom' }), agentBody: () => '', say() {}, chatAppend() {}, chatRead: () => [], forbidden: /$^/, pricingFile: path.join(root, 'p.json'), notify });
  const p = mk((e) => { events.push(e); throw new Error('notifier exploded'); });
  fs.writeFileSync(path.join(PROJECTS, 'P-001', 'status.json'), JSON.stringify({ state: 'new', stages: [], approvals: [] }));
  fs.mkdirSync(path.join(PROJECTS, 'P-001', 'input'), { recursive: true }); fs.writeFileSync(path.join(PROJECTS, 'P-001', 'input', 'request.txt'), 'site');
  const r = p.start('P-001'); assert.ok(r.ok !== undefined);
  for (let i = 0; i < 100 && !events.length; i++) await new Promise((x) => setTimeout(x, 50));
  assert.ok(events.length >= 1, 'a fail/approval event was sent');
  for (const e of events) { assert.strictEqual(e.projectId, 'P-001'); assert.ok(['approval', 'fail', 'done'].includes(e.event)); assert.ok(!/min_price|cost/i.test(JSON.stringify(Object.keys(e)))); }
  // hanging notifier (never resolves) must not stall either
  const p2 = mk(() => new Promise(() => {})); assert.ok(p2.start('P-001'));
});

async function startServer(t, env = {}) {
  const root = tmp('quad-tgs-'), off = path.join(root, 'office'), SRC = path.join(__dirname, '..');
  fs.mkdirSync(path.join(off, 'static'), { recursive: true });
  for (const f of fs.readdirSync(SRC)) if (f.endsWith('.js')) fs.copyFileSync(path.join(SRC, f), path.join(off, f));
  fs.copyFileSync(path.join(SRC, 'chat-settings.json'), path.join(off, 'chat-settings.json'));
  fs.writeFileSync(path.join(off, 'static', 'index.html'), '<!doctype html><title>stub</title>');
  fs.mkdirSync(path.join(root, 'company')); fs.writeFileSync(path.join(root, 'company', 'pricing.json'), '{}');
  const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const child = spawn(process.execPath, [path.join(off, 'server.js'), '--port', String(port)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, QUAD_NO_TUNNEL: '1', QUAD_ALLOW_PLAIN_TOKENS: '1', ...env } });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  t.after(() => child.kill());
  for (let i = 0; i < 100 && !/Serving on/.test(log); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(/Serving on/.test(log), log);
  const req = (method, p, body, headers = {}) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: Object.assign(body ? { 'Content-Type': 'application/json' } : {}, headers) }, (res) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(c).toString() })); });
    r.on('error', reject); r.end(body ? JSON.stringify(body) : undefined);
  });
  return { req, root, getLog: () => log };
}

test('server: status is masked + no-store; config/test/delete are local-only (remote -> 403); token never logged', async (t) => {
  const s = await startServer(t);
  const r0 = await s.req('GET', '/api/telegram/status'); assert.strictEqual(r0.status, 200);
  assert.strictEqual(r0.headers['cache-control'], 'no-store'); assert.strictEqual(r0.headers['x-content-type-options'], 'nosniff');
  const bad = await s.req('POST', '/api/telegram/config', { token: 'nope', chatId: '1' }); assert.strictEqual(bad.status, 400);
  const ok = await s.req('POST', '/api/telegram/config', { token: TOKEN, chatId: '12345' }); assert.strictEqual(ok.status, 200);
  assert.ok(!ok.body.includes('AAEhBP0av18'));
  const st = await s.req('GET', '/api/telegram/status'); assert.ok(!st.body.includes('AAEhBP0av18')); assert.strictEqual(JSON.parse(st.body).hasToken, true);
  const remote = { 'X-Forwarded-For': '1.2.3.4' };
  for (const [m, p, b] of [['POST', '/api/telegram/config', { token: TOKEN, chatId: '12345' }], ['DELETE', '/api/telegram/token'], ['POST', '/api/telegram/test', {}]]) {
    const r = await s.req(m, p, b, remote); assert.strictEqual(r.status, 403, m + ' ' + p);
  }
  assert.strictEqual(JSON.parse((await s.req('GET', '/api/telegram/status')).body).hasToken, true, 'remote delete must not work');
  const del = await s.req('DELETE', '/api/telegram/token'); assert.strictEqual(del.status, 200); assert.strictEqual(JSON.parse(del.body).status.hasToken, false);
  assert.ok(!s.getLog().includes('AAEhBP0av18'), 'token in server log');
});
