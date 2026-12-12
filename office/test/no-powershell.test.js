'use strict';
const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const { codeStamp } = require('../buildid.js');
const { createProviders } = require('../providers.js');

test('runtime launchers/stores never mention PowerShell, pwsh or .ps1 outside comments', () => {
  const files = ['start-office.vbs', 'company.cmd', 'office/launcher.js', 'office/updater.js', 'office/rollback.js', 'office/buildid.js', 'office/tokenstore.js', 'office/ghauth.js', 'office/remote.js', 'office/tailscale.js', 'office/gitshell.js', 'office/providers.js'];
  for (const f of files) {
    const lines = fs.readFileSync(path.join(ROOT, f), 'utf8').split(/\r?\n/);
    lines.forEach((l, i) => { if (/^\s*(\/\/|'|\*|rem\b)/i.test(l)) return; const code = l.replace(/\s\/\/.*$/, ''); assert.ok(!/powershell|pwsh|\.ps1|ExecutionPolicy/i.test(code), `${f}:${i + 1} ${l}`); });
  }
});
test('codeStamp changes when code changes and ignores office/data', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-')); fs.mkdirSync(path.join(d, 'static')); fs.mkdirSync(path.join(d, 'data'));
  fs.writeFileSync(path.join(d, 'a.js'), '1'); fs.writeFileSync(path.join(d, 'static', 'b.js'), '1');
  const a = codeStamp(d); fs.writeFileSync(path.join(d, 'data', 'x.js'), 'zzz'); assert.strictEqual(codeStamp(d), a);
  fs.writeFileSync(path.join(d, 'static', 'b.js'), '2'); assert.notStrictEqual(codeStamp(d), a);
});
test('saving the NVIDIA key reports the real reason when the data folder cannot be written', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pv-')), 'blocker'); fs.writeFileSync(f, 'x'); // a FILE where the data dir should be
  const p = createProviders({ dataDir: path.join(f, 'sub') });
  const r = p.setKey('nvapi-' + 'a'.repeat(40));
  assert.strictEqual(r.ok, false); assert.match(r.error, /تعذر حفظ المفتاح: [A-Z]+/);
});
