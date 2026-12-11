'use strict';
// Paperclip bridge: thin HTTP client (Node stdlib only). Never throws on network problems.
const http = require('http');
const https = require('https');
const { URL } = require('url');

const DEFAULT_URL = 'http://127.0.0.1:3100';
const AGENT_RE = /^[a-z][a-z0-9-]{1,30}$/;
const MAX_BODY = 2 * 1024 * 1024;
// Real Paperclip API (verified live against paperclipai 2026.1207.0, 2026-12-11). Company-scoped, Board bearer key.
const DEFAULT_ENDPOINTS = {
  health: '/api/health',
  companies: '/api/companies',
  projects: '/api/companies/:company/projects',
  issues: '/api/companies/:company/issues',
  issueApprovals: '/api/issues/:id/approvals',
  approvalAct: '/api/approvals/:id/:action',
  budgets: '/api/companies/:company/budgets/overview',
};

const STATUS_MAP = {
  backlog: 'idle', todo: 'idle', queued: 'idle', pending: 'idle', idle: 'idle',
  in_progress: 'running', in_review: 'needs_approval', running: 'running', active: 'running',
  done: 'done', completed: 'done', passed: 'done',
  blocked: 'needs_approval', needs_approval: 'needs_approval', awaiting_approval: 'needs_approval',
  failed: 'failed', error: 'failed', cancelled: 'failed',
};
function mapStatus(raw) {
  const k = String(raw == null ? '' : raw).trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(STATUS_MAP, k) ? STATUS_MAP[k] : 'idle';
}

