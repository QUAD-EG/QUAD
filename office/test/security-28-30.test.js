'use strict';
// Run: node --test office/test  (hardening from issues #28-#30: no network, no real processes)
const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path'); const zlib = require('zlib');
const makeRemote = require('../remote.js');
const { safeEnv, mainOk } = require('../testrun.js');
const { unzip, crc32 } = require('../updater.js');
const { createDeviceLogin } = require('../ghauth.js');
const makeAuth = require('../auth.js');

const mkRemote = () => makeRemote({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'quad-sec-')), port: 8765, log: () => {} });

test('testrun: env is filtered, main cannot traverse', () => {
  const e = safeEnv({ PATH: '/bin', HOME: '/h', GITHUB_TOKEN: 'x', ANTHROPIC_API_KEY: 'y' });
  assert.deepStrictEqual(e, { PATH: '/bin', HOME: '/h' });
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-ws-')); fs.writeFileSync(path.join(ws, 'server.js'), '');
  assert.ok(mainOk(ws, 'server.js'));
  for (const bad of ['../x.js', 'a/../../x.js', '/etc/passwd', 'C:\\x.js', '..\\x.js', '', 'missing.js']) assert.ok(!mainOk(ws, bad), bad);
});

test('auth: browser shim and cmd args are quoted (win32 wrap)', () => {
  const orig = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-au-'));
    const a = makeAuth({ findClaude: () => 'C:\\x\\claude.cmd', childEnv: () => ({}), dataDir, log: () => {} });
    a.start(); a.stop(); // spawning cmd.exe fails off-Windows; only the generated shim matters here
    assert.match(fs.readFileSync(path.join(dataDir, 'browser-shim.cmd'), 'utf8'), /"%~1"/);
  } finally { Object.defineProperty(process, 'platform', orig); }
});

test('remote: failure table evicts oldest instead of clearing; valid login resets global counter', () => {
  const r = mkRemote();
  for (let i = 0; i < 5; i++) r._fail('9.9.9.9'); // locked out
  for (let i = 0; i < 600; i++) r._fail('10.0.' + (i >> 8) + '.' + (i & 255));
  assert.ok(r._fails.size <= 500 && r._fails.size > 400);
  assert.ok(r._fails.has('10.0.2.87')); // newest kept
  assert.ok(!r._fails.has('9.9.9.9')); // oldest evicted individually
  r.setPassword('longenough1');
  for (let i = 0; i < 40; i++) r._fail('1.2.3.' + i);
  assert.ok(r.limited('7.7.7.7') > 0);
  const rq = { headers: { 'cf-connecting-ip': '7.7.7.7', host: 'a.trycloudflare.com' }, socket: {} };
  // still globally limited, so login is refused before the password is even checked
  r.login(rq, {}, { password: 'longenough1' }, (res, code) => assert.equal(code, 429));
});

test('remote: valid login clears global fail counter', () => {
  const r = mkRemote(); r.setPassword('longenough1');
  for (let i = 0; i < 29; i++) r._fail('1.1.1.' + i);
  let code = 0; const rq = { headers: { 'cf-connecting-ip': '5.5.5.5', host: 'a.trycloudflare.com' }, socket: {} };
  r.login(rq, {}, { password: 'longenough1' }, (res, c) => { code = c; });
  assert.equal(code, 200);
  for (let i = 0; i < 29; i++) r._fail('2.2.2.' + i);
  assert.equal(r.limited('6.6.6.6'), 0); // would be 60 if the counter had not been reset
});

test('remote: named tunnel only accepts the configured public host', () => {
  const r = mkRemote(); r.setPassword('longenough1');
  r.configure({ mode: 'tunnel', enabled: false }); r.configure({ enabled: true, publicHost: 'quad.example.com', tunnelToken: 'x'.repeat(30) });
  const h = (host) => r.remoteHostOk({ headers: { host } });
  assert.ok(h('quad.example.com')); assert.ok(!h('abc.trycloudflare.com')); assert.ok(!h('evil.ts.net')); assert.ok(!h('evil.com'));
});

test('updater unzip: rejects zip bombs, Zip64 and oversize entries', () => {
  const entry = (name, data, method = 8) => {
    const nb = Buffer.from(name), comp = method ? zlib.deflateRawSync(data) : data;
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(method, 8); h.writeUInt16LE(nb.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(method, 10); c.writeUInt32LE(crc32(data), 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(nb.length, 28);
    const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(1, 10); e.writeUInt32LE(46 + nb.length, 12); e.writeUInt32LE(30 + nb.length + comp.length, 16);
    return Buffer.concat([h, nb, comp, c, nb, e]);
  };
  assert.equal(unzip(entry('a.txt', Buffer.from('hello'))).length, 1);
  assert.throws(() => unzip(entry('bomb.bin', Buffer.alloc(8 * 1024 * 1024))), /مشبوهة/); // ratio
  assert.throws(() => unzip(entry('big.bin', Buffer.alloc(3000, 'a')), { entries: 10, entry: 1000, total: 5000, ratio: 1e9 }), /كبير/);
  const z64 = entry('a.txt', Buffer.from('hi')); z64.writeUInt32LE(0xffffffff, z64.length - 22 + 16);
  assert.throws(() => unzip(z64), /zip64/);
});

test('ghauth: start() is atomic, bad poll responses do not crash, stops after done', async () => {
  let posts = 0, codes = 0, saved = 0;
  const postFn = async (h, p) => { posts++; if (p.includes('device/code')) { codes++; await new Promise((r) => setTimeout(r, 10)); return { device_code: 'd', user_code: 'AB', interval: 0, expires_in: 60 }; } return posts % 2 ? undefined : { access_token: 't' }; };
  const dl = createDeviceLogin({ save: () => { saved++; }, postFn, sleep: async () => {} });
  const [a, b] = await Promise.all([dl.start(), dl.start()]);
  assert.strictEqual(a, b); assert.equal(codes, 1); // second call did not post a second device-code request
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(dl.status().state, 'done'); assert.equal(saved, 1);
  const n = posts; await new Promise((r) => setTimeout(r, 30)); assert.equal(posts, n); // loop ended
});
