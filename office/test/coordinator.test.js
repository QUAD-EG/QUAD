'use strict';
// Coordinator (office/coordinator.js): delegation-only actions, Ask Me cards, slash commands (no model call), typed owner gates,
// forbidden-work screen, reply queue, persistent agent sessions with skills injected, breaker gate; plus briefs and an
// end-to-end run through the server with a stub `claude` (CLAUDE_BIN). Nothing here touches the network or a real model.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { createCoordinator, createReplyQueue, splitActions, parseJsonObj, cutPartial, ACTIONS, SLASH } = require('../coordinator.js');
const { createBriefs, FORBIDDEN_RE } = require('../briefs.js');
const { createRoster } = require('../roster.js');
const { createHive } = require('../hive.js');
const { createSkills } = require('../skills.js');
const { createMcpRegistry } = require('../mcp.js');
const { createBreaker } = require('../breaker.js');
const { parseDecision } = require('../pipeline.js');

const REPO = path.join(__dirname, '..', '..');
const SRC = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timeout waiting'); await sleep(40); } };

function setup({ answers = [], gates = [], blocked = {}, routeOf } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-coord-'));
  const DATA = path.join(root, 'office', 'data');
  fs.mkdirSync(path.join(root, 'templates', 'roles'), { recursive: true });
  for (const r of ['backend', 'qa', 'uiux']) fs.copyFileSync(path.join(REPO, 'templates', 'roles', r + '.md'), path.join(root, 'templates', 'roles', r + '.md'));
  fs.mkdirSync(path.join(root, 'skills', 'api-design'), { recursive: true });
  fs.writeFileSync(path.join(root, 'skills', 'api-design', 'SKILL.md'), '---\nname: api-design\ndescription: REST API design rules\n---\nUNIQUE-SKILL-BODY use plural nouns\n' + 'x'.repeat(9000));
  const hive = createHive({ ROOT: root });
  const roster = createRoster({ ROOT: root, DATA, hive, agentsDir: path.join(root, '.claude', 'agents') });
  const skills = createSkills({ ROOT: root, DATA, iso: () => 't', forbidden: FORBIDDEN_RE });
  const mcp = createMcpRegistry({ dataDir: DATA });
  const chats = {}, calls = [], approvals = [], stops = [];
  const queue = answers.slice();
  const coord = createCoordinator({
    ROOT: root, DATA, iso: () => new Date().toISOString(),
    runOnce: async (prompt, opts) => { calls.push({ prompt, opts }); const a = queue.shift(); const r = typeof a === 'function' ? a(prompt, opts) : a; return r === undefined ? { ok: false, err: 'no answer' } : r; },
    chatRead: (ch) => chats[ch] || [],
    chatAppend: (ch, from, text) => { (chats[ch] = chats[ch] || []).push({ from, text: String(text), at: new Date().toISOString() }); },
    chatArchive: (ch) => { if (!chats[ch] || !chats[ch].length) return false; chats[ch] = []; return true; },
    roster, hive, skills, mcp, presets: () => ['backend', 'qa'], shellRoles: ['backend'],
    pipeline: () => ({ waitingItems: () => gates, approve: (id, action, note, via) => { approvals.push({ id, action, note, via }); return { ok: true }; } }),
    projectList: () => [], agentBody: (id) => `ROLE BODY OF ${id}`, agentModel: (id) => (id === 'coordinator' ? 'sonnet' : 'haiku'),
    beforeRun: (id) => (blocked[id] ? { allowed: false, reason: blocked[id] } : { allowed: true }),
    stopAgent: (id) => { stops.push(id); return 0; }, parseDecision, routeOf,
  });
  return { root, DATA, hive, roster, coord, chats, calls, approvals, stops, queue };
}
const owner = (t, ch, text) => { (t.chats[ch] = t.chats[ch] || []).push({ from: 'owner', text, at: new Date().toISOString() }); return t.coord.onOwnerMessage(ch, { from: 'owner', text }); };

test('splitActions / parseJsonObj / cutPartial', () => {
  const r = splitActions('تمام\n```actions\n[{"type":"create_task","title":"x"}]\n```');
  assert.strictEqual(r.body, 'تمام'); assert.strictEqual(r.actions.length, 1);
  assert.strictEqual(splitActions('x\n```actions\nnot json\n```').bad, true);
  assert.strictEqual(splitActions('plain').actions.length, 0);
  assert.deepStrictEqual(parseJsonObj('use {x} here then {"a":1}', 'a'), { a: 1 });
  assert.deepStrictEqual(parseJsonObj('```json\n{"b":2}\n```', 'b'), { b: 2 });
  assert.strictEqual(cutPartial('نص مقطوع\n```acti'), 'نص مقطوع');
  assert.deepStrictEqual(ACTIONS, ['hire_agent', 'assign_skill', 'assign_tool', 'create_task', 'dispatch_task', 'ask_owner']);
  assert.deepStrictEqual(SLASH, ['/status', '/agents', '/tasks', '/hive', '/skills', '/stop', '/clear']);
});

