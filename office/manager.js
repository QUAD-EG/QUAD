'use strict';
// Manager layer of the office: the manager chat's natural-language actions, meetings as group chats,
// meeting minutes, and the manager's task list. Pure logic with injected helpers (see createManager),
// so tests can stub the Claude run. Every write stays inside office/data/ or projects/.
const fs = require('fs');
const path = require('path');

const WEB_TOOLS = 'Read,Glob,Grep,WebSearch,WebFetch';
const ACTION_TYPES = ['create_project', 'start_project', 'create_meeting', 'assign_task', 'set_task_status', 'post_team', 'end_meeting', 'add_constraints', 'install_skill', 'remove_skill', 'self_improve'];
const TASK_STATUS = ['open', 'doing', 'done'];
// Same screening as the pipeline: forbidden work is refused before any project folder is created.
const FORBIDDEN_RE = /forex|فوركس|trading|تداول|\bcfd\b|crypto|كريبتو|casino|كازينو|قمار|مراهن|betting|lottery|يانصيب|\briba\b|ربا|خمر|alcohol|pork|لحم خنزير|adult|إباحي/i;

const idOk = (s) => typeof s === 'string' && /^[0-9A-Za-z]{1,40}$/.test(s);
const txt = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const stamp = () => new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14) + Math.random().toString(36).slice(2, 7);
// Arabic (UTF-8) patterns for ending a meeting by words; NEG_RE vetoes negations.
const END_RE = /(خلص(نا)?|انهي|أنهي|إنهاء|انهاء|اقفل|أقفل|قفل|نهي).{0,15}(الاجتماع|الميتنج|الاجتماعات)|(الاجتماع|الميتنج).{0,15}(خلص|انتهى|انتهي|اتقفل)|end the meeting|end meeting/i;
const NEG_RE = /(متقفل|مت?نهي|ماتقفل|متخلص|مش عاوز|مش عايز|لا تنه|don'?t|do not|not yet|لسه)/i;
const HIST_KEEP = 60, HIST_MSG = 1200;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const isObj = (o) => o && typeof o === 'object' && !Array.isArray(o);
function tryObj(s) { try { const o = JSON.parse(s); return isObj(o) ? o : null; } catch { return null; } }
// Index just past the JSON object that starts at s[i] (string/escape aware), or -1.
function balancedEnd(s, i) {
  let depth = 0, inStr = false;
  for (let k = i; k < s.length; k++) {
    const c = s[k];
    if (inStr) { if (c === '\\') k++; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true; else if (c === '{') depth++; else if (c === '}' && --depth === 0) return k + 1;
  }
  return -1;
}
// Strict extractor: a ```json fence first, then the whole text, then the first balanced {...} that really parses.
// Braces in prose ("use {x} here") are skipped instead of breaking the turn.
function parseJsonObj(raw, wantKey) {
  const s = String(raw || '');
  const ok = (o) => o && (!wantKey || (Array.isArray(wantKey) ? wantKey : [wantKey]).some((k) => k in o));
  for (const m of s.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) { const o = tryObj(m[1].trim()); if (ok(o)) return o; }
  const whole = tryObj(s.trim()); if (ok(whole)) return whole;
  for (let i = s.indexOf('{'); i >= 0; i = s.indexOf('{', i + 1)) {
    const e = balancedEnd(s, i); if (e < 0) continue;
    const o = tryObj(s.slice(i, e)); if (ok(o)) return o;
  }
  return null;
}

// Splits the manager's reply into the visible text and the last ```actions block.
function splitActions(raw) {
  const s = String(raw || '');
  const blocks = [...s.matchAll(/```actions\s*([\s\S]*?)```/g)];
  const body = s.replace(/```actions[\s\S]*?```/g, '').trim().slice(0, 3000);
  if (!blocks.length) return { body, actions: [], bad: false };
  try {
    const a = JSON.parse(blocks[blocks.length - 1][1].trim());
    return { body, actions: Array.isArray(a) ? a.slice(0, 10) : [], bad: !Array.isArray(a) };
  } catch { return { body, actions: [], bad: true }; }
}

const ACTIONS_HELP = 'End with ONE block: ```actions [{"type":"create_project","title":"..","request":"full brief","meeting":"<closed meeting id, optional: its minutes become binding constraints>"},{"type":"add_constraints","project":"P-001","meeting":"<meeting id>"},{"type":"start_project","id":"P-001"},{"type":"create_meeting","title":"..","attendees":["backend"]},{"type":"assign_task","owner":"backend","task":"..","project":"P-001","due":"2026-12-12"},{"type":"set_task_status","id":"..","status":"done"},{"type":"post_team","text":".."},{"type":"end_meeting","id":".."},{"type":"self_improve","project":"P-001","stage":"backend","note":"what keeps failing"}] ``` Only whitelisted types, only listed ids, nothing forbidden (trading/forex, gambling, riba, alcohol, pork, adult). Never send/publish/spend/create accounts.';

function createManager(deps) {
  const { DATA, PROJECTS, iso, runOnce, agentIds, agentInfo, chatRead, chatAppend, say, projectList } = deps;
  const pipeline = () => deps.pipeline || null; // wired by the server after construction
  const skills = () => deps.skills || null;
  const meetPath = (id) => path.join(DATA, 'meetings', id + '.json');
  const chName = (id) => 'meet-' + id;
  const tasksPath = () => path.join(DATA, 'manager-tasks.json');
  const titleOf = (id) => { const a = agentInfo().find((x) => x.id === id); return a ? a.title : id; };
  const logLines = (ch) => {
    const msgs = chatRead(ch).slice(-30);
    let lastAtt = -1; msgs.forEach((m, i) => { if (m.from === 'owner' && Array.isArray(m.attachments) && m.attachments.length) lastAtt = i; });
    return msgs.map((m, i) => `${m.from}: ${String(m.text || '').slice(0, 1500)}${i === lastAtt && deps.attachText ? '\n' + deps.attachText(ch, m) : ''}`).join('\n');
  };

  function writeAtomic(file, data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + `.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  }

  // ---- meetings ----
  function readMeeting(id) {
    if (!idOk(id)) return null;
    try { const m = JSON.parse(fs.readFileSync(meetPath(id), 'utf-8')); return m && typeof m === 'object' ? m : null; } catch { return null; }
  }
  function writeMeeting(m) { writeAtomic(meetPath(m.id), JSON.stringify(m, null, 2) + '\n'); }

  function createMeeting(title, attendees) {
    const t = txt(title, 200);
    if (!t) return { ok: false, err: 'عنوان الاجتماع مطلوب' };
    const ids = agentIds();
    const att = [...new Set((Array.isArray(attendees) ? attendees : []).filter((a) => ids.includes(a)))];
    if (!att.length) return { ok: false, err: 'لازم تختار موظف واحد على الأقل' };
    const m = { id: stamp(), title: t, attendees: att, status: 'open', at: iso(), closed_at: null, minutes: null };
    writeMeeting(m);
    chatAppend(chName(m.id), 'system', `اتفتح الاجتماع: ${t}`);
    return { ok: true, meeting: m };
  }

  // Who did the owner address in his last message? Matches an attendee id or Arabic title.
  function addressed(m, text) {
    const t = String(text || '').toLowerCase();
    return m.attendees.filter((a) => {
      const ti = titleOf(a).toLowerCase();
      return new RegExp('(^|[^a-z0-9-])' + a.toLowerCase().replace(/[^a-z0-9-]/g, '') + '($|[^a-z0-9-])').test(t) || (ti && ti !== a.toLowerCase() && t.includes(ti)) ||
        (ti.split(/\s+/).filter((w) => w.length > 3).some((w) => t.includes(w)));
    });
  }
  const isEndWords = (t) => END_RE.test(String(t || '')) && !NEG_RE.test(String(t || ''));

  async function replyMeeting(id) {
    const m = readMeeting(id);
    if (!m) return 'الاجتماع مش موجود';
    if (m.status !== 'open') return null;
    const log = chatRead(chName(id));
    const last = [...log].reverse().find((x) => x.from === 'owner');
    if (last && isEndWords(last.text)) {
      const r = await endMeeting(id);
      chatAppend(chName(id), 'system', r.ok ? '✔ الاجتماع اتقفل والمحضر اتكتب' : '✖ ' + r.err);
      return r.ok ? null : r.err;
    }
    const who = last ? addressed(m, last.text) : [];
    const people = m.attendees.map((a) => `${a}: ${titleOf(a)}`).join('\n');
    const rule = who.length
      ? `The owner addressed ONLY: ${who.join(', ')}. Only these ids may reply. Nobody else speaks.`
      : 'The owner addressed the group. Only the 1-3 people most relevant to his message reply, briefly; the rest stay silent. Never more than 3 replies.';
    const prompt = [
      'MEETING MODE. You write the next replies in a group chat in the QUAD office.',
      'Participants: the owner (Amr, from "owner") and these employees (use the id as "from"):',
      people, '',
      rule, 'Each replying employee answers in character, in Egyptian Arabic, 1-3 short sentences, grounded in the chat. Use only the listed ids.',
      'You may check the web (WebSearch/WebFetch) when a fact is needed. Do not write files, do not send or publish anything, do not approve money.',
      'If the owner orders internal work (create a project, assign a task, post to team, add the meeting minutes as constraints to a project...), add it in "actions" with the same action types as the manager chat. ' + ACTIONS_HELP.replace(/End with ONE block: ```actions /, 'Put them as a JSON array in "actions": ').replace(/ ``` Only/, ' Only'),
      'Reply ONLY with JSON: {"replies":[{"from":"<id>","text":"..."}],"actions":[]}', '',
      ctxLine(), 'Chat so far:', logLines(chName(id)), '', 'Replies:',
    ].join('\n');
    const r = await runOnce(prompt, { tools: WEB_TOOLS, timeoutMs: 150000, maxTurns: 8, model: 'sonnet' });
    if (!r.ok) return r.err;
    const o = parseJsonObj(r.text, ['replies', 'actions']);
    if (!o || (!Array.isArray(o.replies) && !Array.isArray(o.actions))) return 'رد الاجتماع ما اتقراش';
    let n = 0;
    for (const x of (Array.isArray(o.replies) ? o.replies : [])) {
      if (!x || typeof x !== 'object' || n >= 3) continue;
      const t = txt(x.text, 1000);
      if (!m.attendees.includes(x.from) || !t) continue;
      if (who.length && !who.includes(x.from)) continue; // only the addressed people may speak
      chatAppend(chName(id), x.from, t); n++;
    }
    for (const a of (Array.isArray(o.actions) ? o.actions.slice(0, 10) : [])) chatAppend(chName(id), 'system', await execAction(a, chName(id)));
    return null;
  }

  // Long meetings must not overflow the model context: last HIST_KEEP messages in full (each capped), older ones reduced to a short summary.
  function minutesHistory(log) {
    const keep = log.slice(-HIST_KEEP), older = log.slice(0, Math.max(0, log.length - HIST_KEEP));
    const line = (x) => `${x.from}: ${String(x.text || '').slice(0, HIST_MSG)}`;
    const out = [];
    if (older.length) {
      const owner = older.filter((x) => x.from === 'owner').slice(-10).map((x) => '- ' + String(x.text || '').slice(0, 200));
      out.push(`[Summary of ${older.length} earlier messages, omitted for length. Speakers: ${[...new Set(older.map((x) => x.from))].join(', ')}. Owner points from that part:`, ...owner, ']');
    }
    return out.concat(keep.map(line)).join('\n');
  }

  async function endMeeting(id) {
    const m = readMeeting(id);
    if (!m) return { ok: false, code: 404, err: 'الاجتماع مش موجود' };
    if (m.status === 'closed') return { ok: true, meeting: m };
    const prompt = [
      'MEETING MINUTES. Write the minutes of this meeting in Egyptian Arabic. Attendee ids: ' + m.attendees.join(', ') + '.',
      'Reply ONLY with JSON: {"summary":"...","decisions":["..."],"tasks":[{"owner":"<attendee id>","task":"...","due":"YYYY-MM-DD or empty"}]}',
      'Only list tasks that were actually agreed in the chat. Do not invent owners.', '',
      'Chat:', minutesHistory(chatRead(chName(id))),
    ].join('\n');
    const r = await runOnce(prompt, { tools: 'Read', timeoutMs: 150000, maxTurns: 4, model: 'sonnet' });
    if (!r.ok) return { ok: false, code: 502, err: 'المحضر ما اتكتبش: ' + r.err };
    const o = parseJsonObj(r.text, ['summary', 'decisions', 'tasks']);
    if (!o) return { ok: false, code: 502, err: 'المحضر ما اتقراش، جرّب تاني' };
    const decisions = (Array.isArray(o.decisions) ? o.decisions : []).map((d) => txt(String(d), 300)).filter(Boolean).slice(0, 20);
    const tasks = (Array.isArray(o.tasks) ? o.tasks : [])
      .filter((t) => t && m.attendees.includes(t.owner) && txt(t.task, 300))
      .slice(0, 30)
      .map((t) => ({ owner: t.owner, task: txt(t.task, 300), due: DATE_RE.test(t.due || '') ? t.due : null }));
    const summary = txt(o.summary, 1000);
    m.minutes = { summary, decisions, tasks, written_at: iso() };
    m.status = 'closed';
    m.closed_at = iso();
    writeMeeting(m);
    const all = listTasks();
    for (const t of tasks) all.push({ id: stamp(), meeting: id, owner: t.owner, task: t.task, due: t.due, status: 'open', created_at: iso() });
    writeAtomic(tasksPath(), JSON.stringify(all, null, 2) + '\n');
    const lines = [`محضر الاجتماع "${m.title}": ${summary}`];
    if (decisions.length) lines.push('القرارات: ' + decisions.join(' | '));
    if (tasks.length) lines.push('المهام: ' + tasks.map((t) => `${titleOf(t.owner)} (${t.task}${t.due ? ' - ' + t.due : ''})`).join(' | '));
    chatAppend(chName(id), 'orchestrator', lines.join('\n'));
    return { ok: true, meeting: m };
  }

  // ---- projects ----
  function nextProjectId() {
    let max = 0;
    let names = [];
    try { names = fs.readdirSync(PROJECTS); } catch { /* no projects folder yet */ }
    for (const n of names) { const m = /^P-(\d+)$/.exec(n); if (m) max = Math.max(max, parseInt(m[1], 10)); }
    return 'P-' + String(max + 1).padStart(3, '0');
  }
  function createProject(request, title, meetingId) {
    let req = txt(request, 2000);
    if (req.length < 3) return { ok: false, err: 'طلب المشروع قصير' };
    const mm = meetingId ? readMeeting(String(meetingId)) : null;
    if (meetingId && !(mm && mm.minutes)) return { ok: false, err: 'الاجتماع مش موجود أو لسه ماخلصش، مفيش محضر' };
    if (mm && mm.minutes) req += '\n\nقيود من اجتماع (إلزامية):\n' + minutesText(mm);
    if (FORBIDDEN_RE.test(req)) return { ok: false, err: 'الطلب ده من الشغل الممنوع عندنا، فمتسجلش' };
    const id = nextProjectId();
    const dir = path.join(PROJECTS, id);
    const at = iso();
    // every file is written atomically; status.json goes last so a crash never leaves a half-made project that looks complete
    writeAtomic(path.join(dir, 'input', 'request.txt'), req + '\n');
    if (mm && mm.minutes) writeAtomic(path.join(dir, 'input', 'constraints.md'), minutesText(mm) + '\n');
    writeAtomic(path.join(dir, 'log.md'), `# ${id}${txt(title, 120) ? ' - ' + txt(title, 120) : ''}\n\nmode: live\n\n${at} | manager | queued | اتسجل من شات المدير\n`);
    writeAtomic(path.join(dir, 'status.json'), JSON.stringify({ project_id: id, created_at: at, mode: 'live', current_stage: null, state: 'queued', stages: [], pending_approval: null }, null, 2) + '\n');
    return { ok: true, id };
  }

  // Minutes of a closed meeting -> constraints a project must follow (input/constraints.md + the request text).
  function minutesText(m) {
    const mn = m && m.minutes; if (!mn) return '';
    const L = [`محضر اجتماع "${m.title}" (${m.at || ''}):`, mn.summary || ''];
    if (mn.decisions && mn.decisions.length) L.push('القرارات:', ...mn.decisions.map((d) => '- ' + d));
    if (mn.tasks && mn.tasks.length) L.push('المهام:', ...mn.tasks.map((t) => `- ${t.owner}: ${t.task}${t.due ? ' (لحد ' + t.due + ')' : ''}`));
    return L.join('\n');
  }
  function addConstraints(project, meetingId) {
    if (!/^P-\d+$/.test(project || '')) return { ok: false, err: 'رقم المشروع غلط' };
    const m = readMeeting(meetingId);
    if (!m) return { ok: false, err: 'الاجتماع مش موجود' };
    if (!m.minutes) return { ok: false, err: 'الاجتماع لسه ماخلصش، مفيش محضر' };
    const dir = path.join(PROJECTS, project);
    if (!fs.existsSync(path.join(dir, 'status.json'))) return { ok: false, err: 'المشروع مش موجود' };
    const block = minutesText(m);
    if (FORBIDDEN_RE.test(block)) return { ok: false, err: 'المحضر فيه شغل ممنوع عندنا، فمتضافش' };
    const appendAtomic = (file, add) => { let cur = ''; try { cur = fs.readFileSync(file, 'utf-8'); } catch (e) { if (e.code !== 'ENOENT') throw e; } writeAtomic(file, cur + add); };
    appendAtomic(path.join(dir, 'input', 'constraints.md'), `\n## ${meetingId}\n${block}\n`);
    appendAtomic(path.join(dir, 'input', 'request.txt'), `\nقيود من اجتماع (إلزامية):\n${block}\n`);
    return { ok: true };
  }

  // ---- manager tasks ----
  function listTasks() {
    try { const a = JSON.parse(fs.readFileSync(tasksPath(), 'utf-8')); return Array.isArray(a) ? a : []; } catch { return []; }
  }
  function setTaskStatus(id, status) {
    if (!idOk(id)) return { ok: false, code: 400, err: 'رقم المهمة غلط' };
    if (!TASK_STATUS.includes(status)) return { ok: false, code: 400, err: 'الحالة لازم تكون open أو doing أو done' };
    const all = listTasks();
    const t = all.find((x) => x.id === id);
    if (!t) return { ok: false, code: 404, err: 'المهمة مش موجودة' };
    t.status = status; t.updated_at = iso();
    writeAtomic(tasksPath(), JSON.stringify(all, null, 2) + '\n');
    return { ok: true, task: t };
  }

  function deleteMeeting(id) {
    if (!idOk(id)) return { ok: false, code: 400, err: 'رقم الاجتماع غلط' };
    if (!fs.existsSync(meetPath(id))) return { ok: false, code: 404, err: 'الاجتماع مش موجود' };
    fs.unlinkSync(meetPath(id));
    try { fs.unlinkSync(path.join(DATA, 'chat', 'meet-' + id + '.jsonl')); } catch { /* no chat file */ }
    return { ok: true };
  }
  function deleteTask(id) {
    if (!idOk(id)) return { ok: false, code: 400, err: 'رقم المهمة غلط' };
    const all = listTasks();
    if (!all.some((x) => x.id === id)) return { ok: false, code: 404, err: 'المهمة مش موجودة' };
    writeAtomic(tasksPath(), JSON.stringify(all.filter((x) => x.id !== id), null, 2) + '\n');
    return { ok: true };
  }

  // ---- manager chat ----
  function managerPrompt(ids, ctx, ch, persona) {
    return [
      persona ? `EMPLOYEE CHAT. You are ${persona.id} (${persona.title}) of QUAD, chatting with the owner Amr in your own chat. ${persona.body || ''}\nWhat Amr orders you, you do: inside your role execute it; anything else you hand to the manager by emitting the same action yourself (the server runs it for the company).`
        : `MANAGER CHAT. You are the manager of QUAD, talking with the owner Amr in channel "${ch}". The manager is the core: he takes any order from Amr from any chat in the company and executes it.`,
      'Reply in Egyptian Arabic, short (1-5 sentences). Understand what he asks and do it inside the company: create a project from what you discussed, open a meeting, assign or follow up tasks, post to the team, close a meeting with minutes.',
      'You may research on the web with WebSearch/WebFetch when it helps. You may NOT send or publish anything, post on social media, spend money, or create accounts: for those say you need his explicit go-ahead in words.',
      'Refuse and say why any forbidden work (trading or forex, gambling, riba, alcohol, pork, adult content, anything against Islam).',
      'create_project starts the full company pipeline by itself (intake, quote, plan, design, code, review, QA, devops, drafts). It stops only at owner gates (quote, prototype, launch, invoice, review problems) that Amr answers himself with the approve/edit/reject buttons shown under this chat (or in "في انتظارك"), or by simply writing "موافق" / "ارفض" / "عدل: ..." in plain words. You can never approve, reject or edit a gate yourself: tell him to press the buttons when something waits. Never tell him to type commands or slash commands.',
      persona ? '' : 'install_skill: only when Amr asks for a capability that a public skill gives, after you found its SKILL.md on GitHub (https raw/blob link ending in SKILL.md). The server checks and logs it; never invent URLs.',
      'You do not write files yourself. The server runs the internal actions you list. Only include the block when he asked for internal work. End your reply with ONE block exactly like this:',
      '```actions',
      '[{"type":"create_project","title":"...","request":"full brief"},',
      ' {"type":"start_project","id":"P-001"},',
      persona ? '' : ' {"type":"install_skill","url":"https://raw.githubusercontent.com/<owner>/<repo>/<ref>/<path>/SKILL.md","name":"optional-slug"},',
      persona ? '' : ' {"type":"remove_skill","name":"slug"},',
      ' {"type":"create_meeting","title":"...","attendees":["backend","qa"]},',
      ' {"type":"assign_task","owner":"backend","task":"...","project":"P-001","due":"2026-12-12"},',
      ' {"type":"set_task_status","id":"<task id>","status":"done"},',
      ' {"type":"post_team","text":"..."},',
      ' {"type":"end_meeting","id":"<meeting id>"},',
      ' {"type":"add_constraints","project":"P-001","meeting":"<closed meeting id>"}]',
      'When Amr asks to merge a meeting\'s minutes into a project: use add_constraints for an existing project, or create_project with "meeting" set so the minutes travel with the new project as binding constraints.',
      '```',
      'When a stage keeps failing (e.g. backend), use {"type":"self_improve","project":"P-001","stage":"backend","note":"..."} to ask the monitoring officer to fix the agents/skills/office code (in a safe copy; server/guard changes need Amr\'s approval).',
      'Allowed employee ids: ' + ids.join(', ') + '. Use only ids and projects listed below; do not invent ids.', '',
      ctx, '', 'Chat so far:', logLines(ch), '', 'Manager reply:',
    ].filter((l) => l !== '').join('\n');
  }

  async function execAction(a, ch) {
    if (!a || typeof a !== 'object' || !ACTION_TYPES.includes(a.type)) return '✖ أمر مش معروف';
    if ((a.type === 'install_skill' || a.type === 'remove_skill') && ch && ch !== 'manager') return '✖ الـ skills بتتدار من شات المدير بس';
    try {
      if (a.type === 'create_project') {
        const r = createProject(a.request, a.title, a.meeting);
        if (!r.ok) return '✖ ' + r.err;
        const p = pipeline(), st = p ? p.start(r.id) : { ok: false, err: 'التشغيل مش متوصّل' };
        return st.ok ? `✔ اتسجل مشروع ${r.id} وبدأ يشتغل. هتلاقي التقدم في شات الفريق، والموافقات في "في انتظارك"`
          : `✔ اتسجل مشروع ${r.id} بس ما بدأش: ${st.err}`;
      }
      if (a.type === 'add_constraints') {
        const r = addConstraints(a.project, a.meeting);
        return r.ok ? `✔ محضر الاجتماع اتضاف كقيود لمشروع ${a.project}` : '✖ ' + r.err;
      }
      if (a.type === 'start_project') {
        if (!/^P-\d+$/.test(a.id || '')) return '✖ رقم المشروع غلط';
        const p = pipeline();
        const st = p ? p.start(a.id) : { ok: false, err: 'التشغيل مش متوصّل' };
        return st.ok ? `✔ ${a.id} شغّال` : '✖ ' + st.err;
      }
      if (a.type === 'install_skill') {
        const k = skills();
        if (!k) return '✖ تثبيت الـ skills مش متاح';
        const r = await k.install(a.url, a.name);
        const line = r.ok ? `✔ اتثبّت skill "${r.name}" (${r.bytes} بايت، ${r.sha256}) من ${String(a.url).slice(0, 200)}` : `✖ الـ skill ما اتثبّتش: ${r.err}`;
        say(line);
        return line;
      }
      if (a.type === 'remove_skill') {
        const k = skills();
        if (!k) return '✖ مش متاح';
        const r = k.remove(a.name);
        if (r.ok) say(`اتشال skill "${r.name}"`);
        return r.ok ? `✔ اتشال skill "${r.name}"` : '✖ ' + r.err;
      }
      if (a.type === 'self_improve') {
        if (ch && ch !== 'manager') return '✖ الإصلاح الذاتي بيتطلب من شات المدير بس';
        const fn = deps.selfImprove;
        if (!fn) return '✖ الإصلاح الذاتي مش متاح';
        if (a.project !== undefined && !/^P-\d+$/.test(a.project || '')) return '✖ رقم المشروع غلط';
        const r = await fn(a.project || '', txt(a.stage, 40), txt(a.note, 1500));
        return r.ok ? `✔ مسؤول التحسين بدأ يشخّص ويصلّح (${r.id}). النتيجة في شات الفريق، وأي تعديل على السيرفر أو الـ guard مستني موافقتك في صفحة المشاريع` : '✖ ' + r.err;
      }
      if (a.type === 'create_meeting') {
        const r = createMeeting(a.title, a.attendees);
        return r.ok ? `✔ اتفتح اجتماع "${r.meeting.title}" في غرفة الاجتماعات` : '✖ ' + r.err;
      }
      if (a.type === 'assign_task') {
        const task = txt(a.task, 300);
        if (!agentIds().includes(a.owner) || !task) return '✖ المهمة لازم يكون ليها موظف ووصف';
        if (a.project !== undefined && !/^P-\d+$/.test(a.project)) return '✖ رقم المشروع غلط';
        const all = listTasks();
        const t = { id: stamp(), project: a.project || null, owner: a.owner, task, due: DATE_RE.test(a.due || '') ? a.due : null, status: 'open', created_at: iso() };
        all.push(t);
        writeAtomic(tasksPath(), JSON.stringify(all, null, 2) + '\n');
        return `✔ اتكلّف ${titleOf(a.owner)}: ${task}`;
      }
      if (a.type === 'set_task_status') {
        const r = setTaskStatus(a.id, a.status);
        return r.ok ? `✔ المهمة بقت ${a.status}` : '✖ ' + r.err;
      }
      if (a.type === 'post_team') {
        const t = txt(a.text, 1000);
        if (!t) return '✖ الرسالة فاضية';
        say(t);
        return '✔ اتنشرت في شات الفريق';
      }
      if (a.type === 'end_meeting') {
        const r = await endMeeting(a.id);
        return r.ok ? '✔ الاجتماع اتقفل والمحضر اتكتب' : '✖ ' + r.err;
      }
    } catch (e) { return '✖ ' + e.message; }
    return '✖ أمر مش معروف';
  }

  function ctxLine() {
    const projects = projectList().slice(0, 20).map((p) => `${p.id}: ${p.title || ''} [${p.state}]`).join('\n') || 'مفيش مشاريع لسه';
    let files = [];
    try { files = fs.readdirSync(path.join(DATA, 'meetings')).filter((f) => f.endsWith('.json')).slice(-15); } catch { /* none yet */ }
    const all = files.map((f) => readMeeting(f.slice(0, -5))).filter(Boolean);
    const open = all.filter((m) => m.status === 'open').map((m) => `${m.id}: ${m.title}`).join('\n') || 'مفيش اجتماعات مفتوحة';
    const closed = all.filter((m) => m.status === 'closed' && m.minutes).map((m) => `${m.id}: ${m.title}`).join('\n') || 'none';
    const tasks = listTasks().filter((t) => t.status !== 'done').slice(-20).map((t) => `${t.id}: ${t.owner} - ${t.task} [${t.status}]`).join('\n') || 'مفيش مهام مفتوحة';
    let gates = '';
    try { gates = (pipeline() ? pipeline().waitingItems() : []).map((w) => `${w.project}: ${w.stage} - ${w.approval_reason || ''}`).join('\n'); } catch { /* none */ }
    return `Waiting for Amr's decision (only he can answer):\n${gates || 'none'}\n\nProjects:\n${projects}\n\nOpen meetings (use id for end_meeting):\n${open}\n\nClosed meetings with minutes (use id for add_constraints / create_project.meeting):\n${closed}\n\nOpen tasks (use id for set_task_status):\n${tasks}`;
  }

  // Any chat: the responder (manager, team, an employee) can run the same whitelisted actions for the owner.
  async function replyManager(ch, who, model, io = {}) {
    const ctx = ctxLine();
    const persona = who && who.id !== 'orchestrator' ? who : null;
    const prompt = managerPrompt(agentIds(), ctx, ch, persona);
    const r = await runOnce(prompt, { tools: WEB_TOOLS, timeoutMs: 150000, maxTurns: 10, model: model === 'haiku' ? 'haiku' : 'sonnet', role: persona ? persona.id : 'manager', secret: !persona || persona.id === 'finance', onDelta: io.onDelta || null, signal: io.signal || null }); // only the manager and finance may read the secret price file
    if (!r.ok) return r.stopped ? null : r.err;
    if (r.stopped) { // the owner pressed stop: keep what was written, never run actions from a half answer
      const cut = r.text.search(/`{2,3}(a(c(t(i(o(n(s)?)?)?)?)?)?)?\s*$|```actions/);
      const part = (cut >= 0 ? r.text.slice(0, cut) : r.text).trim();
      if (part) chatAppend(ch, persona ? persona.id : 'orchestrator', part);
      return null;
    }
    const { body, actions, bad } = splitActions(r.text);
    chatAppend(ch, persona ? persona.id : 'orchestrator', body || 'تمام.');
    if (bad) chatAppend(ch, 'system', '✖ الأوامر اللي ماتقريتش صح، قول الطلب تاني');
    for (const a of actions) chatAppend(ch, 'system', await execAction(a, ch));
    return null;
  }

  return {
    readMeeting, createMeeting, replyMeeting, endMeeting, replyManager, createProject,
    listTasks, setTaskStatus, deleteMeeting, deleteTask, splitActions, execAction, nextProjectId,
    agentTitle: titleOf, addConstraints, isEndWords,
    wire: (x) => Object.assign(deps, x),
  };
}

module.exports = { createManager, splitActions, parseJsonObj, FORBIDDEN_RE, END_RE, NEG_RE, WEB_TOOLS };
