'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { check } = require('../guard.js');
const { createRoster, roleFile, defaultRoster, MAX_DESKS } = require('../roster.js');
const { createHive } = require('../hive.js');

const REPO = path.join(__dirname, '..', '..');
const tmp = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-roster-'));
  fs.mkdirSync(path.join(root, 'templates', 'roles'), { recursive: true });
  fs.copyFileSync(path.join(REPO, 'templates', 'roles', 'backend.md'), path.join(root, 'templates', 'roles', 'backend.md'));
  const events = [];
  const hive = createHive({ ROOT: root, emit: (ev, data) => events.push([ev, data]) });
  const roster = createRoster({ ROOT: root, hive, emit: (ev, data) => events.push([ev, data]) });
  return { root, hive, roster, events };
};

test('coordinator guard: Write/Edit/Bash/PowerShell exit 2 through the real hook; Read still allowed', () => {
  const env = { ...process.env, QUAD_AGENT_ROLE: 'coordinator', QUAD_GUARD_READ: REPO, QUAD_GUARD_WRITE: REPO };
  const run = (call, e = env) => spawnSync(process.execPath, [path.join(__dirname, '..', 'guard.js')], { input: JSON.stringify(call), env: e, encoding: 'utf8' });
  for (const tool of ['Write', 'Edit', 'Bash', 'PowerShell', 'MultiEdit']) {
    const r = run({ tool_name: tool, tool_input: { file_path: path.join(REPO, 'x.txt'), command: 'echo hi' } });
    assert.strictEqual(r.status, 2, tool); assert.match(r.stderr, /coordinator/);
  }
  assert.strictEqual(run({ tool_name: 'Read', tool_input: { file_path: path.join(REPO, 'CLAUDE.md') } }).status, 0);
  // not locked for other roles
  assert.strictEqual(check({ tool_name: 'Write', tool_input: { file_path: path.join(REPO, 'x.txt') } }, { QUAD_GUARD_READ: REPO, QUAD_GUARD_WRITE: REPO }), null);
  // frontmatter of the committed coordinator
  const t = fs.readFileSync(path.join(REPO, '.claude', 'agents', 'coordinator.md'), 'utf-8');
  assert.match(t, /^tools: Read, Glob, Grep$/m);
  for (const d of ['Write', 'Edit', 'Bash', 'PowerShell', 'WebFetch', 'WebSearch', 'Read(**/pricing-internal.json)']) assert.ok(t.split('\n').find((l) => l.startsWith('disallowedTools:')).includes(d), d);
  assert.deepStrictEqual(fs.readdirSync(path.join(REPO, '.claude', 'agents')).filter((f) => f.endsWith('.md')), ['coordinator.md']);
});

