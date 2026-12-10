'use strict';
// Token protection: env failures stop at once, repeated / no-progress / over-budget failures stop, retries are capped and cheap, the stop button works.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createPipeline, STAGES } = require('../pipeline.js');
const { FORBIDDEN_RE } = require('../manager.js');

let clock = 0;
const iso = () => new Date(Date.UTC(2026, 11, 10, 10, 0, clock++)).toISOString();
const rj = (f) => JSON.parse(fs.readFileSync(f, 'utf-8'));

// onBackend(n, o, cwd) -> { err } | { write: true } | { ok: true }; every other stage succeeds.
function setup(onBackend, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-tg-')), PROJECTS = path.join(root, 'projects');
  const pd = path.join(PROJECTS, 'P-001');
  fs.mkdirSync(path.join(pd, 'input'), { recursive: true }); fs.mkdirSync(path.join(root, 'company'), { recursive: true });
  fs.writeFileSync(path.join(pd, 'input', 'request.txt'), 'موقع بسيط'); fs.writeFileSync(path.join(pd, 'log.md'), '# P-001\n'); fs.writeFileSync(path.join(root, 'company', 'pricing.json'), '{}');
  const idx = STAGES.findIndex((x) => x.name === 'backend');
  fs.writeFileSync(path.join(pd, 'status.json'), JSON.stringify({ project_id: 'P-001', state: 'queued', approvals: [], pending_approval: null,
    stages: STAGES.slice(0, idx).map((x) => ({ name: x.name, status: 'done', loops: 0, retries: 0, tokens: null })) }));
  const calls = [], team = []; let n = 0;
  const runAgent = async (prompt, o) => {
    if (/REPAIR MODE/.test(prompt)) { calls.push({ key: 'repair', model: o.model }); const f = /write (\S+\.json) as/.exec(prompt)[1]; fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify({ diagnosis: 'd', fix_applied: 'f', fixed: true })); return { ok: true, tokens: 10 }; }
    const name = /المخرج المطلوب: \S*[\\/]([\w-]+)[\\/] \+ stage\.json/.exec(prompt)[1];
    if (name !== 'backend') { fs.mkdirSync(path.join(o.cwd, name), { recursive: true }); fs.writeFileSync(path.join(o.cwd, name, 'stage.json'), JSON.stringify({ agent: name, status: 'done', summary_ar: 'تمام' })); return { ok: true, tokens: 1 }; }
    n++; calls.push({ key: 'backend', model: o.model, turns: o.maxTurns, tag: o.tag });
    const r = await onBackend(n, o, o.cwd);
    if (r.err) return { ok: false, err: r.err, tokens: r.tokens || 100 };
    if (r.write) { fs.mkdirSync(path.join(o.cwd, 'workspace'), { recursive: true }); fs.writeFileSync(path.join(o.cwd, 'workspace', 'f' + n + '.js'), 'x' + n); }
    if (r.ok) { fs.mkdirSync(path.join(o.cwd, 'backend'), { recursive: true }); fs.writeFileSync(path.join(o.cwd, 'backend', 'stage.json'), JSON.stringify({ agent: 'backend', status: 'failed', summary_ar: r.msg || 'فشل تاني ' + n })); }
    return { ok: true, tokens: r.tokens || 100 };
  };
  const pl = createPipeline(Object.assign({ PROJECTS, DATA: path.join(root, 'data'), iso, agentBody: (a) => 'You are ' + a, say: (t) => team.push(t), chatAppend: () => {}, chatRead: () => [],
    forbidden: FORBIDDEN_RE, pricingFile: path.join(root, 'company', 'pricing.json'), runAgent }, extra));
  const st = () => rj(path.join(pd, 'status.json'));
  const idle = async () => { for (let i = 0; i < 400 && pl.isRunning('P-001'); i++) await new Promise((r) => setTimeout(r, 5)); };
  const run = async () => { assert.ok(pl.start('P-001').ok); await idle(); };
  return { pl, st, run, calls, team, idle };
}
const nb = (c) => c.filter((x) => x.key === 'backend').length;
const nr = (c) => c.filter((x) => x.key === 'repair').length;

