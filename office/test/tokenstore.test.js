'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createTokenStore, PREFIX } = require('../tokenstore.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'quad-ts-'));

test('posix: token is stored 0600 and round-trips', { skip: process.platform === 'win32' }, () => {
  const file = path.join(tmp(), 'sub', 'token');
  const s = createTokenStore({ file, platform: 'linux' });
  assert.strictEqual(s.save('  tok-123  '), 'file');
  assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
  assert.strictEqual(s.read(), 'tok-123');
  fs.rmSync(file);
  assert.strictEqual(s.read(), '');
  assert.throws(() => s.save('  '), /empty token/);
});

test('win32: DPAPI failure refuses plaintext by default', () => {
  const file = path.join(tmp(), 'token');
  const exec = () => ({ status: 1, stdout: '' });
  const s = createTokenStore({ file, platform: 'win32', exec });
  assert.throws(() => s.save('secret'), /DPAPI encryption failed; refusing to store token in plaintext/);
  assert.ok(!fs.existsSync(file), 'nothing written');
});

test('win32: DPAPI exception/timeout also refuses plaintext', () => {
  const file = path.join(tmp(), 'token');
  const s = createTokenStore({ file, platform: 'win32', exec: () => { throw new Error('timeout'); } });
  assert.throws(() => s.save('secret'), /refusing to store token in plaintext/);
  assert.ok(!fs.existsSync(file));
});

test('win32: plain fallback only with allowPlainFallback or QUAD_ALLOW_PLAIN_TOKENS=1; icacls failure warns', () => {
  const warns = [];
  const exec = (cmd) => (cmd === 'icacls' ? { status: 5, stdout: '' } : { status: 1, stdout: '' });
  const old = process.env.USERNAME; process.env.USERNAME = 'tester';
  try {
    const file = path.join(tmp(), 'token');
    const s = createTokenStore({ file, platform: 'win32', exec, allowPlainFallback: true, warn: (m) => warns.push(m) });
    assert.strictEqual(s.save('secret'), 'file');
    assert.strictEqual(fs.readFileSync(file, 'utf8'), 'secret');
    assert.ok(warns.some((w) => /icacls failed/.test(w)));
    const file2 = path.join(tmp(), 'token');
    process.env.QUAD_ALLOW_PLAIN_TOKENS = '1';
    assert.strictEqual(createTokenStore({ file: file2, platform: 'win32', exec, warn: () => {} }).save('x'), 'file');
  } finally {
    delete process.env.QUAD_ALLOW_PLAIN_TOKENS;
    if (old === undefined) delete process.env.USERNAME; else process.env.USERNAME = old;
  }
});

test('win32: DPAPI success stores the encrypted form; decrypt script frees the BSTR', () => {
  const file = path.join(tmp(), 'token');
  const calls = [];
  const exec = (cmd, args, input) => { calls.push(args[args.length - 1]); return args[args.length - 1].includes('ConvertFrom-SecureString') ? { status: 0, stdout: 'abcdef0123\n' } : { status: 0, stdout: 'secret\n' }; };
  const s = createTokenStore({ file, platform: 'win32', exec });
  assert.strictEqual(s.save('secret'), 'dpapi');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), PREFIX + 'abcdef0123');
  assert.strictEqual(s.read(), 'secret');
  const dec = calls.find((c) => c.includes('SecureStringToBSTR'));
  assert.ok(/try \{[^}]*PtrToStringBSTR[^}]*\} finally \{[^}]*ZeroFreeBSTR/.test(dec));
});
