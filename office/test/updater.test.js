'use strict';
const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path'); const zlib = require('zlib');
const { createUpdater, crc32 } = require('../updater.js');
const rb = require('../rollback.js');
const { createDeviceLogin, machineTokens, parseCred } = require('../ghauth.js');

function zip(files) { // stored zip
  const loc = [], cen = []; let off = 0;
  for (const [n, d] of Object.entries(files)) {
    const nb = Buffer.from(n), h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt32LE(crc32(d), 14); h.writeUInt32LE(d.length, 18); h.writeUInt32LE(d.length, 22); h.writeUInt16LE(nb.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt32LE(crc32(d), 16); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(d.length, 24); c.writeUInt16LE(nb.length, 28); c.writeUInt32LE(off, 42);
    loc.push(h, nb, d); cen.push(c, nb); off += 30 + nb.length + d.length;
  }
  const cb = Buffer.concat(cen), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(Object.keys(files).length, 10); e.writeUInt32LE(cb.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...loc, cb, e]);
}
const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'upd-'));

test('private repo: falls through machine tokens, no manual token', async () => {
  const root = mk(); const seen = [];
  const getFn = async (h, p, t) => { seen.push(t); if (t !== 'good') { const e = new Error('HTTP 404'); e.status = 404; throw e; } return zip({ 'r/office/a.txt': Buffer.from('hi') }); };
  const u = createUpdater({ ROOT: root, iso: () => 'x', getFn, tokens: async () => ['bad', 'good'] });
  const r = await u.run();
  assert.deepStrictEqual(seen, ['', 'bad', 'good']); assert.strictEqual(r.last.ok, true);
  assert.strictEqual(fs.readFileSync(path.join(root, 'office/a.txt'), 'utf8'), 'hi');
});
test('no credentials: asks for in-app login', async () => {
  const getFn = async () => { const e = new Error('HTTP 404'); e.status = 404; throw e; };
  const r = await createUpdater({ ROOT: mk(), iso: () => 'x', getFn }).run();
  assert.strictEqual(r.last.needsLogin, true); assert.strictEqual(r.running, false);
});
test('network error is not a login problem', async () => {
  const r = await createUpdater({ ROOT: mk(), iso: () => 'x', getFn: async () => { throw new Error('ENOTFOUND'); } }).run();
  assert.ok(!r.last.needsLogin);
});
test('machineTokens parses git credential + gh', async () => {
  const r = async (bin) => (bin === 'git' ? 'protocol=https\nhost=github.com\nusername=x\npassword=gittok\n' : 'ghtok\n');
  assert.deepStrictEqual(await machineTokens(r), ['gittok', 'ghtok']); assert.strictEqual(parseCred(''), '');
});
test('device login: pending then token saved', async () => {
  let saved = null, n = 0;
  const postFn = async (h, p) => p.includes('device/code') ? { device_code: 'd', user_code: 'AB-12', interval: 0, expires_in: 60 } : (++n < 2 ? { error: 'authorization_pending' } : { access_token: 'gho_x' });
  const l = createDeviceLogin({ save: (t) => { saved = t; }, postFn, sleep: async () => {} });
  const s = await l.start(); assert.strictEqual(s.userCode, 'AB-12');
  for (let i = 0; i < 20 && l.status().state === 'waiting'; i++) await new Promise((r) => setTimeout(r, 5));
  assert.strictEqual(saved, 'gho_x'); assert.strictEqual(l.status().state, 'done');
});

