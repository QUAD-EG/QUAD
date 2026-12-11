'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { createBridge, mapStatus, DEFAULT_URL } = require('../paperclip-bridge.js');

function mock(handler) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; });
    req.on('end', () => {
      const rec = { method: req.method, url: req.url, body: b ? JSON.parse(b) : null }; seen.push(rec);
      const out = handler(rec);
      res.writeHead(out.status || 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out.json));
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, seen, url: 'http://127.0.0.1:' + srv.address().port })));
}

test('default url and invalid urls', () => {
  assert.equal(DEFAULT_URL, 'http://127.0.0.1:3100');
  assert.throws(() => createBridge({ baseUrl: 'ftp://x' }), /Invalid Paperclip URL/);
  assert.throws(() => createBridge({ baseUrl: 'javascript:alert(1)' }), /Invalid Paperclip URL/);
  assert.throws(() => createBridge({ baseUrl: 'nonsense' }), /Invalid Paperclip URL/);
});

test('mapStatus groups', () => {
  for (const [k, v] of [['TODO', 'idle'], ['queued', 'idle'], ['In_Progress', 'running'], ['active', 'running'], ['completed', 'done'],
    ['blocked', 'needs_approval'], ['awaiting_approval', 'needs_approval'], ['cancelled', 'failed'], ['error', 'failed'], ['weird', 'idle'], [undefined, 'idle']]) assert.equal(mapStatus(k), v);
});

test('health ok and closed port', async () => {
  const m = await mock(() => ({ json: { up: true } }));
  const h = await createBridge({ baseUrl: m.url }).health();
  assert.equal(h.ok, true); assert.equal(h.url, m.url);
  m.srv.close();
  const h2 = await createBridge({ baseUrl: m.url }).health();
  assert.equal(h2.ok, false); assert.ok(h2.error);
});

test('submitTask validation and payload', async () => {
  const m = await mock(() => ({ json: { id: 't1', status: 'queued' } }));
  const b = createBridge({ baseUrl: m.url });
  assert.equal((await b.submitTask({ projectId: '../evil', agent: 'backend', prompt: 'x' })).ok, false);
  assert.equal((await b.submitTask({ projectId: 'P-001', agent: 'Bad Agent', prompt: 'x' })).ok, false);
  assert.equal((await b.submitTask({ projectId: 'P-001', agent: 'backend', prompt: '  ' })).ok, false);
  assert.equal(m.seen.length, 0);
  const r = await b.submitTask({ projectId: 'P-001', agent: 'backend', prompt: 'do it', cwd: '/w' });
  assert.deepEqual([r.ok, r.taskId, r.status], [true, 't1', 'idle']);
  assert.deepEqual(m.seen[0].body, { projectId: 'P-001', agent: 'backend', title: 'backend', prompt: 'do it', cwd: '/w', model: null, guardHook: 'office/guard.js' });
  assert.equal(m.seen[0].method, 'POST'); assert.equal(m.seen[0].url, '/api/tasks');
  m.srv.close();
});

test('fetchStatuses maps all groups', async () => {
  const tasks = [['aa', 'todo'], ['bb', 'running'], ['cc', 'done'], ['dd', 'blocked'], ['ee', 'failed']].map(([agent, status], i) => ({ agent, status, id: 'x' + i, updatedAt: 'u', error: status === 'failed' ? 'boom' : undefined }));
  const m = await mock(() => ({ json: { tasks } }));
  const b = createBridge({ baseUrl: m.url });
  assert.equal((await b.fetchStatuses('bad')).ok, false);
  const r = await b.fetchStatuses('P-002');
  assert.equal(m.seen[0].url, '/api/projects/P-002/tasks');
  assert.deepEqual(Object.fromEntries(Object.entries(r.byAgent).map(([k, v]) => [k, v.status])),
    { aa: 'idle', bb: 'running', cc: 'done', dd: 'needs_approval', ee: 'failed' });
  assert.equal(r.byAgent.ee.error, 'boom'); assert.equal(r.byAgent.aa.taskId, 'x0');
  m.srv.close();
});