test('actions whitelist: only delegation actions run; old manager actions and unknown types are rejected', async () => {
  const t = setup();
  for (const type of ['create_project', 'draft_project', 'start_project', 'create_meeting', 'post_team', 'install_skill', 'self_improve', 'approve_gate', 'rm_rf', 'write_file', 'run_shell']) {
    assert.match(await t.coord.execAction({ type, id: 'P-001', path: '/' }), /^✖/, type);
  }
  assert.match(await t.coord.execAction(null), /^✖/);
  assert.match(await t.coord.execAction({ type: 'hire_agent', id: 'api-dev', name: 'مطوّر', role: 'Backend dev', template: 'backend', skills: ['api-design'], tools: ['context7'] }), /^✔/);
  const a = t.roster.get('api-dev');
  assert.strictEqual(a.preset, 'backend'); assert.deepStrictEqual(a.skills, ['api-design']); assert.deepStrictEqual(a.tools, ['context7']);
  assert.ok(fs.existsSync(path.join(t.root, 'hive', 'api-dev', 'inbox')));
  // never upgrades a haiku preset to sonnet on its own
  assert.match(await t.coord.execAction({ type: 'hire_agent', id: 'tester', name: 'QA', role: 'tests', template: 'uiux', model: 'sonnet' }), /^✔/);
  assert.strictEqual(t.roster.get('tester').model, 'haiku');
  assert.match(await t.coord.execAction({ type: 'hire_agent', id: 'coordinator' }), /^✖/);
  assert.match(await t.coord.execAction({ type: 'hire_agent', id: 'Bad Id' }), /^✖/);
  assert.match(await t.coord.execAction({ type: 'hire_agent', id: 'x1', tools: ['playwright'], template: 'backend' }), /^✖/); // tool outside the preset scope
  // assign_skill / assign_tool
  assert.match(await t.coord.execAction({ type: 'assign_tool', agentId: 'tester', tools: ['playwright'] }), /^✔/);
  assert.deepStrictEqual(t.roster.get('tester').tools, ['playwright']);
  assert.match(await t.coord.execAction({ type: 'assign_tool', agentId: 'tester', tool: 'context7' }), /^✖/);
  assert.match(await t.coord.execAction({ type: 'assign_skill', agentId: 'tester', skill: 'api-design' }), /^✔/);
  assert.match(await t.coord.execAction({ type: 'assign_skill', agentId: 'tester', skills: ['no-such-skill'] }), /^✖/);
  assert.match(await t.coord.execAction({ type: 'assign_skill', agentId: 'coordinator', skills: ['api-design'] }), /^✖/);
  assert.match(await t.coord.execAction({ type: 'assign_tool', agentId: 'ghost', tools: ['playwright'] }), /^✖/);
});

test('create_task / dispatch_task reject the coordinator and unknown agents; forbidden work is screened', async () => {
  const t = setup();
  await t.coord.execAction({ type: 'hire_agent', id: 'writer', name: 'كاتب', role: 'docs' });
  assert.match(await t.coord.execAction({ type: 'dispatch_task', title: 'اكتب', assigneeId: 'coordinator' }), /^✖ المدير/);
  assert.match(await t.coord.execAction({ type: 'dispatch_task', title: 'اكتب', assigneeId: 'ghost' }), /^✖/);
  assert.match(await t.coord.execAction({ type: 'create_task', title: 'اكتب', assigneeId: 'coordinator' }), /^✖/);
  assert.match(await t.coord.execAction({ type: 'dispatch_task', taskId: 'T-nope', assigneeId: 'writer' }), /^✖/);
  assert.match(await t.coord.execAction({ type: 'create_task', title: 'forex signals bot', assigneeId: 'writer' }), /^✖/);
  assert.match(await t.coord.execAction({ type: 'dispatch_task', title: 'موقع كازينو', assigneeId: 'writer' }), /^✖/);
  assert.match(await t.coord.execAction({ type: 'hire_agent', id: 'dealer', name: 'casino dealer', role: 'x' }), /^✖/);
  assert.match(await t.coord.execAction({ type: 'ask_owner', question: 'نفتح حساب تداول؟' }), /^✖/);
  assert.strictEqual(t.hive.listTasks().length, 0, 'nothing was created by a rejected action');
  assert.strictEqual(t.calls.length, 0, 'no agent ran');
  assert.ok(FORBIDDEN_RE.test('منصة تداول') && FORBIDDEN_RE.test('build a forex bot'));
});

