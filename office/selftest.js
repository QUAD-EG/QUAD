'use strict';
// Built-in self-test ("فحص ذاتي"): a real end-to-end smoke test run by the office on the machine it runs on,
// with that machine's own Claude login. Everything happens in a throwaway temp folder (never real company data),
// nothing is sent, published or spent, the folder is removed at the end, and the report is saved to office/data/selftest/.
// It also diagnoses the usual cause of "context_exceeded" (environment variables or oversized global Claude settings).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

// Environment variables / settings that shrink or inflate the model context of every claude run.
const BAD_ENV = [
  [/^CLAUDE_CODE_AUTO_COMPACT_WINDOW$/i, 'حجم نافذة الضغط التلقائي متغيّر'],
  [/^CLAUDE_AUTOCOMPACT/i, 'نسبة الضغط التلقائي متغيّرة'],
  [/^CLAUDE_CODE_MAX_OUTPUT_TOKENS$/i, 'حدّ التوكنز للرد متغيّر'],
  [/^CLAUDE_CODE_MAX_CONTEXT_TOKENS$/i, 'حدّ السياق متغيّر'],
  [/^ANTHROPIC_MODEL$/i, 'الموديل متثبّت من برّه'],
  [/^ANTHROPIC_SMALL_FAST_MODEL$/i, 'الموديل السريع متثبّت من برّه'],
];
const SETTINGS_MAX = 60000; // bytes: a bigger global settings.json / CLAUDE.md is suspicious
const GLOBAL_MD_MAX = 40000;
const CTX_RE = /context[_ -]?(exceeded|length|window)|prompt is too long|too many tokens|input is too long|context_exceeded/i;

const tail = (t, n = 300) => String(t == null ? '' : t).replace(/\s+/g, ' ').trim().slice(0, n);
const CTX_HINT = 'السياق بيتملى قبل ما الموظف يبدأ. اقفل المكتب وافتحه تاني من أيقونة QUAD؛ لو لسه، افتح «حساب Claude» وسجّل خروج ودخول، وبعدها شغّل الفحص الذاتي تاني. المكتب بيشغّل claude بدون المتغيّرات المشكوك فيها لوحده.';

// Reads the machine's Claude setup and returns [{what, hint}] for anything likely to cause context_exceeded.
function diagnose({ env = process.env, home = os.homedir(), readFile = (f) => fs.readFileSync(f, 'utf-8'), stat = (f) => fs.statSync(f) } = {}) {
  const found = [];
  for (const k of Object.keys(env)) {
    for (const [re, why] of BAD_ENV) {
      if (re.test(k) && env[k] !== undefined && env[k] !== '') {
        found.push({ what: `متغيّر البيئة ${k}=${String(env[k]).slice(0, 40)} (${why})`, hint: 'المكتب بيشيل المتغيّر ده من شغل الموظفين تلقائيًا. لو الفحص نجح فمفيش مشكلة عندنا؛ التطبيقات التانية اللي بتفتح claude من نفس الويندوز هي اللي بتتأثر.', env: true });
      }
    }
  }
  const dir = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const big = (file, max, label) => { try { const n = stat(file).size; if (n > max) found.push({ what: `${label} كبير (${Math.round(n / 1024)}KB)`, hint: 'الملف ده بيتحمّل في كل رد وبياكل السياق. صغّره أو شيل منه الزيادات (من إعدادات Claude).' }); } catch { /* not there */ } };
  big(path.join(dir, 'CLAUDE.md'), GLOBAL_MD_MAX, 'ملف CLAUDE.md العام');
  big(path.join(dir, 'settings.json'), SETTINGS_MAX, 'إعدادات Claude العامة');
  for (const f of ['settings.json', 'settings.local.json']) {
    let j = null; try { j = JSON.parse(readFile(path.join(dir, f))); } catch { /* none or unreadable */ }
    const e = j && j.env && typeof j.env === 'object' ? j.env : {};
    for (const k of Object.keys(e)) if (BAD_ENV.some(([re]) => re.test(k))) found.push({ what: `${f} فيه ${k}=${String(e[k]).slice(0, 40)}`, hint: 'الإعداد ده جوه إعدادات Claude نفسها فالمكتب مش بيقدر يشيله. احذف السطر ده من الإعدادات (أو سيبه لو الفحص الذاتي نجح).' });
    if (j && Array.isArray(j.mcpServers ? Object.keys(j.mcpServers) : null) && Object.keys(j.mcpServers).length > 8) found.push({ what: `${Object.keys(j.mcpServers).length} خادم MCP في الإعدادات العامة`, hint: 'كتير من الإضافات بتزوّد حجم أدوات كل رد. المكتب بيشغّل claude بدون MCP (strict-mcp-config) فمش بيتأثر.' });
  }
  return found;
}

