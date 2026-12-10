'use strict';
// PreToolUse hook for employee runs (claude -p). Reads the tool call JSON on stdin and enforces directory
// boundaries technically: Write/Edit only inside QUAD_GUARD_WRITE dirs, Read/Glob/Grep only inside QUAD_GUARD_READ
// dirs, never a path listed in QUAD_GUARD_DENY. Dirs are absolute, separated by "|". Exit 2 = block (stderr goes to the agent).
// Fails closed: unreadable input or missing configuration blocks the call.
const fs = require('fs');
const path = require('path');

const split = (v) => String(v || '').split('|').map((x) => x.trim()).filter(Boolean);
function real(p) { // realpath of the nearest existing ancestor + the rest, so symlinks and not-yet-created files are handled
  let cur = path.resolve(p); const rest = [];
  for (;;) {
    try { return path.join(fs.realpathSync(cur), ...rest.reverse()); } catch { /* go up */ }
    const up = path.dirname(cur); if (up === cur) return path.resolve(p);
    rest.push(path.basename(cur)); cur = up;
  }
}
const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
const inside = (child, dir) => { const c = norm(child), d = norm(dir); return c === d || c.startsWith(d.endsWith(path.sep) ? d : d + path.sep); };

// The secret price files: only runs started with QUAD_GUARD_ALLOW_SECRET=1 (finance, the manager chat) may touch them.
const SECRET_NAME = /pricing[-_. ]?internal|owner[-_. ]?margin/i;
// Bash for code employees: cwd is the project folder, so any way out of it (.., absolute, ~, variables, backticks) or any
// mention of a secret file is refused. Read/Grep/Glob tools do the inspection (they pass through the checks below).
function checkBash(cmd, env) {
  if (typeof cmd !== 'string' || !cmd || cmd.includes('\0')) return 'bad command';
  if (env.QUAD_GUARD_SELF_IMPROVE === '1') return checkSelfImproveBash(cmd); // wins over every other flag, secret access included
  if (env.QUAD_GUARD_ALLOW_SECRET === '1') return null;
  cmd = cmd.replace(/\/dev\/null/g, 'NUL_');
  if (SECRET_NAME.test(cmd) || /(^|[\s/\\'"=])company[\\/]/i.test(cmd)) return 'secret price files are off limits for this employee';
  if (/(^|[\s;&|<>('"=:])\.\.([\\/\s;&|<>)'"]|$)/.test(cmd)) return 'shell commands must stay inside the project folder (no ..)';
  if (/(^|[\s;&|<>('"=])(\/|\\|~|[A-Za-z]:[\\/])/.test(cmd)) return 'shell commands must use relative paths inside the project folder';
  if (/[`$]/.test(cmd) || /%[A-Za-z_]+%/.test(cmd)) return 'variables and command substitution are not allowed in shell commands';
  if (env.QUAD_GUARD_SHELL === '1') return checkShellAllowlist(cmd);
  return null;
}

// Strict allowlist for shell employees (QUAD_GUARD_SHELL=1): every &&, ||, ;, | segment must start with a SAFE command
// (office/shellrules.js) and none with a BAD one. No quotes, backslashes, globs, brackets, subshells or ".." anywhere, so
// obfuscation (c""url, .[.], pric*) and escapes cannot reach a different command or path.
function checkShellAllowlist(cmd) {
  const { SAFE, BAD } = require('./shellrules.js');
  const c = cmd.replace(/\/dev\/null/g, 'NUL_');
  if (/['"\\*?\[\]()<>{}:\n\r]/.test(c.replace(/2>&1|[0-9]?>>?\s*NUL_/g, ' '))) return 'quotes, backslashes, globs, brackets, subshells and redirects are not allowed in shell commands';
  if (/\.\./.test(c)) return 'shell commands must stay inside the project folder (no ..)';
  if (/:\/\/|git\+|(^|[\s/])company([\s/;&|]|$)/i.test(c)) return 'urls and the company folder are off limits in shell commands';
  const c2 = c.replace(/2>&1/g, ' ');
  const word = (seg, x) => seg === x || seg.startsWith(x + ' ');
  for (let seg of c2.split(/&&|\|\||[;|&]/)) {
    seg = seg.replace(/2>&1/g, '').replace(/\s+/g, ' ').trim();
    if (!seg) return 'empty command segment';
    if (BAD.some((x) => word(seg, x.trim())) || !SAFE.some((x) => word(seg, x))) return 'command not allowed for this employee: ' + seg.split(' ')[0];
    if (/^(node|npx|npm exec|python3?|py)\b/.test(seg) && (/(^|\s)(--eval|--print|--call|--package)(\s|=|$)/.test(seg) || /(^|\s)-[a-zA-Z]*[epcm][a-zA-Z]*(\s|=|$)/.test(seg) && !/^(python3?|py) -m (pytest|unittest|venv)( |$)/.test(seg))) return 'inline code execution is not allowed';
    if (/^(npx|npm exec)\b/.test(seg)) { const rest = seg.replace(/^(npx|npm exec)\s+/, '').split(' ').filter((w) => w && w !== '--' && !/^-/.test(w)); if (!rest.length || BAD.some((x) => word(rest.join(' '), x.trim()))) return 'npx/npm exec may not launch that command'; }
    if (/^cd( |$)/.test(seg) && !/^cd [\w][\w./-]*$/.test(seg)) return 'cd needs one relative folder';
    if (/(^|\s)(deploy|publish\w*|release|--user|--target|--index-url|--extra-index-url|--location|--userconfig|--globalconfig|--settings|http\.server|smtplib)(\s|=|$)/.test(seg) || (/^(mvn|gradle|\.\/gradlew|gradlew|\.\/mvnw|mvnw)\b/.test(seg) && /(^|\s)-s(\s|$)/.test(seg)) || (/^(pip3?|python3? -m pip) install\b/.test(seg) && /(^|\s)-i(\s|$)/.test(seg))) return 'that option is not allowed for shell employees';
    if (/^npm (install|ci)\b/.test(seg) && /(^|\s)(-g|--global|--prefix|--registry)\b|@[\w-]+\/[^\s]*:|(^|\s)(file|link):/.test(seg)) return 'unsafe npm install';
    if (/^npm (install|ci|i|add)\b/.test(seg) && seg.split(' ').slice(2).some((w) => !/^-/.test(w) && (/\.(tgz|tar|zip|gz)$/i.test(w) || /^[\w.-]+\/[\w.-]+$/.test(w) && !w.startsWith('@')))) return 'unsafe npm install';
  }
  return null;
}

// SELF_IMPROVE_MODE (monitoring only, run inside a scratch copy of the repo): exactly three safe command shapes, nothing
// else. One command per call: no chaining, quotes, globs (except the literal office/test/*.test.js), variables or redirects.
const SI_CMDS = [
  /^node --test( office\/test\/[\w-]+\.test\.js)*$/,
  /^node --test office\/test\/\*\.test\.js$/,
  /^node office\/check-syntax\.js$/,
  /^git status( --short| -s| --porcelain)?$/,
  /^git diff( --stat| --name-only| --name-status| --cached)*( -- [\w.][\w./-]*( [\w.][\w./-]*)*)?$/,
];
function checkSelfImproveBash(cmd) {
  const c = cmd.trim();
  if (SECRET_NAME.test(c) || /(^|[\s/\\])company([\s/\\]|$)/i.test(c)) return 'secret price files are off limits for this employee';
  if (/(^|[\s/\\])\.git([\s/\\]|$)/i.test(c) || /office[\/\\]data/i.test(c)) return 'the .git and office/data folders are off limits';
  if (/\.\./.test(c) || /:\/\//.test(c)) return 'shell commands must stay inside the working folder (no .. or urls)';
  if (!SI_CMDS.some((re) => re.test(c))) return 'self-improve mode allows only: node --test office/test/<file>.test.js, node office/check-syntax.js, git status, git diff';
  return null;
}
// Paths that stay closed in self-improve mode even inside the allowed folders.
const SI_HARD = (full) => /(^|[\\/])\.git([\\/]|$)/i.test(full) || /[\\/]office[\\/]data([\\/]|$)/i.test(full) || /(^|[\\/])[^\\/]*[. ](?=[\\/]|$)/.test(full) || /[\\/]company([\\/]|$)/.test(full) && SECRET_NAME.test(full);

// returns null when allowed, else a reason string
function check(call, env = process.env) {
  const tool = call && call.tool_name; const inp = (call && call.tool_input) || {};
  const cwd = (call && call.cwd) || process.cwd();
  if (tool === 'Bash') return checkBash(inp.command, env);
  const reads = split(env.QUAD_GUARD_READ).map(real), writes = split(env.QUAD_GUARD_WRITE).map(real), deny = split(env.QUAD_GUARD_DENY).map(real);
  if (!reads.length && !writes.length) return 'guard not configured';
  let target = null, mode;
  if (tool === 'Write' || tool === 'Edit' || tool === 'MultiEdit') { target = inp.file_path; mode = 'write'; }
  else if (tool === 'Read') { target = inp.file_path; mode = 'read'; }
  else if (tool === 'Glob' || tool === 'Grep') { target = inp.path || cwd; mode = 'read'; }
  else return null; // other tools are governed by --allowedTools / --disallowedTools
  if (typeof target !== 'string' || !target || target.includes('\0')) return 'bad path';
  if (tool === 'Glob' && typeof inp.pattern === 'string' && (/(^|[\\/])\.\.([\\/]|$)/.test(inp.pattern) || /^([\\/~]|[A-Za-z]:)/.test(inp.pattern))) return 'glob pattern must be relative and stay inside the folder';
  const full = real(path.isAbsolute(target) ? target : path.resolve(cwd, target));
  const selfImprove = env.QUAD_GUARD_SELF_IMPROVE === '1';
  if (selfImprove && SI_HARD(full)) return `${path.basename(full)} is off limits in self-improve mode`;
  if ((env.QUAD_GUARD_ALLOW_SECRET !== '1' || selfImprove) && SECRET_NAME.test(full)) return `${path.basename(full)} is off limits for this employee`;
  if (deny.some((d) => inside(full, d))) return `${path.basename(full)} is off limits for this employee`;
  // a search over a folder that contains a denied file would print its contents (Grep/Glob with any pattern)
  if (tool === 'Glob' || tool === 'Grep') if (deny.some((d) => inside(d, full) && /pricing-internal|owner-margin/i.test(path.basename(d)))) return `${path.basename(full)} contains files that are off limits; search a narrower folder`;
  const roots = mode === 'write' ? writes : reads.concat(writes);
  if (!roots.some((r) => inside(full, r))) return `${mode} outside this employee's allowed folders`;
  return null;
}

const shellAllow = () => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: 'company guard: command stays inside the project folder' } });

if (require.main === module) {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => { raw += c; });
  process.stdin.on('end', () => {
    let why;
    try { why = check(JSON.parse(raw)); } catch { why = 'guard could not read the tool call'; }
    if (why) { process.stderr.write('BLOCKED by company guard: ' + why + '\n'); process.exit(2); }
    // Authorised shell employees (QUAD_GUARD_SHELL=1): an explicit allow, so --permission-mode dontAsk accepts compound
    // commands (cd x && npm ...). Deny rules (--disallowedTools) still win over this decision.
    let tool = ''; try { tool = JSON.parse(raw).tool_name; } catch { /* checked above */ }
    if (tool === 'Bash' && (process.env.QUAD_GUARD_SHELL === '1' || process.env.QUAD_GUARD_SELF_IMPROVE === '1')) process.stdout.write(JSON.stringify(shellAllow()) + '\n');
    process.exit(0);
  });
}
module.exports = { shellAllow, check, real, inside, checkSelfImproveBash };