test('dispatch_task: task in hive/tasks.json + agent inbox, agent runs with skills injected, session saved and resumed', async () => {
  const t = setup();
  await t.coord.execAction({ type: 'hire_agent', id: 'api-dev', name: 'مطوّر', role: 'api', template: 'backend', skills: ['api-design'] });
  t.queue.push({ ok: true, text: 'كتبت api.md', sessionId: 'sess-aaaa-1111' }, { ok: true, text: 'تاني', sessionId: 'sess-aaaa-1111' });
  const made = await t.coord.execAction({ type: 'create_task', title: 'صمّم الـ API', detail: 'endpoints للحجوزات', assigneeId: 'api-dev' });
  const id = /T-[0-9a-z]+/.exec(made)[0];
  assert.match(await t.coord.execAction({ type: 'dispatch_task', taskId: id, assigneeId: 'api-dev' }), /^✔/);
  const inbox = t.hive.inbox('api-dev');
  assert.strictEqual(inbox.length, 1); assert.strictEqual(inbox[0].taskId, id); assert.strictEqual(inbox[0].from, 'coordinator');
  await t.coord.idle();
  const task = t.hive.listTasks().find((x) => x.id === id);
  assert.strictEqual(task.status, 'done'); assert.match(task.result, /api\.md/);
  const c1 = t.calls[0];
  assert.strictEqual(c1.opts.role, 'api-dev'); assert.strictEqual(c1.opts.resume, null); assert.strictEqual(c1.opts.write, true); assert.strictEqual(c1.opts.shell, true);
  assert.strictEqual(c1.opts.secret, false); assert.deepStrictEqual(c1.opts.guard.write, [path.join(t.root, 'hive', 'api-dev')]);
  assert.ok(c1.prompt.includes('ROLE BODY OF api-dev') && c1.prompt.includes('UNIQUE-SKILL-BODY') && c1.prompt.includes(id));
  assert.ok(c1.prompt.length < 12000, 'skill text is size-capped');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(t.DATA, 'sessions.json'), 'utf-8')).agents['api-dev'].sessionId, 'sess-aaaa-1111');
  assert.ok(t.hive.inbox('coordinator').some((m) => m.taskId === id), 'result delivered back to the coordinator inbox');
  assert.ok(t.chats.manager.some((m) => m.from === 'api-dev' && /خلّص/.test(m.text)));
  // second task resumes the same session and does not resend the role body or unchanged skills
  await t.coord.execAction({ type: 'dispatch_task', title: 'راجع', detail: 'x', assigneeId: 'api-dev' });
  await t.coord.idle();
  assert.strictEqual(t.calls[1].opts.resume, 'sess-aaaa-1111');
  assert.ok(!t.calls[1].prompt.includes('ROLE BODY OF') && !t.calls[1].prompt.includes('UNIQUE-SKILL-BODY'));
  assert.strictEqual(t.coord.resetSession('api-dev'), true); assert.strictEqual(t.coord.sessionOf('api-dev'), null);
});

test('a forgotten session is retried fresh once; the breaker gate blocks before any run', async () => {
  const t = setup({ blocked: { paused: 'circuit_open' } });
  await t.coord.execAction({ type: 'hire_agent', id: 'helper', name: 'مساعد', role: 'x' });
  fs.mkdirSync(t.DATA, { recursive: true });
  fs.writeFileSync(path.join(t.DATA, 'sessions.json'), JSON.stringify({ agents: { helper: { sessionId: 'old-session-123' } } }));
  t.queue.push((p, o) => (o.resume ? { ok: false, err: 'claude exited with code 1: No conversation found with session ID: old-session-123' } : { ok: true, text: 'أهلا', sessionId: 'new-session-456' }));
  t.queue.push((p, o) => (o.resume ? { ok: false, err: 'No conversation found' } : { ok: true, text: 'أهلا', sessionId: 'new-session-456' }));
  const r = await t.coord.runAgent('helper', { mode: 'chat', text: 'ازيك' });
  assert.strictEqual(r.ok, true); assert.strictEqual(t.calls.length, 2); assert.strictEqual(t.calls[1].opts.resume, null);
  assert.strictEqual(t.coord.sessionOf('helper').sessionId, 'new-session-456');
  assert.strictEqual(t.calls[0].opts.tools, 'Read,Glob,Grep'); assert.ok(!t.calls[0].opts.write);
  // breaker: a paused agent never runs; dispatch marks the task blocked
  await t.coord.execAction({ type: 'hire_agent', id: 'paused', name: 'واقف', role: 'x' });
  const n = t.calls.length;
  const b = await t.coord.runAgent('paused', { mode: 'chat', text: 'x' });
  assert.strictEqual(b.blocked, 'circuit_open');
  assert.match(await t.coord.execAction({ type: 'dispatch_task', title: 'شغل', assigneeId: 'paused' }), /^✖/);
  assert.strictEqual(t.hive.listTasks().find((x) => x.assigneeId === 'paused').status, 'blocked');
  assert.strictEqual(t.calls.length, n);
});

