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
  const inl = inlineExecReason(cmd); if (inl) return inl;
  cmd = cmd.replace(/\/dev\/null(?![\w.\/-])/g, 'NUL_');
  if (SECRET_NAME.test(cmd) || /(^|[\s/\\'"=])company[\\/]/i.test(cmd)) return 'secret price files are off limits for this employee';
  if (/(^|[\s;&|<>('"=:])\.\.([\\/\s;&|<>)'"]|$)/.test(cmd)) return 'shell commands must stay inside the project folder (no ..)';
  if (/(^|[\s;&|<>('"=])(\/|\\|~|[A-Za-z]:[\\/])/.test(cmd)) return 'shell commands must use relative paths inside the project folder';
  if (/[`$]/.test(cmd) || /%[A-Za-z_]+%/.test(cmd)) return 'variables and command substitution are not allowed in shell commands';
  if (env.QUAD_GUARD_SHELL === '1') return checkShellAllowlist(cmd, env);
  return null;
}

// Inline interpreter execution (-e/-c/--eval/--print/--require), env wrappers around blocked tools and java -jar outside workspace/.
function inlineExecReason(cmd) {
  if (/\b(?:NODE_OPTIONS|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS)\b/i.test(cmd)) return 'interpreter option environment variables are not allowed';
  // Flags are only inspected before the script name, so app arguments (node server.js -p 3000) are not mistaken for node flags.
  for (const seg of cmd.split(/[;&|\n]/)) {
    const toks = seg.trim().split(/\s+/).map((x) => x.replace(/^[("']+/, '').replace(/[)"']+$/, ''));
    for (let i = 0; i < toks.length; i++) {
      if (/^(?:.*[\\/])?node(?:\.exe)?$/i.test(toks[i])) {
        for (let j = i + 1; j < toks.length; j++) {
          const t = toks[j];
          if (/^--(eval|print|require|import|loader|experimental-loader)(=|$)/i.test(t) || /^-[A-Za-z]*[epr]/.test(t)) return 'node inline code or preloads (-e/-p/-r/--eval/--print/--require/--import/--loader) are not allowed';
          if (/^--(title|stack-size|input-type|conditions|env-file)$/.test(t) || /^-C$/.test(t)) { j++; continue; }
          if (t.startsWith('-') || /^\d+$/.test(t)) continue;
          break;
        }
      } else if (/^(?:.*[\\/])?(?:python|python3|python3\.\d+|py)(?:\.exe)?$/i.test(toks[i])) {
        for (let j = i + 1; j < toks.length; j++) {
          const t = toks[j];
          if (/^-[A-Za-z]*c/.test(t)) return 'python inline code (-c) is not allowed';
          if (/^-[WX]$/.test(t)) { j++; continue; }
          if (t.startsWith('-')) continue;
          break;
        }
      }
    }
  }
  if (/\benv\b[^\n;&|]*\b(?:curl|wget|ssh|scp|sudo|nc|netcat|powershell|pwsh)\b/i.test(cmd)) return 'env may not launch that command';
  const jar = /\bjava\b[^\n;&|]*\s-jar(?:\s+(\S+))?/i.exec(cmd);
  if (jar) { const f = (jar[1] || '').replace(/^["']|["']$/g, ''); if (!/^workspace\/[^\s]*\.jar$/i.test(f) || /(^|[\\/])\.\.([\\/]|$)/.test(f)) return 'java -jar is limited to a relative .jar inside workspace/'; }
  return null;
}

const NODE_FLAG = /^--(check|test[\w-]*(=\S*)?|no-warnings|trace-warnings|enable-source-maps|max-old-space-size=\d+|stack-trace-limit=\d+)$/;
const PY_FLAG = /^-(u|B|W\S+|X\S+|\d(\.\d+)?)$/;
const NPM_FLAG = /^(--save|--save-dev|--save-exact|--no-save|-D|-S|-E|--no-audit|--no-fund|--ignore-scripts|--silent|--if-present|--no-install|--offline|--prefer-offline|--legacy-peer-deps|--production|--package-lock-only|--omit=\w+|--include=\w+|--loglevel=\w+|--workspace=[\w./-]+|-w)$/;
const PIP_FLAG = /^(--no-cache-dir|-q|--quiet|-U|--upgrade|--no-deps|-r|-e|--disable-pip-version-check)$/;
const LOCAL_BINS = ['tsc', 'jest', 'vitest', 'eslint', 'prettier', 'tsx', 'mocha', 'playwright', 'ts-node', 'webpack', 'vite', 'next', 'nodemon'];
// Per-segment argument rules. Flags are matched against allowlists (abbreviations, glued values and combined short flags
// cannot slip through), and any token that starts with / \ ~ or a drive letter once its flag prefix is stripped is an outside path.
function checkSegmentArgs(seg, word, BAD, env = {}) {
  const toks = seg.split(' '), cmd = toks[0];
  for (let i = 1; i < toks.length; i++) {
    const t = toks[i], r = t.replace(/^-{1,2}[\w-]*=?/, '').replace(/^@/, '');
    if (/^([\\/~]|[A-Za-z]:)/.test(r) || /@[\\/~]/.test(t)) return 'shell commands must use relative paths inside the project folder';
    if (/[A-Za-z]:([\\/]|$)/.test(t)) return 'shell commands must use relative paths inside the project folder'; // drive letter glued to a short flag (-tC:/x)
    if (/NUL_/.test(t) && !(/^[0-9]?>>?NUL_$/.test(t) || (t === 'NUL_' && /^[0-9]?>>?$/.test(toks[i - 1] || '')))) return 'only redirecting to /dev/null is allowed';
  }
  // Database CLIs: sqlite3 takes only a relative db path + safe flags/dot-commands, psql only -f <relative file>/-d <name> and safe flags (no -c, no hosts, no urls).
  // Database CLIs are read-only inspection only: no -init/-f (those would run an agent-written file with shell dot-commands or \!), no -c, no urls.
  if (cmd === 'sqlite3') {
    for (let i = 1; i < toks.length; i++) {
      const t = toks[i];
      if (/^-(readonly|bail|batch|echo|header|column|version|line|list|csv)$/.test(t)) continue;
      if (/^\.(schema|tables|indexes|indices|dbinfo|quit|exit|help)$/.test(t)) continue;
      if (/^[\w][\w./-]*$/.test(t)) continue;
      return 'that sqlite3 argument is not allowed (read-only inspection only: -readonly <db> .schema/.tables)';
    }
    return toks.includes('-readonly') || toks.includes('-version') ? null : 'sqlite3 must run with -readonly (apply and test migrations with a node script instead)';
  }
  if (cmd === 'psql') return toks.length === 2 && /^(--version|-V)$/.test(toks[1]) ? null : 'psql is limited to --version (apply and test migrations with a node script instead)';
  // Private client repo: only for devops after the owner's approval (QUAD_GUARD_GH=1 is set by the office only then).
  if (cmd === 'gh' || (cmd === 'git' && /^git (init|add|-c)\b/.test(seg))) {
    if (env.QUAD_GUARD_GH !== '1') return 'creating a repo is not allowed without the owner\'s approval';
    const gm = /^gh repo create ([A-Za-z0-9][A-Za-z0-9._-]{0,99}) --private --source=(\.|deliverable) --push$/.exec(seg);
    if (gm) return env.QUAD_GUARD_GH_NAME && gm[1] !== env.QUAD_GUARD_GH_NAME ? 'the repo name must be the one the owner approved' : null;
    if (/^git init$/.test(seg) || /^git add \.$/.test(seg) || /^git -c user\.name=QUAD -c user\.email=quad@local commit -m [\w-]+$/.test(seg)) return null;
    return 'only: git init, git add ., git -c user.name=QUAD -c user.email=quad@local commit -m <word>, gh repo create <name> --private --source=deliverable --push';
  }
  if (/(^|\s)(deploy|publish\w*|release|--user|--index-url|--extra-index-url|--location|--userconfig|--globalconfig|--settings|--global-settings|--script-shell|http\.server|smtplib)(\s|=|$)/.test(seg)) return 'that option is not allowed for shell employees';
  if (/^(pip3?|mvn|mvnw)$/.test(cmd) && /(^|\s)--target(\s|=|$)/.test(seg)) return 'that option is not allowed for shell employees';
  if (/^(cp|mv|mkdir)$/.test(cmd) && toks.slice(1).some((t) => /(^|\/)\.git(\/|$)/i.test(t) || /(^|\/)(\.npmrc|\.pnpmrc|\.yarnrc|pip\.conf|settings\.xml|\.mavenrc|gradle\.properties)$/i.test(t))) return 'config files that make commands run programs are off limits';
  if (cmd === 'cd') return /^cd [\w][\w./-]*$/.test(seg) ? null : 'cd needs one relative folder';
  if (cmd === 'node') {
    for (const t of toks.slice(1)) { if (!t.startsWith('-')) break; if (!NODE_FLAG.test(t)) return 'that node option is not allowed'; }
    return null;
  }
  if (/^(python3?|py)$/.test(cmd)) {
    for (let i = 1; i < toks.length && toks[i].startsWith('-'); i++) {
      if (toks[i] === '-m') { const m = toks[i + 1] || ''; if (m === 'pip') { if (toks[i + 2] !== 'install') return 'python -m pip is limited to install'; for (const t of toks.slice(i + 3)) if (t.startsWith('-') && !PIP_FLAG.test(t)) return 'that pip option is not allowed'; return null; } return /^(pytest|unittest|venv|py_compile|compileall)$/.test(m) ? null : 'python -m is limited to pytest, unittest, venv, pip install, py_compile and compileall'; }
      if (!PY_FLAG.test(toks[i])) return 'that python option is not allowed';
    }
    return toks[1] && toks[1] !== '-' ? null : 'python needs a script file';
  }
  if (/^(mvn|gradle|\.\/gradlew|gradlew|\.\/mvnw|mvnw|mvnw\.cmd|gradlew\.bat)$/.test(cmd) && (toks.slice(1).some((t) => /^(-{0,2}[\w:.-]*)?(upload|push|sign|settings|scan)[\w:.-]*$/i.test(t) && !/^-D/.test(t) || /^-g?s/.test(t) && !/^-(q|ntp)/.test(t) || /^-D[\w.]*(repo|wagon|proxy)/i.test(t)))) return 'that build option is not allowed for shell employees';
  if (cmd === 'npm' || cmd === 'npx') {
    const sub = cmd === 'npm' ? toks[1] : null;
    if (cmd === 'npm' && !/^(test|run|ci|install|i|add|exec|ls)$/.test(sub || '')) return 'npm subcommand not allowed';
    let after = false, i = 2; if (cmd === 'npx') i = 1;
    const isExec = cmd === 'npx' || sub === 'exec';
    let name = null; const pre = [];
    for (; i < toks.length; i++) {
      const t = toks[i];
      if (t === '--') { after = true; continue; }
      if (after) break;
      if (t.startsWith('-')) { if (!NPM_FLAG.test(t)) return 'that npm option is not allowed'; pre.push(t); continue; }
      if (isExec && !name) { name = t; break; }
    }
    if (isExec) {
      if (!name) return 'npx needs a command';
      if (BAD.some((x) => word(name, x.trim()))) return 'npx may not launch that command';
      if (!LOCAL_BINS.includes(name) && !pre.some((t) => /^--(no-install|offline)$/.test(t))) return 'npx runs only well-known local tools or needs --no-install';
    }
    if (/^(install|i|add|ci)$/.test(sub || '')) for (const t of toks.slice(2)) { if (t.startsWith('-')) continue; if (/^[\w.-]+:/.test(t) || /@[\w.-]+:/.test(t) || /\.(tgz|tar|zip|gz)$/i.test(t) || t.includes('#') || (t.includes('/') && !t.startsWith('@')) || /(^|@)(file|link|git|github|http)/i.test(t)) return 'unsafe npm install'; }
    return null;
  }
  if (/^(pip3?)$/.test(cmd)) { for (const t of toks.slice(2)) if (t.startsWith('-') && !PIP_FLAG.test(t)) return 'that pip option is not allowed'; }
  return null;
}

// Strict allowlist for shell employees (QUAD_GUARD_SHELL=1): every &&, ||, ;, | segment must start with a SAFE command
// (office/shellrules.js) and none with a BAD one. No quotes, backslashes, globs, brackets, subshells or ".." anywhere, so
// obfuscation (c""url, .[.], pric*) and escapes cannot reach a different command or path.
function checkShellAllowlist(cmd, env = {}) {
  const { SAFE, BAD } = require('./shellrules.js');
  const c = cmd.replace(/\/dev\/null(?![\w.\/-])/g, 'NUL_');
  if (/['"\\*?\[\]()<>{}\n\r]/.test(c.replace(/2>&1|[0-9]?>>?\s*NUL_/g, ' '))) return 'quotes, backslashes, globs, brackets, subshells and redirects are not allowed in shell commands';
  if (/\.\./.test(c)) return 'shell commands must stay inside the project folder (no ..)';
  if (/:\/\/|git\+|(^|[\s/])company([\s/;&|]|$)/i.test(c)) return 'urls and the company folder are off limits in shell commands';
  // `| tail -20` / `| head -n 5` as an output filter (numbers only, no file operand) is harmless and very common after test runs.
  const c2 = c.replace(/2>&1/g, ' ').replace(/\|\s*(tail|head)(\s+-n?\s*\d+)?\s*(?=$|&&|\|\||;)/g, ' ');
  const word = (seg, x) => seg === x || seg.startsWith(x + ' ');
  if (/(^|[\s;&|])(git (init|add|-c)|gh repo)\b/.test(c2) && !/^cd deliverable( |$)/.test(c2.trim())) return 'repo commands must start with: cd deliverable &&';
  for (let seg of c2.split(/&&|\|\||[;|&]/)) {
    seg = seg.replace(/2>&1/g, '').replace(/\s+/g, ' ').trim();
    if (!seg) return 'empty command segment';
    // a project virtualenv's own python/pip/pytest (python3 -m venv .venv) is judged as the plain command, so the same rules apply
    seg = seg.replace(/^\.?venv\/(bin|Scripts)\/(python3?|pip3?|pytest)(\.exe)?(?=\s|$)/, '$2');
    if (BAD.some((x) => word(seg, x.trim())) || !SAFE.some((x) => word(seg, x))) return 'command not allowed for this employee: ' + seg.split(' ')[0];
    const why = checkSegmentArgs(seg, word, BAD, env); if (why) return why;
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
// Owner-added MCP connections (server names c_<id>): a tool that sends, publishes, spends, deletes or changes accounts is refused
// for every employee. Outward actions are drafts; only the owner approves them with the office buttons. Forbidden topics
// (trading/forex/gambling/...) are refused in any tool input.
const OUTWARD_TOOL = /(^|[_-])(send|post|publish|tweet|reply|email|sms|whatsapp|dm|broadcast|notify|share|invite|upload|submit|pay|payment|charge|refund|purchase|buy|checkout|transfer|withdraw|donate|spend|subscribe|invoice|delete|remove|drop|destroy|revoke|cancel|deploy|merge|push|create[_-]?(account|user|ad|campaign|order|payment))([_-]|$)/i;
const FORBIDDEN_TOPIC = /forex|فوركس|trading|تداول|\bcfd\b|crypto|كريبتو|casino|كازينو|قمار|مراهن|betting|lottery|يانصيب|\briba\b|ربا|خمر|alcohol|pork|لحم خنزير|adult|إباحي/i;
function checkCustomMcp(tool, inp) {
  const m = /^mcp__c_[a-z0-9]+__(.+)$/.exec(tool);
  if (!m) return /^mcp__c_[a-z0-9]+$/.test(tool) ? null : undefined;
  if (OUTWARD_TOOL.test(m[1].replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9_-]+/g, '_'))) return `MCP tool "${m[1]}" would send, publish, spend or delete; prepare a draft and wait for the owner's approval in the office`;
  let text = ''; try { text = JSON.stringify(inp); } catch { return 'bad tool input'; }
  if (FORBIDDEN_TOPIC.test(text)) return 'forbidden topic';
  return null;
}
// The coordinator never executes: it may only read (Read/Glob/Grep) and delegate. Wins over every other flag.
const COORDINATOR_BLOCKED = /^(write|edit|multiedit|notebookedit|bash|powershell|pwsh)$/i;
function check(call, env = process.env) {
  const tool = call && call.tool_name; const inp = (call && call.tool_input) || {};
  if (env.QUAD_AGENT_ROLE === 'coordinator' && typeof tool === 'string' && COORDINATOR_BLOCKED.test(tool)) return 'the coordinator never executes work (no Write/Edit/Bash/PowerShell); dispatch a task to a hired agent';
  if (typeof tool === 'string' && tool.startsWith('mcp__c_')) { const r = checkCustomMcp(tool, inp); if (r !== undefined) return r; }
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
  if (mode === 'write' && !selfImprove && (/(^|[\\/])\.git([\\/]|$)/i.test(full) || /(^|[\\/])(\.npmrc|\.pnpmrc|\.yarnrc|pip\.conf|settings\.xml|\.mavenrc|gradle\.properties)$/i.test(full))) return `${path.basename(full)} is off limits for this employee`;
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
