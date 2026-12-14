'use strict';
// Project board: speech-act handoff notes, hop-cap escalation to the owner agent, single-scribe board.md, Mermaid flow.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createPipeline, STAGES, HANDOFF_DIR, board } = require('../pipeline.js');
const { FORBIDDEN_RE } = require('../manager.js');

test('parseNote reads the speech-act header and clamps bad values', () => {
  assert.deepStrictEqual(board.parseNote('act: request\nhops: 2\nneeds_human: true\nsubject: x\n\nbody'), { act: 'request', hops: 2, needs_human: true, subject: 'x' });
  const bad = board.parseNote('act: hack\nhops: -5\nneeds_human: maybe');
  assert.strictEqual(bad.act, 'inform'); assert.strictEqual(bad.hops, 0); assert.strictEqual(bad.needs_human, false);
  assert.strictEqual(board.parseNote('hops: 9999').hops, 99);
  assert.strictEqual(board.parseNote(null).act, 'inform');
  assert.strictEqual(board.parseNote('no header at all').hops, 0);
});

test('triage escalates needs_human, hop overflow and refusals only', () => {
  const n = (o) => Object.assign({ from: 'backend', to: 'frontend', file: 'handoff/backend-to-frontend.md', act: 'inform', hops: 0, needs_human: false }, o);
  assert.strictEqual(board.triage([n({})]).length, 0);
  assert.strictEqual(board.triage([n({ hops: board.MAX_HOPS })]).length, 0);
  assert.strictEqual(board.triage([n({ hops: board.MAX_HOPS + 1 })]).length, 1);
  assert.strictEqual(board.triage([n({ act: 'refuse' })]).length, 1);
  assert.strictEqual(board.triage([n({ needs_human: true })]).length, 1);
  assert.deepStrictEqual(board.triage('x'), []);
});

test('flowMermaid covers every stage, gates, loops and the owner', () => {
  const m = board.flowMermaid(STAGES, 'account-manager');
  assert.ok(m.startsWith('flowchart TD'));
  for (const s of STAGES) assert.ok(m.includes(s.name), s.name);
  assert.ok(m.includes('Owner agent: account-manager') && m.includes('fix loop'));
  assert.strictEqual((m.match(/owner gate/g) || []).length, STAGES.filter((s) => s.gate).length);
});

test('renderBoard has no secrets and neutralises table-breaking text', () => {
  const md = board.renderBoard({ project_id: 'P-001', state: 'running', owner_agent: 'orchestrator', parallel: ['qa|x'], stages: [{ name: 'intake', status: 'done\n| evil', loops: 0 }], escalations: [{ from: 'a', to: 'b', reason: 'r' }] }, [{ from: 'a', to: 'b', file: 'handoff/a-to-b.md', act: 'request', hops: 1 }], STAGES);
  assert.ok(!/min_price|floor/i.test(md));
  assert.ok(!md.includes('done\n| evil'));
  assert.ok(md.includes('## Escalated to the owner agent'));
});

let clock = 0;
const iso = () => new Date(Date.UTC(2026, 11, 14, 11, 0, clock++)).toISOString();
function setup(notes) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-board-')), PROJECTS = path.join(root, 'projects'), pd = path.join(PROJECTS, 'P-001'), chats = {}; const prompts = {};
  fs.mkdirSync(path.join(pd, 'input'), { recursive: true }); fs.mkdirSync(path.join(root, 'company'), { recursive: true });
  fs.writeFileSync(path.join(pd, 'input', 'request.txt'), 'موقع بسيط'); fs.writeFileSync(path.join(root, 'company', 'pricing.json'), '{}');
  fs.writeFileSync(path.join(pd, 'status.json'), JSON.stringify({ project_id: 'P-001', state: 'queued', stages: [], pending_approval: null })); fs.writeFileSync(path.join(pd, 'log.md'), '# P-001\n');
  const runAgent = async (prompt, o) => {
    const name = /المخرج المطلوب: \S*[\\/]([\w-]+)[\\/] \+ stage\.json/.exec(prompt)[1]; prompts[name] = prompt;
    if (notes[name]) { fs.mkdirSync(path.join(o.cwd, HANDOFF_DIR), { recursive: true }); fs.writeFileSync(path.join(o.cwd, HANDOFF_DIR, notes[name][0]), notes[name][1]); }
    fs.mkdirSync(path.join(o.cwd, name), { recursive: true });
    fs.writeFileSync(path.join(o.cwd, name, 'stage.json'), JSON.stringify({ agent: name, status: 'done', summary_ar: 'تمام', next_agent: null, approval_reason: null }));
    return { ok: true, text: 'ok', tokens: 1 };
  };
  const pl = createPipeline({ PROJECTS, iso, agentBody: (a) => 'You are ' + a, say: () => {}, chatAppend: (c, f, t) => { (chats[c] = chats[c] || []).push(t); }, chatRead: () => [], forbidden: FORBIDDEN_RE, pricingFile: path.join(root, 'company', 'pricing.json'), runAgent });
  const st = () => JSON.parse(fs.readFileSync(path.join(pd, 'status.json'), 'utf-8'));
  const finish = async () => { const idle = async () => { for (let i = 0; i < 400 && pl.isRunning('P-001'); i++) await new Promise((r) => setTimeout(r, 5)); }; pl.start('P-001'); await idle(); for (let k = 0; k < 8 && st().state === 'waiting_approval'; k++) { pl.approve('P-001', 'approve', '', 't'); await idle(); } };
  return { st, finish, chats, prompts, pd };
}

test('pipeline writes board.md, escalates an over-hopped chain once, and the prompt teaches the protocol', async () => {
  const t = setup({ architecture: ['architecture-to-backend.md', 'act: request\nhops: 5\n\nneed X'], frontend: ['frontend-to-qa.md', 'act: done\nhops: 1\n\nok'] });
  await t.finish();
  assert.strictEqual(t.st().state, 'done');
  const md = fs.readFileSync(path.join(t.pd, 'board.md'), 'utf-8');
  assert.ok(md.includes('| backend |') && md.includes('architecture -> backend'));
  assert.deepStrictEqual(t.st().escalations.map((e) => e.from + '>' + e.to), ['architecture>backend']);
  assert.strictEqual(t.chats.orchestrator.filter((m) => m.includes('تسليم محتاج قرارك')).length, 1);
  assert.ok(t.prompts.backend.includes('act: request|inform') && t.prompts.backend.includes('board.md') && t.prompts.backend.includes('memory.md'));
  assert.ok(!t.prompts.finance.includes('memory.md') || !t.prompts.finance.includes('handoff/'));
});
