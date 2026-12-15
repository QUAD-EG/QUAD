'use strict';
// Static check (no dependencies): every office/*.js and office/static/*.js parses (`node --check`; ES modules via a temp .mjs copy),
// agent frontmatter is valid, JSON files parse. Exit 1 on any problem. Run: node office/check-syntax.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const problems = [];
const nodeCheck = (f) => spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
function checkJs(f) {
  let r = nodeCheck(f);
  if (r.status !== 0 && /import|export|module/i.test(r.stderr)) {
    const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'quad-chk-')), 'm.mjs');
    fs.copyFileSync(f, tmp); r = nodeCheck(tmp);
  }
  if (r.status !== 0) problems.push(`${path.relative(ROOT, f)}: ${(r.stderr || '').split('\n').find((l) => /Error/.test(l)) || 'syntax error'}`);
}
const jsIn = (d) => fs.readdirSync(d).filter((x) => x.endsWith('.js')).map((x) => path.join(d, x));
let n = 0;
for (const f of [...jsIn(path.join(ROOT, 'office')), ...jsIn(path.join(ROOT, 'office', 'static')), ...jsIn(path.join(ROOT, 'office', 'test'))]) { checkJs(f); n++; }
// Role definitions: templates/roles/*.md (presets) plus .claude/agents/*.md (the coordinator and hired staff); same frontmatter rules.
const roleDirs = [['.claude/agents', path.join(ROOT, '.claude', 'agents')], ['templates/roles', path.join(ROOT, 'templates', 'roles')]];
for (const [label, agents] of roleDirs) {
  if (!fs.existsSync(agents)) { problems.push(`${label}: folder missing`); continue; }
  for (const f of fs.readdirSync(agents).filter((x) => x.endsWith('.md'))) {
    const t = fs.readFileSync(path.join(agents, f), 'utf-8'); const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(t.replace(/\r\n/g, '\n'));
    const keys = m ? m[1].split('\n').map((l) => l.split(':')[0]) : [];
    for (const k of ['name', 'description', 'tools', 'disallowedTools', 'model']) if (!keys.includes(k)) problems.push(`${label}/${f}: missing frontmatter "${k}"`);
    if (m && !new RegExp(`^name: ${f.slice(0, -3)}$`, 'm').test(m[1])) problems.push(`${label}/${f}: name does not match file`);
    if (m && !/^model: (haiku|sonnet)$/m.test(m[1])) problems.push(`${label}/${f}: model must be haiku or sonnet`);
    n++;
  }
}
if (!fs.existsSync(path.join(ROOT, '.claude', 'agents', 'coordinator.md'))) problems.push('.claude/agents/coordinator.md missing');
for (const j of ['company/pricing.json', 'company/pricing-internal.example.json', 'company/pricing.defaults.json', 'office/chat-settings.json']) { try { JSON.parse(fs.readFileSync(path.join(ROOT, j), 'utf-8')); } catch (e) { problems.push(`${j}: ${e.message}`); } n++; }
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log(`ok: ${n} files checked`);