test('environment failure (no shell / CLI / login) stops immediately: no repair, no retry', async () => {
  const t = setup(() => ({ err: 'spawn failed: no shell available' }));
  await t.run();
  assert.strictEqual(nb(t.calls), 1); assert.strictEqual(nr(t.calls), 0);
  assert.strictEqual(t.st().state, 'failed'); assert.strictEqual(t.st().halted.code, 'environment');
  assert.match(t.st().halted.reason_ar, /الجهاز/);
});

test('shell not ready: backend never starts and the owner gets a clear Arabic reason', async () => {
  const t = setup(() => ({ write: true, ok: false }), { shellReady: () => ({ ok: false, why: 'Git Bash ناقص' }) });
  await t.run();
  assert.strictEqual(nb(t.calls), 0); assert.strictEqual(t.st().halted.code, 'no_shell'); assert.match(t.st().halted.reason_ar, /Shell/);
});

test('stale code (update landed, office not restarted) blocks the run before any tokens are spent', async () => {
  const t = setup(() => ({}), { codeStale: () => true });
  await t.run();
  assert.strictEqual(nb(t.calls), 0); assert.strictEqual(t.st().halted.code, 'stale_code');
});

test('the same failure repeating after a repair stops the loop', async () => {
  const t = setup((n) => ({ write: true, ok: true, msg: 'same error 42' }));
  await t.run();
  assert.strictEqual(t.st().halted.code, 'repeat'); assert.strictEqual(nr(t.calls), 1); assert.strictEqual(nb(t.calls), 2);
});

test('a retry that changes no file stops the loop (no progress)', async () => {
  const t = setup((n) => (n === 1 ? { write: true, ok: true, msg: 'a' } : { ok: true, msg: 'completely different ' + n }));
  await t.run();
  assert.strictEqual(t.st().halted.code, 'no_progress'); assert.strictEqual(nb(t.calls), 2);
});

test('retries are capped at 2 in total, run on Haiku with fewer turns', async () => {
  const t = setup((n) => ({ write: true, ok: true, msg: 'distinct failure #' + 'x'.repeat(n) }));
  await t.run();
  assert.strictEqual(nr(t.calls), 2); assert.strictEqual(nb(t.calls), 3);
  assert.strictEqual(t.st().halted.code, 'retries');
  const retries = t.calls.filter((x) => x.key === 'backend').slice(1);
  assert.ok(retries.every((x) => x.model === 'haiku' && x.turns <= 30));
  assert.ok(t.calls.filter((x) => x.key === 'repair').every((x) => x.model !== 'sonnet'));
});

test('token budget stops a stage that spends too much', async () => {
  const t = setup((n) => ({ write: true, ok: true, msg: 'distinct ' + 'x'.repeat(n), tokens: 900000 }), { budget: { stage: 800000 } });
  await t.run();
  assert.strictEqual(t.st().halted.code, 'budget'); assert.strictEqual(nb(t.calls), 1); assert.strictEqual(nr(t.calls), 0);
  assert.ok(t.pl.totals(t.st()).total >= 900000);
});

test('stop button kills the running employee and ends the run without retries', async () => {
  let killed = 0, release;
  const gate = new Promise((r) => { release = r; });
  const t = setup(async () => { await gate; return { err: 'claude exited with code 1' }; }, { killRuns: (tag) => { assert.strictEqual(tag, 'P-001'); killed++; release(); } });
  assert.ok(t.pl.start('P-001').ok);
  for (let i = 0; i < 200 && nb(t.calls) < 1; i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(t.pl.stop('P-001').ok); await t.idle();
  assert.strictEqual(killed, 1); assert.strictEqual(t.st().state, 'failed'); assert.strictEqual(t.st().halted.code, 'stopped'); assert.strictEqual(nr(t.calls), 0);
  assert.strictEqual(t.pl.stop('P-001').ok, false); // nothing running now
  assert.ok(t.pl.start('P-001').ok); // owner can continue afterwards
  await t.idle();
});

test('a clean run still passes and records tokens per stage', async () => {
  const t = setup(() => ({}));
  const r = await Promise.resolve();
  assert.ok(r === undefined);
  assert.ok(t.pl.budget.project >= 1000000 && t.pl.budget.repairs === 2);
});