// ---- automatic update, integrity and rollback ----
const sched = () => ({ setTimeout: (f, ms) => ({ f, ms, unref() {} }), clearTimeout() {} });
const w = (root, rel, txt) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, txt); };
const rd = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8');
test('zip with a wrong CRC is rejected before anything is written', async () => {
  const root = mk(); const z = zip({ 'r/office/a.js': Buffer.from('1') }); const i = z.indexOf(Buffer.from('1'), 30 + 'r/office/a.js'.length - 1); z[i] = 0x32;
  const u = createUpdater({ ROOT: root, iso: () => 'x', getFn: async () => z });
  const r = await u.run(); assert.strictEqual(r.last.ok, false); assert.ok(!fs.existsSync(path.join(root, 'office/a.js')));
});
test('new office js that does not compile is refused, old code stays', async () => {
  const root = mk(); w(root, 'office/server.js', 'ok');
  const u = createUpdater({ ROOT: root, iso: () => 'x', getFn: async () => zip({ 'r/office/server.js': Buffer.from('function ( {') }) });
  const r = await u.run(); assert.strictEqual(r.last.ok, false); assert.strictEqual(rd(root, 'office/server.js'), 'ok'); assert.strictEqual(rb.pending(root), null);
});
test('update keeps owner data, writes .claude files, backs up and rolls back', async () => {
  const root = mk();
  w(root, 'office/a.js', 'var o=1'); w(root, '.claude/agents/x.md', 'oldagent'); w(root, 'company/pricing-internal.json', 'SECRET'); w(root, 'company/pricing.json', 'P'); w(root, 'office/data/github-token', 'T'); w(root, 'projects/P-001/log.md', 'L');
  const files = { 'r/office/a.js': Buffer.from('var n=1'), 'r/.claude/agents/x.md': Buffer.from('newagent'), 'r/skills/s/SKILL.md': Buffer.from('s'), 'r/company/pricing-internal.json': Buffer.from('X'), 'r/company/pricing.json': Buffer.from('X'), 'r/office/data/github-token': Buffer.from('X'), 'r/projects/P-001/log.md': Buffer.from('X') };
  const u = createUpdater({ ROOT: root, iso: () => 'x', getFn: async () => zip(files) });
  const r = await u.run(); assert.strictEqual(r.last.ok, true, JSON.stringify(r.last)); assert.strictEqual(r.last.changed, 3);
  assert.strictEqual(rd(root, 'office/a.js'), 'var n=1'); assert.strictEqual(rd(root, '.claude/agents/x.md'), 'newagent'); assert.strictEqual(rd(root, 'skills/s/SKILL.md'), 's');
  for (const [f, v] of [['company/pricing-internal.json', 'SECRET'], ['company/pricing.json', 'P'], ['office/data/github-token', 'T'], ['projects/P-001/log.md', 'L']]) assert.strictEqual(rd(root, f), v);
  assert.strictEqual(rb.pending(root).files.length, 3);
  const x = rb.rollback(root, 'test'); assert.strictEqual(x.ok, true);
  assert.strictEqual(rd(root, 'office/a.js'), 'var o=1'); assert.strictEqual(rd(root, '.claude/agents/x.md'), 'oldagent'); assert.ok(!fs.existsSync(path.join(root, 'skills/s/SKILL.md')));
  assert.strictEqual(rb.pending(root), null); assert.strictEqual(rb.lastResult(root).rolledBack, true);
});
test('confirm clears the pending marker', async () => {
  const root = mk(); const u = createUpdater({ ROOT: root, iso: () => 'x', getFn: async () => zip({ 'r/office/a.js': Buffer.from('1') }) });
  await u.run(); assert.ok(rb.pending(root)); assert.ok(rb.confirm(root)); assert.strictEqual(rb.pending(root), null); assert.strictEqual(rb.lastResult(root).verified, true);
});
test('a locked file cancels the whole update', async () => {
  const root = mk(); w(root, 'office/a.js', 'var o=1'); fs.mkdirSync(path.join(root, 'office/b.js'), { recursive: true });
  const u = createUpdater({ ROOT: root, iso: () => 'x', getFn: async () => zip({ 'r/office/a.js': Buffer.from('var n=1'), 'r/office/b.js': Buffer.from('var n=1') }) });
  const r = await u.run(); assert.strictEqual(r.last.ok, false); assert.strictEqual(rd(root, 'office/a.js'), 'var o=1'); assert.strictEqual(rb.pending(root), null);
});
function autoFixture(remoteSha, localSha, busy) {
  const root = mk(); w(root, 'office/data/version.json', JSON.stringify({ sha: localSha }));
  const getFn = async (h, p) => (p.includes('/commits/') ? Buffer.from(JSON.stringify({ sha: remoteSha })) : zip({ ['o-r-' + remoteSha + '/office/a.js']: Buffer.from('var n=1') }));
  let updated = 0; const u = createUpdater({ ROOT: root, iso: () => 'now', getFn, schedule: sched() });
  u.startAuto({ isBusy: () => busy.v, onUpdated: () => { updated++; } });
  return { root, u, get updated() { return updated; } };
}
test('auto: up to date does nothing; busy waits; idle applies and restarts', async () => {
  const sha = 'b'.repeat(40), old = 'a'.repeat(40), busy = { v: true };
  const same = autoFixture(sha, sha, busy); await same.u.tick(); assert.strictEqual(same.updated, 0); assert.strictEqual(same.u.status().auto.lastResult, 'على آخر نسخة');
  const f = autoFixture(sha, old, busy); await f.u.tick();
  assert.strictEqual(f.updated, 0); assert.strictEqual(f.u.status().auto.waiting, true); assert.ok(!fs.existsSync(path.join(f.root, 'office/a.js')));
  busy.v = false; await f.u.tick();
  assert.strictEqual(f.updated, 1); assert.strictEqual(rd(f.root, 'office/a.js'), 'var n=1'); assert.strictEqual(f.u.status().auto.waiting, false);
});
test('auto: toggle off is respected and persisted (default ON)', async () => {
  const sha = 'b'.repeat(40), old = 'a'.repeat(40), busy = { v: false };
  const f = autoFixture(sha, old, busy); assert.strictEqual(f.u.status().auto.enabled, true);
  f.u.setEnabled(false); await f.u.tick(); assert.strictEqual(f.updated, 0);
  const again = createUpdater({ ROOT: f.root, iso: () => 'x', schedule: sched() }); assert.strictEqual(again.status().auto.enabled, false);
  again.setEnabled(true); assert.strictEqual(createUpdater({ ROOT: f.root, iso: () => 'x', schedule: sched() }).status().auto.enabled, true);
});

