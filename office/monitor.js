'use strict';
// Live agent monitor (Node stdlib only): tracks running agent runs in memory, keeps a capped ring buffer of output lines,
// fans events out to SSE subscribers and carries the owner's controls (stop now, stop after step, steering note).
const crypto = require('crypto');

const MAX_LINES = 300;
const MAX_LINE_LEN = 600;
const MAX_NOTE = 1000;
const MAX_SUBS = 20;
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').slice(0, n);

function createMonitor({ now = () => Date.now(), hideText = (role) => role === 'finance' } = {}) {
  const runs = new Map(); // runId -> run (active)
  const last = new Map(); // role -> last finished (or active) run
  const ctl = new Map(); // role -> { stopAfterStep, steeringNote }
  const subs = new Set();
  const ctlOf = (role) => { if (!ctl.has(role)) ctl.set(role, { stopAfterStep: false, steeringNote: '' }); return ctl.get(role); };
  const emit = (ev) => { for (const fn of Array.from(subs)) { try { fn(ev); } catch { subs.delete(fn); } } };
  const pub = (r) => ({ runId: r.runId, projectId: r.projectId, role: r.role, model: r.model, provider: r.provider, status: r.status, startedAt: r.startedAt, finishedAt: r.finishedAt || null, tokensIn: r.tokensIn, tokensOut: r.tokensOut, costUsd: r.costUsd, stopAfterStep: ctlOf(r.role).stopAfterStep, steeringNote: ctlOf(r.role).steeringNote });

  function pushLine(runId, kind, text) {
    const r = runs.get(runId) || Array.from(last.values()).find((x) => x.runId === runId); if (!r) return false;
    const line = { t: now(), kind: kind === 'tool' || kind === 'sys' || kind === 'err' ? kind : 'text', text: hideText(r.role) && kind === 'text' ? '[مخفي]' : clean(text, MAX_LINE_LEN) };
    r.lines.push(line); if (r.lines.length > MAX_LINES) r.lines.splice(0, r.lines.length - MAX_LINES);
    emit({ type: 'line', runId, role: r.role, line });
    return true;
  }

  function begin({ projectId = '', role, model = '', provider = 'claude' } = {}) {
    const runId = crypto.randomBytes(6).toString('hex');
    const ac = new AbortController();
    const r = { runId, projectId: clean(projectId, 40), role, model: clean(model, 40), provider: clean(provider, 40), status: 'running', startedAt: now(), tokensIn: 0, tokensOut: 0, costUsd: 0, lines: [], ac };
    runs.set(runId, r); last.set(role, r);
    let pend = '';
    const flush = () => { if (pend.trim()) pushLine(runId, 'text', pend); pend = ''; };
    const onDelta = (e) => {
      if (!e) return;
      if (e.type === 'tool') { flush(); pushLine(runId, 'tool', '▶ ' + e.tool); return; }
      if (e.type === 'delta' && typeof e.text === 'string') {
        pend += e.text; let i;
        while ((i = pend.indexOf('\n')) >= 0) { const l = pend.slice(0, i); pend = pend.slice(i + 1); if (l.trim()) pushLine(runId, 'text', l); }
        if (pend.length > MAX_LINE_LEN) flush();
      }
    };
    r.flush = flush;
    emit({ type: 'start', run: pub(r) });
    return { runId, signal: ac.signal, onDelta };
  }

  function finish(runId, res = {}) {
    const r = runs.get(runId); if (!r) return null;
    if (r.flush) r.flush();
    r.status = res.stopped ? 'stopped' : res.ok ? 'done' : 'failed';
    r.finishedAt = now();
    if (Number.isFinite(res.tokensIn)) r.tokensIn = res.tokensIn;
    if (Number.isFinite(res.tokensOut)) r.tokensOut = res.tokensOut;
    if (Number.isFinite(res.costUsd)) r.costUsd = res.costUsd;
    if (!res.ok && !res.stopped && res.err) pushLine(runId, 'err', String(res.err).slice(0, 300));
    runs.delete(runId);
    emit({ type: 'end', run: pub(r) });
    return pub(r);
  }

  function activeOf(role) { return Array.from(runs.values()).filter((r) => r.role === role); }
  function stop(role) {
    const act = activeOf(role);
    for (const r of act) { pushLine(r.runId, 'sys', 'إيقاف فوري بطلب المالك'); r.status = 'stopping'; try { r.ac.abort(); } catch { /* gone */ } }
    return act.length;
  }
  function setStopAfterStep(role, on) { ctlOf(role).stopAfterStep = on === true; emit({ type: 'state', role, stopAfterStep: ctlOf(role).stopAfterStep, steeringNote: ctlOf(role).steeringNote }); return ctlOf(role).stopAfterStep; }
  function steer(role, note) { ctlOf(role).steeringNote = clean(note, MAX_NOTE).replace(/\s+/g, ' ').trim(); emit({ type: 'state', role, stopAfterStep: ctlOf(role).stopAfterStep, steeringNote: ctlOf(role).steeringNote }); return ctlOf(role).steeringNote; }
  function takeSteering(role) { const c = ctlOf(role), n = c.steeringNote; if (n) { c.steeringNote = ''; emit({ type: 'state', role, stopAfterStep: c.stopAfterStep, steeringNote: '' }); } return n; }
  function takeStopAfter(role) { const c = ctlOf(role), v = c.stopAfterStep; if (v) { c.stopAfterStep = false; emit({ type: 'state', role, stopAfterStep: false, steeringNote: c.steeringNote }); } return v; }

  function subscribe(fn) { if (subs.size >= MAX_SUBS) return null; subs.add(fn); return () => subs.delete(fn); }
  function summary(roles) {
    return roles.map((role) => {
      const act = activeOf(role), l = act[0] || last.get(role) || null;
      return { role, status: act.length ? 'running' : l ? l.status : 'idle', active: act.length, last: l ? pub(l) : null, stopAfterStep: ctlOf(role).stopAfterStep, steeringNote: ctlOf(role).steeringNote };
    });
  }
  function lines(role) { const l = activeOf(role)[0] || last.get(role); return l ? l.lines.slice() : []; }
  return { begin, pushLine, finish, stop, setStopAfterStep, steer, takeSteering, takeStopAfter, subscribe, summary, lines, MAX_LINES, MAX_NOTE, MAX_SUBS, subscriberCount: () => subs.size };
}
module.exports = { createMonitor, MAX_LINES, MAX_NOTE };