test('coordinator reply: read-only run under its own role, actions block executed, stopped reply keeps text without actions', async () => {
  const body = 'تمام، هعيّن كاتب.\n```actions\n' + JSON.stringify([{ type: 'hire_agent', id: 'writer', name: 'كاتب', role: 'docs' }, { type: 'create_project', request: 'x' }]) + '\n```';
  const t = setup({ answers: [{ ok: true, text: body }, { ok: true, text: 'نص اتقطع\n```actions\n[{"type":"hire_agent","id":"w2"}', stopped: true }] });
  owner(t, 'manager', 'عيّن كاتب');
  await until(() => !t.coord.job('manager').running && t.chats.manager.length >= 4);
  const c = t.calls[0];
  assert.strictEqual(c.opts.role, 'coordinator'); assert.strictEqual(c.opts.tools, 'Read,Glob,Grep'); assert.strictEqual(c.opts.model, 'sonnet');
  assert.strictEqual(c.opts.secret, false); assert.deepStrictEqual(c.opts.guard.write, []); assert.ok(!c.opts.write);
  assert.ok(c.prompt.includes('owner: عيّن كاتب') && c.prompt.includes('hire_agent') && !c.prompt.includes('create_project'));
  assert.deepStrictEqual(t.chats.manager.slice(1).map((m) => m.from), ['coordinator', 'system', 'system']);
  assert.match(t.chats.manager[2].text, /^✔/); assert.match(t.chats.manager[3].text, /^✖ أمر مش مسموح/);
  assert.ok(t.roster.get('writer'));
  owner(t, 'manager', 'كمّل');
  await until(() => !t.coord.job('manager').running && t.chats.manager.length >= 6);
  assert.strictEqual(t.chats.manager[5].text, 'نص اتقطع'); assert.strictEqual(t.roster.get('w2'), null);
});

test('/clear restarts the reply turn count (new messages after a clear still get answered); blank hires run on Haiku', async () => {
  const t = setup();
  for (let i = 0; i < 3; i++) { t.queue.push({ ok: true, text: 'رد ' + i }); owner(t, 'manager', 'سؤال ' + i); await until(() => !t.coord.job('manager').running && t.calls.length === i + 1); }
  owner(t, 'manager', '/clear');
  t.queue.push({ ok: true, text: 'بعد المسح' });
  owner(t, 'manager', 'سؤال جديد');
  await until(() => t.chats.manager.some((m) => m.text === 'بعد المسح'), 3000);
  assert.strictEqual(t.calls.length, 4);
  await t.coord.execAction({ type: 'hire_agent', id: 'blank-1', name: 'x', role: 'y', model: 'sonnet' });
  assert.strictEqual(t.roster.get('blank-1').model, 'haiku', 'no preset: never upgraded to sonnet on our own');
});

test('a task left "doing" by a restart can be dispatched again; one that is live cannot', async () => {
  const t = setup();
  await t.coord.execAction({ type: 'hire_agent', id: 'w1', name: 'w', role: 'docs' });
  const made = await t.coord.execAction({ type: 'create_task', title: 'قديمة', assigneeId: 'w1' });
  const id = /T-[0-9a-z]+/.exec(made)[0];
  t.hive.setTaskStatus(id, 'doing'); // the office closed while it ran
  let release; const gate = new Promise((r) => { release = r; });
  t.queue.push(async () => { await gate; return { ok: true, text: 'خلصت' }; });
  assert.match(await t.coord.execAction({ type: 'dispatch_task', taskId: id, assigneeId: 'w1' }), /^✔/);
  assert.match(await t.coord.execAction({ type: 'dispatch_task', taskId: id, assigneeId: 'w1' }), /شغّالة بالفعل/);
  release(); await t.coord.idle();
  assert.strictEqual(t.hive.listTasks().find((x) => x.id === id).status, 'done');
});

test('an agent routed to a text provider (roster provider) never resumes a CLI session and gets the full prompt each run', async () => {
  const t = setup({ routeOf: (id) => (id === 'nv-1' ? 'nvidia' : 'claude') });
  await t.coord.execAction({ type: 'hire_agent', id: 'nv-1', name: 'n', role: 'docs', skills: ['api-design'] });
  fs.mkdirSync(t.DATA, { recursive: true });
  fs.writeFileSync(path.join(t.DATA, 'sessions.json'), JSON.stringify({ agents: { 'nv-1': { sessionId: 'old-claude-session-1' } } }));
  t.queue.push({ ok: true, text: 'a' }, { ok: true, text: 'b', sessionId: 'should-not-be-saved-1' });
  await t.coord.runAgent('nv-1', { mode: 'chat', text: 'x' });
  await t.coord.runAgent('nv-1', { mode: 'chat', text: 'y' });
  for (const c of t.calls) { assert.strictEqual(c.opts.resume, null); assert.ok(c.prompt.includes('ROLE BODY OF nv-1') && c.prompt.includes('UNIQUE-SKILL-BODY')); }
  assert.strictEqual(t.coord.sessionOf('nv-1').sessionId, 'old-claude-session-1', 'text-provider runs do not overwrite the saved session');
});

