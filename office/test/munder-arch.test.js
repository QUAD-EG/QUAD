'use strict';
// Phase 5 architecture checks (one file, one pass): coordinator lock, delegation rules, dynamic roster + hive, skills search,
// per-role MCP scoping, memory secret exclusion, breaker, telegram redaction, single preview, clean export, the safe file-preview
// route, and the UI rules (no HTML-string APIs, strict CSP, meetings gone). No network, no real model.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { createCoordinator } = require('../coordinator.js');
const { createRoster } = require('../roster.js');
const { createHive } = require('../hive.js');
const { createSkills, searchSkills } = require('../skills.js');
const { createMcpRegistry, allowedTools } = require('../mcp.js');
const { createBreaker } = require('../breaker.js');
const { searchMemory } = require('../memory.js');
const { redact } = require('../telegram.js');
const { createPreview } = require('../preview.js');
const { exportDeliverable } = require('../deliver.js');
const { previewFile, deniedRel } = require('../filepreview.js');
const { FORBIDDEN_RE } = require('../briefs.js');
const { parseDecision } = require('../pipeline.js');

const OFFICE = path.join(__dirname, '..');
const REPO = path.join(OFFICE, '..');
const STATIC = path.join(OFFICE, 'static');
const tmp = (p = 'quad-ma-') => fs.mkdtempSync(path.join(os.tmpdir(), p));
const w = (f, t) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); return f; };

function mkCoordinator() {
  const root = tmp(), DATA = path.join(root, 'office', 'data');
  fs.mkdirSync(path.join(root, 'templates', 'roles'), { recursive: true });
  for (const r of ['backend', 'qa']) fs.copyFileSync(path.join(REPO, 'templates', 'roles', r + '.md'), path.join(root, 'templates', 'roles', r + '.md'));
  const hive = createHive({ ROOT: root });
  const roster = createRoster({ ROOT: root, DATA, hive, agentsDir: path.join(root, '.claude', 'agents') });
  const skills = createSkills({ ROOT: root, DATA, iso: () => 't', forbidden: FORBIDDEN_RE });
  const mcp = createMcpRegistry({ dataDir: DATA });
  const chats = {}, calls = [];
  const coord = createCoordinator({
    ROOT: root, DATA, iso: () => new Date().toISOString(),
    runOnce: async (prompt, opts) => { calls.push({ prompt, opts }); return { ok: false, err: 'no model in tests' }; },
    chatRead: (ch) => chats[ch] || [],
    chatAppend: (ch, from, text) => { (chats[ch] = chats[ch] || []).push({ from, text: String(text), at: new Date().toISOString() }); },
    chatArchive: () => false, roster, hive, skills, mcp, presets: () => ['backend', 'qa'], shellRoles: ['backend'],
    pipeline: () => ({ waitingItems: () => [], approve: () => ({ ok: true }) }), projectList: () => [],
    agentBody: (id) => `ROLE BODY OF ${id}`, agentModel: () => 'haiku', beforeRun: () => ({ allowed: true }), stopAgent: () => 0, parseDecision,
  });
  return { root, hive, roster, coord, calls };
}

test('coordinator guard: Write/Edit/Bash exit 2 for the coordinator role, other roles are not locked, Read is allowed', () => {
  const env = { ...process.env, QUAD_AGENT_ROLE: 'coordinator', QUAD_GUARD_READ: REPO, QUAD_GUARD_WRITE: REPO };
  const run = (call) => spawnSync(process.execPath, [path.join(OFFICE, 'guard.js')], { input: JSON.stringify(call), env, encoding: 'utf8' });
  for (const tool of ['Write', 'Edit', 'Bash', 'MultiEdit', 'PowerShell']) assert.strictEqual(run({ tool_name: tool, tool_input: { file_path: path.join(REPO, 'x.txt'), command: 'echo' } }).status, 2, tool);
  assert.strictEqual(run({ tool_name: 'Read', tool_input: { file_path: path.join(REPO, 'CLAUDE.md') } }).status, 0);
});