// ---- tester additions: path hardening, pending guard, stale timer ----
test('zip entries with backslashes or odd case never reach office/data, projects or pricing', async () => {
  const root = mk(); w(root, 'company/pricing.json', 'mine');
  const z = zip({ 'r/Office/Data/x.json': Buffer.from('bad'), 'r/PROJECTS/P-1/s.json': Buffer.from('bad'), 'r/office\\data\\y.json': Buffer.from('bad'), 'r/Company/Pricing.json': Buffer.from('bad'), 'r/office/ok.txt': Buffer.from('ok') });
  const u = createUpdater({ ROOT: root, iso: () => 'x', getFn: async () => z });
  await u.run();
  assert.strictEqual(rd(root, 'office/ok.txt'), 'ok'); assert.strictEqual(rd(root, 'company/pricing.json'), 'mine');
  const names = fs.readdirSync(root, { recursive: true }).map(String);
  assert.ok(!names.some((n) => /x\.json|y\.json|s\.json|P-1/i.test(n)), names.join(','));
});
test('a fresh unverified update blocks a second run (backup is not wiped)', async () => {
  const root = mk(); w(root, 'office/a.js', '1');
  let calls = 0; const u = createUpdater({ ROOT: root, iso: () => new Date().toISOString(), getFn: async () => { calls++; return zip({ 'r/office/a.js': Buffer.from('2') }); } });
  await u.run(); assert.ok(rb.pending(root)); const bk = path.join(rb.backupDir(root), 'files/office/a.js'); assert.ok(fs.existsSync(bk));
  const r = await u.run(); assert.strictEqual(calls, 1); assert.strictEqual(r.last.ok, false); assert.ok(fs.existsSync(bk));
});
test('rollback ignores manifest entries that point at data/projects or outside root', () => {
  const root = mk(); w(root, 'office/data/keep.json', 'k'); w(root, 'projects/P-1/s.json', 's');
  rb.writeJson(rb.pendingFile(root), { from: null, files: [{ rel: 'office/data/keep.json', existed: false }, { rel: 'projects/P-1/s.json', existed: false }, { rel: '../evil', existed: false }] });
  rb.rollback(root); assert.strictEqual(rd(root, 'office/data/keep.json'), 'k'); assert.strictEqual(rd(root, 'projects/P-1/s.json'), 's');
});
test('stopAuto during a tick does not re-arm the timer', async () => {
  const root = mk(); let arms = 0; let u;
  const getFn = async () => { u.stopAuto(); const e = new Error('x'); e.status = 500; throw e; };
  u = createUpdater({ ROOT: root, iso: () => 'x', getFn, schedule: { setTimeout: (f, ms) => { arms++; return { unref() {} }; }, clearTimeout() {} } });
  u.startAuto({ isBusy: () => false }); const before = arms; await u.tick(); assert.strictEqual(arms, before);
});

test('removed office files (manager/replyqueue + their tests) are deleted, backed up and restored by a rollback', async () => {
  const root = mk();
  const old = { 'office/server.js': "require('./manager.js')", 'office/manager.js': 'M', 'office/replyqueue.js': 'Q', 'office/test/manager.test.js': 'T1', 'office/test/replyqueue.test.js': 'T2', 'office/test/meeting-streaming.test.js': 'T3', '.claude/skills/meeting/SKILL.md': 'S' };
  for (const [f, v] of Object.entries(old)) w(root, f, v);
  const u = createUpdater({ ROOT: root, iso: () => 'x', getFn: async () => zip({ 'r/office/server.js': Buffer.from("require('./coordinator.js')"), 'r/office/coordinator.js': Buffer.from('C') }) });
  const r = await u.run(); assert.strictEqual(r.last.ok, true, JSON.stringify(r.last)); assert.strictEqual(r.last.removed, 6);
  for (const f of Object.keys(old).filter((f) => f !== 'office/server.js')) assert.ok(!fs.existsSync(path.join(root, f)), f);
  assert.ok(!fs.readdirSync(path.join(root, 'office/test')).some((f) => /manager|replyqueue|meeting/.test(f)), 'no stale test left for node --test office/test/*.test.js');
  // the new server failed its health check: the old server AND the modules it needs come back
  assert.strictEqual(rb.rollback(root, 'test').ok, true);
  for (const [f, v] of Object.entries(old)) assert.strictEqual(rd(root, f), v, f);
  assert.ok(!fs.existsSync(path.join(root, 'office/coordinator.js')));
});
test('a REMOVED path that main still ships is kept', async () => {
  const root = mk(); w(root, 'office/manager.js', 'var o=1');
  const u = createUpdater({ ROOT: root, iso: () => 'x', getFn: async () => zip({ 'r/office/manager.js': Buffer.from('var n=1') }) });
  const r = await u.run(); assert.strictEqual(r.last.removed, 0); assert.strictEqual(rd(root, 'office/manager.js'), 'var n=1');
});