test('slash commands are answered locally with no model call', async () => {
  const t = setup();
  await t.coord.execAction({ type: 'hire_agent', id: 'writer', name: 'كاتب', role: 'docs', skills: ['api-design'] });
  await t.coord.execAction({ type: 'create_task', title: 'مهمة أولى', assigneeId: 'writer' });
  for (const cmd of ['/status', '/agents', '/tasks', '/hive', '/skills', '/stop', '/clear', '/unknown']) assert.strictEqual(owner(t, 'manager', cmd), true, cmd);
  assert.strictEqual(owner(t, 'team', '/status'), true);
  await sleep(30);
  assert.strictEqual(t.calls.length, 0, 'no LLM call for slash commands');
  const replies = t.chats.manager.filter((m) => m.from === 'coordinator').map((m) => m.text);
  assert.ok(replies.some((x) => /الشات اتمسح/.test(x)), '/clear archived the chat');
  t.chats.manager = [];
  owner(t, 'manager', '/agents'); assert.match(t.chats.manager[1].text, /كاتب \(writer\)/);
  owner(t, 'manager', '/tasks'); assert.match(t.chats.manager[3].text, /مهمة أولى/);
  owner(t, 'manager', '/skills'); assert.match(t.chats.manager[5].text, /api-design/);
  owner(t, 'manager', '/xyz'); assert.match(t.chats.manager[7].text, /\/status/);
  assert.ok(t.stops.includes('writer'), '/stop stops running hired agents');
  // a path is not a command: it goes to the model
  t.queue.push({ ok: true, text: 'رد' });
  assert.strictEqual(owner(t, 'manager', '/home/user/file.txt فيه ايه؟'), false);
  await until(() => t.calls.length === 1);
});

test('owner gate replies typed in chat reach the pipeline; one open Ask Me card is answered by a bare موافق', async () => {
  const t = setup({ gates: [{ project: 'P-001', stage: 'finance' }, { project: 'P-002', stage: 'uiux' }] });
  owner(t, 'manager', 'موافق P-001');
  owner(t, 'manager', 'ارفض P-002');
  owner(t, 'manager', 'عدل P-001: خفّض السعر');
  owner(t, 'manager', 'موافق'); // two waiting: refused, asks for the id
  assert.deepStrictEqual(t.approvals.map((a) => [a.id, a.action, a.note, a.via]), [['P-001', 'approve', '', 'manager-chat'], ['P-002', 'reject', '', 'manager-chat'], ['P-001', 'edit', 'خفّض السعر', 'manager-chat']]);
  assert.match(t.chats.manager.slice(-1)[0].text, /أكتر من مشروع/);
  assert.strictEqual(t.calls.length, 0, 'gate decisions are parsed by the server, never by a model');
  const u = setup();
  const c = u.coord.askOwner({ question: 'ندفع 10 دولار على دومين؟' }).card;
  assert.match(c.id, /^A-/); assert.deepStrictEqual(c.options, ['موافقة', 'تعديل', 'رفض']);
  u.queue.push({ ok: true, text: 'تمام' });
  owner(u, 'manager', 'موافق');
  assert.strictEqual(u.coord.askList()[0].answer, 'approve');
  await until(() => u.calls.length === 1); // the coordinator continues after the answer
});

test('Ask Me cards: stored in askme.json, answered موافقة/تعديل/رفض once, posted to the coordinator chat', async () => {
  const t = setup({ answers: [{ ok: true, text: 'تمام' }, { ok: true, text: 'تمام' }] });
  assert.match(await t.coord.execAction({ type: 'ask_owner', question: 'ننشر الموقع؟', context: 'الموقع جاهز' }), /^❓/);
  const card = JSON.parse(fs.readFileSync(path.join(t.DATA, 'askme.json'), 'utf-8'))[0];
  assert.strictEqual(card.status, 'open');
  assert.strictEqual(t.coord.answerAsk(card.id, 'maybe').code, 400);
  assert.strictEqual(t.coord.answerAsk(card.id, 'edit', '').code, 400);
  assert.strictEqual(t.coord.answerAsk('A-nope', 'approve').code, 404);
  const r = t.coord.answerAsk(card.id, 'تعديل', 'انشره بكرة');
  assert.ok(r.ok); assert.strictEqual(r.card.answer, 'edit'); assert.strictEqual(r.card.note, 'انشره بكرة');
  assert.strictEqual(t.coord.answerAsk(card.id, 'approve').code, 409);
  assert.ok(t.chats.manager.some((m) => m.from === 'owner' && m.text.includes(card.id) && m.text.includes('تعديل: انشره بكرة')));
  const c2 = t.coord.askOwner({ question: 'سؤال تاني' }).card;
  assert.strictEqual(t.coord.answerAsk(c2.id, 'رفض').card.answer, 'reject');
  await t.coord.idle();
});

