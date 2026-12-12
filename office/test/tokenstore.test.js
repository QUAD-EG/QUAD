'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createTokenStore, PREFIX, LEGACY_PREFIX } = require('../tokenstore.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'quad-ts-'));

test('round-trips with AES-GCM; token never on disk in clear; key is separate and 0600', () => {
  const dir = tmp(); const file = path.join(dir, 'sub', 'token');
  const s = createTokenStore({ file });
  assert.strictEqual(s.save('  tok-123  '), 'aes');
  const raw = fs.readFileSync(file, 'utf8');
  assert.ok(raw.startsWith(PREFIX) && !raw.includes('tok-123'));
  assert.strictEqual(s.read(), 'tok-123');
  const kf = path.join(dir, 'sub', '.keys', 'master.key');
  assert.ok(fs.existsSync(kf));
  assert.ok(!raw.includes(fs.readFileSync(kf, 'utf8').trim()));
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(kf).mode & 0o777, 0o600);
  assert.throws(() => s.save('  '), /empty token/);
  fs.rmSync(file); assert.strictEqual(s.read(), '');
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'sub')).filter((f) => f.endsWith('.tmp')), []);
});

test('two stores share one master key; each ciphertext is bound to its file name', () => {
  const dir = tmp(); const a = path.join(dir, 'a'); const b = path.join(dir, 'b');
  const sa = createTokenStore({ file: a }), sb = createTokenStore({ file: b });
  sa.save('AAA'); sb.save('BBB');
  assert.strictEqual(sa.read(), 'AAA'); assert.strictEqual(sb.read(), 'BBB');
  fs.copyFileSync(a, b); assert.strictEqual(sb.read(), '', 'swapped ciphertext must not decrypt');
});

test('tamper, wrong key or lost key -> empty read, no throw', () => {
  const dir = tmp(); const file = path.join(dir, 't'); const s = createTokenStore({ file });
  s.save('secret');
  const raw = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, raw.slice(0, -3) + 'AAA'); assert.strictEqual(s.read(), '');
  fs.writeFileSync(file, raw); assert.strictEqual(s.read(), 'secret');
  fs.rmSync(path.join(dir, '.keys', 'master.key')); assert.strictEqual(s.read(), '');
});

test('legacy dpapi file: read is empty, legacy() true, next save replaces it', () => {
  const file = path.join(tmp(), 't'); fs.writeFileSync(file, LEGACY_PREFIX + 'abcdef');
  const s = createTokenStore({ file });
  assert.strictEqual(s.read(), ''); assert.strictEqual(s.legacy(), true);
  s.save('new'); assert.strictEqual(s.legacy(), false); assert.strictEqual(s.read(), 'new');
});

test('legacy plain file is upgraded in place on read', () => {
  const file = path.join(tmp(), 't'); fs.writeFileSync(file, 'plain_tok');
  const s = createTokenStore({ file });
  assert.strictEqual(s.read(), 'plain_tok');
  assert.ok(fs.readFileSync(file, 'utf8').startsWith(PREFIX));
  assert.strictEqual(s.read(), 'plain_tok');
});

test('no child process is ever spawned and no powershell/icacls/dpapi call remains in tokenstore.js', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'tokenstore.js'), 'utf8').split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');
  assert.ok(!/child_process|spawn|exec|powershell|icacls|ConvertTo-SecureString/i.test(src));
});
