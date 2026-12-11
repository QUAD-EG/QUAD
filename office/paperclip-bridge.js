'use strict';
// Paperclip bridge: thin HTTP client (Node stdlib only). Never throws on network problems.
const http = require('http');
const https = require('https');
const { URL } = require('url');

const DEFAULT_URL = 'http://127.0.0.1:3100';
const AGENT_RE = /^[a-z][a-z0-9-]{1,30}$/;
const MAX_BODY = 2 * 1024 * 1024;
const DEFAULT_ENDPOINTS = {
  health: '/api/health',
  tasks: '/api/tasks',
  status: '/api/projects/:id/tasks',
  approve: '/api/tasks/:id/approval',
  budgets: '/api/budgets',
};

const STATUS_MAP = {
  todo: 'idle', queued: 'idle', pending: 'idle', idle: 'idle',
  in_progress: 'running', running: 'running', active: 'running',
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
    return r.ok ? { ok: true, url: baseUrl, data: r.data } : { ok: false, url: baseUrl, error: r.error };
  }

  async function submitTask(args) {
    const { projectId, agent, title, prompt, cwd, model } = args || {};
    if (typeof projectId !== 'string' || !/^P-\d+$/.test(projectId)) return { ok: false, error: 'Invalid projectId' };
    if (typeof agent !== 'string' || !AGENT_RE.test(agent)) return { ok: false, error: 'Invalid agent' };
    if (typeof prompt !== 'string' || !prompt.trim()) return { ok: false, error: 'prompt is required' };
    const r = await request('POST', endpoints.tasks, {
      projectId, agent, title: String(title || agent).slice(0, 200), prompt, cwd,
      model: model || null, guardHook: 'office/guard.js',
    });
    if (!r.ok) return { ok: false, error: r.error };
    const d = r.data || {};
    return { ok: true, taskId: d.id || d.taskId, status: mapStatus(d.status), data: d };
  }

  async function fetchStatuses(projectId) {
    if (typeof projectId !== 'string' || !/^P-\d+$/.test(projectId)) return { ok: false, error: 'Invalid projectId' };
    const r = await request('GET', endpoints.status.replace(':id', projectId));
    if (!r.ok) return { ok: false, error: r.error };
    const d = r.data;
    const list = Array.isArray(d) ? d : (d && Array.isArray(d.tasks) ? d.tasks : []);
    const byAgent = Object.create(null); const byTask = Object.create(null);
    for (const t of list) {
      if (!t || typeof t.agent !== 'string' || !AGENT_RE.test(t.agent)) continue;
      if (t.id || t.taskId) byTask[t.id || t.taskId] = { taskId: t.id || t.taskId, status: mapStatus(t.status), updatedAt: t.updatedAt || null, error: t.error || null };
      byAgent[t.agent] = { taskId: t.id || t.taskId, status: mapStatus(t.status), updatedAt: t.updatedAt || null, error: t.error || null };
    }
    return { ok: true, byAgent, byTask };
  }

  async function approveGate(taskId, decision, note = '') {
    if (typeof taskId !== 'string' || !/^[0-9A-Za-z_-]{1,64}$/.test(taskId)) return { ok: false, error: 'Invalid taskId' };
    if (!['approve', 'edit', 'reject'].includes(decision)) return { ok: false, error: 'Invalid decision' };
    const cleanNote = note == null ? '' : String(note).slice(0, 1000);
    const r = await request('POST', endpoints.approve.replace(':id', encodeURIComponent(taskId)), { decision, note: cleanNote });
    return r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error };
  }

  async function getBudgets() {
    const r = await request('GET', endpoints.budgets);
    if (!r.ok) return { ok: false, error: r.error };
    return { ok: true, agents: r.data && Array.isArray(r.data.agents) ? r.data.agents : [] };
  }

  return { health, submitTask, fetchStatuses, approveGate, getBudgets, baseUrl };
}

module.exports = { createBridge, mapStatus, DEFAULT_URL };
