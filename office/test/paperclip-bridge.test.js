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

const CID = '11111111-1111-1111-1111-111111111111', PID = '22222222-2222-2222-2222-222222222222';
function realMock(issues = [], approvals = []) {
  return mock((rec) => {
    const u = rec.url;
    if (u === '/api/companies') return { json: [{ id: CID }] };
    if (u === '/api/companies/' + CID + '/projects') return { json: rec.method === 'POST' ? { id: PID, name: rec.body.name } : [] };
    if (rec.method === 'POST' && u === '/api/companies/' + CID + '/issues') return { status: 201, json: { id: 'iss1', status: 'backlog' } };
    if (u.startsWith('/api/companies/' + CID + '/issues')) return { json: issues };
    if (u === '/api/issues/t1/approvals') return { json: approvals };
    if (/^\/api\/approvals\/AP1\//.test(u)) return { json: { id: 'AP1', status: 'done' } };
    if (u === '/api/companies/' + CID + '/budgets/overview') return { json: { policies: [{ agent: 'a' }] } };
    return { status: 404, json: { error: 'nf' } };
  });
}

test('submitTask validation, company discovery, project create, token and payload', async () => {
  const m = await realMock();
  const b = createBridge({ baseUrl: m.url, token: 'tok' });
  assert.equal((await b.submitTask({ projectId: '../evil', agent: 'backend', prompt: 'x' })).ok, false);
  assert.equal((await b.submitTask({ projectId: 'P-001', agent: 'Bad Agent', prompt: 'x' })).ok, false);
  assert.equal((await b.submitTask({ projectId: 'P-001', agent: 'backend', prompt: '  ' })).ok, false);
  assert.equal(m.seen.length, 0);
  const r = await b.submitTask({ projectId: 'P-001', agent: 'backend', prompt: 'do it', cwd: '/w' });
  assert.deepEqual([r.ok, r.taskId, r.status], [true, 'iss1', 'idle']);
  const post = m.seen.find((x) => x.method === 'POST' && x.url.endsWith('/issues'));
  assert.equal(post.body.projectId, PID); assert.equal(post.body.title, '[backend] backend');
  assert.ok(post.body.description.startsWith('do it') && post.body.description.includes('guardHook=office/guard.js'));
  assert.ok(m.seen.some((x) => x.method === 'POST' && x.url.endsWith('/projects') && x.body.name === 'P-001'));
  m.srv.close();
});

test('401 without token gives actionable error', async () => {
  const m = await mock(() => ({ status: 401, json: { error: 'Unauthorized' } }));
  const r = await createBridge({ baseUrl: m.url }).submitTask({ projectId: 'P-001', agent: 'backend', prompt: 'x' });
  assert.equal(r.ok, false); assert.match(r.error, /PAPERCLIP_TOKEN/);
  m.srv.close();
});

test('fetchStatuses maps all groups', async () => {
  const issues = [['aa', 'backlog'], ['bb', 'in_progress'], ['cc', 'done'], ['dd', 'in_review'], ['ee', 'failed']].map(([a, s], i) => ({ id: 'x' + i, projectId: PID, title: '[' + a + '] t', status: s, updatedAt: 'u', error: s === 'failed' ? 'boom' : undefined }));
  issues.push({ id: 'other', projectId: 'zzz', title: '[ff] t', status: 'done' });
  const m = await realMock(issues);
  const b = createBridge({ baseUrl: m.url });
  assert.equal((await b.fetchStatuses('bad')).ok, false);
  const r = await b.fetchStatuses('P-002');
  assert.deepEqual(Object.fromEntries(Object.entries(r.byAgent).map(([k, v]) => [k, v.status])),
    { aa: 'idle', bb: 'running', cc: 'done', dd: 'needs_approval', ee: 'failed' });
  assert.equal(r.byAgent.ee.error, 'boom'); assert.equal(r.byAgent.aa.taskId, 'x0');
  m.srv.close();
});

test('approveGate maps decisions to real approval actions', async () => {
  const m = await realMock([], [{ id: 'AP1', status: 'pending' }]);
  const b = createBridge({ baseUrl: m.url });
  assert.equal((await b.approveGate('t1', 'delete')).ok, false);
  assert.equal((await b.approveGate('../x', 'approve')).ok, false);
  assert.equal((await b.approveGate('t1', 'edit', 'n'.repeat(5000))).ok, true);
  const e = m.seen.find((x) => x.url === '/api/approvals/AP1/request-revision');
  assert.equal(e.body.decisionNote.length, 1000);
  await b.approveGate('t1', 'approve', null); await b.approveGate('t1', 'reject', 'no');
  assert.equal(m.seen.find((x) => x.url === '/api/approvals/AP1/approve').body.decisionNote, '');
  assert.ok(m.seen.some((x) => x.url === '/api/approvals/AP1/reject'));
  m.srv.close();
  const m2 = await realMock([], []);
  const r = await createBridge({ baseUrl: m2.url }).approveGate('t1', 'approve');
  assert.equal(r.ok, false); assert.match(r.error, /No pending/);
  m2.srv.close();
});

test('getBudgets reads budgets overview; failures are reported', async () => {
  const m = await realMock();
  const r = await createBridge({ baseUrl: m.url }).getBudgets();
  assert.deepEqual([r.ok, r.agents], [true, [{ agent: 'a' }]]);
  m.srv.close();
  const raw = http.createServer((q, s) => s.end('<html>')); await new Promise((x) => raw.listen(0, '127.0.0.1', x));
  const r2 = await createBridge({ baseUrl: 'http://127.0.0.1:' + raw.address().port, companyId: CID }).getBudgets();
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

test('fetchStatuses ignores __proto__ agents', async () => {
  const m = await realMock([{ id: 'p', projectId: PID, title: '[__proto__] x', status: 'done' }, { id: 'ok1', projectId: PID, title: '[backend] x', status: 'done' }]);
  const r = await createBridge({ baseUrl: m.url }).fetchStatuses('P-001');
  assert.deepEqual(Object.keys(r.byAgent), ['backend']);
  assert.equal(Object.getPrototypeOf(r.byAgent), null);
  assert.equal(({}).status, undefined);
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
  const r = await createBridge({ baseUrl: m.url, companyId: CID, endpoints: { budgets: '//evil.example/x' } }).getBudgets();
  assert.equal(r.ok, false); assert.equal(r.error, 'Off-origin endpoint');
  assert.equal(m.seen.length, 0); m.srv.close();
});
