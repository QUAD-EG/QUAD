'use strict';
// Manager (orchestrator) plans: the owner asks for an idea, the manager researches on the web and
// returns a plan. Nothing is built here. The owner approves or asks for changes; approval only
// marks the plan approved. Build dispatch is a separate step and is not implemented in this file.
const fs = require('fs');
const path = require('path');

const ID_RE = /^[0-9a-z]{8,40}$/;
const STATUSES = ['drafting', 'waiting_approval', 'approved', 'failed'];

function createPlans({ DATA, iso, runOnce, agentBody, say }) {
  const dir = path.join(DATA, 'plans');
  const fileOf = (id) => path.join(dir, id + '.json');

  function save(p) {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = fileOf(p.id) + `.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(p, null, 2), 'utf-8');
    fs.renameSync(tmp, fileOf(p.id));
  }

  function read(id) {
    if (typeof id !== 'string' || !ID_RE.test(id)) return null;
    try { return JSON.parse(fs.readFileSync(fileOf(id), 'utf-8')); } catch { return null; }
  }

  function list() {
    let names = [];
    try { names = fs.readdirSync(dir).filter((f) => /^[0-9a-z]+\.json$/.test(f)); } catch { return []; }
    return names
      .map((f) => read(f.slice(0, -5)))
      .filter(Boolean)
      .map(({ id, request, status, updated_at }) => ({ id, request, status, updated_at }))
      .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  }

  // Plan schema shared with the orchestrator merge prompt.
  const PLAN_SCHEMA = [
    '{"summary_ar": "2-4 lines, Egyptian Arabic", "similar_products": [{"name","url","note"}],',
    ' "features": [{"name_ar","why"}], "screens": ["..."], "timeline_days": 0, "price_egp": null,',
    ' "price_note_ar": "owner sets the final price; null if custom", "risks": ["..."], "questions_for_owner": ["..."]}',
  ].join('\n');

  function parsePlan(text) {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try {
      const o = JSON.parse(text.slice(start, end + 1));
      return o && typeof o === 'object' && !Array.isArray(o) ? o : null;
    } catch { return null; }
  }

  // Meeting: requirements, uiux, architecture and sales each give their view (in parallel, web research allowed),
  // then the orchestrator merges the transcript into one plan. The transcript is kept on the plan.
  const MEETING = ['requirements', 'uiux', 'architecture', 'sales'];
  async function run(p) {
    p.status = 'drafting';
    p.error = null;
    p.updated_at = iso();
    save(p);
    const idea = 'Owner request: ' + p.request + (p.notes ? '\nOwner change notes to address: ' + p.notes : '');
    const research = 'Research similar products on the web first (WebSearch, WebFetch). Then give your view in 5 to 8 short lines. Owner-facing text in Egyptian Arabic.';
    const replies = await Promise.all(MEETING.map((role) => runOnce(
      ['ROLE: meeting ' + role, agentBody(role), research, idea].join('\n\n'),
      { tools: 'WebSearch,WebFetch,Read', timeoutMs: 300000, monRole: role })
      .then((r) => ({ agent: role, ok: r.ok, text: r.ok ? r.text.slice(0, 4000) : 'ERROR: ' + r.err }))));
    p.transcript = replies;
    save(p);
    say('المدير: اجتماع الخطة خلص (' + replies.filter((r) => r.ok).length + ' من ' + MEETING.length + ' ردّوا). بدمج الآراء دلوقتي.');
    const merged = await runOnce(
      ['ROLE: merge', agentBody('orchestrator'),
        'Merge the meeting below into ONE JSON plan with this schema. Reply with JSON only, no prose. Do not write files or send/publish/spend anything.\n' + PLAN_SCHEMA,
        replies.map((r) => '## ' + r.agent + '\n' + r.text).join('\n\n'), idea].join('\n\n'),
      { tools: 'Read', timeoutMs: 300000, monRole: 'orchestrator' });
    const plan = merged.ok ? parsePlan(merged.text) : null;
    if (!plan) {
      p.status = 'failed';
      p.error = merged.ok ? 'manager reply was not a JSON plan' : merged.err;
    } else {
      p.status = 'waiting_approval';
      p.plan = plan;
      p.notes = null;
      say('المدير: الخطة جاهزة وفي انتظار موافقتك.');
    }
    p.updated_at = iso();
    save(p);
    return p;
  }

  function create(request) {
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const p = { id, request, status: 'drafting', plan: null, notes: null, error: null, created_at: iso(), updated_at: iso() };
    save(p);
    // Runs in the background; the caller polls GET /api/plans/:id.
    run(p).catch((e) => { p.status = 'failed'; p.error = e.message; p.updated_at = iso(); save(p); });
    return p;
  }

  // action: 'approve' (plan must be waiting_approval) or 'edit' (sends notes back to the manager).
  function decide(id, action, notes) {
    const p = read(id);
    if (!p) return [null, 404, 'plan not found'];
    if (p.status !== 'waiting_approval') return [null, 409, `plan is ${p.status}, not waiting for approval`];
    if (action === 'approve') {
      p.status = 'approved';
      p.approved_at = iso();
      p.updated_at = p.approved_at;
      save(p);
      return [p, 200, null];
    }
    if (action === 'edit') {
      if (typeof notes !== 'string' || notes.trim().length < 3) return [null, 400, 'notes are required for an edit'];
      p.notes = notes.trim().slice(0, 4000);
      run(p).catch((e) => { p.status = 'failed'; p.error = e.message; p.updated_at = iso(); save(p); });
      return [p, 202, null];
    }
    return [null, 400, 'action must be approve or edit'];
  }

  const fbFile = () => path.join(DATA, 'feedback.jsonl');
  function addFeedback(text) {
    const rec = { text: text.trim().slice(0, 2000), at: iso() };
    fs.mkdirSync(DATA, { recursive: true });
    fs.appendFileSync(fbFile(), JSON.stringify(rec) + '\n', 'utf-8');
    return rec;
  }
  function listFeedback() {
    try {
      return fs.readFileSync(fbFile(), 'utf-8').split('\n').filter(Boolean).slice(-200).map((l) => JSON.parse(l));
    } catch { return []; }
  }

  // Task board: one task per approved plan feature. Status changes come from the owner or, later, from agent runs.
  const tasksFile = () => path.join(DATA, 'tasks.json');
  const TASK_STATUSES = ['queued', 'running', 'done', 'failed'];
  function readTasks() { try { return JSON.parse(fs.readFileSync(tasksFile(), 'utf-8')); } catch { return []; } }
  function writeTasks(ts) { fs.mkdirSync(DATA, { recursive: true }); const tmp = tasksFile() + `.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`; fs.writeFileSync(tmp, JSON.stringify(ts, null, 2), 'utf-8'); fs.renameSync(tmp, tasksFile()); }
  function createTasks(planId) {
    const p = read(planId);
    if (!p) return [null, 404, 'plan not found'];
    if (p.status !== 'approved') return [null, 409, 'only an approved plan can create tasks'];
    const all = readTasks();
    if (all.some((t) => t.plan_id === planId)) return [all.filter((t) => t.plan_id === planId), 200, null];
    const feats = Array.isArray(p.plan && p.plan.features) ? p.plan.features : [];
    if (!feats.length) return [null, 400, 'the plan has no features to turn into tasks'];
    const at = iso();
    const made = feats.slice(0, 50).map((f, i) => ({
      id: planId + '-' + (i + 1), plan_id: planId, title: String(f.name_ar || f.name || 'ميزة ' + (i + 1)).slice(0, 200),
      why: String(f.why || '').slice(0, 500), owner: 'orchestrator', status: 'queued', created_at: at, updated_at: at, log: [],
    }));
    writeTasks(all.concat(made));
    return [made, 201, null];
  }
  function listTasks(planId) {
    const all = readTasks();
    return planId ? all.filter((t) => t.plan_id === planId) : all;
  }
  function setTask(id, status, note) {
    if (!TASK_STATUSES.includes(status)) return [null, 400, 'status must be queued, running, done or failed'];
    const all = readTasks();
    const t = all.find((x) => x.id === id);
    if (!t) return [null, 404, 'task not found'];
    t.status = status; t.updated_at = iso();
    t.log = (t.log || []).concat([{ at: t.updated_at, status, note: String(note || '').slice(0, 500) }]).slice(-50);
    writeTasks(all);
    return [t, 200, null];
  }

  return { create, list, read, decide, addFeedback, listFeedback, createTasks, listTasks, setTask, STATUSES };
}

module.exports = { createPlans };
