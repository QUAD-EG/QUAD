'use strict';
// OpenCode CLI mode: detection (PATH, custom path, missing), model list, test, run with a stub CLI, stop, fallback routing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createOpencodeCli } = require('../opencode-cli.js');
const { createProviders } = require('../providers.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'quad-occli-'));
const posix = process.platform !== 'win32';
// Stub CLI: `--version`, `models`, `run [--model m] <msg>` echoing stdin; "sleep" in stdin hangs; "fail" exits 3.
function stub(dir) {
  const f = path.join(dir, 'opencode');
  fs.writeFileSync(f, `#!/usr/bin/env node
const a = process.argv.slice(2);
if (a[0] === '--version') { console.log('0.9.9-stub'); process.exit(0); }
if (a[0] === 'models') { console.log('\\u001b[32mopencode/big-pickle\\u001b[0m\\nanthropic/claude-x\\nnot a model line'); process.exit(0); }
let s = ''; process.stdin.on('data', (c) => { s += c; });
process.stdin.on('end', () => {
  if (/FAIL/.test(s)) { console.error('boom'); process.exit(3); }
  if (/SLEEP/.test(s)) { console.log('partial line'); setTimeout(() => {}, 60000); return; }
  const mi = a.indexOf('--model');
  console.log('model=' + (mi >= 0 ? a[mi + 1] : 'none') + ' cwd=' + process.cwd() + ' got=' + s.trim());
});
`, { mode: 0o755 });
  return f;
}
const mk = (env, dir = tmp()) => createOpencodeCli({ dataDir: dir, env });

test('not installed: detect says missing and run fails cleanly', { skip: !posix }, async () => {
  const c = mk({ PATH: tmp(), HOME: tmp() });
  const dd = await c.detect(); assert.equal(dd.found, false); assert.ok(dd.reason && Array.isArray(dd.steps) && dd.steps.length > 5);
  assert.equal(c.available(), false);
  const r = await c.run({ model: 'a/b', prompt: 'hi' });
  assert.equal(r.ok, false); assert.match(r.err, /not found/);
});

test('detects the CLI on PATH, reads version, lists models (ANSI stripped, junk dropped)', { skip: !posix }, async () => {
  const bin = tmp(); stub(bin);
  const c = mk({ PATH: bin + ':' + path.dirname(process.execPath), HOME: tmp() });
  const d = await c.detect();
  assert.equal(d.found, true); assert.equal(d.version, '0.9.9-stub'); assert.equal(d.path, path.join(bin, 'opencode'));
  assert.deepEqual((await c.models(true)).models, ['anthropic/claude-x', 'opencode/big-pickle']);
  const t = await c.test();
  assert.equal(t.ok, true); assert.equal(t.models.length, 2);
});

test('run passes model as args, prompt over stdin, in a scratch folder that is removed', { skip: !posix }, async () => {
  const bin = tmp(); stub(bin);
  const c = mk({ PATH: bin + ':' + path.dirname(process.execPath), HOME: tmp() });
  const lines = [];
  const r = await c.run({ model: 'opencode/big-pickle', system: 'SYS', prompt: 'hello $(rm -rf x); `id`', onDelta: (e) => lines.push(e.text) });
  assert.equal(r.ok, true);
  assert.match(r.text, /model=opencode\/big-pickle/); assert.match(r.text, /hello \$\(rm -rf x\); `id`/); assert.match(r.text, /SYS/);
  assert.ok(lines.join('').includes('model=opencode/big-pickle'));
  const cwd = /cwd=(\S+)/.exec(r.text)[1]; assert.ok(!cwd.includes('quad/office') && !fs.existsSync(cwd));
  assert.equal((await c.run({ model: 'bad model;rm', prompt: 'x' })).err, 'Invalid model');
  assert.equal((await c.run({ model: 'a/b', prompt: 'FAIL' })).ok, false);
});

test('stop signal kills the run and keeps the partial text', { skip: !posix }, async () => {
  const bin = tmp(); stub(bin);
  const c = mk({ PATH: bin + ':' + path.dirname(process.execPath), HOME: tmp() });
  const ac = new AbortController();
  const p = c.run({ model: 'a/b', prompt: 'SLEEP', signal: ac.signal, timeoutMs: 30000 });
  setTimeout(() => ac.abort(), 700);
  const r = await p;
  assert.equal(r.stopped, true);
});

test('custom path is validated, saved and used', { skip: !posix }, async () => {
  const bin = tmp(); const f = stub(bin); const dir = tmp();
  const c = mk({ PATH: '', HOME: tmp() }, dir);
  assert.equal(c.setPath('relative/opencode').ok, false);
  assert.equal(c.setPath(path.join(bin, 'nope')).ok, false);
  fs.writeFileSync(path.join(bin, 'other'), 'x'); assert.equal(c.setPath(path.join(bin, 'other')).ok, false);
  assert.equal(c.setPath(f).ok, true);
  assert.equal((await c.detect()).found, true);
  assert.equal(c.setPath('').ok, true); assert.equal(c.available(), false);
});

test('routing: opencode-cli is used only when the CLI exists, else the fallback / Claude Haiku', () => {
  let present = true;
  const p = createProviders({ dataDir: tmp(), cliAvailable: () => present });
  assert.equal(p.setAgents({ backend: { provider: 'opencode-cli', model: 'opencode/big-pickle' }, qa: { provider: 'opencode-cli', model: 'haiku' } }).ok, false); // Claude model names are refused
  assert.equal(p.setAgents({ sales: { provider: 'opencode-cli', model: 'opencode/big-pickle' } }, [{ provider: 'claude', model: 'sonnet' }]).ok, true);
  assert.deepEqual(p.getForAgent('sales'), { provider: 'opencode-cli', model: 'opencode/big-pickle' });
  assert.equal(p.status().cliAvailable, true);
  present = false;
  assert.deepEqual(p.getForAgent('sales'), { provider: 'claude', model: 'sonnet' });
  assert.deepEqual(p.nextRoutes('sales', ['opencode-cli']).map((r) => r.provider), ['claude']);
});
