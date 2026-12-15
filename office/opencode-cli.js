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

function createOpencodeCli({ dataDir, env = process.env, platform = process.platform, spawn = cp.spawn, childEnv = null } = {}) {
  if (!dataDir) throw new Error('dataDir required');
  const cfgFile = path.join(dataDir, 'opencode-cli.json');
  let found; // undefined = not looked up yet, null = missing, string = path
  let modelsCache = null;
  const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } };
  const win = platform === 'win32';
  const nameOk = (p) => /^opencode(\.cmd|\.exe|\.bat)?$/i.test(path.basename(p));
  const readCfg = () => { try { const j = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); return j && typeof j === 'object' ? j : {}; } catch (_) { return {}; } };

  function candidates() {
    const c = [];
    const cfg = readCfg(); if (typeof cfg.path === 'string') c.push(cfg.path);
    if (env.OPENCODE_BIN) c.push(env.OPENCODE_BIN);
    const names = win ? ['opencode.cmd', 'opencode.exe'] : ['opencode'];
    for (const d of String(env.PATH || env.Path || '').split(win ? ';' : ':').filter(Boolean)) for (const n of names) c.push(path.join(d, n));
    const home = env.USERPROFILE || env.HOME || os.homedir();
    if (win) { if (env.APPDATA) c.push(path.join(env.APPDATA, 'npm', 'opencode.cmd')); if (home) c.push(path.join(home, '.opencode', 'bin', 'opencode.exe'), path.join(home, 'scoop', 'shims', 'opencode.exe')); }
    else if (home) c.push(path.join(home, '.opencode', 'bin', 'opencode'), path.join(home, '.local', 'bin', 'opencode'), '/usr/local/bin/opencode', '/opt/homebrew/bin/opencode');
    return c;
  }
  function locate(force = false) {
    if (found !== undefined && !force) return found;
    found = candidates().find((p) => nameOk(p) && !/[\u0000-\u001f"|&<>^%]/.test(p) && isFile(p)) || null;
    return found;
  }
  function setPath(p) {
    if (p === '' || p == null) { try { fs.unlinkSync(cfgFile); } catch (_) { /* none */ } found = undefined; modelsCache = null; return { ok: true }; }
    if (typeof p !== 'string' || p.length > 400 || /[\u0000-\u001f"|&<>^%]/.test(p) || !path.isAbsolute(p)) return { ok: false, error: 'مسار غير صالح' };
    if (!nameOk(p) || !isFile(p)) return { ok: false, error: 'الملف مش opencode' };
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(cfgFile, JSON.stringify({ path: p }), { mode: 0o600 });
    found = undefined; modelsCache = null;
    return { ok: true };
  }

  // Run the CLI once; resolves { ok, out, err, code, stopped }. Never throws.
  function exec(args, { stdin = null, cwd = os.tmpdir(), timeoutMs = 15000, signal = null, onOut = null } = {}) {
    return new Promise((resolve) => {
      const bin = locate();
      if (!bin) return resolve({ ok: false, err: 'opencode CLI not found', missing: true });
      const cmd = /\.(cmd|bat)$/i.test(bin);
      let child; let out = ''; let err = ''; let done = false; let timer = null;
      const finish = (v) => { if (done) return; done = true; clearTimeout(timer); resolve(v); };
      const kill = () => { try { if (win && child.pid) cp.spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true }); else child.kill('SIGKILL'); } catch (_) { /* gone */ } };
      try {
        child = spawn(cmd ? (env.ComSpec || 'cmd.exe') : bin,
          cmd ? ['/d', '/s', '/c', '""' + bin + '" ' + args.join(' ') + '"'] : args,
          { cwd, env: childEnv ? childEnv() : env, windowsHide: true, windowsVerbatimArguments: cmd, stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (e) { return resolve({ ok: false, err: 'spawn failed: ' + e.message }); }
      timer = setTimeout(() => { kill(); finish({ ok: false, err: 'timeout', out: clean(out) }); }, timeoutMs);
      const onAbort = () => { kill(); finish({ ok: false, stopped: true, err: 'stopped', out: clean(out) }); };
      if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true }); }
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (c) => { if (out.length < MAX_OUT) out += c; if (onOut) { try { onOut(c); } catch (_) { /* listener */ } } });
      child.stderr.on('data', (c) => { err = (err + c).slice(-500); });
      child.stdin.on('error', () => {});
      child.on('error', (e) => finish({ ok: false, err: 'spawn failed: ' + e.message }));
      child.on('close', (code) => { if (signal) signal.removeEventListener('abort', onAbort); finish({ ok: code === 0, code, out: clean(out), err: clean(err).trim().slice(0, 300) }); });
      if (stdin != null) child.stdin.end(stdin); else child.stdin.end();
    });
  }

  async function detect(force = true) {
    const p = locate(force);
    if (!p) return { ok: true, found: false };
    const v = await exec(['--version'], { timeoutMs: 10000 });
    return { ok: true, found: true, path: p, version: v.ok ? v.out.trim().split('\n')[0].slice(0, 40) : '', versionOk: v.ok, ...(v.ok ? {} : { warn: v.err || 'version check failed' }) };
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
    if (!d.found) return { ok: false, err: 'opencode CLI مش موجود على الجهاز (npm i -g opencode-ai) أو حدد مساره' };
    if (!d.versionOk) return { ok: false, err: 'opencode موجود لكن مبيردش: ' + d.warn, path: d.path };
    const m = await models(true);
    const res = { ok: true, found: true, path: d.path, version: d.version, models: m.ok ? m.models : [] };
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
  return { detect, models, test, run, available, setPath, locate };
}
module.exports = { createOpencodeCli, LINE_RE };