test('reply queue: FIFO, a turn is skipped when already answered, bounded', async () => {
  const order = []; let owners = 0;
  const q = createReplyQueue({ run: async (ch) => { order.push(ch + owners); await sleep(5); return null; }, snapshot: () => owners });
  owners = 1; q.enqueue('manager'); owners = 2; q.enqueue('manager'); q.enqueue('manager');
  await until(() => !q.job('manager').running);
  assert.deepStrictEqual(order, ['manager1', 'manager2'], 'every new owner message gets a turn; a turn that saw nothing new is skipped');
  owners = 3; q.enqueue('manager'); await until(() => !q.job('manager').running);
  assert.deepStrictEqual(order, ['manager1', 'manager2', 'manager3']);
  const big = createReplyQueue({ run: () => new Promise(() => {}), snapshot: null });
  let n = 0; for (let i = 0; i < 30; i++) if (big.enqueue('x')) n++;
  assert.strictEqual(n, big.MAX + 1, 'one running turn plus MAX waiting');
});

test('breaker: per-agent maxErrorsInWindow persists, reset with usage clears the spend', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'quad-brk3-')), 'limits.json');
  const b = createBreaker({ file: f });
  assert.strictEqual(b.setLimits('writer', { maxErrorsInWindow: 1, maxDailyTokens: 100 }).maxErrorsInWindow, 1);
  assert.strictEqual(createBreaker({ file: f }).limitsOf('writer').maxErrorsInWindow, 1, 'persisted in limits.json');
  assert.strictEqual(b.setLimits('writer', { maxErrorsInWindow: 0 }).maxErrorsInWindow, 1, 'invalid values ignored');
  b.recordFailure('writer', 'boom');
  assert.deepStrictEqual(b.beforeRun('writer'), { allowed: false, reason: 'circuit_open' });
  assert.strictEqual(b.status('writer').paused, true);
  b.reset('writer');
  b.recordSuccess('writer', { tokensIn: 200 });
  assert.deepStrictEqual(b.beforeRun('writer'), { allowed: false, reason: 'budget_exceeded' });
  b.reset('writer', { usage: true });
  assert.deepStrictEqual(b.beforeRun('writer'), { allowed: true });
  assert.strictEqual(b.status('writer').tokensToday, 0);
});

test('briefs: forbidden refused with no folder; writeBrief edits, 409 running, bad sizes; attachMeeting from an old record', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-briefs-'));
  const DATA = path.join(root, 'data'), PROJECTS = path.join(root, 'projects');
  const b = createBriefs({ DATA, PROJECTS, iso: () => '2026-12-15T10:00:00Z' });
  assert.match(b.createProject('forex trading bot for clients').err, /الممنوع/);
  assert.strictEqual(fs.existsSync(PROJECTS), false);
  const r = b.createProject('Website for a dental clinic with booking', 'عيادة');
  assert.strictEqual(r.id, 'P-001'); assert.strictEqual(b.nextProjectId(), 'P-002');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(PROJECTS, 'P-001', 'status.json'), 'utf-8')).state, 'queued');
  assert.ok(b.writeBrief('P-001', 'Edited clinic summary', 'RTL only').ok);
  assert.strictEqual(b.getBrief('P-001').constraints, 'RTL only');
  assert.strictEqual(b.writeBrief('P-001', 'x').code, 400);
  assert.strictEqual(b.writeBrief('P-001', 'casino site').code, 400);
  fs.mkdirSync(path.join(DATA, 'meetings'), { recursive: true });
  fs.writeFileSync(path.join(DATA, 'meetings', 'm1.json'), JSON.stringify({ id: 'm1', title: 'خطة', minutes: { summary: 'ملخص', decisions: ['نستخدم Node'], tasks: [] } }));
  const st = JSON.parse(fs.readFileSync(path.join(PROJECTS, 'P-001', 'status.json'), 'utf-8'));
  st.stages = [{ name: 'orchestrator', status: 'done' }, { name: 'backend', status: 'done' }]; fs.writeFileSync(path.join(PROJECTS, 'P-001', 'status.json'), JSON.stringify(st));
  assert.strictEqual(b.attachMeeting('P-001', 'm1', true).replanned, true);
  assert.match(fs.readFileSync(path.join(PROJECTS, 'P-001', 'input', 'meeting-context.md'), 'utf-8'), /نستخدم Node/);
  st.state = 'running'; fs.writeFileSync(path.join(PROJECTS, 'P-001', 'status.json'), JSON.stringify(st));
  assert.strictEqual(b.writeBrief('P-001', 'edit during run').code, 409);
  assert.strictEqual(b.attachMeeting('P-001', 'm1').code, 409);
});

