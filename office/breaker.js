'use strict';
// Circuit breaker + per-agent daily token/USD caps (Node stdlib only). State lives in one JSON file written atomically.
// beforeRun(role) -> {allowed} | {allowed:false, reason:'circuit_open'|'budget_exceeded'}; daily counters reset at UTC midnight.
// Limits per agent (maxErrorsInWindow, maxDailyTokens, maxDailyUsd) override the defaults and persist in the same file (office/data/limits.json).
// An open circuit stays open (the agent is paused) until the owner resets it; reset(role, {usage:true}) also clears today's spend.
const fs = require('fs');
const path = require('path');

const DEFAULTS = { maxErrorsInWindow: 3, windowMs: 600000, maxDailyTokens: 500000, maxDailyUsd: 5.0 };
const num = (v, min, max) => (Number.isFinite(v) && v >= min && v <= max ? v : undefined);

function createBreaker({ file, now = () => Date.now(), notify = () => {} } = {}) {
  if (!file) throw new Error('file required');
  let st = null;
  const day = () => new Date(now()).toISOString().slice(0, 10);
  function load() {
    if (st) return st;
    let raw = null; try { raw = JSON.parse(fs.readFileSync(file, 'utf-8')); } catch { raw = null; }
    const o = raw && typeof raw === 'object' ? raw : {};
    st = { defaults: Object.assign({}, DEFAULTS, o.defaults && typeof o.defaults === 'object' ? o.defaults : {}), agents: o.agents && typeof o.agents === 'object' ? o.agents : {}, usage: o.usage && typeof o.usage === 'object' ? o.usage : {} };
    return st;
  }
  function save() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(load(), null, 2) + '\n'); fs.renameSync(tmp, file);
  }
  function usage(role) {
    const s = load(), d = day();
    let u = s.usage[role];
    if (!u || typeof u !== 'object') u = s.usage[role] = { day: d, tokens: 0, usd: 0, failures: [], circuitOpen: false, openedAt: null, lastError: '' };
    if (!Array.isArray(u.failures)) u.failures = [];
    if (u.day !== d) { u.day = d; u.tokens = 0; u.usd = 0; }
    return u;
  }
  const pick = (a, d, k) => (a[k] != null ? a[k] : d[k]);
  const limitsOf = (role) => { const s = load(), a = s.agents[role] || {}, d = s.defaults; return { maxDailyTokens: pick(a, d, 'maxDailyTokens'), maxDailyUsd: pick(a, d, 'maxDailyUsd'), maxErrorsInWindow: pick(a, d, 'maxErrorsInWindow'), windowMs: d.windowMs }; };

  function beforeRun(role) {
    const u = usage(role), a = load().agents[role] || {}, l = limitsOf(role);
    if (u.circuitOpen || (Number.isFinite(a.pausedUntil) && a.pausedUntil > now())) return { allowed: false, reason: 'circuit_open' };
    if (u.tokens >= l.maxDailyTokens || u.usd >= l.maxDailyUsd) return { allowed: false, reason: 'budget_exceeded' };
    return { allowed: true };
  }
  function recordSuccess(role, { tokensIn = 0, tokensOut = 0, costUsd = 0 } = {}) {
    const u = usage(role);
    u.tokens += (Number(tokensIn) || 0) + (Number(tokensOut) || 0); u.usd = Math.round((u.usd + (Number(costUsd) || 0)) * 1e6) / 1e6;
    u.failures = []; save();
  }
  function recordFailure(role, err, { tokens = 0, costUsd = 0 } = {}) {
    const u = usage(role), t = now(), l = limitsOf(role);
    u.tokens += Number(tokens) || 0; u.usd = Math.round((u.usd + (Number(costUsd) || 0)) * 1e6) / 1e6;
    u.failures = u.failures.filter((x) => t - x < l.windowMs); u.failures.push(t);
    u.lastError = String(err && err.message ? err.message : err || '').replace(/\s+/g, ' ').slice(0, 200);
    let tripped = false;
    if (!u.circuitOpen && u.failures.length >= l.maxErrorsInWindow) { u.circuitOpen = true; u.openedAt = t; tripped = true; }
    save();
    if (tripped) { try { notify({ event: 'fail', projectId: '-', stage: role, agent: role, reason: `قاطع التكلفة اتفتح للموظف ${role} بعد ${u.failures.length} أخطاء. الشغل متوقف لحد ما تعيد الضبط.` }); } catch { /* best effort */ } }
    return { tripped };
  }
  function reset(role, { usage: clearUsage = false } = {}) {
    const u = usage(role); u.circuitOpen = false; u.openedAt = null; u.failures = []; u.lastError = '';
    if (clearUsage === true) { u.tokens = 0; u.usd = 0; }
    const a = load().agents[role]; if (a) delete a.pausedUntil; save(); return true;
  }
  // Only valid numbers are stored (others ignored); returns the effective limits.
  function setLimits(role, { maxDailyTokens, maxDailyUsd, maxErrorsInWindow } = {}) {
    const s = load(), a = s.agents[role] || (s.agents[role] = {});
    const t = num(maxDailyTokens, 0, 1e10), usd = num(maxDailyUsd, 0, 1e6), e = Number.isInteger(maxErrorsInWindow) ? num(maxErrorsInWindow, 1, 100) : undefined;
    if (t !== undefined) a.maxDailyTokens = t; if (usd !== undefined) a.maxDailyUsd = usd; if (e !== undefined) a.maxErrorsInWindow = e;
    save(); return limitsOf(role);
  }
  function status(role) {
    const u = usage(role), l = limitsOf(role), b = beforeRun(role);
    return { circuitOpen: !!u.circuitOpen, paused: !b.allowed, reason: b.allowed ? null : b.reason, failures: u.failures.length, lastError: u.lastError || '', tokensToday: u.tokens, usdToday: u.usd, maxDailyTokens: l.maxDailyTokens, maxDailyUsd: l.maxDailyUsd, maxErrorsInWindow: l.maxErrorsInWindow };
  }
  return { beforeRun, recordSuccess, recordFailure, reset, setLimits, status, limitsOf, DEFAULTS };
}
module.exports = { createBreaker, DEFAULTS };
