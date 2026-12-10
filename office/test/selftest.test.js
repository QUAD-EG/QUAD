'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { diagnose, createSelfTest, CTX_RE } = require('../selftest.js');

test('diagnose flags context-shrinking env and oversized global files', () => {
  const f = diagnose({ env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1000', PATH: 'x' }, home: '/h', readFile: () => { throw new Error('x'); }, stat: (p) => { if (/CLAUDE\.md$/.test(p)) return { size: 90000 }; throw new Error('none'); } });
  assert.ok(f.some((x) => /AUTO_COMPACT_WINDOW/.test(x.what) && x.env));
  assert.ok(f.some((x) => /CLAUDE\.md/.test(x.what)));
  assert.deepStrictEqual(diagnose({ env: { PATH: 'x' }, home: '/h', readFile: () => { throw new Error('x'); }, stat: () => { throw new Error('x'); } }), []);
});
test('diagnose reads env block of global settings.json', () => {
  const f = diagnose({ env: {}, home: '/h', readFile: (p) => (/settings\.json$/.test(p) && !/local/.test(p) ? JSON.stringify({ env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '5' } }) : (() => { throw new Error('x'); })()), stat: () => { throw new Error('x'); } });
  assert.ok(f.some((x) => /settings\.json فيه/.test(x.what)));
});
test('context error regex', () => { assert.ok(CTX_RE.test('claude exited: context_exceeded')); assert.ok(!CTX_RE.test('timeout')); });
test('server childEnv strips the autocompact variables', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf-8');
  assert.match(src, /CLAUDE_AUTOCOMPACT/); assert.match(src, /CLAUDE_CODE_/);
});
test('self-test runs with a fake claude, reports failure with hint, and cleans its temp folder', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'st-data-'));
  const before = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('quad-selftest-')).length;
  const st = createSelfTest({ ROOT: data, DATA: data, iso: () => new Date().toISOString(), findClaude: () => null, childEnv: () => process.env,
    runOnce: async () => ({ ok: false, err: 'context_exceeded' }), agentBody: () => '', agentModel: () => 'haiku', forbidden: /$^/, createPipeline: () => { throw new Error('no'); },
    updater: { check: async () => ({ local: 'aaaaaaa', remote: 'bbbbbbb', upToDate: false }) } });
  assert.ok((await st.run()).ok);
  assert.strictEqual((await st.run()).ok, false); // busy
  for (let i = 0; i < 50 && st.isBusy(); i++) await new Promise((r) => setTimeout(r, 100));
  const rep = st.status();
  assert.strictEqual(rep.state, 'finished'); assert.strictEqual(rep.ok, false);
  assert.strictEqual(rep.steps.find((s) => s.id === 'version').status, 'warn');
  assert.strictEqual(rep.steps.find((s) => s.id === 'cli').status, 'fail');
  assert.ok(fs.existsSync(path.join(data, 'selftest', 'last.json')));
  assert.strictEqual(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('quad-selftest-')).length, before);
});
test('self-test guard step passes and context error gets the hint', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'st-data-'));
  const bin = process.execPath;
  const st = createSelfTest({ ROOT: data, DATA: data, iso: () => new Date().toISOString(), findClaude: () => bin, childEnv: () => process.env,
    runOnce: async () => ({ ok: false, err: 'claude exited with code 1: context_exceeded' }), agentBody: () => '', agentModel: () => 'haiku', forbidden: /$^/, createPipeline: () => { throw new Error('no'); }, updater: null });
  await st.run();
  for (let i = 0; i < 100 && st.isBusy(); i++) await new Promise((r) => setTimeout(r, 100));
  const rep = st.status();
  assert.strictEqual(rep.steps.find((s) => s.id === 'guard').status, 'pass');
  const r = rep.steps.find((s) => s.id === 'reply'); assert.strictEqual(r.status, 'fail'); assert.match(r.hint, /اقفل المكتب/);
});
