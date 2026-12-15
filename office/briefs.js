'use strict';
// Project briefs for the Projects tab (/api/projects/new, /api/projects/:id/brief, /api/projects/:id/attach-meeting):
// create a queued project, read and edit its summary, attach the minutes of an old (closed) meeting record.
// Forbidden work is screened on every write. Node stdlib only; every file is written atomically.
const fs = require('fs');
const path = require('path');

// Same screening as the pipeline: forbidden work is refused before any project folder is created.
const FORBIDDEN_RE = /forex|فوركس|trading|تداول|\bcfd\b|crypto|كريبتو|casino|كازينو|قمار|مراهن|betting|lottery|يانصيب|\briba\b|ربا|خمر|alcohol|pork|لحم خنزير|adult|إباحي/i;
const REFUSED = 'الطلب ده من الشغل الممنوع عندنا، فمتسجلش';

const idOk = (s) => typeof s === 'string' && /^[0-9A-Za-z]{1,40}$/.test(s);
const txt = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + `.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}
const readText = (f) => { try { return fs.readFileSync(f, 'utf-8'); } catch (e) { if (e.code === 'ENOENT') return ''; throw e; } };

function createBriefs({ DATA, PROJECTS, iso }) {
  // Meetings are no longer held; old closed records (office/data/meetings/<id>.json) can still feed a project.
  function readMeeting(id) {
    if (!idOk(id)) return null;
    try { const m = JSON.parse(fs.readFileSync(path.join(DATA, 'meetings', id + '.json'), 'utf-8')); return m && typeof m === 'object' ? m : null; } catch { return null; }
  }
  function minutesText(m) {
    const mn = m && m.minutes; if (!mn) return '';
    const L = [`محضر اجتماع "${m.title}" (${m.at || ''}):`, mn.summary || ''];
    if (mn.decisions && mn.decisions.length) L.push('القرارات:', ...mn.decisions.map((d) => '- ' + d));
    if (mn.tasks && mn.tasks.length) L.push('المهام:', ...mn.tasks.map((t) => `- ${t.owner}: ${t.task}${t.due ? ' (لحد ' + t.due + ')' : ''}`));
    return L.join('\n');
  }

  function nextProjectId() {
    let max = 0, names = [];
    try { names = fs.readdirSync(PROJECTS); } catch { /* no projects folder yet */ }
    for (const n of names) { const m = /^P-(\d+)$/.exec(n); if (m) max = Math.max(max, parseInt(m[1], 10)); }
    return 'P-' + String(max + 1).padStart(3, '0');
  }

  // opts.embed=false: the request already carries the meeting summary (owner-edited draft), so the minutes only go to constraints.md.
  function createProject(request, title, meetingId, opts) {
    const o = opts || {};
    let req = txt(request, 4000);
    if (req.length < 3) return { ok: false, err: 'طلب المشروع قصير' };
    const mm = meetingId ? readMeeting(String(meetingId)) : null;
    if (meetingId && !(mm && mm.minutes)) return { ok: false, err: 'الاجتماع مش موجود أو لسه ماخلصش، مفيش محضر' };
    if (mm && mm.minutes && o.embed !== false) req += '\n\nقيود من اجتماع (إلزامية):\n' + minutesText(mm);
    let cons = mm && mm.minutes ? minutesText(mm) : '';
    if (o.constraints) { const c = txt(o.constraints, 4000); if (c) cons = cons ? cons + '\n\n' + c : c; }
    if (FORBIDDEN_RE.test(req) || FORBIDDEN_RE.test(cons)) return { ok: false, err: REFUSED };
    const id = nextProjectId();
    const dir = path.join(PROJECTS, id);
    const at = iso();
    // status.json goes last so a crash never leaves a half-made project that looks complete
    writeAtomic(path.join(dir, 'input', 'request.txt'), req + '\n');
    if (cons) writeAtomic(path.join(dir, 'input', 'constraints.md'), cons + '\n');
    writeAtomic(path.join(dir, 'log.md'), `# ${id}${txt(title, 120) ? ' - ' + txt(title, 120) : ''}\n\nmode: live\n\n${at} | office | queued | اتسجل من المكتب\n`);
    writeAtomic(path.join(dir, 'status.json'), JSON.stringify({ project_id: id, created_at: at, mode: 'live', current_stage: null, state: 'queued', stages: [], pending_approval: null }, null, 2) + '\n');
    return { ok: true, id };
  }

  function getBrief(id) {
    if (!/^P-\d+$/.test(id || '')) return { ok: false, code: 400, err: 'رقم المشروع غلط' };
    const dir = path.join(PROJECTS, id);
    if (!fs.existsSync(path.join(dir, 'status.json'))) return { ok: false, code: 404, err: 'المشروع مش موجود' };
    let st = {}; try { st = JSON.parse(readText(path.join(dir, 'status.json'))); } catch { /* unreadable status */ }
    return { ok: true, id, state: st.state || null, request: readText(path.join(dir, 'input', 'request.txt')).trim(), constraints: readText(path.join(dir, 'input', 'constraints.md')).trim() };
  }
  // Owner edits the project summary before it starts. Never while running; forbidden work is re-screened on every write.
  function writeBrief(id, request, constraints) {
    if (!/^P-\d+$/.test(id || '')) return { ok: false, code: 400, err: 'رقم المشروع غلط' };
    const dir = path.join(PROJECTS, id);
    let st; try { st = JSON.parse(readText(path.join(dir, 'status.json'))); } catch { st = null; }
    if (!st) return { ok: false, code: 404, err: 'المشروع مش موجود' };
    if (st.state === 'running') return { ok: false, code: 409, err: 'المشروع شغّال دلوقتي، مينفعش يتعدّل' };
    const req = typeof request === 'string' ? request.trim() : '';
    if (req.length < 3 || req.length > 4000) return { ok: false, code: 400, err: 'ملخص المشروع لازم يكون من 3 لـ 4000 حرف' };
    let cons;
    if (constraints !== undefined && constraints !== null) {
      if (typeof constraints !== 'string' || constraints.trim().length > 4000) return { ok: false, code: 400, err: 'القيود لازم تكون لحد 4000 حرف' };
      cons = constraints.trim();
    }
    if (FORBIDDEN_RE.test(req) || (cons && FORBIDDEN_RE.test(cons))) return { ok: false, code: 400, err: REFUSED };
    writeAtomic(path.join(dir, 'input', 'request.txt'), req + '\n');
    if (cons !== undefined) writeAtomic(path.join(dir, 'input', 'constraints.md'), cons ? cons + '\n' : '');
    return { ok: true, id };
  }

  // Closed meeting record -> existing project: minutes go to constraints.md + meeting-context.md; replan resets the planning stages.
  function attachMeeting(project, meetingId, replan) {
    if (!/^P-\d+$/.test(project || '')) return { ok: false, code: 400, err: 'رقم المشروع غلط' };
    if (!idOk(meetingId)) return { ok: false, code: 400, err: 'رقم الاجتماع غلط' };
    const m = readMeeting(meetingId);
    if (!m) return { ok: false, code: 404, err: 'الاجتماع مش موجود' };
    if (!m.minutes) return { ok: false, code: 400, err: 'الاجتماع لسه ماخلصش، مفيش محضر' };
    const dir = path.join(PROJECTS, project), sf = path.join(dir, 'status.json');
    let st; try { st = JSON.parse(readText(sf)); } catch { st = null; }
    if (!st) return { ok: false, code: 404, err: 'المشروع مش موجود' };
    if (st.state === 'running') return { ok: false, code: 409, err: 'المشروع شغّال دلوقتي، استنى لحد ما يقف عند موافقة وبعدين أرفق' };
    const block = minutesText(m);
    if (FORBIDDEN_RE.test(block)) return { ok: false, code: 400, err: 'المحضر فيه شغل ممنوع عندنا، فمتضافش' };
    const add = (f, t) => writeAtomic(f, readText(f) + t);
    add(path.join(dir, 'input', 'constraints.md'), `\n## ${meetingId}\n${block}\n`);
    add(path.join(dir, 'input', 'meeting-context.md'), `\n## ${meetingId} (${iso()})\n${block}\n`);
    let replanned = false;
    if (replan === true) {
      st.replan = { at: iso(), meeting: meetingId };
      if (st.state === 'queued' || st.state === 'waiting_approval' || st.state === 'needs_approval') {
        const hold = st.pending_approval && st.pending_approval.stage;
        for (const r of Array.isArray(st.stages) ? st.stages : []) {
          if ((r.name === 'orchestrator' || r.name === 'requirements') && r.name !== hold && r.status !== 'running') { r.status = 'pending'; replanned = true; }
        }
      }
      writeAtomic(sf, JSON.stringify(st, null, 2) + '\n');
    }
    return { ok: true, replanned };
  }

  return { createProject, getBrief, writeBrief, attachMeeting, readMeeting, minutesText, nextProjectId };
}

module.exports = { createBriefs, FORBIDDEN_RE, writeAtomic };
