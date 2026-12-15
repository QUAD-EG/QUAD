'use strict';
// OpenCode CLI auto-discovery: every known location (Windows layout simulated with stub spawn), reasons per step, persistence, in-app install.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { createOpencodeCli } = require('../opencode-cli.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'quad-ocd-'));
const put = (...p) => { const f = path.join(...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'); return f; };
// Fake spawn: answers --version and `config get prefix`; never starts a process.
function fakeSpawn(prefix, versionFails = []) {
  return (file, args) => {
    const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.stdin = { end() {}, on() {} };
    c.stdout.setEncoding = () => {}; c.stderr.setEncoding = () => {}; c.pid = 1;
    const line = [file].concat(args).join(' ');
    setImmediate(() => {
      if (/config get prefix/.test(line)) { c.stdout.emit('data', (prefix || '') + '\n'); c.emit('close', prefix ? 0 : 1); return; }
      if (versionFails.some((v) => line.includes(v))) { c.stderr.emit('data', 'bad exe'); c.emit('close', 1); return; }
      c.stdout.emit('data', '1.2.3\n'); c.emit('close', 0);
    });
    return c;
  };
}
const win = (env, over = {}) => createOpencodeCli({ dataDir: tmp(), platform: 'win32', env: { ComSpec: 'cmd.exe', ...env }, appRoot: tmp(), execPath: path.join(tmp(), 'node.exe'), spawn: fakeSpawn(null), ...over });

const cases = {
  'PATH': (r) => ({ env: { PATH: path.dirname(put(r, 'bin1', 'opencode.cmd')) + ';' + path.join(r, 'nope') }, via: 'path' }),
  'PATH (.exe)': (r) => ({ env: { PATH: path.dirname(put(r, 'bin2', 'opencode.exe')) }, via: 'path' }),
  'npm %APPDATA%\\npm': (r) => (put(r, 'AppData', 'npm', 'opencode.cmd'), { env: { APPDATA: path.join(r, 'AppData') }, via: 'npm' }),
  'pnpm LOCALAPPDATA': (r) => (put(r, 'Local', 'pnpm', 'opencode.cmd'), { env: { LOCALAPPDATA: path.join(r, 'Local') }, via: 'pnpm' }),
  'PNPM_HOME': (r) => (put(r, 'pn', 'opencode.cmd'), { env: { PNPM_HOME: path.join(r, 'pn') }, via: 'pnpm' }),
  'yarn': (r) => (put(r, 'Local', 'Yarn', 'bin', 'opencode.cmd'), { env: { LOCALAPPDATA: path.join(r, 'Local') }, via: 'yarn' }),
  'bun': (r) => (put(r, 'home', '.bun', 'bin', 'opencode.exe'), { env: { USERPROFILE: path.join(r, 'home') }, via: 'bun' }),
  'scoop': (r) => (put(r, 'home', 'scoop', 'shims', 'opencode.exe'), { env: { USERPROFILE: path.join(r, 'home') }, via: 'scoop' }),
  'chocolatey': (r) => (put(r, 'choco', 'bin', 'opencode.exe'), { env: { ChocolateyInstall: path.join(r, 'choco') }, via: 'choco' }),
  '~/.opencode/bin': (r) => (put(r, 'home', '.opencode', 'bin', 'opencode.exe'), { env: { USERPROFILE: path.join(r, 'home') }, via: 'installer' }),
  'LOCALAPPDATA/Programs': (r) => (put(r, 'Local', 'Programs', 'opencode', 'opencode.exe'), { env: { LOCALAPPDATA: path.join(r, 'Local') }, via: 'programs' }),
  'OPENCODE_BIN': (r) => ({ env: { OPENCODE_BIN: put(r, 'x', 'opencode.exe') }, via: 'env' }),
};
for (const [name, mkCase] of Object.entries(cases)) {
  test('discovers opencode via ' + name, async () => {
    const r = tmp(); const k = mkCase(r);
    const d = await win(k.env).detect();
    assert.equal(d.found, true, JSON.stringify(d.steps.map((s) => [s.id, s.status])));
    assert.equal(d.versionOk, true); assert.equal(d.via, k.via);
    assert.equal(d.steps.find((s) => s.id === k.via).status, 'found');
  });
}

test('npm prefix from `npm config get prefix` is searched (custom global prefix)', async () => {
  const r = tmp(); const pre = path.join(r, 'custom-prefix'); put(pre, 'opencode.cmd');
  const npmDir = tmp(); put(npmDir, 'npm.cmd');
  const d = await win({}, { execPath: path.join(npmDir, 'node.exe'), spawn: fakeSpawn(pre) }).detect();
  assert.equal(d.found, true); assert.equal(d.via, 'npm'); assert.ok(d.steps.find((s) => s.id === 'npm').checked.some((c) => c.path.startsWith(pre)));
});

test('app node_modules/.bin is searched', async () => {
  const root = tmp(); put(root, 'node_modules', '.bin', 'opencode.cmd');
  const d = await win({}, { appRoot: root }).detect();
  assert.equal(d.via, 'app');
});

test('nothing found: a reason per step, skipped steps explain why, install offered', async () => {
  const d = await win({ PATH: tmp(), APPDATA: path.join(tmp(), 'gone') }).detect();
  assert.equal(d.found, false); assert.match(d.reason, /مش موجود/);
  assert.ok(d.steps.length >= 10);
  assert.equal(d.steps.find((s) => s.id === 'env').status, 'skipped'); assert.match(d.steps.find((s) => s.id === 'env').reason, /OPENCODE_BIN/);
  const npm = d.steps.find((s) => s.id === 'npm'); assert.equal(npm.status, 'missing'); assert.ok(npm.checked[0].reason);
  for (const s of d.steps) assert.ok(s.status === 'found' || s.reason, s.id + ' has no reason');
});

test('found but broken: reported with the real error, next hit is tried', async () => {
  const r = tmp(); const bad = put(r, 'a', 'opencode.cmd'); const good = put(r, 'b', 'opencode.exe');
  const d = await win({ PATH: path.dirname(bad) + ';' + path.dirname(good) }, { spawn: fakeSpawn(null, [path.join(r, 'a')]) }).detect();
  assert.equal(d.found, true); assert.equal(d.path, good);
  const only = await win({ PATH: path.dirname(bad) }, { spawn: fakeSpawn(null, [path.join(r, 'a')]) }).detect();
  assert.equal(only.versionOk, false); assert.match(only.reason, /بس مبيشتغل: bad exe/);
});

test('found path is persisted and a stale saved path falls back to a fresh search', async () => {
  const r = tmp(); const f = put(r, 'bin', 'opencode.exe'); const dataDir = tmp();
  await win({ PATH: path.dirname(f) }, { dataDir }).detect();
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'opencode-cli.json'), 'utf8')).path, f);
  const c2 = win({}, { dataDir }); assert.equal(c2.available(), true);
  fs.unlinkSync(f); const f2 = put(r, 'bin2', 'opencode.exe');
  const d = await win({ PATH: path.dirname(f2) }, { dataDir }).detect();
  assert.equal(d.path, f2); assert.equal(d.steps.find((s) => s.id === 'saved').status, 'missing');
});

