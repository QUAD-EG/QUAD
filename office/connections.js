'use strict';
// Owner-managed connections: extra MCP servers (remote HTTP URL or a pinned npx package) and read-only REST APIs.
// Everything is controlled from the office UI (tab "ربط"); tokens go through tokenstore.js (AES-256-GCM) into office/data/,
// never into the repo, chat or any JSON listing. Each connection is scoped to the employees the owner ticks.
// Hard rules: custom MCP tools that send/publish/spend/delete are blocked by office/guard.js (owner approval only through
// the office buttons), REST APIs are exposed to employees as GET-only (office/api-mcp.js), forbidden topics are refused.
const fs = require('fs');
const path = require('path');
const { createTokenStore } = require('./tokenstore.js');

const ROLES = ['intake', 'finance', 'orchestrator', 'requirements', 'uiux', 'architecture', 'database', 'backend', 'frontend', 'review', 'qa', 'devops', 'sales', 'account-manager', 'monitoring'];
const KINDS = ['mcp-http', 'mcp-npx', 'api'];
const ID_RE = /^[a-z][a-z0-9]{1,23}$/;
const PKG_RE = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*@\d+\.\d+\.\d+(?:-[a-z0-9.]+)?$/;
const HEADER_RE = /^[A-Za-z][A-Za-z0-9-]{0,40}$/;
const FORBIDDEN_RE = /forex|فوركس|trading|تداول|\bcfd\b|crypto|كريبتو|casino|كازينو|قمار|مراهن|betting|lottery|يانصيب|\briba\b|ربا|خمر|alcohol|pork|لحم خنزير|adult|إباحي/i;
const MAX_CONN = 30;

function cleanUrl(u) {
  let url; try { url = new URL(String(u || '').trim()); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.')) return null;
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(url.hostname) || /^(\d+\.){3}\d+$/.test(url.hostname) || url.hostname.includes(':')) return null; // no local/IP targets
  url.hash = '';
  return url.toString();
}

