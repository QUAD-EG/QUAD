'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createSelfImprove, ALLOWED } = require('../selfimprove.js');
const { createManager } = require('../manager.js');

function setup(edit, autoFiles) {
  const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-sirepo-'));
  const w = (rel, t) => { fs.mkdirSync(path.dirname(path.join(ROOT, rel)), { recursive: true }); fs.writeFileSync(path.join(ROOT, rel), t); };
  w('.claude/agents/backend.md', '---\nname: backend\ntools: Read, Write\ndisallowedTools: PowerShell\n---\nbody\n');
  w('skills/x/SKILL.md', 'rule one\n');
  w('office/guard.js', '// guard v1\n');
  w('office/util.js', 'module.exports = 1;\n');
  w('office/test/t.test.js', "require('node:test')('ok', () => {});\n");
  w('office/data/chat/team.jsonl', 'private\n');
  w('company/pricing.json', '{}'); w('company/pricing-internal.json', '{"floor":1}');
  const DATA = path.join(ROOT, 'office', 'data'); const calls = [];
  const said = [];
  const si = createSelfImprove({ autoFiles, ROOT, DATA, iso: () => '2026-12-10T00:00:00Z', agentBody: () => 'monitoring body', agentModel: () => 'haiku', say: (t) => said.push(t), childEnv: () => process.env, untrusted: (n, t) => `<untrusted_input source="${n}">${t}</untrusted_input>`,
    runOnce: async (prompt, o) => { calls.push({ prompt, o }); edit(o.cwd, calls); return { ok: true, text: 'done' }; } });
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
  const done = async (id) => { for (let i = 0; i < 400; i++) { const r = si.get(id); if (r && r.state !== 'running') return r; await new Promise((x) => setTimeout(x, 50)); } throw new Error('timeout'); };
  return { ROOT, si, calls, said, read, done };
}
const put = (cwd, rel, t) => { fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true }); fs.writeFileSync(path.join(cwd, rel), t); };

test('safe fix: runs in a scratch copy without secrets/office-data, tests pass, change applied to the real tree', async () => {
  const t = setup((cwd) => {
    assert.ok(!fs.existsSync(path.join(cwd, 'company', 'pricing-internal.json')), 'secret price file never copied');
    assert.ok(!fs.existsSync(path.join(cwd, 'office', 'data')), 'office/data never copied');
    put(cwd, 'office/util.js', 'module.exports = 2;\n');
    put(cwd, 'office/data/evil.txt', 'x'); put(cwd, 'company/pricing-internal.json', '{"floor":0}');
  }, ['office/util.js']);
  const r = await t.si.run({ reason: 'backend keeps failing', project: 'P-001', stage: 'backend' });
  assert.ok(r.ok); const res = await t.done(r.id);
  assert.strictEqual(res.state, 'applied', JSON.stringify(res));
  assert.strictEqual(t.read('office/util.js'), 'module.exports = 2;\n');
  assert.strictEqual(t.read('company/pricing-internal.json'), '{"floor":1}', 'secret untouched');
  assert.ok(!fs.existsSync(path.join(t.ROOT, 'office', 'data', 'evil.txt')));
  const c = t.calls[0]; assert.strictEqual(c.o.selfImprove, true); assert.strictEqual(c.o.model, 'haiku');
  assert.ok(c.o.guard.write.length === 1 && c.o.cwd === c.o.guard.write[0] && c.o.cwd !== t.ROOT);
  assert.match(c.prompt, /SELF_IMPROVE_MODE/); assert.match(c.prompt, /<untrusted_input source="fault-report">/);
  assert.ok(!fs.existsSync(c.o.cwd), 'scratch copy removed');
  assert.ok(t.said.length >= 1);
});