test('dispatch_task and create_task reject the coordinator, unknown agents and forbidden work', async () => {
  const t = mkCoordinator();
  await t.coord.execAction({ type: 'hire_agent', id: 'writer', name: 'كاتب', role: 'docs' });
  assert.match(await t.coord.execAction({ type: 'dispatch_task', title: 'x', assigneeId: 'coordinator' }), /^✖/);
  assert.match(await t.coord.execAction({ type: 'dispatch_task', title: 'x', assigneeId: 'ghost' }), /^✖/);
  assert.match(await t.coord.execAction({ type: 'create_task', title: 'forex bot', assigneeId: 'writer' }), /^✖/);
  assert.strictEqual(t.hive.listTasks().length, 0);
  assert.strictEqual(t.calls.length, 0, 'no agent ran');
});

test('dynamic roster: hire from a preset, desk assigned, hive.deliver moves outbox to the inbox, fire keeps memory', () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, 'templates', 'roles'), { recursive: true }); fs.copyFileSync(path.join(REPO, 'templates', 'roles', 'backend.md'), path.join(root, 'templates', 'roles', 'backend.md'));
  const events = [];
  const hive = createHive({ ROOT: root, emit: (e, d) => events.push([e, d]) });
  const roster = createRoster({ ROOT: root, hive, emit: () => {} });
  assert.deepStrictEqual(roster.list().map((a) => a.id), ['coordinator']);
  assert.ok(roster.hire({ id: 'dev1', name: 'مطور', template: 'backend' }).ok);
  assert.ok(roster.hire({ id: 'dev2', name: 'اتنين' }).ok);
  const a = roster.get('dev1'); assert.strictEqual(a.preset, 'backend'); assert.ok(Number.isInteger(a.deskIndex));
  assert.strictEqual(roster.hire({ id: 'dev1' }).ok, false, 'duplicate id');
  assert.strictEqual(roster.hire({ id: '../evil' }).ok, false);
  hive.send('dev1', { to: 'dev2', subject: 'hello', body: 'ping' });
  assert.strictEqual(hive.deliver().length, 1);
  assert.strictEqual(hive.inbox('dev2').length, 1);
  assert.ok(events.some((e) => e[0] === 'hive_msg'));
  assert.ok(roster.fire('dev2').ok); assert.ok(!roster.get('dev2'));
  assert.ok(fs.existsSync(path.join(root, 'hive', 'dev2', 'memory.md')), 'memory kept');
});

test('searchSkills finds by name/description/body; mcp tools are scoped by role', () => {
  const root = tmp();
  w(path.join(root, 'skills', 'pg-migrations', 'SKILL.md'), '---\nname: pg-migrations\ndescription: PostgreSQL migration checklist\n---\nAlways write a down migration.\n');
  assert.strictEqual(searchSkills(root, 'postgresql')[0].name, 'pg-migrations');
  assert.deepStrictEqual(searchSkills(root, 'zzz-none'), []);
  assert.deepStrictEqual(allowedTools({ id: 'a', preset: 'qa' }), ['playwright', 'sqlite3', 'psql']);
  assert.deepStrictEqual(allowedTools({ id: 'b', preset: 'devops' }), ['gh']);
  assert.deepStrictEqual(allowedTools({ id: 'coordinator', isCoordinator: true }), []);
  const m = createMcpRegistry({ dataDir: tmp() });
  assert.strictEqual(m.validateAgentTools({ id: 'a', preset: 'qa' }, ['gh']).ok, false);
  assert.strictEqual(m.validateAgentTools({ id: 'a', preset: 'qa' }, ['playwright']).ok, true);
});

test('shared memory search never returns secrets, internal pricing, app data or inboxes', () => {
  const root = tmp();
  w(path.join(root, 'hive/dev/memory.md'), 'teal note ghp_abcdefghijklmnopqrstu1234\n');
  w(path.join(root, 'company/pricing-internal.json'), 'teal floor-111'); w(path.join(root, 'office/data/n.md'), 'teal data-222');
  w(path.join(root, '.env'), 'TEAL=env-333'); w(path.join(root, 'hive/dev/inbox/m.md'), 'teal inbox-444');
  const all = JSON.stringify(searchMemory(root, 'teal'));
  assert.match(all, /hive\/dev\/memory\.md/);
  assert.ok(!/floor-111|data-222|env-333|inbox-444|ghp_abcdefghijklmnopqrstu1234/.test(all), all);
});

