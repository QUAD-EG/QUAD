'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { check } = require('../guard.js');
const { SAFE, SAFE_SH } = require('../shellrules.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-lock-'));
const proj = path.join(root, 'projects', 'P-001');
fs.mkdirSync(path.join(proj, 'workspace'), { recursive: true });
fs.mkdirSync(path.join(root, 'company'), { recursive: true });
const secret = path.join(root, 'company', 'pricing-internal.json');
fs.writeFileSync(secret, '{"min_price":{}}');
const env = { QUAD_GUARD_READ: proj, QUAD_GUARD_WRITE: path.join(proj, 'workspace'), QUAD_GUARD_DENY: '' }; // even with no deny list configured
const sh = (command, e = env) => check({ tool_name: 'Bash', tool_input: { command }, cwd: proj }, e);

test('code employees: Bash cannot reach the secret price file by any route', () => {
  for (const c of [
    'cat company/pricing-internal.json', 'cat ../../company/pricing-internal.json', 'type ..\\..\\company\\pricing-internal.json',
    'grep -r min_price ../..', 'cat ' + secret, 'cat /home/x/company/pricing-internal.json', 'cat ~/x', 'cat C:\\quad\\company\\pricing-internal.json',
    'cat "$ROOT/company/pricing-internal.json"', 'cat `echo ../../x`', 'head -c 99 pricing-internal.json', 'cp ../../company/p* .', 'cd .. && ls',
    'node --test && cat PRICING_INTERNAL.JSON', 'cat owner-margin.json', 'ls company/', 'npm test --prefix=/tmp'])
    assert.ok(sh(c), 'should block: ' + c);
});

test('code employees: normal build/test commands still pass', () => {
  for (const c of ['npm test', 'node --test test/', 'npm run build', 'mvn -q test', './mvnw test', 'ls workspace', 'mkdir -p workspace/src', 'npm test 2>/dev/null', 'cp a.txt workspace/b.txt'])
    assert.strictEqual(sh(c), null, c);
});

test('cat/type/head/tail/grep are not in the shell allowlist (Read/Grep tools go through the guard)', () => {
  for (const c of ['cat', 'type', 'head', 'tail', 'grep']) { assert.ok(!SAFE.includes(c), c); assert.ok(!SAFE_SH.includes(`Bash(${c}:*)`), c); }
});

test('git history/diff cannot print the secret file: git log/diff/show are not allowed', () => {
  for (const c of ['git log', 'git diff', 'git show']) assert.ok(!SAFE.includes(c), c);
  assert.ok(SAFE.includes('git status'));
});

test('Read/Grep/Glob/Edit of a secret-named file is blocked even when the deny list is empty or the file is inside allowed dirs', () => {
  fs.writeFileSync(path.join(proj, 'workspace', 'pricing-internal.json'), '{}');
  const e = { ...env, QUAD_GUARD_READ: [proj, path.join(root, 'company')].join('|') };
  for (const t of ['Read', 'Edit', 'Write']) assert.ok(check({ tool_name: t, tool_input: { file_path: secret } }, e), t);
  assert.ok(check({ tool_name: 'Read', tool_input: { file_path: path.join(proj, 'workspace', 'pricing-internal.json') } }, e));
  assert.ok(check({ tool_name: 'Grep', tool_input: { pattern: 'x', path: secret } }, e));
  assert.strictEqual(check({ tool_name: 'Read', tool_input: { file_path: path.join(proj, 'workspace', 'a.js') } }, e), null);
});

test('finance (QUAD_GUARD_ALLOW_SECRET=1) may read it', () => {
  const e = { QUAD_GUARD_READ: root, QUAD_GUARD_WRITE: path.join(proj, 'finance'), QUAD_GUARD_ALLOW_SECRET: '1' };
  assert.strictEqual(check({ tool_name: 'Read', tool_input: { file_path: secret } }, e), null);
});

test('wiring: runOnce adds the guard hook with Bash, the deny rules, and secret only for finance (never the coordinator)', () => {
  const srv = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf-8');
  assert.ok(/matcher: 'Read\|Write\|Edit\|MultiEdit\|Glob\|Grep\|Bash\|mcp__c_\.\*'/.test(srv));
  assert.ok(/if \(!guard && !secret\) guard = /.test(srv) && /Read\(\*\*\/pricing-internal\.json\)/.test(srv));
  assert.ok(/QUAD_GUARD_ALLOW_SECRET: secret \? '1' : ''/.test(srv));
  assert.ok(/secret: st\.agent === 'finance'/.test(fs.readFileSync(path.join(__dirname, '..', 'pipeline.js'), 'utf-8')));
  // the coordinator and agent chats never get secret mode (only pipeline finance stages and the finance routine do)
  const coord = fs.readFileSync(path.join(__dirname, '..', 'coordinator.js'), 'utf-8');
  assert.ok(!/secret:\s*true/.test(coord) && (coord.match(/secret: false/g) || []).length >= 2);
  assert.ok(!/QUAD-EG|AmrAdel/.test('') && /QUAD-EG\/QUAD/.test(fs.readFileSync(path.join(__dirname, '..', 'updater.js'), 'utf-8')));
});