test('approveGate', async () => {
  const m = await mock(() => ({ json: { ok: 1 } }));
  const b = createBridge({ baseUrl: m.url });
  assert.equal((await b.approveGate('t1', 'delete')).ok, false);
  assert.equal((await b.approveGate('../x', 'approve')).ok, false);
  const r = await b.approveGate('t1', 'edit', 'n'.repeat(5000));
  assert.equal(r.ok, true);
  assert.equal(m.seen[0].body.note.length, 1000); assert.equal(m.seen[0].body.decision, 'edit');
  assert.equal(m.seen[0].url, '/api/tasks/t1/approval');
  m.srv.close();
});

test('getBudgets ok, 500 and non-JSON', async () => {
  let mode = 0;
  const m = await mock(() => (mode === 0 ? { json: { agents: [{ agent: 'a' }] } } : { status: 500, json: { error: 'down' } }));
  const b = createBridge({ baseUrl: m.url });
  assert.deepEqual(await b.getBudgets(), { ok: true, agents: [{ agent: 'a' }] });
  mode = 1;
  const r = await b.getBudgets(); assert.equal(r.ok, false); assert.equal(r.error, 'down');
  m.srv.close();
  const raw = http.createServer((q, s) => s.end('<html>')); await new Promise((x) => raw.listen(0, '127.0.0.1', x));
  const r2 = await createBridge({ baseUrl: 'http://127.0.0.1:' + raw.address().port }).getBudgets();
  assert.equal(r2.ok, false); raw.close();
});

test('timeout returns Timeout', async () => {
  const srv = http.createServer(() => {}); await new Promise((x) => srv.listen(0, '127.0.0.1', x));
  const r = await createBridge({ baseUrl: 'http://127.0.0.1:' + srv.address().port, timeoutMs: 50 }).getBudgets();
  assert.equal(r.ok, false); assert.equal(r.error, 'Timeout');
  srv.closeAllConnections(); srv.close();
});

test('response over 2 MB is rejected', async () => {
  const srv = http.createServer((q, s) => { s.writeHead(200, { 'Content-Type': 'application/json' }); s.end('"' + 'a'.repeat(2 * 1024 * 1024 + 10) + '"'); });
  await new Promise((x) => srv.listen(0, '127.0.0.1', x));
  const r = await createBridge({ baseUrl: 'http://127.0.0.1:' + srv.address().port }).getBudgets();
  assert.equal(r.ok, false); assert.equal(r.error, 'Response too large');
  srv.closeAllConnections(); srv.close();
});

test('fetchStatuses ignores __proto__ agents; approveGate coerces null note', async () => {
  const m = await mock((rec) => (rec.method === 'GET'
    ? { json: { tasks: [{ agent: '__proto__', status: 'done', id: 'p' }, { agent: 'backend', status: 'done', id: 'ok1' }] } }
    : { json: {} }));
  const b = createBridge({ baseUrl: m.url });
  const r = await b.fetchStatuses('P-001');
  assert.deepEqual(Object.keys(r.byAgent), ['backend']);
  assert.equal(Object.getPrototypeOf(r.byAgent), null);
  assert.equal(({}).status, undefined);
  await b.approveGate('t1', 'approve', null);
  assert.equal(m.seen[1].body.note, '');
  m.srv.close();
});

test('empty 404 returns HTTP 404', async () => {
  const srv = http.createServer((q, s) => { s.writeHead(404); s.end(); });
  await new Promise((x) => srv.listen(0, '127.0.0.1', x));
  const r = await createBridge({ baseUrl: 'http://127.0.0.1:' + srv.address().port }).getBudgets();
  assert.equal(r.ok, false); assert.equal(r.error, 'HTTP 404');
  srv.close();
});

test('off-origin endpoint override is refused', async () => {
  const m = await mock(() => ({ json: {} }));
  const r = await createBridge({ baseUrl: m.url, endpoints: { budgets: '//evil.example/x' } }).getBudgets();
  assert.equal(r.ok, false); assert.equal(r.error, 'Off-origin endpoint');
  assert.equal(m.seen.length, 0); m.srv.close();
});