test('breaker opens after repeated failures, blocks over budget, resets', () => {
  let now = Date.UTC(2026, 11, 15, 10); const b = createBreaker({ file: path.join(tmp(), 'limits.json'), now: () => now });
  b.recordFailure('x', 'e'); b.recordFailure('x', 'e'); assert.strictEqual(b.recordFailure('x', 'e').tripped, true);
  assert.strictEqual(b.beforeRun('x').allowed, false); assert.strictEqual(b.beforeRun('y').allowed, true);
  b.reset('x'); assert.strictEqual(b.beforeRun('x').allowed, true);
  b.setLimits('y', { maxDailyUsd: 1 }); b.recordSuccess('y', { tokensIn: 1, tokensOut: 1, costUsd: 2 });
  assert.strictEqual(b.beforeRun('y').reason, 'budget_exceeded');
});

test('telegram redaction strips tokens and internal prices', () => {
  const tok = '123456789:AAEhBP0av18Wg7CYGGq_abcdefghijklmnopq';
  const out = redact(`token ${tok} and min_price: 5000 in pricing-internal.json`);
  assert.ok(!out.includes('AAEhBP0av18') && !/5000/.test(out) && !/min_price/.test(out), out);
});

test('preview: one instance at a time, bound to 127.0.0.1, stops cleanly', async () => {
  const P = tmp(); w(path.join(P, 'P-001', 'workspace', 'index.html'), 'one'); w(path.join(P, 'P-002', 'workspace', 'index.html'), 'two');
  const pv = createPreview({ projectsDir: P });
  try {
    const a = await pv.start('P-001'); assert.ok(a.ok); assert.match(a.url, /^http:\/\/127\.0\.0\.1:91\d\d$/);
    const b = await pv.start('P-002'); assert.ok(b.ok);
    assert.strictEqual(pv.status('P-001').running, false); assert.strictEqual(pv.status('P-002').running, true);
  } finally { pv.stop(); }
  assert.strictEqual(pv.status().running, false);
});

test('clean export leaves out internal files, secrets and dependencies', () => {
  const P = tmp(), ws = path.join(P, 'P-001', 'workspace');
  w(path.join(ws, 'index.html'), 'ok'); w(path.join(ws, '.env'), 'S=1'); w(path.join(ws, 'node_modules/x/i.js'), 'bad'); w(path.join(ws, 'pricing-internal.json'), '{}'); w(path.join(ws, 'stage.json'), '{}'); w(path.join(ws, 'finance/q.json'), '{}');
  const r = exportDeliverable(P, 'P-001'); assert.ok(r.ok);
  const got = fs.readdirSync(path.join(P, 'P-001', 'deliverable'), { recursive: true }).map(String).sort();
  assert.deepStrictEqual(got, ['index.html']);
});

