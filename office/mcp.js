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
const AGENT_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/; // same as hive.js idOk
// Every tool the coordinator may assign to a hired agent. kind mcp = a server in office/data/mcp-<id>.json;
// kind cli = a command the employee shell may run under office/guard.js rules (never an MCP server).
const TOOL_CATALOG = Object.freeze({
  playwright: { kind: 'mcp', roles: ['qa', 'uiux'], rule: 'Browser checks of the local preview only; screenshots go to qa/screenshots or uiux/screenshots.' },
  context7: { kind: 'mcp', roles: ['architecture', 'backend', 'frontend'], rule: 'Library documentation lookup only (read-only).' },
  figma: { kind: 'mcp', roles: ['uiux', 'frontend'], rule: 'Reads Figma files with the owner token (stored encrypted, never shown); needs a saved token.' },
  gh: { kind: 'cli', roles: ['devops'], rule: 'Client repo export only after the owner approval: `cd deliverable && ... gh repo create <approved-name> --private --source=. --push`; no other gh command, never public, never git push.' },
  sqlite3: { kind: 'cli', roles: ['database', 'backend', 'qa'], rule: 'Verification only: `sqlite3 -readonly <relative.db> .tables|.schema`; apply/test migrations with a node script.' },
  psql: { kind: 'cli', roles: ['database', 'backend', 'qa'], rule: 'Verification only: `psql --version`; no -c, no hosts or URLs; apply/test migrations with a node script.' },
});
const TOOL_NAMES = Object.keys(TOOL_CATALOG);
// The preset role that scopes a roster agent: its template (preset), else its id when that is a known role.
const KNOWN_ROLES = new Set(Object.values(TOOL_CATALOG).flatMap((t) => t.roles).concat(Object.keys(ROLE_SERVERS)));
function agentPreset(agent) {
  if (!agent || typeof agent !== 'object') return '';
  for (const k of [agent.preset, agent.template, agent.id]) if (typeof k === 'string' && ROLE_RE.test(k) && KNOWN_ROLES.has(k)) return k;
  return '';
}
function allowedTools(agent) {
  if (!agent || agent.id === 'coordinator' || agent.isCoordinator || agent.canExecute === false) return [];
  const role = agentPreset(agent);
  return role ? TOOL_NAMES.filter((t) => TOOL_CATALOG[t].roles.includes(role)) : [];
}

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
  // ---- hired agents (roster): scoped by preset role AND the tools the coordinator assigned ----
  // Validates an assignment; returns { ok, tools } or { ok:false, errors }.
  function validateAgentTools(agent, list) {
    if (!agent || !AGENT_RE.test(String(agent.id || ''))) return { ok: false, errors: ['unknown agent'] };
    if (agent.id === 'coordinator' || agent.isCoordinator) return { ok: false, errors: ['the coordinator never gets tools'] };
    if (!Array.isArray(list) || list.length > TOOL_NAMES.length) return { ok: false, errors: ['tools must be a list'] };
    const allowed = allowedTools(agent), out = [], errors = [];
    for (const t of list) {
      if (typeof t !== 'string' || !TOOL_CATALOG[t]) { errors.push('unknown tool: ' + String(t).slice(0, 30)); continue; }
      if (!allowed.includes(t)) { errors.push(`${t} is not allowed for this role (${agentPreset(agent) || 'no preset'})`); continue; }
      if (!out.includes(t)) out.push(t);
    }
    return errors.length ? { ok: false, errors } : { ok: true, tools: out };
  }
  // What one agent actually gets now: assigned ∩ allowed for its preset ∩ enabled (figma: + saved token; gh: + ghClientRepo toggle).
  function agentScope(agent) {
    const allowed = allowedTools(agent), tg = toggles(), hasFig = !!readFigma();
    const assigned = Array.isArray(agent && agent.tools) ? agent.tools.filter((t) => allowed.includes(t)) : [];
    const effective = assigned.filter((t) => (t === 'figma' ? tg.figma && hasFig : t === 'gh' ? tg.ghClientRepo === true : TOOL_CATALOG[t].kind === 'mcp' ? tg[t] === true : true));
    return { id: agent && agent.id, preset: agentPreset(agent), allowed, assigned, effective, rules: effective.map((t) => t + ': ' + TOOL_CATALOG[t].rule) };
  }
  const agentConfigPath = (id) => path.join(dataDir, 'mcp-' + id + '.json');
  // Writes office/data/mcp-<id>.json (always, even empty, so a stale file never grants old servers) and returns
  // { file, names, env, cli, gh, rules } when the agent has MCP servers or CLI tools; null otherwise.
  function configForAgent(agent) {
    if (!agent || !AGENT_RE.test(String(agent.id || '')) || agent.id.length > 40) return null;
    const file = agentConfigPath(agent.id);
    const sc = agentScope(agent), role = sc.preset;
    const servers = {}, defs = serverDefs(role);
    for (const t of sc.effective) if (TOOL_CATALOG[t].kind === 'mcp') { const d = defs[t](); if (d) servers[t] = d; }
    let cenv = {};
    if (custom && agent.id !== 'coordinator' && !agent.isCoordinator && agent.canExecute !== false) { // owner connections ticked for the preset role or for this agent id
      for (const key of new Set([role, agent.id].filter(Boolean))) { try { const c = custom.serversFor(key); Object.assign(servers, c.servers); Object.assign(cenv, c.env); } catch { /* ignore broken custom list */ } }
    }
    atomic(file, JSON.stringify({ mcpServers: servers }, null, 2) + '\n');
    const names = Object.keys(servers), cli = sc.effective.filter((t) => TOOL_CATALOG[t].kind === 'cli');
    if (!names.length && !cli.length) return null;
    return { file, names, env: Object.assign({}, cenv, names.includes('figma') ? { FIGMA_API_KEY: readFigma() } : {}), cli, gh: cli.includes('gh'), rules: sc.rules };
  }
  const catalog = () => TOOL_NAMES.map((n) => ({ name: n, kind: TOOL_CATALOG[n].kind, roles: TOOL_CATALOG[n].roles.slice(), rule: TOOL_CATALOG[n].rule }));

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
  return { toggles, setToggles, setFigmaToken, deleteFigmaToken, serversFor, configFor, configPath, status, availability, hasFigmaToken: () => !!readFigma(),
    catalog, validateAgentTools, agentScope, configForAgent, agentConfigPath };
}
module.exports = { createMcpRegistry, ROLE_SERVERS, TOGGLES, TOOL_CATALOG, agentPreset, allowedTools };
