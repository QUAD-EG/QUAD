'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { SAFE, BAD, SAFE_SH, BAD_SH } = require('../shellrules.js');

test('node and java toolchain are allowed', () => {
  for (const c of ['node', 'java', 'javac', 'jar', 'mvn', 'gradle', './mvnw', './gradlew']) assert.ok(SAFE_SH.includes(`Bash(${c}:*)`), c);
});
test('dangerous commands stay denied and never allowed', () => {
  for (const c of ['powershell', 'curl', 'git push', 'sudo', 'node -e', 'mvn deploy', 'gradle publish', 'jshell']) { assert.ok(BAD_SH.includes(`Bash(${c}:*)`), c); assert.ok(!SAFE.includes(c), c); }
  assert.ok(!SAFE.some((c) => /powershell|pwsh|curl|wget|ssh/.test(c)));
  assert.ok(BAD.length > 20);
});
test('server.js uses the shared rules', () => {
  const s = require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(s, /require\('\.\/shellrules\.js'\)/);
});

test('npx, npm exec and tsc are allowed; node folder is put on PATH', () => {
  const { withNodeOnPath } = require('../shellrules.js');
  for (const c of ['npx', 'npm exec', 'tsc', 'node']) assert.ok(SAFE_SH.includes(`Bash(${c}:*)`), c);
  for (const c of ['npx', 'npm exec']) assert.ok(!BAD_SH.includes(`Bash(${c}:*)`), c);
  assert.ok(!SAFE.includes('cat') && !SAFE.includes('head') && !SAFE.includes('curl'));
  const w = withNodeOnPath({ Path: 'C:\\Windows' }, 'D:\\q\\node-runtime\\node.exe', 'win32');
  assert.strictEqual(w.Path, 'D:\\q\\node-runtime;C:\\Windows'); assert.strictEqual(w.PATH, undefined);
  assert.strictEqual(withNodeOnPath(w, 'D:\\q\\node-runtime\\node.exe', 'win32').Path, w.Path);
  assert.strictEqual(withNodeOnPath({ PATH: '/bin' }, '/opt/node/bin/node', 'linux').PATH, '/opt/node/bin:/bin');
});
