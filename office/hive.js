'use strict';
// The hive: file-based message bus and shared board for the hired agents (Node stdlib only).
//   hive/<id>/{inbox,outbox,memory.md}   per-agent mailbox + private memory
//   hive/tasks.json                      [{id,title,assigneeId,status: todo|doing|blocked|done,...}]
//   hive/blackboard.md                   shared notes (append only)
//   hive/events.jsonl                    append-only event log
// deliver() moves outbox messages into the recipients' inboxes atomically (write temp + rename, then remove the source),
// logs an event and emits `hive_msg` (the server relays it as SSE `event: hive_msg`).
const fs = require('fs');
const path = require('path');

const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const STATUSES = ['todo', 'doing', 'blocked', 'done'];
const idOk = (id) => typeof id === 'string' && id.length <= 40 && ID_RE.test(id);

function atomicWrite(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

function createHive({ ROOT, now = () => new Date().toISOString(), emit = () => {} } = {}) {
  const DIR = path.join(ROOT, 'hive');
  const TASKS = path.join(DIR, 'tasks.json'), BOARD = path.join(DIR, 'blackboard.md'), EVENTS = path.join(DIR, 'events.jsonl');
  const agentDir = (id) => path.join(DIR, id);
  let seq = 0;
  const uid = () => `${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const safeEmit = (ev, data) => { try { emit(ev, data); } catch { /* listener errors never break the hive */ } };

  function ensureAgent(id) {
    if (!idOk(id)) throw new Error('bad agent id');
    fs.mkdirSync(path.join(agentDir(id), 'inbox'), { recursive: true });
    fs.mkdirSync(path.join(agentDir(id), 'outbox'), { recursive: true });
    const mem = path.join(agentDir(id), 'memory.md');
    if (!fs.existsSync(mem)) fs.writeFileSync(mem, `# Memory of ${id}\n`);
    fs.mkdirSync(DIR, { recursive: true });
    if (!fs.existsSync(BOARD)) fs.writeFileSync(BOARD, '# Blackboard\n');
    if (!fs.existsSync(TASKS)) atomicWrite(TASKS, '[]\n');
    return agentDir(id);
  }
  const exists = (id) => idOk(id) && fs.existsSync(path.join(agentDir(id), 'inbox'));

  function logEvent(ev) {
    const rec = Object.assign({ id: uid(), at: now() }, ev);
    fs.mkdirSync(DIR, { recursive: true });
    fs.appendFileSync(EVENTS, JSON.stringify(rec) + '\n');
    return rec;
  }
  function events(limit = 100) {
    try { return fs.readFileSync(EVENTS, 'utf-8').split('\n').filter(Boolean).slice(-limit).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; }
  }

  // ---- messages ----
  // Drop a message into an agent's outbox (what an agent process does); deliver() then routes it.
  function send(from, msg) {
    ensureAgent(from);
    const m = Object.assign({}, msg, { from });
    const file = path.join(agentDir(from), 'outbox', `${Date.now()}-${uid()}.json`);
    atomicWrite(file, JSON.stringify(m, null, 2) + '\n');
    return file;
  }
  function deliverOne(fromId, file) {
    const src = path.join(agentDir(fromId), 'outbox', file);
    let m; try { m = JSON.parse(fs.readFileSync(src, 'utf-8')); } catch { m = null; }
    const to = m && (Array.isArray(m.to) ? m.to : [m.to]).filter((t) => exists(t));
    if (!m || typeof m !== 'object' || !to.length) { // unreadable or no valid recipient: park it, never lose it
      const bad = path.join(agentDir(fromId), 'outbox', '_rejected'); fs.mkdirSync(bad, { recursive: true });
      try { fs.renameSync(src, path.join(bad, file)); } catch { /* gone */ }
      return null;
    }
    const out = Object.assign({}, m, { from: fromId, to, deliveredAt: now() });
    for (const t of to) atomicWrite(path.join(agentDir(t), 'inbox', file.replace(/\.json$/, '') + `-${t}.json`), JSON.stringify(Object.assign({}, out, { to: t }), null, 2) + '\n');
    fs.unlinkSync(src); // only after every recipient copy is safely renamed into place
    const ev = logEvent({ type: 'hive_msg', from: fromId, to, subject: typeof m.subject === 'string' ? m.subject.slice(0, 200) : '' });
    safeEmit('hive_msg', ev);
    return ev;
  }
  function deliver(fromId) {
    const ids = fromId ? [fromId] : (() => { try { return fs.readdirSync(DIR, { withFileTypes: true }).filter((d) => d.isDirectory() && idOk(d.name)).map((d) => d.name); } catch { return []; } })();
    const out = [];
    for (const id of ids) {
      if (!exists(id)) continue;
      let files = []; try { files = fs.readdirSync(path.join(agentDir(id), 'outbox')).filter((f) => f.endsWith('.json')).sort(); } catch { /* none */ }
      for (const f of files) { const ev = deliverOne(id, f); if (ev) out.push(ev); }
    }
    return out;
  }
  function inbox(id) {
    if (!exists(id)) return [];
    try { return fs.readdirSync(path.join(agentDir(id), 'inbox')).filter((f) => f.endsWith('.json')).sort().map((f) => { try { return JSON.parse(fs.readFileSync(path.join(agentDir(id), 'inbox', f), 'utf-8')); } catch { return null; } }).filter(Boolean); } catch { return []; }
  }

  // ---- tasks ----
  function listTasks() { try { const t = JSON.parse(fs.readFileSync(TASKS, 'utf-8')); return Array.isArray(t) ? t : []; } catch { return []; } }
  function createTask({ title, assigneeId = null, detail = '', createdBy = 'coordinator' }) {
    if (typeof title !== 'string' || !title.trim()) throw new Error('task title required');
    if (assigneeId !== null && !exists(assigneeId)) throw new Error('unknown assignee');
    const t = { id: 'T-' + uid(), title: title.trim().slice(0, 200), detail: String(detail || '').slice(0, 4000), assigneeId, status: 'todo', createdBy, createdAt: now(), updatedAt: now() };
    const all = listTasks(); all.push(t); atomicWrite(TASKS, JSON.stringify(all, null, 2) + '\n');
    safeEmit('hive_task', logEvent({ type: 'task_created', taskId: t.id, assigneeId }));
    return t;
  }
  function setTaskStatus(id, status) {
    if (!STATUSES.includes(status)) throw new Error('bad status');
    const all = listTasks(), t = all.find((x) => x.id === id);
    if (!t) throw new Error('unknown task');
    t.status = status; t.updatedAt = now(); atomicWrite(TASKS, JSON.stringify(all, null, 2) + '\n');
    safeEmit('hive_task', logEvent({ type: 'task_status', taskId: id, status }));
    return t;
  }

  function updateTask(id, patch) {
    const all = listTasks(), t = all.find((x) => x.id === id);
    if (!t) throw new Error('unknown task');
    if (patch && patch.assigneeId !== undefined) { if (patch.assigneeId !== null && !exists(patch.assigneeId)) throw new Error('unknown assignee'); t.assigneeId = patch.assigneeId; }
    if (patch && typeof patch.result === 'string') t.result = patch.result.slice(0, 4000);
    t.updatedAt = now(); atomicWrite(TASKS, JSON.stringify(all, null, 2) + '\n');
    return t;
  }
  function removeTask(id) {
    const all = listTasks();
    if (!all.some((x) => x.id === id)) throw new Error('unknown task');
    atomicWrite(TASKS, JSON.stringify(all.filter((x) => x.id !== id), null, 2) + '\n');
    safeEmit('hive_task', logEvent({ type: 'task_removed', taskId: id }));
    return true;
  }

  // ---- blackboard ----
  function appendBlackboard(from, text) {
    fs.mkdirSync(DIR, { recursive: true });
    fs.appendFileSync(BOARD, `\n- [${now()}] ${String(from).slice(0, 40)}: ${String(text).replace(/\s+/g, ' ').slice(0, 2000)}\n`);
    return logEvent({ type: 'blackboard', from });
  }
  const blackboard = () => { try { return fs.readFileSync(BOARD, 'utf-8'); } catch { return ''; } };

  return { DIR, STATUSES, idOk, ensureAgent, exists, send, deliver, inbox, logEvent, events, listTasks, createTask, setTaskStatus, updateTask, removeTask, appendBlackboard, blackboard };
}
module.exports = { createHive, idOk, STATUSES, atomicWrite };