test('roleFile: live agent wins, falls back to templates/roles; all 15 presets resolve', () => {
  const { root } = tmp();
  assert.strictEqual(roleFile(root, 'backend'), path.join(root, 'templates', 'roles', 'backend.md'));
  fs.mkdirSync(path.join(root, '.claude', 'agents'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude', 'agents', 'backend.md'), 'x');
  assert.strictEqual(roleFile(root, 'backend'), path.join(root, '.claude', 'agents', 'backend.md'));
  for (const id of ['intake', 'finance', 'orchestrator', 'requirements', 'uiux', 'architecture', 'database', 'backend', 'frontend', 'review', 'qa', 'devops', 'sales', 'account-manager', 'monitoring']) assert.ok(fs.existsSync(roleFile(REPO, id)), id);
});

test('roster: fresh default is only the coordinator; corrupt file falls back', () => {
  const { root, roster } = tmp();
  assert.deepStrictEqual(roster.list(), defaultRoster());
  const c = roster.list()[0];
  assert.deepStrictEqual([c.id, c.name, c.isCoordinator, c.canExecute, c.provider, c.model, c.deskIndex], ['coordinator', 'المدير', true, false, 'claude', 'sonnet', 0]);
  fs.mkdirSync(path.join(root, 'office', 'data'), { recursive: true });
  fs.writeFileSync(roster.FILE, '{not json');
  assert.strictEqual(roster.list().length, 1);
});

test('roster: hire creates hive dirs + agent file + free desk + SSE event; fire frees the desk', () => {
  const { root, roster, events } = tmp();
  const a = roster.hire({ id: 'dev-one', name: 'Dev', role: 'Backend dev', template: 'backend', model: 'sonnet' });
  assert.ok(a.ok, JSON.stringify(a)); assert.strictEqual(a.agent.deskIndex, 1); assert.strictEqual(a.agent.canExecute, true);
  for (const p of ['hive/dev-one/inbox', 'hive/dev-one/outbox', 'hive/dev-one/memory.md', '.claude/agents/dev-one.md', 'hive/tasks.json']) assert.ok(fs.existsSync(path.join(root, p)), p);
  assert.match(fs.readFileSync(path.join(root, '.claude/agents/dev-one.md'), 'utf-8'), /^name: dev-one$/m);
  const b = roster.hire({ id: 'blank-two', name: 'B', role: 'Writer' });
  assert.ok(b.ok); assert.strictEqual(b.agent.deskIndex, 2);
  assert.match(fs.readFileSync(path.join(root, '.claude/agents/blank-two.md'), 'utf-8'), /disallowedTools: Bash, PowerShell, WebFetch, WebSearch, Read\(\*\*\/pricing-internal\.json\)/);
  const ev = events.filter(([e]) => e === 'roster'); assert.strictEqual(ev.length, 2); assert.strictEqual(ev[1][1].type, 'hired'); assert.strictEqual(ev[1][1].roster.length, 3);
  assert.strictEqual(roster.hire({ id: 'dev-one' }).ok, false);                  // duplicate
  assert.strictEqual(roster.hire({ id: 'coordinator' }).ok, false);              // reserved
  assert.strictEqual(roster.hire({ id: '../evil' }).ok, false);                  // traversal
  assert.strictEqual(roster.hire({ id: 'x', template: '../../etc' }).ok, false); // bad template
  assert.strictEqual(roster.fire('coordinator').ok, false);                      // never
  assert.ok(roster.list().some((x) => x.id === 'coordinator'));
  assert.ok(roster.fire('dev-one').ok);
  assert.ok(!fs.existsSync(path.join(root, '.claude/agents/dev-one.md')));
  assert.ok(fs.existsSync(path.join(root, 'hive/dev-one/memory.md')), 'memory is kept');
  assert.strictEqual(roster.hire({ id: 'new-three' }).agent.deskIndex, 1);       // freed desk reused
  assert.ok(!fs.readdirSync(path.join(root, 'office', 'data')).some((f) => f.endsWith('.tmp')), 'atomic write leaves no temp files');
});

test('roster: desk assignment rules (update) and desk exhaustion', () => {
  const { roster } = tmp();
  roster.hire({ id: 'a1' }); roster.hire({ id: 'a2' });
  assert.strictEqual(roster.update('a2', { deskIndex: 1 }).ok, false);           // taken by a1
  assert.strictEqual(roster.update('a2', { deskIndex: 7 }).agent.deskIndex, 7);
  assert.strictEqual(roster.update('a2', { deskIndex: 99 }).ok, false);
  assert.strictEqual(roster.update('coordinator', { deskIndex: 3 }).ok, false);
  const u = roster.update('a1', { name: 'New', skills: ['s1'], model: 'opus', canExecute: false, isCoordinator: true });
  assert.strictEqual(u.agent.name, 'New'); assert.deepStrictEqual(u.agent.skills, ['s1']); assert.strictEqual(u.agent.model, 'sonnet'); assert.strictEqual(u.agent.canExecute, true); assert.strictEqual(u.agent.isCoordinator, false);
  for (let i = roster.list().length; i < MAX_DESKS; i++) assert.ok(roster.hire({ id: 'f' + i }).ok, 'f' + i);
  const full = roster.hire({ id: 'overflow' });
  assert.strictEqual(full.ok, false); assert.match(full.errors[0], /desk/);
  assert.strictEqual(new Set(roster.list().map((x) => x.deskIndex)).size, MAX_DESKS);
});

test('hive.deliver: atomic outbox -> inbox, events.jsonl, hive_msg emit; bad recipients are parked', () => {
  const { root, hive, roster, events } = tmp();
  roster.hire({ id: 'one' }); roster.hire({ id: 'two' });
  hive.send('one', { to: 'two', subject: 'hello', body: 'b' });
  hive.send('one', { to: ['two', 'coordinator', 'ghost'], subject: 'multi' });
  hive.send('one', { to: 'nobody', subject: 'lost' });
  fs.writeFileSync(path.join(root, 'hive/one/outbox/broken.json'), '{nope');
  const done = hive.deliver('one');
  assert.strictEqual(done.length, 2);
  assert.deepStrictEqual(fs.readdirSync(path.join(root, 'hive/one/outbox')).filter((f) => f.endsWith('.json')), [], 'outbox drained');
  assert.deepStrictEqual(fs.readdirSync(path.join(root, 'hive/one/outbox/_rejected')).length, 2, 'unroutable messages are kept, not lost');
  const two = hive.inbox('two'); assert.strictEqual(two.length, 2);
  assert.strictEqual(two[0].subject, 'hello'); assert.strictEqual(two[0].from, 'one'); assert.strictEqual(two[0].to, 'two');
  assert.strictEqual(hive.inbox('coordinator').length, 1);
  assert.ok(!fs.readdirSync(path.join(root, 'hive/two/inbox')).some((f) => f.endsWith('.tmp')));
  const log = fs.readFileSync(path.join(root, 'hive/events.jsonl'), 'utf-8').trim().split('\n').map(JSON.parse);
  assert.strictEqual(log.filter((e) => e.type === 'hive_msg').length, 2); assert.deepStrictEqual(log[1].to, ['two', 'coordinator']);
  const msgs = events.filter(([e]) => e === 'hive_msg'); assert.strictEqual(msgs.length, 2); assert.strictEqual(msgs[0][1].from, 'one');
  // tasks + blackboard
  const t = hive.createTask({ title: 'Do it', assigneeId: 'two' }); assert.strictEqual(t.status, 'todo');
  assert.throws(() => hive.createTask({ title: 'x', assigneeId: 'ghost' }));
  assert.strictEqual(hive.setTaskStatus(t.id, 'doing').status, 'doing'); assert.throws(() => hive.setTaskStatus(t.id, 'weird'));
  assert.strictEqual(hive.listTasks().length, 1);
  hive.appendBlackboard('one', 'note'); assert.match(hive.blackboard(), /one: note/);
});