function createSelfTest(d) {
  const { ROOT, DATA, iso, runOnce, findClaude, childEnv, agentBody, agentModel, forbidden, createPipeline, updater } = d;
  const OUT = path.join(DATA, 'selftest');
  let state = { state: 'idle', steps: [], startedAt: null, finishedAt: null };
  let busy = false;

  const readLast = () => { try { return JSON.parse(fs.readFileSync(path.join(OUT, 'last.json'), 'utf-8')); } catch { return null; } };
  const saveReport = (rep) => {
    try {
      fs.mkdirSync(OUT, { recursive: true });
      const body = JSON.stringify(rep, null, 2) + '\n';
      fs.writeFileSync(path.join(OUT, 'last.json'), body);
      fs.writeFileSync(path.join(OUT, 'report-' + String(rep.startedAt).replace(/[^\d]/g, '').slice(0, 14) + '.json'), body);
      const olds = fs.readdirSync(OUT).filter((f) => /^report-\d+\.json$/.test(f)).sort();
      for (const f of olds.slice(0, Math.max(0, olds.length - 10))) fs.unlinkSync(path.join(OUT, f));
    } catch { /* report stays in memory */ }
  };

  const add = (id, title) => { const s = { id, title, status: 'running', detail: '', hint: '' }; state.steps.push(s); return s; };
  const set = (s, status, detail, hint) => { s.status = status; s.detail = tail(detail, 400); s.hint = hint || ''; };

  function cliVersion(bin) {
    return new Promise((resolve) => {
      let out = '', done = false; const end = (r) => { if (!done) { done = true; resolve(r); } };
      try {
        const cmd = /\.cmd$/i.test(bin);
        const c = spawn(cmd ? (process.env.ComSpec || 'cmd.exe') : bin, cmd ? ['/d', '/s', '/c', '""' + bin + '" --version"'] : ['--version'], { env: childEnv(), windowsHide: true, windowsVerbatimArguments: cmd, stdio: ['ignore', 'pipe', 'pipe'] });
        const t = setTimeout(() => { try { c.kill(); } catch { /* gone */ } end({ ok: false, err: 'timeout' }); }, 30000);
        c.stdout.on('data', (x) => { out += x; }); c.stderr.on('data', (x) => { out += x; });
        c.on('error', (e) => { clearTimeout(t); end({ ok: false, err: e.message }); });
        c.on('close', (code) => { clearTimeout(t); end({ ok: code === 0, text: tail(out, 100), err: 'exit ' + code }); });
      } catch (e) { end({ ok: false, err: e.message }); }
    });
  }

  function guardRun(env, call) {
    return new Promise((resolve) => {
      const c = spawn(process.execPath, [path.join(__dirname, 'guard.js')], { env: Object.assign({}, childEnv(), env), windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
      let err = ''; c.stderr.on('data', (x) => { err += x; });
      const t = setTimeout(() => { try { c.kill(); } catch { /* gone */ } resolve({ code: -1, err: 'timeout' }); }, 15000);
      c.on('error', (e) => { clearTimeout(t); resolve({ code: -1, err: e.message }); });
      c.on('close', (code) => { clearTimeout(t); resolve({ code, err }); });
      c.stdin.on('error', () => {}); c.stdin.end(JSON.stringify(call));
    });
  }

  async function run() {
    if (busy) return { ok: false, code: 409, err: 'الفحص الذاتي شغّال دلوقتي' };
    busy = true;
    state = { state: 'running', steps: [], startedAt: iso(), finishedAt: null };
    (async () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-selftest-'));
      let pipe = null;
      try {
        // 0) which code is running vs newest main
        let s = add('version', 'نسخة الكود الشغّال (مقارنة بآخر main)');
        const cv = updater ? await updater.check().catch((e) => ({ error: e.message })) : { error: 'no updater' };
        if (cv.upToDate === true) set(s, 'pass', `الكود على آخر نسخة (${cv.local}).`);
        else if (cv.upToDate === false) set(s, 'warn', `الكود القديم (${cv.local}) غير آخر main (${cv.remote}).`, 'اضغط «تحديث المكتب من GitHub»، والمكتب هيعيد تشغيل نفسه ويطبّق التحديث لوحده.');
        else if (cv.remote) set(s, 'warn', `نسخة الكود الحالية مش معروفة، آخر main هو ${cv.remote}.`, 'اضغط «تحديث المكتب من GitHub» مرة، وبعدها النسخة بتتسجّل.');
        else set(s, 'warn', 'مقدرتش أقارن بـ GitHub: ' + tail(cv.error, 80), 'لو التحديث بيطلب تسجيل دخول GitHub، اعمله من زرار التحديث.');

        // 1) environment diagnosis
        s = add('env', 'فحص البيئة وإعدادات Claude');
        const found = diagnose();
        const real = found.filter((x) => !x.env);
        if (!found.length) set(s, 'pass', 'مفيش متغيّرات أو إعدادات مشبوهة.');
        else set(s, real.length ? 'warn' : 'pass', found.map((x) => x.what).join(' | '), found.map((x) => x.hint).filter((v, i, a) => a.indexOf(v) === i).join(' '));
        s.found = found.map((x) => x.what);
        const sanitized = (() => { const e = childEnv(); return Object.keys(e).filter((k) => BAD_ENV.some(([re]) => re.test(k))); })();
        if (sanitized.length) { s.status = 'warn'; s.detail += ' | لسه ظاهر للموظفين: ' + sanitized.join(','); } else if (found.some((x) => x.env)) s.detail += ' | اتشالت من تشغيلات المكتب.';

        // 2) claude CLI
        s = add('cli', 'برنامج claude متثبّت');
        const bin = findClaude();
        if (!bin) { set(s, 'fail', 'claude CLI مش لاقيه على الجهاز', 'ثبّت Claude Code من زرار «حساب Claude» في المكتب.'); throw new Error('stop'); }
        const v = await cliVersion(bin);
        set(s, v.ok ? 'pass' : 'fail', v.ok ? v.text : v.err, v.ok ? '' : 'برنامج claude مش بيشتغل. اقفل المكتب وافتحه تاني.');
        if (!v.ok) throw new Error('stop');

        // 3) real reply (manager-chat style run)
        s = add('reply', 'رد حقيقي من Claude (زي شات المدير)');
        let r = await runOnce('Reply with exactly the single word QUAD-OK and nothing else.', { tools: 'Read', timeoutMs: 150000, maxTurns: 3, model: 'haiku', cwd: tmp, monRole: 'selftest' });
        if (r.ok && /QUAD-?OK/i.test(r.text)) set(s, 'pass', 'Claude رد: ' + tail(r.text, 60));
        else if (r.ok) set(s, 'warn', 'جه رد بس مش المتوقّع: ' + tail(r.text, 100));
        else if (CTX_RE.test(r.err || '')) set(s, 'fail', r.err, CTX_HINT);
        else if (/login|auth|credential|sign in|401|403/i.test(r.err || '')) set(s, 'fail', r.err, 'حساب Claude مش مسجّل. افتح «حساب Claude» في المكتب وسجّل الدخول.');
        else set(s, 'fail', r.err, 'شوف office/data/claude.log. لو الرسالة عن السياق، اقفل المكتب وافتحه تاني.');
        const replyOk = s.status !== 'fail';

        // 4) guard hook
        s = add('guard', 'حارس المجلدات (الموظف مايكتبش بره مجلده)');
        const inDir = path.join(tmp, 'guard-in'); fs.mkdirSync(inDir, { recursive: true });
        const env = { QUAD_GUARD_READ: inDir, QUAD_GUARD_WRITE: inDir, QUAD_GUARD_DENY: '' };
        const okW = await guardRun(env, { tool_name: 'Write', tool_input: { file_path: path.join(inDir, 'a.txt'), content: 'x' }, cwd: inDir });
        const badW = await guardRun(env, { tool_name: 'Write', tool_input: { file_path: path.join(tmp, 'outside.txt'), content: 'x' }, cwd: inDir });
        const badS = await guardRun(env, { tool_name: 'Read', tool_input: { file_path: path.join(inDir, '..', '..', 'etc-passwd') }, cwd: inDir });
        const badB = await guardRun(Object.assign({ QUAD_GUARD_SHELL: '1' }, env), { tool_name: 'Bash', tool_input: { command: 'curl http://example.com' }, cwd: inDir });
        if (okW.code === 0 && badW.code === 2 && badS.code === 2 && badB.code === 2) set(s, 'pass', 'الكتابة جوه المجلد اتسمحت، وبره المجلد والأوامر الممنوعة اتمنعت.');
        else set(s, 'fail', `نتايج الحارس: داخل=${okW.code} خارج=${badW.code} مسار=${badS.code} أمر=${badB.code} ${tail(okW.err, 80)}`, 'الحارس مش شغّال صح. حدّث المكتب من «تحديث المكتب من GitHub» وجرّب تاني.');

        // 5) employee shell (Bash) + tsc
        s = add('shell', 'شل الموظفين (Bash + node + tsc)');
        if (!replyOk) set(s, 'skip', 'اتخطّى لأن رد Claude فشل.');
        else {
          const sh = path.join(tmp, 'shell'); fs.mkdirSync(sh, { recursive: true });
          const prompt = 'You are a test employee. Use the Bash tool, one command per call, in the current folder: first `node --version`, then `npx tsc --version`. '
            + 'Then use the Write tool to create result.json in the current folder with exactly {"node":"<node output>","tsc":"<tsc output or MISSING>"}. Do nothing else.';
          r = await runOnce(prompt, { write: true, json: true, shell: true, cwd: sh, timeoutMs: 240000, maxTurns: 12, model: 'haiku', monRole: 'selftest', guard: { read: [sh], write: [sh], deny: [] } });
          let res = null; try { res = JSON.parse(fs.readFileSync(path.join(sh, 'result.json'), 'utf-8')); } catch { /* none */ }
          if (res && /^v?\d+\./.test(String(res.node))) {
            if (/\d+\.\d+/.test(String(res.tsc))) set(s, 'pass', `node ${tail(res.node, 20)} · tsc ${tail(res.tsc, 30)}`);
            else set(s, 'warn', `node ${tail(res.node, 20)} شغّال، بس tsc مش موجود`, 'فحص TypeScript بيحتاج tsc. مش مشكلة لمشاريع مش TypeScript؛ الموظف بيثبّته جوه المشروع لما يحتاجه.');
          } else if (!r.ok && CTX_RE.test(r.err || '')) set(s, 'fail', r.err, CTX_HINT);
          else set(s, 'fail', r.ok ? 'الموظف ما كتبش النتيجة (الشل ممكن يكون مش جاهز)' : r.err, 'شوف حالة الشل (Git Bash) في صفحة المشاريع واضغط إعادة المحاولة، وبعدين جرّب تاني.');
        }

        // 6) tiny throwaway project through the real pipeline (intake -> quote gate) in the temp folder
        s = add('pipeline', 'مشروع تجريبي صغير في الـ pipeline (طلب العميل → عرض السعر)');
        if (!replyOk) set(s, 'skip', 'اتخطّى لأن رد Claude فشل.');
        else {
          const proot = path.join(tmp, 'co'); const pdir = path.join(proot, 'projects', 'P-001');
          fs.mkdirSync(path.join(proot, 'company'), { recursive: true }); fs.mkdirSync(path.join(pdir, 'input'), { recursive: true });
          const priceFile = path.join(proot, 'company', 'pricing.json');
          fs.writeFileSync(priceFile, JSON.stringify({ schema_version: 2, currency: 'EGP', services: [{ id: 'static-page', name: 'Static page (self-test sample)', pricing_type: 'fixed', price: 1000, active: true }], discount_rules: { max_discount_pct: 0 } }, null, 2));
          fs.writeFileSync(path.join(proot, 'company', 'pricing-internal.json'), JSON.stringify({ schema_version: 1, services: { 'static-page': { min_price: 800 } } }, null, 2));
          fs.writeFileSync(path.join(pdir, 'input', 'request.txt'), 'Self-test sample request: one static page that shows the company name QUAD. No payments, no accounts.');
          fs.writeFileSync(path.join(pdir, 'status.json'), JSON.stringify({ project_id: 'P-001', created_at: iso(), mode: 'live', current_stage: null, state: 'queued', stages: [], pending_approval: null }, null, 2) + '\n');
          fs.writeFileSync(path.join(pdir, 'log.md'), '');
          pipe = createPipeline({ PROJECTS: path.join(proot, 'projects'), iso, agentBody, say: () => {}, chatAppend: () => {}, chatRead: () => [], forbidden, pricingFile: priceFile, agentModel, engine: 'local',
            runAgent: (p, o) => runOnce(p, Object.assign({}, o, { write: true, json: true })) });
          const st = pipe.start('P-001');
          if (!st.ok) set(s, 'fail', st.err);
          else {
            const rd = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf-8')); } catch { return null; } };
            const deadline = Date.now() + 12 * 60000; let ps = null;
            while (Date.now() < deadline) {
              await new Promise((x) => setTimeout(x, 3000));
              ps = rd(path.join(pdir, 'status.json'));
              if (ps && (ps.state === 'waiting_approval' || ps.state === 'failed' || ps.state === 'done')) break;
            }
            const intake = rd(path.join(pdir, 'intake', 'stage.json')), brief = fs.existsSync(path.join(pdir, 'intake', 'brief.json'));
            const quote = rd(path.join(pdir, 'finance', 'stage.json'));
            const leak = (() => { try { return fs.existsSync(path.join(pdir, 'input', 'pricing.public.json')) && /min_price/.test(fs.readFileSync(path.join(pdir, 'input', 'pricing.public.json'), 'utf-8')); } catch { return false; } })();
            const sum = `intake: ${intake ? intake.status : 'لا'} · brief: ${brief ? 'موجود' : 'لا'} · عرض السعر: ${quote ? quote.status : 'لا'} · حالة المشروع: ${ps ? ps.state : '؟'}`;
            if (leak) set(s, 'fail', sum + ' · الأسعار الداخلية ظهرت في النسخة العامة!', 'تحديث المكتب مطلوب.');
            else if (ps && ps.state === 'waiting_approval' && intake && intake.status === 'done' && brief) set(s, 'pass', sum + ' (وقف عند بوابة عرض السعر زي المفروض، ولا حاجة اتبعتت أو اتصرفت).');
            else if (ps && ps.state === 'failed') set(s, 'fail', sum + ' · ' + tail((ps.stages || []).map((x) => x.summary_ar).filter(Boolean).join(' / '), 150), 'المرحلة فشلت. شوف office/data/claude.log. لو السبب السياق، اقفل المكتب وافتحه تاني.');
            else set(s, 'fail', sum + ' · خلصت المهلة', 'الموظفين بطيئين أو واقفين. جرّب تاني.');
          }
        }
      } catch (e) {
        if (e && e.message !== 'stop') { const last = state.steps[state.steps.length - 1]; if (last && last.status === 'running') set(last, 'fail', e.message); else { const s = add('internal', 'خطأ داخلي'); set(s, 'fail', e.message); } }
      } finally {
        for (const x of state.steps) if (x.status === 'running') set(x, 'fail', 'ما خلصش');
        if (pipe) for (let i = 0; i < 40 && pipe.isRunning('P-001'); i++) await new Promise((x) => setTimeout(x, 3000));
        for (let i = 0; i < 5; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); break; } catch { await new Promise((x) => setTimeout(x, 1500)); } }
        const fails = state.steps.filter((x) => x.status === 'fail'), warns = state.steps.filter((x) => x.status === 'warn');
        state.state = 'finished'; state.finishedAt = iso(); state.ok = fails.length === 0;
        state.summary_ar = fails.length ? `الفحص فشل في ${fails.length} خطوة: ${fails.map((x) => x.title).join('، ')}` : warns.length ? `الفحص نجح مع ${warns.length} تنبيه` : 'الفحص نجح بالكامل';
        state.cleaned = !fs.existsSync(tmp);
        saveReport(state);
        busy = false;
      }
    })();
    return { ok: true };
  }

  return { run, isBusy: () => busy, status: () => (state.state === 'idle' ? readLast() || state : state), diagnose };
}

module.exports = { createSelfTest, diagnose, CTX_RE };