// agentIds(): hired roster agent ids (office/roster.js); a connection may be ticked for them as well as for the 15 preset roles.
function createConnections({ dataDir, agentIds = () => [] }) {
  if (!dataDir) throw new Error('dataDir required');
  const file = path.join(dataDir, 'connections.json');
  const tokenStore = (id) => createTokenStore({ file: path.join(dataDir, 'conn-' + id + '.token') });
  const load = () => { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(j) ? j.filter((c) => c && ID_RE.test(c.id)) : []; } catch { return []; } };
  const save = (list) => {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(list, null, 2) + '\n', { mode: 0o600 }); fs.renameSync(tmp, file);
  };
  const hasToken = (id) => { try { return !!tokenStore(id).read(); } catch { return false; } };
  const view = (c) => ({ id: c.id, name: c.name, kind: c.kind, url: c.url || '', pkg: c.pkg || '', header: c.header || '', note: c.note || '', enabled: !!c.enabled, roles: c.roles || [], hasToken: hasToken(c.id), serverName: 'c_' + c.id });
  const list = () => load().map(view);

  function validate(d, existing) {
    const errs = [];
    const name = String(d.name || '').trim().slice(0, 60);
    if (name.length < 2) errs.push('الاسم مطلوب');
    const kind = existing ? existing.kind : d.kind;
    if (!KINDS.includes(kind)) errs.push('النوع غير معروف');
    const note = String(d.note || '').trim().slice(0, 300);
    const hired = (() => { try { return (agentIds() || []).filter((x) => typeof x === 'string' && x !== 'coordinator'); } catch { return []; } })();
    const known = (r) => ROLES.includes(r) || hired.includes(r);
    // a hired agent that was fired since: its old tick is dropped quietly instead of blocking every later edit
    const roles = (Array.isArray(d.roles) ? [...new Set(d.roles.map(String))] : []).filter((r) => known(r) || !(existing && (existing.roles || []).includes(r)));
    if (roles.some((r) => !known(r))) errs.push('موظف غير معروف');
    const out = { name, kind, note, roles, enabled: d.enabled === undefined ? (existing ? existing.enabled : true) : !!d.enabled };
    if (kind === 'mcp-npx') {
      out.pkg = String(d.pkg || '').trim();
      if (!PKG_RE.test(out.pkg)) errs.push('اسم الحزمة لازم يكون npm بإصدار ثابت مثل pkg@1.2.3');
    } else if (kind === 'mcp-http' || kind === 'api') {
      out.url = cleanUrl(d.url);
      if (!out.url) errs.push('الرابط لازم https لدومين حقيقي (مش localhost ولا IP)');
    }
    out.header = String(d.header || (existing && existing.header) || (kind === 'api' ? 'Authorization' : '')).trim();
    if (out.header && !HEADER_RE.test(out.header)) errs.push('اسم الـ header غير صالح');
    if (FORBIDDEN_RE.test([name, note, out.url, out.pkg].join(' '))) errs.push('الربط ده من الشغل الممنوع عندنا');
    return { errs, out };
  }
  function tokenSet(id, t) {
    if (t === undefined || t === null || t === '') return true;
    const v = String(t).trim();
    if (v.length < 8 || v.length > 600 || /[\s\u0000-\u001f]/.test(v)) return false;
    try { tokenStore(id).save(v); return true; } catch { return false; }
  }
  function add(d) {
    d = d || {};
    const all = load();
    if (all.length >= MAX_CONN) return { ok: false, errors: ['وصلنا الحد الأقصى للربط'] };
    const { errs, out } = validate(d, null);
    let id = String(d.id || out.name || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20);
    if (!/^[a-z]/.test(id)) id = 'x' + id;
    if (id.length < 2) id = 'conn' + Date.now().toString(36).slice(-4);
    if (all.some((c) => c.id === id)) id += Date.now().toString(36).slice(-3);
    if (errs.length) return { ok: false, errors: errs };
    if (!tokenSet(id, d.token)) return { ok: false, errors: ['التوكن غير صالح'] };
    all.push(Object.assign({ id }, out)); save(all);
    return { ok: true, connection: view(all[all.length - 1]) };
  }
  function update(id, d) {
    const all = load(), i = all.findIndex((c) => c.id === id);
    if (i < 0) return { ok: false, errors: ['مش موجود'] };
    const merged = Object.assign({}, all[i], d || {});
    const { errs, out } = validate(merged, all[i]);
    if (errs.length) return { ok: false, errors: errs };
    if (!tokenSet(id, d && d.token)) return { ok: false, errors: ['التوكن غير صالح'] };
    all[i] = Object.assign({ id }, out); save(all);
    return { ok: true, connection: view(all[i]) };
  }
  function remove(id) {
    const all = load(), i = all.findIndex((c) => c.id === id);
    if (i < 0) return { ok: false, errors: ['مش موجود'] };
    all.splice(i, 1); save(all);
    try { fs.unlinkSync(path.join(dataDir, 'conn-' + id + '.token')); } catch { /* none */ }
    return { ok: true };
  }
  // MCP server definitions for one employee role: enabled connections that list the role.
  // `env` carries the tokens by variable name; config files only contain ${VAR} references.
  function serversFor(role) {
    const servers = {}, env = {};
    for (const c of load()) {
      if (!c.enabled || !(c.roles || []).includes(role)) continue;
      const tok = (() => { try { return tokenStore(c.id).read(); } catch { return ''; } })();
      const V = 'QUAD_CONN_' + c.id.toUpperCase();
      const name = 'c_' + c.id;
      if (c.kind === 'mcp-http') {
        const def = { type: 'http', url: c.url };
        if (tok) { def.headers = { [c.header || 'Authorization']: ((c.header || 'Authorization') === 'Authorization' ? 'Bearer ' : '') + '${' + V + '}' }; env[V] = tok; }
        servers[name] = def;
      } else if (c.kind === 'mcp-npx') {
        const def = { command: 'npx', args: ['-y', c.pkg] };
        if (tok) { def.env = { API_KEY: '${' + V + '}', TOKEN: '${' + V + '}' }; env[V] = tok; }
        servers[name] = def;
      } else if (c.kind === 'api') {
        const def = { command: process.execPath, args: [path.join(__dirname, 'api-mcp.js')], env: { QUAD_API_BASE: c.url, QUAD_API_NAME: c.name, QUAD_API_HEADER: c.header || 'Authorization' } };
        if (tok) { def.env.QUAD_API_TOKEN = '${' + V + '}'; env[V] = tok; }
        servers[name] = def;
      }
    }
    return { servers, env };
  }
  // role -> [names] for the permissions table in the UI
  function permissions() {
    const out = {}; for (const r of ROLES) out[r] = [];
    try { for (const id of agentIds() || []) if (typeof id === 'string' && id !== 'coordinator' && !out[id]) out[id] = []; } catch { /* roster unavailable */ }
    for (const c of load()) if (c.enabled) for (const r of c.roles || []) if (out[r]) out[r].push(c.name);
    return out;
  }
  return { list, add, update, remove, serversFor, permissions };
}
module.exports = { createConnections, ROLES, KINDS, cleanUrl, FORBIDDEN_RE };
