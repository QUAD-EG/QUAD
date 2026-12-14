'use strict';
// Project board: the office's own coordination layer (no model calls, stdlib only).
// - parseNote/triage: direct handoff notes carry an optional speech-act header (act, hops, needs_human). A reply chain that
//   goes past MAX_HOPS, a refusal, or an explicit needs_human is escalated to the project's owner agent instead of looping.
// - renderBoard: one shared board.md per project, written ONLY by the office (single scribe), read by every employee.
// - flowMermaid: the company flow as Mermaid text (rendered by static/flow.js, also usable in any Mermaid viewer).
// Design inspired by general multi-agent patterns (blackboard, mailbox, supervisor); no third-party code or text is reused.

const MAX_HOPS = 3;
const ACTS = ['request', 'inform', 'propose', 'query', 'agree', 'refuse', 'done'];

function parseNote(text) {
  const out = { act: 'inform', hops: 0, needs_human: false, subject: '' };
  if (typeof text !== 'string') return out;
  for (const ln of text.slice(0, 800).split(/\r?\n/).slice(0, 8)) {
    const m = /^(act|hops|needs_human|subject)\s*:\s*(.{0,120})$/i.exec(ln.trim());
    if (!m) continue;
    const k = m[1].toLowerCase(), v = m[2].trim();
    if (k === 'act') out.act = ACTS.includes(v.toLowerCase()) ? v.toLowerCase() : 'inform';
    else if (k === 'hops') { const n = parseInt(v, 10); out.hops = Number.isFinite(n) ? Math.max(0, Math.min(99, n)) : 0; }
    else if (k === 'needs_human') out.needs_human = /^(true|yes|1)$/i.test(v);
    else out.subject = v.replace(/[\r\n<>`]/g, ' ').slice(0, 100);
  }
  return out;
}

// notes: [{ from, to, file, act, hops, needs_human }]  ->  [{ key, from, to, file, reason }]
function triage(notes) {
  const out = [];
  for (const n of Array.isArray(notes) ? notes : []) {
    let reason = null;
    if (n.needs_human) reason = 'الموظف طلب قرار بشري';
    else if (n.hops > MAX_HOPS) reason = `الرد رجع بين الموظفين أكتر من ${MAX_HOPS} مرات`;
    else if (n.act === 'refuse') reason = 'موظف رفض طلب زميله';
    if (reason) out.push({ key: `${n.file}#${n.hops}#${n.act}`, from: n.from, to: n.to, file: n.file, reason });
  }
  return out;
}

const cell = (v) => String(v == null ? '' : v).replace(/[|\r\n]/g, ' ').slice(0, 80);

function renderBoard(s, notes, stageDefs) {
  const rows = Array.isArray(s.stages) ? s.stages : [];
  const L = [`# Project board ${cell(s.project_id)}`, '', 'Written by the office only (single scribe). Read it before you start; never edit it. No prices or secrets here.', '',
    `- state: ${cell(s.state)}`, `- owner agent: ${cell(s.owner_agent)}`, `- running in parallel now: ${(s.parallel || []).map(cell).join(', ') || 'none'}`, '',
    '## Task ledger', '', '| stage | agent | depends on | status | fix loops | started | finished |', '|---|---|---|---|---|---|---|'];
  for (const d of stageDefs) {
    const r = rows.find((x) => x.name === d.name) || {};
    L.push(`| ${cell(d.name)} | ${cell(d.agent)} | ${cell(d.deps.join(', ') || '-')} | ${cell(r.status || 'pending')} | ${cell(r.loops || 0)} | ${cell(r.started_at || '-')} | ${cell(r.finished_at || '-')} |`);
  }
  L.push('', '## Direct handoffs', '');
  if (!notes.length) L.push('none yet');
  for (const n of notes) L.push(`- ${cell(n.from)} -> ${cell(n.to)}: ${cell(n.file)} (act ${cell(n.act)}, hops ${cell(n.hops)}${n.needs_human ? ', needs human' : ''})`);
  const esc = Array.isArray(s.escalations) ? s.escalations : [];
  L.push('', '## Escalated to the owner agent', '');
  if (!esc.length) L.push('none');
  for (const e of esc) L.push(`- ${cell(e.from)} -> ${cell(e.to)}: ${cell(e.reason)}`);
  return L.join('\n') + '\n';
}

// Mermaid flowchart of the company flow. `stageDefs` = STAGES; gates are drawn as diamonds; fix loops and the owner agent are shown.
function flowMermaid(stageDefs, owner) {
  const id = (n) => 's_' + n.replace(/[^a-z0-9]/gi, '_');
  const L = ['flowchart TD', '  client(["Client request via owner"])'];
  for (const d of stageDefs) L.push(d.gate ? `  ${id(d.name)}{"${d.name}<br/>${d.agent} + owner gate"}` : `  ${id(d.name)}["${d.name}<br/>${d.agent}"]`);
  L.push(`  ownerAgent(["Owner agent: ${owner || 'orchestrator'}<br/>announces waves, gates, loops"])`, '  board[("board.md + handoff notes")]', '  done(["Delivered"])');
  for (const d of stageDefs) {
    if (!d.deps.length) L.push(`  client --> ${id(d.name)}`);
    for (const p of d.deps) L.push(`  ${id(p)} --> ${id(d.name)}`);
  }
  L.push(`  ${id('monitoring')} --> done`);
  L.push(`  ${id('review')} -. "fix loop (max 2 each, 3 total)" .-> ${id('backend')}`, `  ${id('qa')} -. "fix loop" .-> ${id('frontend')}`);
  L.push('  ownerAgent -.-> board', `  ${id('backend')} -.-> board`, `  ${id('frontend')} -.-> board`, `  board -. "hops over ${MAX_HOPS} / refuse / needs_human" .-> ownerAgent`);
  return L.join('\n');
}

module.exports = { MAX_HOPS, ACTS, parseNote, triage, renderBoard, flowMermaid };
