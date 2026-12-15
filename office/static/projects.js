(function () {
  'use strict';
  var $ = function (s) { return document.querySelector(s); };
  var agents = [], timer = null, pending = null, shellTimer = null, loadingProjects = false, loadingGates = false;
  function safeUrl(u) { try { var x = new URL(String(u), location.href); return x.protocol === 'http:' || x.protocol === 'https:' ? x.href : null; } catch (e) { return null; } }
  var STATE = { waiting_approval: 'مستني موافقتك', needs_approval: 'مستني موافقتك', running: 'شغّال', in_progress: 'شغّال', done: 'خلصان', failed: 'فشل', new: 'جديد', pending: 'جديد' };
  var STG = { done: 'خلصان', in_progress: 'شغّال', running: 'شغّال', needs_approval: 'محتاج موافقة', failed: 'فشل', skipped: 'اتخطّى' };
  var COL = { done: 'st-done', in_progress: 'st-run', running: 'st-run', needs_approval: 'st-wait', failed: 'st-fail', skipped: 'st-skip' };

  function el(t, a, kids) {
    var e = document.createElement(t);
    for (var k in (a || {})) { if (k === 'text') e.textContent = a[k]; else e.setAttribute(k, a[k]); }
    (kids || []).forEach(function (c) { e.appendChild(c); });
    return e;
  }
  function cmdBlock() {
    return el('div', { 'class': 'pj-cmd' }, [el('small', { text: 'مسودة جاهزة. راجعها من ملفات الشركة؛ مفيش حاجة اتبعتت أو اتنشرت.' })]);
  }
  window.officeResumeCmd = cmdBlock;

  // Gate buttons: the owner's own click answers the gate (موافق / عدّل / ارفض). Text is set with textContent only.
  function post(url, body) {
    return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error((j.errors && j.errors[0]) || 'فشل'); return j; }); });
  }
  // The lists refresh by themselves; a note being typed must survive that (kept per project, restored on every rebuild).
  var drafts = {};
  window.officeTyping = function (box) { var a = document.activeElement; return Boolean(box && a && box.contains(a) && /^(INPUT|TEXTAREA)$/.test(a.tagName)); };
  function gateBlock(id, after) {
    var note = el('input', { type: 'text', 'aria-label': 'ملاحظة أو تعديل للمشروع ' + id, placeholder: 'تعديل (اختياري للموافقة)', 'class': 'pj-note' });
    note.value = drafts[id] || ''; note.addEventListener('input', function () { drafts[id] = note.value; });
    var out = el('small', { role: 'status' });
    function go(action) {
      var t = note.value.trim();
      if (action === 'edit' && !t) { out.textContent = 'اكتب التعديل الأول'; return; }
      out.textContent = '…';
      post('/api/projects/' + encodeURIComponent(id) + '/decision', { action: action, text: t }).then(function () { out.textContent = 'تمام'; delete drafts[id]; if (after) after(); }, function (e) { out.textContent = e.message; });
    }
    var yes = el('button', { type: 'button', text: 'موافق' }), edit = el('button', { type: 'button', text: 'اطلب تعديل' }), no = el('button', { type: 'button', text: 'ارفض' });
    yes.onclick = function () { go('approve'); }; edit.onclick = function () { go('edit'); }; no.onclick = function () { go('reject'); };
    return el('div', { 'class': 'pj-cmd' }, [note, yes, edit, no, out]);
  }
  window.officeGate = gateBlock;

  function msg(text, cls) { var m = $('#pjMsg'); m.textContent = ''; m.className = cls || ''; if (text) m.appendChild(document.createTextNode(text)); return m; }

  /* ---------- confirm + send ---------- */
  function ask(body) {
    pending = body; var c = $('#pjConfirm'); c.hidden = false; $('#pjYes').focus();
  }
  function cancel() { pending = null; $('#pjConfirm').hidden = true; }
  function send() {
    var body = pending; cancel(); if (!body) return;
    msg('بنشغّل ' + (body.kind === 'daily' ? 'الروتين اليومي' : 'تقرير الشهر') + '…');
    post('/api/routine', { kind: body.kind, month: body.month }).then(function () {
      msg((body.kind === 'daily' ? 'الروتين اليومي' : 'تقرير الشهر') + ' شغّال. النتيجة في شات الفريق، والمسودات مستنياك.', 'ok');
    }, function (e) { msg(e.message, 'pj-err'); });
  }
  /* ---------- editable summary review (draft) ---------- */
  document.body.appendChild($('#pjDraftModal')); // outside the transformed window so it centers on the screen
  var draft = null; // { id?, request, constraints, meeting?, title? }
  function dmsg(t, bad) { var m = $('#pjDraftMsg'); m.textContent = t || ''; m.className = bad ? 'pj-err' : ''; }
  function openDraft(d) {
    draft = { id: d.id || null, meeting: d.meeting || null, title: d.title || '' };
    $('#pjDraftReq').value = d.request || ''; $('#pjDraftCons').value = d.constraints || '';
    dmsg(''); $('#pjDraftSave').disabled = false; $('#pjDraftGo').disabled = false;
    var tabEl = $('#tab-projects'), tb = document.querySelector('#dock [data-tab="projects"]') || document.querySelector('[data-tab="projects"]'); if (tabEl && tb && !tabEl.getClientRects().length) tb.click();
    $('#pjDraftModal').hidden = false; $('#pjDraftReq').focus();
  }
  window.officeDraft = openDraft;
  function closeDraft() { $('#pjDraftModal').hidden = true; draft = null; }
  function draftSubmit(start) {
    var d = draft; if (!d) return;
    var request = $('#pjDraftReq').value.trim(), constraints = $('#pjDraftCons').value.trim();
    if (request.length < 3) { dmsg('اكتب ملخص المشروع الأول', true); return; }
    $('#pjDraftSave').disabled = true; $('#pjDraftGo').disabled = true; dmsg('…');
    var p;
    if (d.id) {
      p = fetch('/api/projects/' + encodeURIComponent(d.id) + '/brief', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ request: request, constraints: constraints }) })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error((j.errors && j.errors[0]) || 'فشل'); return { id: d.id }; }); })
        .then(function (j) { return start ? post('/api/projects/' + encodeURIComponent(d.id) + '/start').then(function () { return { id: j.id, started: true }; }) : { id: j.id, started: false }; });
    } else {
      p = post('/api/projects/new', { request: request, constraints: constraints, meeting: d.meeting || undefined, title: d.title || undefined, startNow: start });
    }
    p.then(function (j) {
      closeDraft();
      msg(j.started ? 'المشروع ' + j.id + ' اتسجل وبدأ يشتغل. التقدم هنا وفي شات الفريق، والموافقات في "في انتظارك".' : j.note ? 'المشروع ' + j.id + ' اتسجل بس ما بدأش: ' + j.note : 'المشروع ' + j.id + ' اتحفظ كمسودة. اضغط "تعديل الملخص" أو "ابدأ المشروع" وقت ما تحب.', j.started || !j.note ? 'ok' : 'pj-err');
      $('#pjReq').value = ''; loadProjects();
    }, function (e) { dmsg(e.message, true); $('#pjDraftSave').disabled = false; $('#pjDraftGo').disabled = false; });
  }
  function editDraft(id) {
    fetch('/api/projects/' + encodeURIComponent(id) + '/brief', { cache: 'no-store' }).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error((j.errors && j.errors[0]) || 'فشل'); return j; }); })
      .then(function (j) { openDraft({ id: id, request: j.request, constraints: j.constraints }); }, function (e) { msg(e.message, 'pj-err'); });
  }

  function shellPoll() {
    clearTimeout(shellTimer); shellTimer = null;
    fetch('/api/shell/status').then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (s) {
      var t = { ready: 'Shell الموظفين جاهز ✓', downloading: 'بنجهّز Shell الموظفين (تحميل)…', extracting: 'بنجهّز Shell الموظفين (فك)…', idle: 'بنجهّز Shell الموظفين…', error: 'Shell الموظفين فشل: ' + (s.error || '') };
      $('#pjShell').textContent = s.needed ? (t[s.phase] || '') : 'Shell الموظفين جاهز ✓';
      $('#pjShellRetry').hidden = s.phase !== 'error';
      if (s.phase !== 'ready' && s.needed) shellTimer = setTimeout(shellPoll, 3000);
    }).catch(function () {});
  }
  $('#pjShellRetry').onclick = function () { post('/api/shell/retry').then(shellPoll); };
  shellPoll();
  function signIn() {
    var m = $('#pjUpdMsg'), l = $('#pjGhLink');
    post('/api/update/signin').then(function (s) {
      if (s.state !== 'waiting') { m.textContent = s.msg || 'تعذّر تسجيل الدخول'; return; }
      var su = safeUrl(s.url);
      if (!su) { m.textContent = 'رابط تسجيل الدخول مش صالح'; return; }
      l.href = su; l.hidden = false; l.textContent = 'افتح GitHub واكتب الكود: ' + s.userCode; m.textContent = 'اكتب الكود ' + s.userCode + ' في صفحة GitHub وأنا هكمّل لوحدي';
      try { window.open(su, '_blank', 'noopener'); } catch (e) { /* link shown */ }
      (function wait() {
        fetch('/api/update/signin').then(function (r) { if (!r.ok) throw new Error('فشل'); return r.json(); }).then(function (x) {
          if (x.state === 'waiting') return setTimeout(wait, 2500);
          l.hidden = true; if (x.state === 'done') { m.textContent = 'تم تسجيل الدخول ✓'; update(); } else m.textContent = x.msg || 'فشل تسجيل الدخول';
        }).catch(function (e) { m.textContent = e.message; });
      })();
    }, function (e) { m.textContent = e.message; });
  }
  function update() {
    var m = $('#pjUpdMsg'); m.textContent = 'بنحدّث…'; post('/api/update').then(function poll() {
      fetch('/api/update').then(function (r) { if (!r.ok) throw new Error('فشل'); return r.json(); }).then(function (u) {
        if (u.running) return setTimeout(poll, 1500);
        if (u.last && u.last.needsLogin) return signIn();
        m.textContent = (u.last && u.last.msg) || '';
      }).catch(function (e) { m.textContent = e.message; });
    }, function (e) { m.textContent = e.message; });
  }
  $('#pjUpdate').onclick = update;
  /* ---------- automatic update: on/off toggle + last status ---------- */
  function autoRender(u) {
    var a = u.auto || {}, box = $('#pjAuto'), parts = [];
    box.checked = a.enabled !== false;
    if (a.enabled === false) parts.push('التحديث التلقائي مقفول');
    else {
      if (a.lastCheck) parts.push('آخر فحص: ' + new Date(a.lastCheck).toLocaleString('ar-EG'));
      if (a.lastResult) parts.push(a.lastResult);
      if (a.waiting) parts.push('هيتطبّق أول ما الشغل يخلص');
    }
    var r = u.lastRun; if (r && r.rolledBack) parts.push('آخر تحديث فشل ورجعنا للنسخة القديمة (' + (r.reason || '') + ')'); else if (r && r.ok) parts.push('آخر تحديث اتأكّد ✓');
    if (u.pendingVerify) parts.push('بيتأكّد من النسخة الجديدة…');
    $('#pjAutoMsg').textContent = parts.join(' · ');
  }
  function autoPoll() { fetch('/api/update').then(function (r) { return r.ok ? r.json() : null; }).then(function (u) { if (u) autoRender(u); }).catch(function () {}); }
  $('#pjAuto').onchange = function () {
    var on = this.checked; post('/api/update/auto', { enabled: on }).then(autoRender, function (e) { $('#pjAutoMsg').textContent = e.message; });
  };
  autoPoll(); setInterval(autoPoll, 30000);
  /* ---------- self-test (real end-to-end smoke test on this computer, throwaway temp project) ---------- */
  var STI = { pass: '✓', warn: '!', fail: '✗', skip: '–', running: '…' };
  function renderSelfTest(t) {
    var box = $('#stBox'), m = $('#pjSelfMsg'), b = $('#pjSelfTest');
    if (!box || !t || !t.steps) return;
    b.disabled = t.state === 'running';
    m.textContent = t.state === 'running' ? 'الفحص شغّال (ممكن ياخد كام دقيقة)…' : (t.summary_ar || '');
    box.textContent = '';
    if (!t.steps.length) return;
    t.steps.forEach(function (x) {
      var card = el('article', { 'class': 'pj-card st-' + x.status, 'aria-label': x.title }, [
        el('div', { 'class': 'row' }, [el('strong', { text: (STI[x.status] || '') + ' ' + x.title })]),
        el('small', { text: x.detail || '' })]);
      if (x.hint) card.appendChild(el('small', { text: 'الحل: ' + x.hint }));
      box.appendChild(card);
    });
  }
  function pollSelfTest() {
    fetch('/api/selftest', { cache: 'no-store' }).then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (t) {
      renderSelfTest(t); if (t.state === 'running') setTimeout(pollSelfTest, 2500);
    }).catch(function () {});
  }
  $('#pjSelfTest').onclick = function () {
    $('#pjSelfMsg').textContent = 'بنبدأ…'; this.disabled = true;
    post('/api/selftest').then(function (t) { renderSelfTest(t); setTimeout(pollSelfTest, 2500); }, function (e) { $('#pjSelfMsg').textContent = e.message; $('#pjSelfTest').disabled = false; });
  };
  pollSelfTest();
  $('#pjYes').onclick = send; $('#pjNo').onclick = cancel;
  $('#pjDraftSave').onclick = function () { draftSubmit(false); };
  $('#pjDraftGo').onclick = function () { draftSubmit(true); };
  $('#pjDraftCancel').onclick = closeDraft;
  $('#pjDraftModal').addEventListener('keydown', function (e) { if (e.key === 'Escape') closeDraft(); });
  $('#pjNewForm').onsubmit = function (e) {
    e.preventDefault(); var v = $('#pjReq').value.trim();
    if (!v) { msg('اكتب طلب العميل الأول', 'pj-err'); $('#pjReq').focus(); return; }
    openDraft({ request: v });
  };
  $('#pjDaily').onclick = function () { ask({ kind: 'daily' }); };
  $('#pjReport').onclick = function () { var m = $('#pjMonth').value; if (!/^\d{4}-\d{2}$/.test(m)) { msg('اختار الشهر', 'pj-err'); return; } ask({ kind: 'report', month: m }); };
  (function () { var d = new Date(); $('#pjMonth').value = d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2); })();

  /* ---------- projects ---------- */
  function strip(p) {
    var ul = el('ul', { 'class': 'pj-strip', 'aria-label': 'مراحل المشروع' }), st = p.stages || {};
    agents.forEach(function (a) {
      var s = st[a.id], name = a.title_ar || a.id;
      ul.appendChild(el('li', { 'class': COL[s] || 'st-none', title: name + ': ' + (STG[s] || 'لسه'), 'aria-label': name + ': ' + (STG[s] || 'لسه') }));
    });
    return ul;
  }
  var KIND = { running: ['🟢 شغّال', 'st-run'], stopped: ['🟠 واقف', 'st-wait'], waiting: ['🟡 مستني', 'st-wait'], failed: ['🔴 فشل', 'st-fail'], done: ['✅ خلص', 'st-done'], queued: ['⚪ لسه ما بدأش', 'st-none'] };
  // one responsible owner employee per project + the departments working in parallel right now + direct handoff notes
  function ownerLine(p) {
    var chips = [];
    function chip(cls, t) { chips.push(el('span', { 'class': 'pj-chip ' + cls, text: t })); }
    if (p.owner_agent) chip('own', '👤 المسؤول: ' + nameOf(p.owner_agent));
    if (p.parallel && p.parallel.length > 1) chip('par', '⇉ بالتوازي: ' + p.parallel.map(function (n) { return nameOf(n); }).join(' + '));
    if (p.handoffs && p.handoffs.length) chip('hnd', '⇄ تسليمات: ' + p.handoffs.length);
    if (p.escalations > 0) chip('esc', '⚠ تصعيد للمسؤول: ' + p.escalations);
    return el('div', { 'class': 'pj-owner' }, chips);
  }
  function statusLine(p) {
    var s = p.status || { kind: 'queued', reason_ar: '' }, k = KIND[s.kind] || KIND.queued, who = s.kind === 'running' && p.current_stage ? ' (' + (nameOf(p.current_stage) || p.current_stage) + ')' : '';
    return el('div', { 'class': 'pj-status ' + k[1], role: 'status' }, [el('strong', { text: k[0] + who }), el('span', { text: ' ' + (s.reason_ar || '') })]);
  }
  function pendingBlock(p) {
    var pd = p.pending, box = el('div', { 'class': 'pj-why' });
    if (pd.reason) box.appendChild(el('div', { text: pd.reason }));
    if (pd.summary_ar) box.appendChild(el('div', { text: 'الملخص: ' + pd.summary_ar }));
    (pd.facts || []).forEach(function (f) { box.appendChild(el('div', { 'class': 'pj-fact', text: f })); });
    (pd.files || []).forEach(function (f) {
      var d = el('details', {}, [el('summary', { text: 'مسودة: ' + f })]), pre = el('pre', { 'class': 'pj-file' }), done = false;
      d.addEventListener('toggle', function () {
        if (!d.open || done) return; done = true; pre.textContent = '…';
        fetch('/api/projects/' + encodeURIComponent(p.id) + '/file?path=' + encodeURIComponent(f)).then(function (r) { return r.json(); })
          .then(function (j) { pre.textContent = j.text || (j.errors && j.errors[0]) || ''; }, function () { pre.textContent = 'تعذّر فتح الملف'; });
      });
      d.appendChild(pre); box.appendChild(d);
    });
    return box;
  }
  /* ---------- live preview + client export (local only, buttons shown when the project has a workspace) ---------- */
  var pvMsg = {};
  function extra(p) {
    var base = '/api/projects/' + encodeURIComponent(p.id), box = el('div', { 'class': 'pj-pv' }), out = el('small', { role: 'status', text: pvMsg[p.id] || '' });
    function note(t) { pvMsg[p.id] = t; out.textContent = t; loadProjects(); }
    var pv = el('button', { type: 'button', text: 'معاينة التطبيق' }), link = el('a', { 'class': 'pj-link', target: '_blank', rel: 'noopener noreferrer', text: 'افتح المعاينة' });
    link.hidden = true;
    function show(url) { var u = safeUrl(url); if (u && /^http:\/\/127\.0\.0\.1:\d+\/?$/.test(u)) { link.href = u; link.hidden = false; } }
    function active(on, url) { pv.textContent = on ? 'إيقاف المعاينة' : 'معاينة التطبيق'; pv.setAttribute('data-on', on ? '1' : ''); if (on) show(url); else link.hidden = true; }
    pv.onclick = function () {
      if (pv.disabled) return; pv.disabled = true; out.textContent = '…';
      var on = pv.getAttribute('data-on') === '1';
      post(base + '/preview/' + (on ? 'stop' : 'start')).then(function (j) {
        note(on ? 'المعاينة اتوقفت' : 'المعاينة شغّالة'); active(!on, j.url);
        if (!on) { var u = safeUrl(j.url); if (u) { try { window.open(u, '_blank', 'noopener'); } catch (e) { /* link shown */ } } }
      }, function (e) { note(e.message); }).then(function () { pv.disabled = false; });
    };
    fetch(base + '/preview/status', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) { if (j && j.running && j.id === p.id) active(true, j.url); }).catch(function () {});
    box.appendChild(pv); box.appendChild(link);
    if (p.state === 'done' || (p.stages && p.stages.qa === 'done')) {
      var ex = el('button', { type: 'button', text: 'تصدير للعميل' });
      ex.onclick = function () {
        if (ex.disabled) return; ex.disabled = true; out.textContent = '…';
        post(base + '/export').then(function (j) { note('اتصدّر ' + j.filesCount + ' ملف في ' + j.path); }, function (e) { note(e.message); }).then(function () { ex.disabled = false; });
      };
      box.appendChild(ex);
    }
    box.appendChild(out);
    return box;
  }

  function shots(p) {
    var box = el('div', { 'class': 'pj-shots', 'aria-label': 'لقطات اختبار الـ QA' });
    fetch('/api/projects/' + encodeURIComponent(p.id) + '/screenshots', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : { files: [] }; }).then(function (j) {
      (j.files || []).slice(0, 12).forEach(function (f) {
        var u = '/api/projects/' + encodeURIComponent(p.id) + '/screenshot/' + encodeURIComponent(f);
        var a = el('a', { href: u, target: '_blank', rel: 'noopener', title: f }), im = el('img', { src: u, alt: 'لقطة QA: ' + f, loading: 'lazy' });
        a.appendChild(im); box.appendChild(a);
      });
      if (!box.firstChild) box.hidden = true;
    }, function () { box.hidden = true; });
    return box;
  }
  function loadProjects() {
    var box = $('#pjList');
    if (loadingProjects) return;
    loadingProjects = true;
    fetch('/api/projects', { cache: 'no-store' }).then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (list) {
      if (window.officeTyping(box)) return; // do not rebuild under the user's cursor
      box.textContent = '';
      var t = new Date(); box.appendChild(el('small', { 'class': 'pj-upd', text: 'آخر تحديث: ' + t.toLocaleTimeString('ar-EG') }));
      if (!list.length) { box.appendChild(el('div', { 'class': 'empty', text: 'مفيش مشاريع لسه. ابعت طلب عميل جديد.' })); return; }
      list.forEach(function (p) {
        var wait = p.state === 'waiting_approval' || p.state === 'needs_approval';
        var card = el('article', { 'class': 'pj-card', 'aria-label': 'مشروع ' + p.id }, [
          el('div', { 'class': 'row' }, [el('strong', { text: p.id + (p.title ? ' - ' + p.title : '') }),
            el('span', { 'class': 'pj-state' + (wait ? ' st-wait' : ''), text: STATE[p.state] || p.state || '-' })]),
          el('div', { 'class': 'pj-cur', text: 'المرحلة الحالية: ' + (nameOf(p.current_stage) || '-') }), ownerLine(p), statusLine(p), strip(p)].concat(p.stages && p.stages.qa ? [shots(p)] : []));
        if (wait) {
          card.appendChild(el('strong', { 'class': 'pj-need', text: 'محتاج موافقتك' + (p.pending ? ': ' + nameOf(p.pending.stage) : '') }));
          if (p.pending) card.appendChild(pendingBlock(p));
          card.appendChild(p.pending ? gateBlock(p.id, loadProjects) : cmdBlock(p.id));
        }
        var sk = p.status && p.status.kind;
        if (sk === 'queued' || sk === 'failed' || sk === 'stopped') {
          var go = el('button', { type: 'button', text: sk === 'queued' ? 'ابدأ المشروع' : 'حاول تاني (كمّل من اللي وقف)' });
          go.onclick = function () { if (go.disabled) return; go.disabled = true; post('/api/projects/' + encodeURIComponent(p.id) + '/start').then(loadProjects, function (e) { go.textContent = e.message; go.disabled = false; }); };
          card.appendChild(go);
        }
        if (sk === 'queued' || p.state === 'queued') {
          var ed = el('button', { type: 'button', text: 'تعديل الملخص' });
          ed.onclick = function () { editDraft(p.id); };
          card.appendChild(ed);
        }
        if (sk === 'failed' || sk === 'stopped') {
          var si = el('button', { type: 'button', text: 'اطلب إصلاح من مسؤول التحسين' });
          si.onclick = function () { if (si.disabled) return; si.disabled = true; post('/api/self-improve', { project: p.id, stage: (p.status && p.status.stage) || p.current_stage || '' }).then(function () { si.textContent = 'مسؤول التحسين بدأ (النتيجة تحت)'; loadSelfImprove(); }, function (e) { si.textContent = e.message; si.disabled = false; }); };
          card.appendChild(si);
        }
        if (p.hasWorkspace) card.appendChild(extra(p));
        box.appendChild(card);
      });
    }).catch(function () {
      box.textContent = ''; var b = el('button', { text: 'إعادة المحاولة' }); b.onclick = loadProjects;
      box.appendChild(el('div', { 'class': 'empty', role: 'alert', text: 'تعذّر تحميل المشاريع. ' }, [b]));
    }).then(function () { loadingProjects = false; });
  }
  function nameOf(id) { for (var i = 0; i < agents.length; i++) if (agents[i].id === id) return agents[i].title_ar || id; return id; }

  /* ---------- gate buttons under the manager chat ---------- */
  function loadGates() {
    var box = $('#mgrGates'); if (!box || $('#tab-coordinator').hidden || document.hidden) return;
    if (loadingGates) return;
    loadingGates = true;
    fetch('/api/waiting').then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (l) {
      if (window.officeTyping(box)) return;
      box.textContent = '';
      l.filter(function (w) { return w.gate; }).forEach(function (w) {
        box.appendChild(el('div', { 'class': 'pj-card' }, [el('strong', { 'class': 'pj-need', text: w.project + ': ' + (w.approval_reason || 'محتاج موافقتك') }), el('small', { text: (w.summary_ar || '') + ' — التفاصيل والمسودات في صفحة المشاريع' }), gateBlock(w.project, loadGates)]));
      });
    }).catch(function () {}).then(function () { loadingGates = false; });
  }
  setInterval(loadGates, 5000);

  /* ---------- self-improve (monitoring officer fixes the company's own code; server/guard changes wait here) ---------- */
  var SI = { running: 'شغّال', needs_approval: 'مستني موافقتك', applied: 'اتطبّق', failed: 'فشل', no_changes: 'مفيش تعديل', rejected: 'اترفض' };
  function loadSelfImprove() {
    var box = $('#siBox'); if (!box || $('#tab-projects').hidden || document.hidden) return;
    fetch('/api/self-improve', { cache: 'no-store' }).then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (l) {
      if (window.officeTyping(box)) return;
      box.textContent = '';
      l = (l || []).filter(function (x) { return x.state === 'running' || x.state === 'needs_approval' || x.state === 'failed' || x.state === 'applied'; }).slice(0, 4);
      if (!l.length) return;
      box.appendChild(el('strong', { text: 'تحسين النظام (مسؤول التحسين)' }));
      l.forEach(function (x) {
        var card = el('article', { 'class': 'pj-card', 'aria-label': 'إصلاح ' + x.id }, [
          el('div', { 'class': 'row' }, [el('strong', { text: x.id + (x.project ? ' - ' + x.project : '') }), el('span', { 'class': 'pj-state' + (x.state === 'needs_approval' ? ' st-wait' : ''), text: SI[x.state] || x.state })]),
          el('small', { text: (x.approval_reason || x.summary || x.reason || '') })]);
        if (x.files && x.files.length) card.appendChild(el('small', { text: 'ملفات: ' + x.files.map(function (f) { return f.path; }).join('، ') }));
        if (x.state === 'needs_approval') {
          var out = el('small', { role: 'status' });
          var go = function (a) { out.textContent = '…'; post('/api/self-improve/' + encodeURIComponent(x.id) + '/decision', { action: a }).then(function () { out.textContent = 'تمام'; loadSelfImprove(); }, function (e) { out.textContent = e.message; }); };
          var y = el('button', { type: 'button', text: 'موافق وطبّق' }), n = el('button', { type: 'button', text: 'ارفض' });
          y.onclick = function () { go('approve'); }; n.onclick = function () { go('reject'); };
          card.appendChild(el('div', { 'class': 'pj-cmd' }, [y, n, out]));
        }
        box.appendChild(card);
      });
    }).catch(function () {});
  }
  setInterval(loadSelfImprove, 4000);

  /* ---------- polling ---------- */
  function visible() { return !$('#tab-projects').hidden && !document.hidden; }
  function tick() { if (visible()) loadProjects(); }
  function loadAgents() {
    return fetch('/api/agents', { cache: 'no-store' }).then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (a) { agents = Array.isArray(a) ? a : (a.agents || []); }).catch(function () { agents = []; });
  }
  document.querySelector('[data-tab="projects"]').addEventListener('click', function () {
    (agents.length ? Promise.resolve() : loadAgents()).then(function () { tick(); });
    if (!timer) timer = setInterval(tick, 3000);
  });
  document.addEventListener('visibilitychange', function () { if (visible()) tick(); });
})();
