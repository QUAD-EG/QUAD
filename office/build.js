'use strict';
// Build pipeline for an approved plan. Runs each pipeline stage with its agent (claude CLI, write access only
// inside projects/<ID>/). Each stage: 1 try, 1 retry, then the orchestrator takes it over. A stage that still
// fails stops the build and is flagged in team chat. Nothing is sent, published or spent.
const fs = require('fs');
const path = require('path');

const STAGES = ['requirements', 'uiux', 'architecture', 'backend', 'frontend', 'review', 'devops'];
const ID_RE = /^[0-9a-z]{8,40}$/;

function createBuilds({ DATA, ROOT, iso, runOnce, agentBody, say, plans }) {
  const dir = path.join(DATA, 'builds');
  const projDir = path.join(ROOT, 'projects');

  function save(b) {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, b.plan_id + '.json' + `.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify(b, null, 2), 'utf-8');
    fs.renameSync(tmp, path.join(dir, b.plan_id + '.json'));
  }
  function read(planId) {
    if (typeof planId !== 'string' || !ID_RE.test(planId)) return null;
    try { return JSON.parse(fs.readFileSync(path.join(dir, planId + '.json'), 'utf-8')); } catch { return null; }
  }
  function nextProjectId() {
    let max = 0;
    let names = [];
    try { names = fs.readdirSync(projDir); } catch (e) { if (!e || e.code !== 'ENOENT') throw e; } // missing folder = no projects yet; any other error must not reset to P-001
    for (const d of names) { const m = /^P-(\d{3})$/.exec(d); if (m) max = Math.max(max, Number(m[1])); }
    return 'P-' + String(max + 1).padStart(3, '0');
  }
  function stepLog(step, text) { step.log.push({ at: iso(), text: String(text).slice(0, 500) }); }
  function stagePrompt(stage, assignee, plan, projPath) {
    return [
      'ROLE: build ' + stage,
      agentBody(assignee),
      'Working folder: ' + projPath + '. Write your artifacts in ' + stage + '/ and any code in workspace/ under this folder only.',
      'Plan (JSON): ' + JSON.stringify(plan),
      'When finished, reply with ONE JSON line only: {"status":"done","summary_ar":"..."} or {"status":"failed","summary_ar":"..."}',
    ].join('\n\n');
  }

  async function run(b, plan) {
    const projPath = path.join(projDir, b.project_id);
    for (const stage of STAGES) {
      const step = { agent: stage, assignee: stage, status: 'running', attempts: 0, log: [] };
      b.steps.push(step);
      save(b);
      let ok = false;
      for (let attempt = 1; attempt <= 3 && !ok; attempt++) {
        if (attempt === 3) { step.assignee = 'orchestrator'; stepLog(step, 'retry failed, reassigned to orchestrator'); }
        step.attempts = attempt;
        stepLog(step, 'attempt ' + attempt + ' by ' + step.assignee);
        save(b);
        const r = await runOnce(stagePrompt(stage, step.assignee, plan, projPath),
          { write: true, cwd: projPath, timeoutMs: 600000, maxTurns: 30, monRole: step.assignee });
        ok = r.ok && /"status"\s*:\s*"done"/.test(r.text || '');
        stepLog(step, ok ? 'done' : 'attempt ' + attempt + ' failed: ' + (r.ok ? 'no done status' : r.err));
        save(b);
      }
      step.status = ok ? 'done' : 'failed';
      save(b);
      if (!ok) {
        b.status = 'failed';
        b.finished_at = iso();
        save(b);
        say('المدير: مرحلة ' + stage + ' فشلت بعد إعادة المحاولة والتحويل. وقفت البناء، ومحتاج تتابعها.');
        return;
      }
      say('المدير: مرحلة ' + stage + ' خلصت (' + step.assignee + ').');
    }
    b.status = 'done';
    b.finished_at = iso();
    save(b);
    say('المدير: البناء خلص. تقدر تجرّب النسخة الاختبارية من تبويب الخطط.');
  }

  function start(planId) {
    const p = plans.read(planId);
    if (!p) return [null, 404, 'plan not found'];
    if (p.status !== 'approved') return [null, 409, 'only an approved plan can be built'];
    const cur = read(planId);
    if (cur && cur.status === 'running') return [cur, 200, null];
    if (!p.plan || !Array.isArray(p.plan.features) || !p.plan.features.length) return [null, 400, 'the plan has no features'];
    const projectId = nextProjectId();
    const projPath = path.join(projDir, projectId);
    fs.mkdirSync(path.join(projPath, 'workspace'), { recursive: true });
    fs.mkdirSync(path.join(projPath, 'input'), { recursive: true });
    fs.writeFileSync(path.join(projPath, 'input', 'request.txt'), p.request + '\n', 'utf-8');
    const b = { plan_id: planId, project_id: projectId, status: 'running', steps: [], started_at: iso(), finished_at: null };
    save(b);
    say('المدير: بدأت البناء في ' + projectId + '.');
    run(b, p.plan).catch((e) => { b.status = 'failed'; b.error = e.message; b.finished_at = iso(); save(b); });
    return [b, 202, null];
  }

  return { start, read, nextProjectId, STAGES };
}

module.exports = { createBuilds, STAGES };