// ---- end to end through the server with a stub claude ----
const STUB = `
const fs = require('fs'); const path = require('path');
let prompt = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', (c) => { prompt += c; });
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const args = process.argv.slice(2);
process.stdin.on('end', () => {
  fs.appendFileSync(path.join(__dirname, 'argv.log'), JSON.stringify({ args, role: process.env.QUAD_AGENT_ROLE || '', coordinator: /COORDINATOR CHAT/.test(prompt), task: /TASK T-/.test(prompt) }) + '\\n');
  const ri = args.indexOf('--resume');
  const sid = ri >= 0 ? args[ri + 1] : 'sess-' + Math.random().toString(36).slice(2, 10);
  out({ type: 'system', subtype: 'init', session_id: sid });
  let text = 'تمام';
  const own = prompt.split('\\n').filter((l) => l.startsWith('owner:')).pop() || '';
  if (/COORDINATOR CHAT/.test(prompt) && /^owner: HIRE/.test(own)) text = 'هعيّن كاتب وأبعتله المهمة.\\n\\x60\\x60\\x60actions\\n' + JSON.stringify([{ type: 'hire_agent', id: 'writer', name: 'كاتب', role: 'docs' }, { type: 'dispatch_task', title: 'اكتب README', detail: 'ملف قصير', assigneeId: 'writer' }, { type: 'dispatch_task', title: 'x', assigneeId: 'coordinator' }, { type: 'ask_owner', question: 'ننشره؟' }]) + '\\n\\x60\\x60\\x60';
  else if (/TASK T-/.test(prompt)) text = 'كتبت README.md';
  out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } });
  out({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: sid, usage: { input_tokens: 5, output_tokens: 5 }, total_cost_usd: 0.001 });
});
`;
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });
function req(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body); const h = data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {};
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: h }, (res) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => { const b = Buffer.concat(c).toString('utf8'); let j = null; try { j = JSON.parse(b); } catch { /* not json */ } resolve({ status: res.statusCode, body: b, json: j }); }); });
    r.on('error', reject); r.end(data);
  });
}