test('bare "opencode" (shell script) is not accepted on Windows', async () => {
  const r = tmp(); put(r, 'bin', 'opencode');
  const d = await win({ PATH: path.join(r, 'bin') }).detect();
  assert.equal(d.found, false);
});

test('install: global npm fails -> falls back to app-local prefix, output returned, then found', { skip: process.platform === 'win32' }, async () => {
  const nodeDir = tmp(); const dataDir = tmp();
  const npm = path.join(nodeDir, 'npm');
  fs.writeFileSync(npm, `#!${process.execPath}
const a = process.argv.slice(2);
if (a[0] === 'install' && a.includes('-g')) { console.error('EACCES permission denied'); process.exit(1); }
if (a[0] === 'install') { const p = a[a.indexOf('--prefix') + 1]; const fs = require('fs'); const d = p + '/node_modules/.bin'; fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(d + '/opencode', '#!/bin/sh\\necho 0.1.0\\n', { mode: 0o755 }); console.log('added 1 package'); process.exit(0); }
if (a[0] === 'config') { console.log(${JSON.stringify(tmp())}); process.exit(0); }
`, { mode: 0o755 });
  const c = createOpencodeCli({ dataDir, env: { PATH: '/usr/bin:/bin', HOME: tmp() }, appRoot: tmp(), execPath: path.join(nodeDir, 'node') });
  const r = await c.install();
  assert.match(r.log, /EACCES/); assert.match(r.log, /added 1 package/);
  assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.detect.via, 'app');
});

test('install without npm explains why', async () => {
  const c = createOpencodeCli({ dataDir: tmp(), env: { PATH: tmp(), HOME: tmp() }, appRoot: tmp(), execPath: path.join(tmp(), 'node') });
  const r = await c.install(); assert.equal(r.ok, false); assert.match(r.err, /npm/);
});