function createBridge(opts = {}) {
  const rawUrl = opts.baseUrl || process.env.PAPERCLIP_URL || DEFAULT_URL;
  let base;
  try { base = new URL(rawUrl); } catch (_) { throw new Error('Invalid Paperclip URL'); }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') throw new Error('Invalid Paperclip URL');
  const baseUrl = base.origin + base.pathname.replace(/\/$/, '');
  const timeoutMs = opts.timeoutMs || 5000;
  const endpoints = Object.assign({}, DEFAULT_ENDPOINTS, opts.endpoints || {});
  const token = typeof (opts.token || process.env.PAPERCLIP_TOKEN) === 'string' ? String(opts.token || process.env.PAPERCLIP_TOKEN).trim() : '';
  let companyId = opts.companyId || process.env.PAPERCLIP_COMPANY_ID || '';
  const projectIds = Object.create(null);
  const UUID_RE = /^[0-9a-fA-F-]{8,64}$/;

  function request(method, reqPath, body, tmo) {
    return new Promise((resolve) => {
      let done = false; let hard = null;
      const finish = (v) => { if (!done) { done = true; clearTimeout(hard); resolve(v); } };
      let req;
      try {
        const u = new URL(base.pathname.replace(/\/$/, '') + reqPath, base.origin);
        if (u.origin !== base.origin) return finish({ ok: false, status: 0, error: 'Off-origin endpoint' });
        const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
        const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
        if (payload) headers['Content-Length'] = payload.length;
        if (token && (base.protocol === 'https:' || /^(127\.0\.0\.1|localhost|\[::1\])$/.test(base.hostname))) headers.Authorization = 'Bearer ' + token;
        const lib = base.protocol === 'https:' ? https : http;
        req = lib.request(u, { method, headers, timeout: tmo || timeoutMs }, (res) => {
          const chunks = []; let size = 0;
          res.on('data', (c) => {
            size += c.length;
            if (size > MAX_BODY) { finish({ ok: false, status: res.statusCode || 0, error: 'Response too large' }); req.destroy(); return; }
            chunks.push(c);
          });
          res.on('end', () => {
            const status = res.statusCode || 0;
            let data;
            const txt = Buffer.concat(chunks).toString('utf8');
            if (!txt.trim()) return finish(status >= 200 && status < 300 ? { ok: true, status, data: null } : { ok: false, status, error: 'HTTP ' + status });
            try { data = JSON.parse(txt); }
            catch (_) { return finish({ ok: false, status, error: 'Non-JSON response' }); }
            if (status >= 200 && status < 300) finish({ ok: true, status, data });
            else finish({ ok: false, status, data, error: (data && (data.error || data.message)) || ('HTTP ' + status) });
          });
          res.on('error', (e) => finish({ ok: false, status: res.statusCode || 0, error: e.message }));
        });
        req.on('timeout', () => { finish({ ok: false, status: 0, error: 'Timeout' }); req.destroy(); });
        req.on('error', (e) => finish({ ok: false, status: 0, error: e.message || String(e.code || 'Network error') }));
        hard = setTimeout(() => { finish({ ok: false, status: 0, error: 'Timeout' }); req.destroy(); }, tmo || timeoutMs);
        if (payload) req.write(payload);
        req.end();
      } catch (e) { finish({ ok: false, status: 0, error: e.message }); }
    });
  }

  async function health() {
    const r = await request('GET', endpoints.health, undefined, 2000);
    return r.ok ? { ok: true, url: baseUrl, data: r.data && typeof r.data === 'object' ? { status: r.data.status, version: r.data.version } : r.data } : { ok: false, url: baseUrl, error: r.error };
  }

  async function company() {
    if (companyId) return UUID_RE.test(companyId) ? { ok: true, id: companyId } : { ok: false, error: 'Invalid company id' };
    const r = await request('GET', endpoints.companies);
    if (!r.ok) return { ok: false, error: r.status === 401 || r.status === 403 ? 'Paperclip auth required: set PAPERCLIP_TOKEN (board API key)' : r.error };
    const c = Array.isArray(r.data) ? r.data.find((x) => x && UUID_RE.test(String(x.id))) : null;
    if (!c) return { ok: false, error: 'No Paperclip company found' };
    companyId = String(c.id);
    return { ok: true, id: companyId };
  }
  const cpath = (tpl, c) => tpl.replace(':company', encodeURIComponent(c));

  async function ensureProject(c, projectId) {
    const ck = c + '/' + projectId;
    if (projectIds[ck]) return { ok: true, id: projectIds[ck] };
    const list = await request('GET', cpath(endpoints.projects, c));
    if (!list.ok) return { ok: false, error: list.error };
    const hit = Array.isArray(list.data) ? list.data.find((x) => x && x.name === projectId) : null;
    if (hit && hit.id) { projectIds[ck] = String(hit.id); return { ok: true, id: projectIds[ck] }; }
    const cr = await request('POST', cpath(endpoints.projects, c), { name: projectId });
    if (!cr.ok || !cr.data || !cr.data.id) return { ok: false, error: cr.error || 'Project create failed' };
    projectIds[ck] = String(cr.data.id);
    return { ok: true, id: projectIds[ck] };
  }

  async function submitTask(args) {
    const { projectId, agent, title, prompt, cwd, model, provider } = args || {};
    if (typeof projectId !== 'string' || !/^P-\d+$/.test(projectId)) return { ok: false, error: 'Invalid projectId' };
    if (typeof agent !== 'string' || !AGENT_RE.test(agent)) return { ok: false, error: 'Invalid agent' };
    if (typeof prompt !== 'string' || !prompt.trim()) return { ok: false, error: 'prompt is required' };
    const c = await company(); if (!c.ok) return { ok: false, error: c.error };
    const p = await ensureProject(c.id, projectId); if (!p.ok) return { ok: false, error: p.error };
    // The agent role travels in the title prefix "[agent] title" (Paperclip agents are separate entities).
    const meta = '\n\n---\nquad: agent=' + agent + '; cwd=' + String(cwd || '') + '; provider=' + (provider === 'nvidia' ? 'nvidia' : 'claude') + '; model=' + String(model || '') + '; guardHook=office/guard.js';
    const r = await request('POST', cpath(endpoints.issues, c.id), {
      projectId: p.id, title: ('[' + agent + '] ' + String(title || agent)).slice(0, 200), description: prompt + meta,
    });
    if (!r.ok) return { ok: false, error: r.error };
    const d = r.data || {};
    return { ok: true, taskId: d.id || d.taskId, status: mapStatus(d.status), data: d };
  }

  async function fetchStatuses(projectId) {
    if (typeof projectId !== 'string' || !/^P-\d+$/.test(projectId)) return { ok: false, error: 'Invalid projectId' };
    const c = await company(); if (!c.ok) return { ok: false, error: c.error };
    const p = await ensureProject(c.id, projectId); if (!p.ok) return { ok: false, error: p.error };
    const r = await request('GET', cpath(endpoints.issues, c.id) + '?limit=1000&sortField=created&sortDir=asc');
    if (!r.ok) return { ok: false, error: r.error };
    const d = r.data;
    const list = Array.isArray(d) ? d : (d && Array.isArray(d.issues) ? d.issues : (d && Array.isArray(d.tasks) ? d.tasks : []));
    const byAgent = Object.create(null); const byTask = Object.create(null);
    for (const t of list) {
      if (!t || (t.projectId && String(t.projectId) !== p.id)) continue;
      const m = typeof t.title === 'string' ? /^\[([a-z][a-z0-9-]{1,30})\]/.exec(t.title) : null;
      const agent = m ? m[1] : (typeof t.agent === 'string' ? t.agent : '');
      if (!AGENT_RE.test(agent)) continue;
      const id = t.id || t.taskId;
      const rec = { taskId: id, status: mapStatus(t.status), updatedAt: t.updatedAt || null, error: t.error || null };
      if (id) byTask[id] = rec;
      byAgent[agent] = rec;
    }
    return { ok: true, byAgent, byTask };
  }

  async function approveGate(taskId, decision, note = '') {
    if (typeof taskId !== 'string' || !/^[0-9A-Za-z_-]{1,64}$/.test(taskId)) return { ok: false, error: 'Invalid taskId' };
    if (!['approve', 'edit', 'reject'].includes(decision)) return { ok: false, error: 'Invalid decision' };
    const cleanNote = note == null ? '' : String(note).slice(0, 1000);
    const ap = await request('GET', endpoints.issueApprovals.replace(':id', encodeURIComponent(taskId)));
    if (!ap.ok) return { ok: false, error: ap.error };
    const arr = Array.isArray(ap.data) ? ap.data : [];
    const pend = arr.find((x) => x && /^(pending|revision_requested)$/.test(String(x.status || 'pending')) && /^[0-9A-Za-z_-]{1,64}$/.test(String(x.id)));
    if (!pend) return { ok: false, error: 'No pending Paperclip approval for this task' };
    const action = decision === 'approve' ? 'approve' : decision === 'reject' ? 'reject' : 'request-revision';
    const r = await request('POST', endpoints.approvalAct.replace(':id', encodeURIComponent(String(pend.id))).replace(':action', action), { decisionNote: cleanNote });
    return r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error };
  }

  async function getBudgets() {
    const c = await company(); if (!c.ok) return { ok: false, error: c.error };
    const r = await request('GET', cpath(endpoints.budgets, c.id));
    if (!r.ok) return { ok: false, error: r.error };
    const d = r.data || {};
    return { ok: true, agents: Array.isArray(d.policies) ? d.policies : (Array.isArray(d.agents) ? d.agents : []), pendingApprovals: d.pendingApprovalCount || 0 };
  }

  return { health, submitTask, fetchStatuses, approveGate, getBudgets, baseUrl };
}

module.exports = { createBridge, mapStatus, DEFAULT_URL };
