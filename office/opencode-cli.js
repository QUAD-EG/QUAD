'use strict';
// OpenCode through its installed CLI (`opencode run`), using the user's own opencode login/config. Node stdlib only.
// Arguments are always an array (no shell string). On Windows the npm shim opencode.cmd runs through cmd.exe with
// only validated tokens (model ids match MODEL_RE, the message is a constant); the prompt itself goes over stdin.
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');

const MODEL_RE = /^[A-Za-z0-9._:/-]{1,80}$/;
const LINE_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._:/-]{1,79}$/;
const ANSI_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const MAX_OUT = 2 * 1024 * 1024;
const MODELS_TTL_MS = 5 * 60 * 1000;
const clean = (s) => String(s == null ? '' : s).replace(ANSI_RE, '').replace(/\r/g, '');

function createOpencodeCli({ dataDir, env = process.env, platform = process.platform, spawn = cp.spawn, childEnv = null, appRoot = path.join(__dirname, '..'), execPath = process.execPath } = {}) {
  if (!dataDir) throw new Error('dataDir required');
  const cfgFile = path.join(dataDir, 'opencode-cli.json');
  let found; // undefined = not looked up yet, null = missing, string = path
  let modelsCache = null;
  const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } };
  const win = platform === 'win32';
  const nameOk = (p) => /^opencode(\.cmd|\.exe|\.bat)?$/i.test(path.basename(p));
  const readCfg = () => { try { const j = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); return j && typeof j === 'object' ? j : {}; } catch (_) { return {}; } };

  const home = () => env.USERPROFILE || env.HOME || os.homedir();
  const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch (_) { return false; } };
  const badChars = /[\u0000-\u001f"|&<>^%]/;
  const exts = () => win ? String(env.PATHEXT || '.COM;.EXE;.BAT;.CMD').toLowerCase().split(';').filter((x) => ['.cmd', '.exe', '.bat'].includes(x)).concat(['.cmd', '.exe', '.bat']).filter((x, i, a) => a.indexOf(x) === i) : [''];
  const binNames = () => exts().map((x) => 'opencode' + x);
  let npmPrefix = null; // filled by search() from `npm config get prefix`

  // The ordered list of places to look. Each step: { id, label, dirs[] | files[] | skip (reason) }.
  function plan() {
    const h = home(); const sep = win ? ';' : ':';
    const j = (...p) => path.join(...p);
    const envDir = (v, ...rest) => (env[v] ? [j(env[v], ...rest)] : null);
    const steps = [];
    const add = (id, label, o) => steps.push({ id, label, ...o });
    const cfg = readCfg();
    add('saved', 'المسار المحفوظ', typeof cfg.path === 'string' ? { files: [cfg.path] } : { skip: 'مفيش مسار محفوظ لسه' });
    add('env', 'متغير OPENCODE_BIN', env.OPENCODE_BIN ? { files: [env.OPENCODE_BIN] } : { skip: 'المتغير OPENCODE_BIN مش متعرّف' });
    const pathDirs = String(env.PATH || env.Path || '').split(sep).map((x) => x.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
    add('path', 'مجلدات PATH (' + pathDirs.length + ')', pathDirs.length ? { dirs: pathDirs } : { skip: 'PATH فاضي' });
    add('node', 'جنب node (npm العام بيتحط هناك أحياناً)', { dirs: [path.dirname(execPath)] });
    const npmDirs = [];
    if (npmPrefix) npmDirs.push(npmPrefix, j(npmPrefix, 'bin'));
    if (win) { const d = envDir('APPDATA', 'npm'); if (d) npmDirs.push(...d); } else if (h) npmDirs.push(j(h, '.npm-global', 'bin'), j(h, '.npm', 'bin'));
    if (env.NVM_SYMLINK) npmDirs.push(env.NVM_SYMLINK);
    add('npm', 'npm العام (npm prefix -g)', npmDirs.length ? { dirs: npmDirs } : { skip: 'APPDATA مش متعرّف' });
    const pn = []; if (env.PNPM_HOME) pn.push(env.PNPM_HOME); if (win) { const d = envDir('LOCALAPPDATA', 'pnpm'); if (d) pn.push(...d); } else if (h) pn.push(j(h, '.local', 'share', 'pnpm'));
    add('pnpm', 'pnpm', pn.length ? { dirs: pn } : { skip: 'مفيش مجلد pnpm معروف' });
    const yn = []; if (win) { const a = envDir('LOCALAPPDATA', 'Yarn', 'bin'); if (a) yn.push(...a); const b = envDir('APPDATA', 'Yarn', 'config', 'global', 'node_modules', '.bin'); if (b) yn.push(...b); } if (h) yn.push(j(h, '.yarn', 'bin'));
    add('yarn', 'yarn', yn.length ? { dirs: yn } : { skip: 'مفيش مجلد yarn معروف' });
    add('bun', 'bun', h ? { dirs: [env.BUN_INSTALL ? j(env.BUN_INSTALL, 'bin') : j(h, '.bun', 'bin')] } : { skip: 'مجلد المستخدم مش معروف' });
    if (win) {
      add('scoop', 'scoop', h ? { dirs: [j(env.SCOOP || j(h, 'scoop'), 'shims')] } : { skip: 'مجلد المستخدم مش معروف' });
      add('choco', 'chocolatey', { dirs: [j(env.ChocolateyInstall || 'C:\\ProgramData\\chocolatey', 'bin')] });
    } else {
      add('brew', 'homebrew / النظام', { dirs: ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'] });
      if (h) add('local', '~/.local/bin', { dirs: [j(h, '.local', 'bin')] });
    }
    add('installer', 'مثبّت opencode الرسمي (~/.opencode/bin)', h ? { dirs: [j(h, '.opencode', 'bin')] } : { skip: 'مجلد المستخدم مش معروف' });
    if (win) { const a = envDir('LOCALAPPDATA', 'Programs'); const b = envDir('LOCALAPPDATA', 'Programs', 'opencode'); const c = envDir('ProgramFiles', 'opencode'); add('programs', 'Programs / Program Files', a ? { dirs: [...a, ...b, ...(c || [])] } : { skip: 'LOCALAPPDATA مش متعرّف' }); }
    const appDirs = [j(appRoot, 'node_modules', '.bin'), j(dataDir, 'opencode', 'node_modules', '.bin'), j(dataDir, 'opencode', 'node_modules', 'opencode-ai', 'bin')];
    add('app', 'جوه التطبيق (node_modules/.bin + تثبيت التطبيق)', { dirs: appDirs });
    return steps;
  }
  const fileOk = (p) => typeof p === 'string' && nameOk(p) && !badChars.test(p) && isFile(p);
  // Look through every step (all of them, so the owner sees the full picture). Returns { hits[], steps[] } with a reason per check.
  function scan() {
    const hits = []; const steps = [];
    for (const st of plan()) {
      const checked = [];
      if (st.skip) { steps.push({ id: st.id, label: st.label, status: 'skipped', reason: st.skip, checked }); continue; }
      const check = (p, dirMissing) => {
        if (fileOk(p)) { checked.push({ path: p, ok: true }); hits.push({ path: p, step: st.id }); return; }
        let why = dirMissing ? 'المجلد مش موجود' : 'مفيش opencode هنا';
        if (!dirMissing && isFile(p) && !nameOk(p)) why = 'الاسم مش opencode';
        else if (badChars.test(p)) why = 'المسار فيه رموز غير مسموحة';
        checked.push({ path: p, ok: false, reason: why });
      };
      if (st.files) st.files.forEach((p) => check(p, false));
      else for (const d of st.dirs) { if (!isDir(d)) { checked.push({ dir: d, path: d, ok: false, reason: 'المجلد مش موجود' }); continue; } const before = hits.length; for (const n of binNames()) { const p = path.join(d, n); if (fileOk(p)) { checked.push({ path: p, ok: true }); hits.push({ path: p, step: st.id }); } } if (hits.length === before) checked.push({ dir: d, path: d, ok: false, reason: 'المجلد موجود بس مفيهوش opencode' }); }
      const ok = checked.some((c) => c.ok);
      steps.push({ id: st.id, label: st.label, status: ok ? 'found' : 'missing', reason: ok ? '' : (checked.every((c) => c.reason === 'المجلد مش موجود') ? 'كل المجلدات مش موجودة' : 'مفيش opencode في المجلدات الموجودة'), checked });
    }
    return { hits: hits.filter((h, i, a) => a.findIndex((x) => x.path === h.path) === i), steps };
  }
  function locate(force = false) {
    if (found !== undefined && !force) return found;
    found = scan().hits[0]?.path || null;
    return found;
  }
  function saveAuto(p) { try { const c = readCfg(); if (c.path && !c.auto && isFile(c.path)) return; fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(cfgFile, JSON.stringify({ path: p, auto: true }), { mode: 0o600 }); } catch (_) { /* best effort */ } }
  function setPath(p) {
    if (p === '' || p == null) { try { fs.unlinkSync(cfgFile); } catch (_) { /* none */ } found = undefined; modelsCache = null; return { ok: true }; }
    if (typeof p !== 'string' || p.length > 400 || badChars.test(p) || !path.isAbsolute(p)) return { ok: false, error: 'مسار غير صالح' };
    if (!nameOk(p)) return { ok: false, error: 'الاسم لازم يكون opencode أو opencode.cmd أو opencode.exe' };
    if (!isFile(p)) return { ok: false, error: 'الملف مش موجود: ' + p };
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(cfgFile, JSON.stringify({ path: p }), { mode: 0o600 });
    found = undefined; modelsCache = null;
    return { ok: true };
  }

  // Low-level spawn of any file with an args array (no shell string). .cmd/.bat shims go through cmd.exe with validated tokens only.
  function runBin(bin, args, { stdin = null, cwd = os.tmpdir(), timeoutMs = 15000, signal = null, onOut = null, envOverride = null } = {}) {
    return new Promise((resolve) => {
      const cmd = /\.(cmd|bat)$/i.test(bin);
      let child; let out = ''; let err = ''; let done = false; let timer = null;
      const finish = (v) => { if (done) return; done = true; clearTimeout(timer); resolve(v); };
      const kill = () => { try { if (win && child.pid) cp.spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true }); else child.kill('SIGKILL'); } catch (_) { /* gone */ } };
      try {
        child = spawn(cmd ? (env.ComSpec || 'cmd.exe') : bin,
          cmd ? ['/d', '/s', '/c', '""' + bin + '" ' + args.join(' ') + '"'] : args,
          { cwd, env: envOverride || (childEnv ? childEnv() : env), windowsHide: true, windowsVerbatimArguments: cmd, stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (e) { return resolve({ ok: false, err: 'spawn failed: ' + e.message }); }
      timer = setTimeout(() => { kill(); finish({ ok: false, err: 'timeout', out: clean(out) }); }, timeoutMs);
      const onAbort = () => { kill(); finish({ ok: false, stopped: true, err: 'stopped', out: clean(out) }); };
      if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true }); }
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (c) => { if (out.length < MAX_OUT) out += c; if (onOut) { try { onOut(c); } catch (_) { /* listener */ } } });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (c) => { err = (err + c).slice(-4000); });
      child.stdin.on('error', () => {});
      child.on('error', (e) => finish({ ok: false, err: 'spawn failed: ' + e.message }));
      child.on('close', (code) => { if (signal) signal.removeEventListener('abort', onAbort); finish({ ok: code === 0, code, out: clean(out), err: clean(err).trim().slice(0, 300), errFull: clean(err).trim() }); });
      if (stdin != null) child.stdin.end(stdin); else child.stdin.end();
    });
  }
  // Run the installed CLI once; resolves { ok, out, err, code, stopped }. Never throws.
  function exec(args, opts = {}) {
    const bin = opts.bin || locate();
    if (!bin) return Promise.resolve({ ok: false, err: 'opencode CLI not found', missing: true });
    return runBin(bin, args, opts);
  }
  // npm lives next to node on a normal install, so the app never depends on PATH to find it.
  function npmBin() {
    const dir = path.dirname(execPath);
    const names = win ? ['npm.cmd'] : ['npm'];
    for (const n of names) { const p = path.join(dir, n); if (isFile(p) && !badChars.test(p)) return p; }
    for (const d of String(env.PATH || env.Path || '').split(win ? ';' : ':').filter(Boolean)) for (const n of names) { const p = path.join(d, n); if (isFile(p) && !badChars.test(p)) return p; }
    return null;
  }

  // Full search: asks npm for its global prefix, scans every known place, then verifies the first hits really answer --version.
  let searching = null;
  function search() { if (!searching) searching = doSearch().finally(() => { searching = null; }); return searching; }
  async function doSearch() {
    npmPrefix = null; let npmNote = '';
    const npm = npmBin();
    if (!npm) npmNote = 'npm مش موجود جنب node ولا في PATH';
    else {
      const r = await runBin(npm, ['config', 'get', 'prefix'], { timeoutMs: 15000 });
      const line = r.ok ? r.out.trim().split('\n').pop().trim() : '';
      if (line && isDir(line) && !badChars.test(line)) npmPrefix = line; else npmNote = r.ok ? 'npm رجّع مسار مش موجود: ' + line.slice(0, 120) : 'npm config get prefix فشل: ' + (r.err || 'unknown');
    }
    const { hits, steps } = scan();
    if (npmNote) { const st = steps.find((x) => x.id === 'npm'); if (st) st.note = npmNote; }
    let chosen = null; const tried = [];
    for (const h of hits) {
      const v = await exec(['--version'], { bin: h.path, timeoutMs: 15000 });
      if (v.ok) { chosen = { path: h.path, step: h.step, version: v.out.trim().split('\n')[0].slice(0, 40) }; break; }
      const why = v.err || (v.code != null ? 'خرج بكود ' + v.code : 'مبيردش');
      tried.push({ path: h.path, reason: why });
      const st = steps.find((x) => x.id === h.step); const c = st && st.checked.find((x) => x.path === h.path);
      if (c) { c.ok = false; c.reason = 'موجود لكن --version فشل: ' + why; }
      if (st && st.status === 'found' && !st.checked.some((x) => x.ok)) { st.status = 'missing'; st.reason = 'الملف موجود لكن مبيشتغل'; }
    }
    found = chosen ? chosen.path : (hits[0] ? hits[0].path : null); modelsCache = null;
    if (chosen) saveAuto(chosen.path);
    return { chosen, hits, tried, steps, npmPrefix };
  }
  async function detect() {
    const s = await search();
    const total = s.steps.reduce((n, x) => n + x.checked.length, 0);
    if (s.chosen) return { ok: true, found: true, path: s.chosen.path, version: s.chosen.version, versionOk: true, via: s.chosen.step, steps: s.steps };
    if (s.hits.length) return { ok: true, found: true, path: s.hits[0].path, version: '', versionOk: false, warn: s.tried[0] ? s.tried[0].reason : 'version check failed', reason: 'لقيت opencode في ' + s.hits[0].path + ' بس مبيشتغل: ' + (s.tried[0] ? s.tried[0].reason : ''), steps: s.steps };
    return { ok: true, found: false, reason: 'opencode مش موجود في أي من ' + total + ' مكان اتفحص. اضغط «تثبيت OpenCode» وهنزّله من التطبيق.', steps: s.steps, canInstall: !!npmBin(), npmNote: s.steps.find((x) => x.id === 'npm') && s.steps.find((x) => x.id === 'npm').note || '' };
  }

  // Install from inside the app (owner clicks the button). Global first; if that is refused (permissions) fall back to an app-local prefix.
  let installing = null;
  function install() { if (!installing) installing = doInstall().finally(() => { installing = null; }); return installing; }
  async function doInstall() {
    const npm = npmBin();
    if (!npm) return { ok: false, log: '', err: 'npm مش موجود جنب node ولا في PATH. ثبّت Node.js (فيه npm) وجرّب تاني.' };
    let log = '$ npm install -g opencode-ai\n';
    let r = await runBin(npm, ['install', '-g', 'opencode-ai'], { timeoutMs: 300000 });
    log += (r.out + '\n' + (r.errFull || r.err || '')).trim().slice(-3000) + '\n';
    if (!r.ok) {
      const prefix = path.join(dataDir, 'opencode');
      if (badChars.test(prefix)) return { ok: false, log: log.slice(-6000), err: 'التثبيت العام فشل، ومسار التطبيق فيه رموز (& % ^) تمنع التثبيت المحلي. شوف السجل.' };
      fs.mkdirSync(prefix, { recursive: true });
      log += '\nالتثبيت العام فشل، بجرّب تثبيت جوه التطبيق (من غير صلاحيات)\n$ npm install opencode-ai --prefix ' + prefix + '\n';
      r = await runBin(npm, ['install', 'opencode-ai', '--prefix', /\.(cmd|bat)$/i.test(npm) ? '"' + prefix + '"' : prefix], { timeoutMs: 300000 });
      log += (r.out + '\n' + (r.errFull || r.err || '')).trim().slice(-3000) + '\n';
    }
    const d = await detect();
    return { ok: !!(d.found && d.versionOk), log: log.slice(-6000), detect: d, err: d.found && d.versionOk ? '' : (r.ok ? 'اتثبّت بس مش لاقيه: ' + (d.reason || '') : 'التثبيت فشل — شوف السجل') };
  }

  async function models(force = false) {
    if (!force && modelsCache && Date.now() - modelsCache.at < MODELS_TTL_MS) return { ok: true, models: modelsCache.list.slice(), cached: true };
    const r = await exec(['models'], { timeoutMs: 20000 });
    if (!r.ok) return { ok: false, models: [], err: r.missing ? r.err : (r.err || 'opencode models failed') };
    const list = [...new Set(r.out.split('\n').map((l) => l.trim()).filter((l) => LINE_RE.test(l)))].sort();
    modelsCache = { at: Date.now(), list };
    return { ok: true, models: list.slice() };
  }
  // Connection test: CLI present + answers --version + model list (when the CLI has `models`). An optional model gets a real one-line run.
  async function test({ model } = {}) {
    const d = await detect(true);
    if (!d.found) return { ok: false, err: d.reason, steps: d.steps };
    if (!d.versionOk) return { ok: false, err: 'opencode موجود لكن مبيردش: ' + d.warn, path: d.path, steps: d.steps };
    const m = await models(true);
    const res = { ok: true, found: true, path: d.path, version: d.version, steps: d.steps, models: m.ok ? m.models : [] };
    if (!m.ok) res.warn = 'قائمة الموديلات مش متاحة: ' + m.err;
    if (model !== undefined) {
      if (typeof model !== 'string' || !MODEL_RE.test(model)) return { ok: false, err: 'Invalid model' };
      const p = await run({ model, prompt: 'Reply with the single word: pong', timeoutMs: 60000 });
      res.model = model; res.modelOk = !!p.ok; if (!p.ok) res.warn = p.err;
    }
    return res;
  }
  const available = () => !!locate();

  // One run. Prompt goes over stdin; cwd should be an empty scratch folder (the CLI is an agent with its own tools).
  async function run({ model, system, prompt, cwd, timeoutMs = 120000, onDelta = null, signal = null } = {}) {
    if (typeof prompt !== 'string' || !prompt.trim()) return { ok: false, err: 'prompt is required' };
    const args = ['run'];
    if (model) { if (typeof model !== 'string' || !MODEL_RE.test(model)) return { ok: false, err: 'Invalid model' }; args.push('--model', model); }
    args.push('Answer the task given on standard input.');
    const scratch = cwd || fs.mkdtempSync(path.join(os.tmpdir(), 'quad-oc-'));
    let buf = '';
    const r = await exec(args, { stdin: (system ? system + '\n\n' : '') + prompt, cwd: scratch, timeoutMs: Math.min(timeoutMs, 600000), signal,
      onOut: onDelta ? (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = clean(buf.slice(0, i + 1)); buf = buf.slice(i + 1); if (l.trim()) onDelta({ type: 'delta', text: l }); } } : null });
    if (!cwd) { try { fs.rmSync(scratch, { recursive: true, force: true }); } catch (_) { /* best effort */ } }
    if (onDelta && buf.trim()) { try { onDelta({ type: 'delta', text: clean(buf) }); } catch (_) { /* listener */ } }
    const text = r.out ? r.out.trim() : '';
    if (r.stopped) return text ? { ok: true, text, stopped: true } : { ok: false, err: 'stopped', stopped: true };
    if (!r.ok) return { ok: false, err: r.missing ? r.err : (r.err || 'opencode exited with code ' + r.code), missing: r.missing };
    if (!text) return { ok: false, err: 'Empty response' };
    return { ok: true, text, tokens: null };
  }
  return { detect, models, test, run, available, setPath, locate, search, install };
}
module.exports = { createOpencodeCli, LINE_RE };
