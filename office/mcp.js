'use strict';
// Project-scoped tool registry (Playwright, Context7, Figma MCP + CLI availability). Node stdlib only.
// Everything lives inside QUAD (office/data/): per-role MCP configs are passed to `claude -p` with
// `--mcp-config <file> --strict-mcp-config`. Nothing here ever touches ~/.claude*, user-scope MCP or global npm.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { createTokenStore, LEGACY_MESSAGE } = require('./tokenstore.js');

const TOGGLES = ['playwright', 'context7', 'figma', 'ghClientRepo'];
const DEFAULTS = { playwright: false, context7: false, figma: true, ghClientRepo: false };
// role -> MCP server names it may ever receive (the enabled subset is used)
const ROLE_SERVERS = { qa: ['playwright'], uiux: ['playwright', 'figma'], architecture: ['context7'], backend: ['context7'], frontend: ['context7', 'figma'] };
const FIGMA_RE = /^[^\s\u0000-\u001f\u007f]{8,300}$/;
const ROLE_RE = /^[a-z][a-z0-9-]{1,30}$/;

const mask = (t) => (t ? 'fig••••' : '');

function createMcpRegistry({ dataDir, platform = process.platform, exec, execFileImpl = execFile, custom = null } = {}) {
  if (!dataDir) throw new Error('dataDir required');
  const toggleFile = path.join(dataDir, 'tools.json');
  const store = createTokenStore(exec ? { file: path.join(dataDir, 'figma-token'), platform, exec } : { file: path.join(dataDir, 'figma-token'), platform });
  const readFigma = () => { try { const t = String(store.read() || '').trim(); return FIGMA_RE.test(t) ? t : ''; } catch { return ''; } };
  const atomic = (file, text, mode = 0o600) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
    fs.writeFileSync(tmp, text, { mode }); fs.renameSync(tmp, file);
  };
  function toggles() {
    let raw = {}; try { raw = JSON.parse(fs.readFileSync(toggleFile, 'utf8')); } catch { /* defaults */ }
    const out = {}; for (const k of TOGGLES) out[k] = typeof raw[k] === 'boolean' ? raw[k] : DEFAULTS[k];
    return out;
  }
  function setToggles(d) {
    if (!d || typeof d !== 'object' || Array.isArray(d)) return { ok: false, error: 'bad body' };
    const cur = toggles();
    for (const k of Object.keys(d)) { if (!TOGGLES.includes(k) || typeof d[k] !== 'boolean') return { ok: false, error: 'bad toggle: ' + String(k).slice(0, 30) }; cur[k] = d[k]; }
    atomic(toggleFile, JSON.stringify(cur, null, 2) + '\n'); return { ok: true, toggles: cur };
  }
  function setFigmaToken(t) {
    const v = typeof t === 'string' ? t.trim() : '';
    if (!FIGMA_RE.test(v)) return { ok: false, error: 'Figma token غير صالح' };
    try { store.save(v); } catch (e) { return { ok: false, error: 'تعذّر حفظ التوكن بأمان' }; }
    return { ok: true, maskedToken: mask(v) };
  }
  function deleteFigmaToken() {
    try { fs.unlinkSync(path.join(dataDir, 'figma-token')); } catch (e) { if (e.code !== 'ENOENT') return { ok: false, error: 'تعذّر الحذف' }; }
    return { ok: true };
  }
  // Server definitions per tool. Screenshots go to <project>/qa/screenshots (cwd of the run is the project folder).
  function serverDefs(role) {
    const shots = role === 'qa' ? 'qa/screenshots' : 'uiux/screenshots';
    return {
      playwright: () => ({ command: 'npx', args: ['-y', '@playwright/mcp@0.0.87', '--headless', '--isolated', '--output-dir', shots] }),
      context7: () => ({ command: 'npx', args: ['-y', '@upstash/context7-mcp@4.9.9'] }),
      figma: () => { const t = readFigma(); return t ? { command: 'npx', args: ['-y', 'figma-developer-mcp@0.13.2', '--stdio'], env: { FIGMA_API_KEY: '${FIGMA_API_KEY}' } } : null; },
    };
  }
  // Servers this role gets right now: allowed for the role AND enabled (figma: only with a saved token).
  function serversFor(role) {
    const out = {}; if (!ROLE_RE.test(String(role || ''))) return out;
    if (custom) { try { Object.assign(out, custom.serversFor(role).servers); } catch { /* ignore broken custom list */ } }
    if (!ROLE_SERVERS[role]) return out;
    const tg = toggles(), defs = serverDefs(role);
    for (const name of ROLE_SERVERS[role]) {
      if (name !== 'figma' && !tg[name]) continue;
      if (name === 'figma' && !tg.figma) continue;
      const d = defs[name](); if (d) out[name] = d;
    }
    return out;
  }
  const configPath = (role) => path.join(dataDir, 'mcp-' + role + '.json');
  // Writes office/data/mcp-<role>.json and returns { file, names } when the role has servers; null otherwise (no MCP flag).
  function configFor(role) {
    if (!ROLE_RE.test(String(role || ''))) return null;
    const servers = serversFor(role), names = Object.keys(servers);
    const file = configPath(role);
    atomic(file, JSON.stringify({ mcpServers: servers }, null, 2) + '\n');
    let cenv = {}; if (custom) { try { cenv = custom.serversFor(role).env; } catch { cenv = {}; } }
    return names.length ? { file, names, env: Object.assign({}, cenv, names.includes('figma') ? { FIGMA_API_KEY: readFigma() } : {}) } : null;
  }
  function probe(cmd, args, timeout = 2500) {
    return new Promise((resolve) => {
      let done = false; const fin = (v) => { if (!done) { done = true; resolve(v); } };
      try { execFileImpl(cmd, args, { timeout, windowsHide: true }, (err) => fin(!err)); } catch { fin(false); }
      setTimeout(() => fin(false), timeout + 500).unref();
    });
  }
  async function availability() {
    const [npx, gh, sqlite3, psql] = await Promise.all([probe('npx', ['--version']), probe('gh', ['--version']), probe('sqlite3', ['--version']), probe('psql', ['--version'])]);
    return { npx, gh, sqlite3, psql };
  }
  async function status() {
    const t = readFigma();
    return { toggles: toggles(), hasFigmaToken: !!t, reenter: !t && store.legacy() ? LEGACY_MESSAGE : '', maskedFigmaToken: mask(t), availability: await availability() };
  }
  return { toggles, setToggles, setFigmaToken, deleteFigmaToken, serversFor, configFor, configPath, status, availability, hasFigmaToken: () => !!readFigma() };
}
module.exports = { createMcpRegistry, ROLE_SERVERS, TOGGLES };