test('e2e: /api/chat/coordinator hires + dispatches through actions, agent session resumed, manager alias, slash, Ask Me, meetings gone', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-coord-e2e-'));
  const off = path.join(root, 'office'); fs.mkdirSync(path.join(off, 'static'), { recursive: true });
  for (const f of fs.readdirSync(SRC)) if (f.endsWith('.js') || f.endsWith('.json')) fs.copyFileSync(path.join(SRC, f), path.join(off, f));
  fs.writeFileSync(path.join(off, 'static', 'index.html'), '<!doctype html><title>stub</title>');
  fs.mkdirSync(path.join(root, 'company')); fs.writeFileSync(path.join(root, 'company', 'pricing.json'), '{}');
  fs.mkdirSync(path.join(root, '.claude', 'agents'), { recursive: true }); fs.copyFileSync(path.join(REPO, '.claude', 'agents', 'coordinator.md'), path.join(root, '.claude', 'agents', 'coordinator.md'));
  const js = path.join(root, 'stub-claude.js'); fs.writeFileSync(js, STUB);
  let bin; if (process.platform === 'win32') { bin = path.join(root, 'claude.cmd'); fs.writeFileSync(bin, `@echo off\r\n"${process.execPath}" "${js}" %*\r\n`); } else { bin = path.join(root, 'claude'); fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`, { mode: 0o755 }); }
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(off, 'server.js'), '--port', String(port)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CLAUDE_BIN: bin, QUAD_NO_TUNNEL: '1' } });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  t.after(() => child.kill());
  for (let i = 0; i < 100 && !/Serving on/.test(log) && child.exitCode === null; i++) await sleep(50);
  assert.match(log, /Serving on/, log);
  const argv = () => { try { return fs.readFileSync(path.join(root, 'argv.log'), 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

  assert.strictEqual((await req(port, 'POST', '/api/chat/coordinator', { text: 'HIRE a writer' })).status, 200);
  await until(async () => (await req(port, 'GET', '/api/hive/tasks')).json.some((x) => x.status === 'done'));
  const runs = argv();
  const co = runs.find((r) => r.coordinator);
  assert.ok(co, 'coordinator ran'); assert.ok(co.args.includes('--output-format') && co.args.includes('stream-json'));
  assert.strictEqual(co.args[co.args.indexOf('--allowedTools') + 1], 'Read,Glob,Grep');
  assert.ok(!co.args.includes('--resume')); assert.strictEqual(co.role, 'coordinator', 'guard hook locks the coordinator run (QUAD_AGENT_ROLE)');
  const task1 = runs.find((r) => r.task); assert.ok(task1 && !task1.args.includes('--resume'), 'first agent run starts a new session'); assert.strictEqual(task1.role, '');
  const roster = (await req(port, 'GET', '/api/roster')).json; assert.ok(roster.some((a) => a.id === 'writer'));
  // alias: the same history under /api/chat/manager
  const hist = (await req(port, 'GET', '/api/chat/manager')).json;
  assert.ok(hist.some((m) => m.from === 'owner' && m.text === 'HIRE a writer'));
  await until(async () => (await req(port, 'GET', '/api/chat/coordinator')).json.some((m) => m.from === 'writer'));
  const chat = (await req(port, 'GET', '/api/chat/coordinator')).json;
  assert.ok(chat.some((m) => m.from === 'system' && /^✖ المدير/.test(m.text)), 'dispatch to the coordinator rejected');
  const sessions = JSON.parse(fs.readFileSync(path.join(off, 'data', 'sessions.json'), 'utf-8')).agents;
  assert.match(sessions.writer.sessionId, /^sess-/);
  assert.ok(fs.readdirSync(path.join(root, 'hive', 'writer', 'inbox')).length >= 1, 'task message reached the agent inbox');
  // the agent's own chat resumes its saved session
  await req(port, 'POST', '/api/chat/writer', { text: 'ازيك' });
  await until(() => argv().filter((r) => !r.coordinator && !r.task).length >= 1);
  const resumed = argv().filter((r) => !r.coordinator && !r.task).pop();
  assert.strictEqual(resumed.args[resumed.args.indexOf('--resume') + 1], sessions.writer.sessionId);
  // slash command: answered locally, no CLI start
  const before = argv().length;
  await until(async () => !(await req(port, 'GET', '/api/chat/coordinator/status')).json.typing);
  assert.strictEqual((await req(port, 'POST', '/api/chat/coordinator', { text: '/agents' })).status, 200);
  await until(async () => (await req(port, 'GET', '/api/chat/coordinator')).json.some((m) => m.from === 'coordinator' && /كاتب \(writer\)/.test(m.text)));
  await sleep(200); assert.strictEqual(argv().length, before, 'no model run for /agents');
  // Ask Me card from the ask_owner action, answered through the route
  const asks = (await req(port, 'GET', '/api/askme')).json; assert.strictEqual(asks.length, 1);
  assert.strictEqual((await req(port, 'POST', `/api/askme/${asks[0].id}`, { answer: 'maybe' })).status, 400);
  assert.strictEqual((await req(port, 'POST', `/api/askme/${asks[0].id}`, { answer: 'رفض' })).status, 200);
  assert.strictEqual((await req(port, 'POST', `/api/askme/${asks[0].id}`, { answer: 'approve' })).status, 409);
  // meetings are gone (old records stay readable), legacy task list maps the hive board, limits accept maxErrorsInWindow
  assert.strictEqual((await req(port, 'POST', '/api/meetings', { title: 'x', attendees: ['backend'] })).status, 410);
  assert.strictEqual((await req(port, 'GET', '/api/meetings')).status, 200);
  assert.ok((await req(port, 'GET', '/api/manager/tasks')).json.some((x) => x.owner === 'writer' && x.status === 'done'));
  const lim = await req(port, 'POST', '/api/monitor/writer/limits', { maxErrorsInWindow: 5, maxDailyUsd: 2 });
  assert.strictEqual(lim.status, 200); assert.strictEqual(lim.json.breaker.maxErrorsInWindow, 5);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(off, 'data', 'limits.json'), 'utf-8')).agents.writer.maxErrorsInWindow, 5);
  assert.strictEqual((await req(port, 'POST', '/api/monitor/writer/reset-breaker', { usage: true })).json.breaker.tokensToday, 0);
  assert.strictEqual((await req(port, 'POST', '/api/monitor/writer/reset-session', {})).json.reset, true);
  // typed gate words with nothing waiting: handled by the server, never sent to the model
  await until(async () => !(await req(port, 'GET', '/api/chat/coordinator/status')).json.typing); // the reply to the Ask Me answer
  const n = argv().length, sys = async () => (await req(port, 'GET', '/api/chat/manager')).json.filter((m) => m.from === 'system').length;
  const s0 = await sys();
  await req(port, 'POST', '/api/chat/coordinator', { text: 'موافق P-001' });
  await until(async () => (await sys()) > s0);
  await sleep(150); assert.strictEqual(argv().length, n);
});