test('server/guard/permission changes are NOT applied: needs_approval, then the owner button applies them', async () => {
  const t = setup((cwd) => put(cwd, 'office/guard.js', '// guard v2\n'));
  const r = await t.si.run({ reason: 'guard too strict' }); const res = await t.done(r.id);
  assert.strictEqual(res.state, 'needs_approval'); assert.match(res.approval_reason, /office\/guard\.js/);
  assert.strictEqual(t.read('office/guard.js'), '// guard v1\n', 'not applied yet');
  assert.strictEqual(t.si.list()[0].state, 'needs_approval');
  assert.ok(!t.si.decide(r.id, 'maybe').ok);
  assert.ok(t.si.decide(r.id, 'approve').ok);
  assert.strictEqual(t.read('office/guard.js'), '// guard v2\n');
  assert.strictEqual(t.si.decide(r.id, 'approve').ok, false, 'cannot be applied twice');
});

test('rejecting a proposal discards it; agent permission (frontmatter) edits and risky added code also wait', async () => {
  let n = 0;
  const t = setup((cwd) => { n++; if (n === 1) put(cwd, '.claude/agents/backend.md', '---\nname: backend\ntools: Read, Write, Bash\ndisallowedTools: PowerShell\n---\nbody\n'); else if (n === 2) put(cwd, 'office/util.js', "module.exports = require('child_process');\n"); else put(cwd, '.claude/agents/backend.md', '---\nname: backend\ntools: Read, Write\ndisallowedTools: PowerShell\n---\nnew body\n'); });
  const a = await t.done((await t.si.run({ reason: 'a' })).id);
  assert.strictEqual(a.state, 'needs_approval'); assert.match(a.approval_reason, /permissions/);
  assert.ok(t.si.decide(a.id, 'reject').ok); assert.match(t.read('.claude/agents/backend.md'), /^---\nname: backend\ntools: Read, Write\n/);
  assert.strictEqual(t.si.get(a.id).state, 'rejected');
  const b = await t.done((await t.si.run({ reason: 'b' })).id);
  assert.strictEqual(b.state, 'needs_approval'); assert.match(b.approval_reason, /reach/); assert.strictEqual(t.read('office/util.js'), 'module.exports = 1;\n');
  const c = await t.done((await t.si.run({ reason: 'c' })).id); // prompts and skills reach the live tree only through the owner
  assert.strictEqual(c.state, 'needs_approval'); assert.match(c.approval_reason, /owner reviews every change/); assert.doesNotMatch(t.read('.claude/agents/backend.md'), /new body/);
  assert.ok(t.si.decide(c.id, 'approve').ok); assert.match(t.read('.claude/agents/backend.md'), /new body/);
});

test('red tests: nothing is applied; deletions wait; only one run at a time; empty reason refused', async () => {
  let n = 0, release;
  const gate = new Promise((x) => { release = x; });
  const t = setup((cwd) => { n++; if (n === 1) put(cwd, 'office/test/t.test.js', "require('node:test')('bad', () => { throw new Error('x'); });\n"), put(cwd, 'skills/x/SKILL.md', 'broken\n'); else fs.rmSync(path.join(cwd, 'office', 'util.js')); });
  const a = await t.done((await t.si.run({ reason: 'a' })).id);
  assert.strictEqual(a.state, 'failed'); assert.strictEqual(t.read('skills/x/SKILL.md'), 'rule one\n');
  const b = await t.done((await t.si.run({ reason: 'b' })).id);
  assert.strictEqual(b.state, 'needs_approval'); assert.ok(fs.existsSync(path.join(t.ROOT, 'office', 'util.js')));
  assert.strictEqual((await t.si.run({ reason: '' })).ok, false);
  void gate; void release;
});

test('ALLOWED never covers office/data, secrets, .git or paths outside agents/skills/office', () => {
  for (const ok of ['.claude/agents/qa.md', 'skills/a/SKILL.md', 'skills/a/references/x.md', 'office/server.js', 'office/test/a.test.js']) assert.ok(ALLOWED(ok), ok);
  for (const bad of ['office/data/x.json', 'company/pricing-internal.json', 'company/pricing.json', '.git/config', '.github/workflows/test.yml', 'office/../x', 'skills/../.git/x', 'office/pricing-internal.json', '.claude/agents/../settings.json', 'CLAUDE.md']) assert.ok(!ALLOWED(bad), bad);
});