test('file preview route: reads repo files, denies secrets, app data, keys, .git, traversal, symlinks out, binaries; caps size', () => {
  const root = tmp('quad-fp-');
  w(path.join(root, 'README.md'), '# hi'); w(path.join(root, 'office/server.js'), 'const a = 1;\n');
  w(path.join(root, 'company/pricing-internal.json'), '{"min_price":1}'); w(path.join(root, 'company/pricing.json'), '{}');
  w(path.join(root, 'office/data/sessions.json'), '{}'); w(path.join(root, 'office/data/.keys/master.key'), 'k');
  w(path.join(root, '.env'), 'A=1'); w(path.join(root, '.env.local'), 'A=1'); w(path.join(root, '.git/config'), '[core]'); w(path.join(root, 'certs/server.pem'), 'x'); w(path.join(root, 'id_rsa'), 'x');
  w(path.join(root, 'big.txt'), 'x'.repeat(300 * 1024)); fs.writeFileSync(path.join(root, 'bin.dat'), Buffer.from([1, 2, 0, 3]));
  const ok = previewFile(root, 'office/server.js'); assert.strictEqual(ok.code, 200); assert.strictEqual(ok.body.text, 'const a = 1;\n');
  assert.strictEqual(previewFile(root, path.join(root, 'README.md')).code, 200, 'absolute path inside the repo');
  assert.strictEqual(previewFile(root, 'company/pricing.json').code, 200, 'the public price list is readable');
  for (const p of ['company/pricing-internal.json', 'office/data/sessions.json', 'office/data/.keys/master.key', '.env', '.env.local', '.git/config', 'certs/server.pem', 'id_rsa']) assert.strictEqual(previewFile(root, p).code, 403, p);
  assert.strictEqual(previewFile(root, '../../etc/passwd').code, 403);
  assert.strictEqual(previewFile(root, '/etc/hostname').code, 403);
  assert.strictEqual(previewFile(root, 'nope.md').code, 404);
  assert.strictEqual(previewFile(root, 'office').code, 400);
  assert.strictEqual(previewFile(root, 'bin.dat').code, 415);
  assert.strictEqual(previewFile(root, '').code, 400); assert.strictEqual(previewFile(root, 'a\0b').code, 400); assert.strictEqual(previewFile(root, 5).code, 400);
  const big = previewFile(root, 'big.txt'); assert.strictEqual(big.code, 200); assert.strictEqual(big.body.truncated, true); assert.ok(big.body.text.length <= 200 * 1024);
  try { // symlinks: out of the repo, and a symlink with an innocent name pointing at a denied file
    const outside = tmp('quad-fp-out-'); w(path.join(outside, 'x.txt'), 'outside');
    fs.symlinkSync(path.join(outside, 'x.txt'), path.join(root, 'leak.txt')); fs.symlinkSync(path.join(root, '.env'), path.join(root, 'innocent.txt'));
    assert.strictEqual(previewFile(root, 'leak.txt').code, 403); assert.strictEqual(previewFile(root, 'innocent.txt').code, 403);
  } catch (e) { if (e.code !== 'EPERM') throw e; }
  assert.ok(deniedRel('office/data/x') && deniedRel('a/.git/b') && deniedRel('.ENV') && !deniedRel('office/static/focus.js'));
  // wired in the real server: GET only, through filepreview.js
  const src = fs.readFileSync(path.join(OFFICE, 'server.js'), 'utf8');
  assert.match(src, /method === 'GET' && urlPath === '\/api\/file-preview'[\s\S]{0,200}previewFile\(ROOT/);
});

test('UI rules: no HTML-string APIs in static/*.js, strict CSP (no inline style/handlers/CDN), meetings UI gone, every dock tab has a window', () => {
  const bad = /\b(innerHTML|outerHTML|insertAdjacentHTML)\b|document\.write\s*\(/;
  for (const f of fs.readdirSync(STATIC).filter((x) => x.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(STATIC, f), 'utf8');
    assert.ok(!bad.test(src), `${f} uses an HTML-string API`);
    assert.ok(!/\beval\s*\(|new Function\s*\(/.test(src), `${f} uses eval`);
  }
  const html = fs.readFileSync(path.join(STATIC, 'index.html'), 'utf8');
  assert.ok(!/\son[a-z]+\s*=/i.test(html), 'no inline event handlers'); assert.ok(!/\sstyle\s*=/i.test(html), 'no inline style attributes');
  assert.ok(!/<script[^>]+src="https?:/i.test(html) && !/<link[^>]+href="https?:/i.test(html), 'no CDN');
  const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].filter((m) => m[1].trim()); // only hashed blocks (importmap + the service-worker registration)
  assert.ok(inline.length <= 2, 'inline scripts stay limited to the two hashed blocks');
  const server = fs.readFileSync(path.join(OFFICE, 'server.js'), 'utf8');
  assert.match(server, /script-src 'self' \$\{\[\.\.\.new Set\(hashes\)\]/); assert.ok(!/script-src[^;`]*'unsafe-(inline|eval)'/.test(server));
  assert.match(server, /frame-ancestors 'none'/); assert.match(server, /object-src 'none'/);
  assert.ok(!fs.existsSync(path.join(STATIC, 'meeting.js')) && !/meeting/i.test(html));
  for (const f of ['coordinator.js', 'focus.js', 'drawers.js', 'preview.js']) assert.ok(fs.existsSync(path.join(STATIC, f)), f);
  const tabs = [...html.matchAll(/data-tab="([a-z0-9]+)"/g)].map((m) => m[1]).filter((t) => t !== 'office3d');
  for (const t of new Set(tabs)) assert.ok(html.includes(`id="tab-${t}"`) || fs.readFileSync(path.join(STATIC, 'remote.js'), 'utf8').includes(`'tab-${t}'`), `dock tab ${t} has no window`);
  for (const t of ['pricing', 'projects', 'flow', 'providers', 'connections', 'remote', 'plans', 'monitor', 'coordinator', 'hire', 'skills', 'tools', 'memory', 'integrations']) assert.ok(tabs.includes(t), `dock reaches ${t}`);
});
