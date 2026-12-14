'use strict';
// Parallel departments + one responsible owner agent + direct handoffs (the Claude run is stubbed).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createPipeline, STAGES, WRITE_DIRS, HANDOFF_DIR } = require('../pipeline.js');
const { FORBIDDEN_RE } = require('../manager.js');

const rj = (f) => JSON.parse(fs.readFileSync(f, 'utf-8'));
let clock = 0;
const iso = () => new Date(Date.UTC(2026, 11, 14, 10, 0, clock++)).toISOString();

function setup(opts = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-par-')), PROJECTS = path.join(root, 'projects'), DATA = path.join(root, 'data');
  const pd = path.join(PROJECTS, 'P-001');
  fs.mkdirSync(path.join(pd, 'input'), { recursive: true });
  fs.writeFileSync(path.join(pd, 'input', 'request.txt'), 'موقع بسيط');
  fs.writeFileSync(path.join(pd, 'status.json'), JSON.stringify(Object.assign({ project_id: 'P-001', state: 'queued', stages: [], pending_approval: null }, opts.status || {})));
  fs.writeFileSync(path.join(pd, 'log.md'), '# P-001\n');
  fs.mkdirSync(path.join(root, 'company'), { recursive: true });
  fs.writeFileSync(path.join(root, 'company', 'pricing.json'), '{}');
  const events = [], prompts = {}, chats = {}; let live = 0, maxLive = 0; const liveSet = new Set(); const overlaps = [];
  const runAgent = async (prompt, o) => {
    const name = /المخرج المطلوب: \S*[\\/]([\w-]+)[\\/] \+ stage\.json/.exec(prompt)[1];
    const mode = (/الوضع: (\w+)/.exec(prompt) || [])[1];
    const key = mode && name === 'finance' ? 'finance:' + mode : name;
    prompts[key] = prompt;
    events.push('start:' + key); liveSet.add(key); live++; maxLive = Math.max(maxLive, live);
    if (liveSet.size > 1) overlaps.push([...liveSet].sort().join('+'));
    await new Promise((r) => setTimeout(r, 15));
    if (opts.handoff && opts.handoff[key]) { fs.mkdirSync(path.join(o.cwd, HANDOFF_DIR), { recursive: true }); fs.writeFileSync(path.join(o.cwd, HANDOFF_DIR, opts.handoff[key]), 'note'); }
    fs.mkdirSync(path.join(o.cwd, name), { recursive: true });
    fs.writeFileSync(path.join(o.cwd, name, 'stage.json'), JSON.stringify({ agent: name, status: 'done', summary_ar: 'تمام', next_agent: null, approval_reason: null }));
    live--; liveSet.delete(key); events.push('end:' + key);
    return { ok: true, text: 'ok', tokens: 10 };
  };
  const pl = createPipeline({ PROJECTS, DATA, iso, agentBody: (a) => 'You are ' + a, say: () => {}, chatAppend: (c, f, t) => { (chats[c] = chats[c] || []).push(t); }, chatRead: () => [], forbidden: FORBIDDEN_RE, pricingFile: path.join(root, 'company', 'pricing.json'), runAgent });
  const st = () => rj(path.join(pd, 'status.json'));
  const idle = async () => { for (let i = 0; i < 400 && pl.isRunning('P-001'); i++) await new Promise((r) => setTimeout(r, 5)); };
  const finish = async () => { pl.start('P-001'); await idle(); for (let k = 0; k < 8 && st().state === 'waiting_approval'; k++) { pl.approve('P-001', 'approve', '', 't'); await idle(); } };
  return { pl, st, idle, finish, events, prompts, chats, overlaps, pd, maxLive: () => maxLive };
}

test('stage graph: every dependency exists, no cycles, deps follow list order', () => {
  const names = STAGES.map((s) => s.name);
  STAGES.forEach((s, i) => { assert.ok(Array.isArray(s.deps), s.name); for (const d of s.deps) assert.ok(names.indexOf(d) >= 0 && names.indexOf(d) < i, `${s.name} -> ${d}`); });
});

test('independent departments overlap in time and all owner gates still hold', async () => {
  const t = setup(); await t.finish();
  assert.strictEqual(t.st().state, 'done');
  assert.ok(t.overlaps.includes('architecture+uiux'));
  assert.ok(t.overlaps.includes('database+frontend'));
  assert.ok(t.overlaps.includes('account-manager+sales'));
  // no stage starts before its dependencies ended
  for (const s of STAGES) for (const d of s.deps) assert.ok(t.events.indexOf('start:' + s.name) > t.events.lastIndexOf('end:' + d), `${s.name} before ${d}`);
  assert.deepStrictEqual(t.st().approvals.map((a) => a.stage), ['finance:quote', 'uiux', 'sales+account-manager', 'finance:invoice']);
  assert.ok(t.events.indexOf('start:database') > t.events.indexOf('end:uiux')); // developers wait for the approved prototype
  assert.deepStrictEqual(t.st().parallel, []);
});

test('each project has one owner agent, announced in its chat', async () => {
  const t = setup(); await t.finish();
  assert.strictEqual(t.st().owner_agent, 'orchestrator');
  assert.ok(t.chats.orchestrator.some((m) => m.includes('بالتوازي')));
  assert.ok(t.chats.orchestrator.some((m) => m.includes('خلص')));
  const t2 = setup({ status: { owner_agent: 'account-manager' } }); await t2.finish();
  assert.strictEqual(t2.st().owner_agent, 'account-manager');
  const t3 = setup({ status: { owner_agent: '../evil' } }); await t3.finish();
  assert.strictEqual(t3.st().owner_agent, 'orchestrator');
});

test('handoff notes: employees get the path in the prompt, the office lists them, finance cannot write them', async () => {
  const t = setup({ handoff: { architecture: 'architecture-to-backend.md', frontend: 'frontend-to-qa.md', uiux: '../x-to-y.md' } });
  await t.finish();
  assert.ok(t.prompts.backend.includes(path.join(t.pd, HANDOFF_DIR)) && /architecture-to-backend|-to-backend\.md/.test(t.prompts.backend));
  assert.deepStrictEqual(t.st().handoffs.map((h) => h.from + '>' + h.to).sort(), ['architecture>backend', 'frontend>qa']);
  for (const a of Object.keys(WRITE_DIRS)) assert.strictEqual(WRITE_DIRS[a].includes(HANDOFF_DIR), a !== 'finance', a);
});

test('a gate row is never persisted while siblings still run (restart-safe), and a stale mark without a gate is reset', async () => {
  const t = setup(); t.pl.start('P-001');
  const seen = [];
  const poll = setInterval(() => { try { const s = t.st(); if (s.state === 'running' && s.stages.some((r) => r.status === 'needs_approval')) seen.push(1); } catch { /* mid-write */ } }, 2);
  await t.idle();
  for (let k = 0; k < 8 && t.st().state === 'waiting_approval'; k++) { t.pl.approve('P-001', 'approve', '', 't'); await t.idle(); }
  clearInterval(poll);
  assert.strictEqual(seen.length, 0);
  const t2 = setup({ status: { state: 'running', stages: STAGES.map((s) => ({ name: s.name, status: s.name === 'intake' ? 'needs_approval' : 'pending' })) } });
  t2.pl.start('P-001'); await t2.idle();
  assert.ok(t2.events.includes('start:intake'));
});