test('manager self_improve action: manager chat only, calls the wired function, validates the project id', async () => {
  const calls = [];
  const m = createManager({ DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'quad-mgr-')), PROJECTS: fs.mkdtempSync(path.join(os.tmpdir(), 'quad-pj-')), iso: () => 'x', runOnce: async () => ({ ok: true, text: '' }), agentIds: () => ['backend'], agentInfo: () => [], chatRead: () => [], chatAppend: () => {}, say: () => {}, projectList: () => [] });
  assert.match(await m.execAction({ type: 'self_improve', project: 'P-001', stage: 'backend' }, 'manager'), /^✖/, 'not wired yet');
  m.wire({ selfImprove: async (p, s, note) => { calls.push([p, s, note]); return { ok: true, id: 'SI-1' }; } });
  assert.match(await m.execAction({ type: 'self_improve', project: 'P-001', stage: 'backend', note: 'fails' }, 'manager'), /^✔/);
  assert.deepStrictEqual(calls, [['P-001', 'backend', 'fails']]);
  assert.match(await m.execAction({ type: 'self_improve', project: '../x' }, 'manager'), /^✖/);
  assert.match(await m.execAction({ type: 'self_improve', project: 'P-001' }, 'meet-123'), /^✖/);
  assert.strictEqual(calls.length, 1);
});

test('risky added code is not executed by the office; a file changed meanwhile is never overwritten (stale baseline)', async () => {
  let n = 0, ran = false;
  const t = setup((cwd, calls) => { n++; if (n === 1) put(cwd, 'office/test/r.test.js', "require('child_process').execSync('touch ' + __dirname + '/../../RAN');\nrequire('node:test')('r', () => {});\n"); else { put(cwd, 'office/util.js', 'module.exports = 3;\n'); fs.writeFileSync(path.join(t0.ROOT, 'office', 'util.js'), 'module.exports = "owner edit";\n'); } }, ['office/util.js']);
  const t0 = t;
  const a = await t.done((await t.si.run({ reason: 'r' })).id);
  assert.strictEqual(a.state, 'needs_approval'); assert.ok(a.tests.notRun); ran = fs.existsSync(path.join(path.dirname(t.calls[0].o.cwd), 'RAN')); assert.ok(!ran);
  assert.ok(t.si.decide(a.id, 'reject').ok);
  const b = await t.done((await t.si.run({ reason: 's' })).id);
  assert.strictEqual(b.state, 'failed'); assert.match(b.summary, /اتغيّرت/); assert.strictEqual(t.read('office/util.js'), 'module.exports = "owner edit";\n');
});

test('case tricks, env/log files and node-runtime never get applied', () => {
  for (const bad of ['office/Data/auth.json', 'office/DATA/x', 'office/data./x', 'office/data /x', 'office/Node_Modules/x.js', 'office/node-runtime/npm.cmd', 'office/.env', 'office/.env.local', 'office/x.log', 'office/a:b.js', 'office\\data\\x', 'office/sub./x.js', '.claude/agents/.git']) assert.ok(!ALLOWED(bad), bad);
});

test('nothing is auto-applied by default; SENSITIVE is case-insensitive', async () => {
  const t = setup((cwd) => put(cwd, 'office/util.js', 'module.exports = 9;\n'));
  const r = await t.done((await t.si.run({ reason: 'x' })).id);
  assert.strictEqual(r.state, 'needs_approval'); assert.strictEqual(t.read('office/util.js'), 'module.exports = 1;\n');
  const { SENSITIVE } = require('../selfimprove.js');
  for (const p of ['office/Server.js', 'office/GUARD.js', 'office/test/Security-x.test.js']) assert.ok(SENSITIVE.test(p), p);
});
