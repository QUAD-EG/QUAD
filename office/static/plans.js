// Manager plans tab: owner asks for an idea, the manager researches and returns a plan.
// Nothing is built until the owner approves here. Text is set with textContent only.
(function () {
  'use strict';
  var root = document.getElementById('tab-plans');
  if (!root) return;
  var selected = null, poll = null, buildTimer = null, refreshing = false, showSeq = 0;
  function safeUrl(u) { try { var x = new URL(String(u), location.href); return x.protocol === 'http:' || x.protocol === 'https:' ? x.href : null; } catch (e) { return null; } }
  var STATUS = { drafting: 'المدير بيبحث دلوقتي…', waiting_approval: 'مستني موافقتك', approved: 'اتوافق عليها', failed: 'فشلت' };

  function el(t, a, kids) {
    var e = document.createElement(t);
    for (var k in (a || {})) { if (k === 'text') e.textContent = a[k]; else e.setAttribute(k, a[k]); }
    (kids || []).forEach(function (c) { e.appendChild(c); });
    return e;
  }
  function api(method, url, body) {
    var opts = { method: method, headers: {} };
    if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    return fetch(url, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) throw new Error((j.errors && j.errors[0]) || ('خطأ ' + r.status));
        return j;
      });
    });
  }
  function list(items) { return el('ul', {}, items.map(function (t) { return el('li', { text: String(t) }); })); }

  root.textContent = '';
  var h = el('h2', { text: 'الخطط والمدير' });
  var req = el('textarea', { id: 'planReq', rows: '3', 'aria-label': 'فكرة البرنامج', placeholder: 'اكتب فكرة البرنامج اللي عايزه…' });
  var send = el('button', { type: 'button', text: 'ابعت للمدير' });
  var msg = el('p', { role: 'status', 'aria-live': 'polite' });
  var listEl = el('ul', { id: 'planList', 'aria-label': 'الخطط' });
  var detail = el('div', { id: 'planDetail', 'aria-live': 'polite' });
  var fb = el('textarea', { rows: '2', 'aria-label': 'ملاحظات للمدير', placeholder: 'اكتب ملاحظة للمدير…' });
  var fbSend = el('button', { type: 'button', text: 'ابعت الملاحظة' });
  var fbList = el('ul', { 'aria-label': 'الملاحظات' });
  root.appendChild(h);
  var trBox = el('div', { id: 'testRuns', 'aria-live': 'polite' });
  root.appendChild(el('h3', { text: 'جرّب النسخة الاختبارية' }));
  root.appendChild(trBox);
  function loadRuns() {
    api('GET', '/api/test-runs').then(function (items) {
      trBox.textContent = '';
      if (!items.length) { trBox.appendChild(el('p', { text: 'مفيش مشروع متبني لسه يتجرّب.' })); return; }
      items.forEach(function (c) {
        var row = el('div', { 'data-run': c.id }, [el('span', { text: c.id + ' ' })]);
        if (!c.runnable) { row.appendChild(el('span', { text: '(لسه مفيهوش نسخة تتشغّل)' })); trBox.appendChild(row); return; }
        if (c.running) {
          var su = safeUrl(c.url);
          if (su) row.appendChild(el('a', { href: su, target: '_blank', rel: 'noopener', text: 'افتح النسخة' }));
          var stop = el('button', { type: 'button', text: 'قفّل النسخة' });
          stop.onclick = function () { api('POST', '/api/test-runs/stop', { project: c.id }).then(loadRuns).catch(function (e) { msg.textContent = e.message; }); };
          row.appendChild(stop);
        } else {
          var go = el('button', { type: 'button', text: 'شغّل النسخة الاختبارية' });
          go.onclick = function () { if (go.disabled) return; go.disabled = true; api('POST', '/api/test-runs/start', { project: c.id }).then(loadRuns).catch(function (e) { msg.textContent = e.message; go.disabled = false; }); };
          row.appendChild(go);
        }
        trBox.appendChild(row);
      });
    }).catch(function () {});
  }
  loadRuns();
  root.appendChild(el('div', {}, [req, send, msg]));
  root.appendChild(el('h3', { text: 'الخطط' }));
  root.appendChild(listEl);
  root.appendChild(detail);
  root.appendChild(el('h3', { text: 'صندوق الملاحظات' }));
  root.appendChild(el('div', {}, [fb, fbSend]));
  root.appendChild(fbList);

  send.onclick = function () {
    var t = req.value.trim();
    if (t.length < 3) { msg.textContent = 'اكتب فكرة واضحة الأول.'; return; }
    send.disabled = true; msg.textContent = 'ابعتّها للمدير…';
    api('POST', '/api/plans', { request: t }).then(function (p) {
      req.value = ''; msg.textContent = 'المدير بدأ يبحث. هتلاقي الخطة هنا.';
      selected = p.id; refresh();
    }).catch(function (e) { msg.textContent = e.message; }).then(function () { send.disabled = false; });
  };

  function refresh() {
    if (refreshing) return;
    refreshing = true;
    api('GET', '/api/plans').then(function (items) {
      listEl.textContent = '';
      items.forEach(function (p) {
        var b = el('button', { type: 'button', text: (p.request || '').slice(0, 60) + ' — ' + (STATUS[p.status] || p.status) });
        b.onclick = function () { selected = p.id; show(); };
        listEl.appendChild(el('li', {}, [b]));
      });
      if (!selected && items.length) selected = items[0].id;
      show();
      var busy = items.some(function (p) { return p.status === 'drafting'; });
      if (busy && !poll) poll = setInterval(refresh, 3000);
      if (!busy && poll) { clearInterval(poll); poll = null; }
    }).catch(function () { msg.textContent = 'ما قدرتش أقرا الخطط من المكتب.'; }).then(function () { refreshing = false; });
  }

  function show() {
    detail.textContent = '';
    clearTimeout(buildTimer); buildTimer = null;
    if (!selected) { detail.appendChild(el('p', { text: 'مفيش خطط لسه.' })); return; }
    var seq = ++showSeq;
    api('GET', '/api/plans/' + encodeURIComponent(selected)).then(function (p) {
      if (seq !== showSeq) return;
      detail.textContent = '';
      detail.appendChild(el('h3', { text: 'الخطة: ' + STATUS[p.status] }));
      detail.appendChild(el('p', { text: 'طلبك: ' + p.request }));
      if (p.status === 'failed') { detail.appendChild(el('p', { role: 'alert', text: 'المدير ما قدرش يكمل: ' + (p.error || '') })); return; }
      if (!p.plan) return;
      var pl = p.plan;
      detail.appendChild(el('p', { text: pl.summary_ar || '' }));
      if (Array.isArray(pl.similar_products)) detail.appendChild(el('div', {}, [el('h4', { text: 'منتجات مشابهة' }), list(pl.similar_products.map(function (x) { return [x.name, x.url, x.note].filter(Boolean).join(' — '); }))]));
      if (Array.isArray(pl.features)) detail.appendChild(el('div', {}, [el('h4', { text: 'الميزات' }), list(pl.features.map(function (x) { return x.name_ar + (x.why ? ' — ' + x.why : ''); }))]));
      if (Array.isArray(pl.screens)) detail.appendChild(el('div', {}, [el('h4', { text: 'الشاشات' }), list(pl.screens)]));
      detail.appendChild(el('p', { text: 'المدة التقريبية: ' + (pl.timeline_days || '؟') + ' يوم' }));
      detail.appendChild(el('p', { text: pl.price_egp != null ? 'السعر المقترح: ' + pl.price_egp + ' جنيه (السعر النهائي بتحدده أنت)' : (pl.price_note_ar || 'السعر بتحدده أنت') }));
      if (Array.isArray(pl.risks) && pl.risks.length) detail.appendChild(el('div', {}, [el('h4', { text: 'مخاطر' }), list(pl.risks)]));
      if (Array.isArray(pl.questions_for_owner) && pl.questions_for_owner.length) detail.appendChild(el('div', {}, [el('h4', { text: 'أسئلة ليك' }), list(pl.questions_for_owner)]));
      if (Array.isArray(p.transcript) && p.transcript.length) {
        detail.appendChild(el('h4', { text: 'محضر اجتماع الفريق' }));
        detail.appendChild(list(p.transcript.map(function (t) { return t.agent + ': ' + t.text; })));
      }
      if (p.status === 'waiting_approval') {
        var ok = el('button', { type: 'button', text: 'موافق على الخطة' });
        ok.onclick = function () { decide({ action: 'approve' }); };
        var notes = el('textarea', { rows: '2', 'aria-label': 'تعديلات على الخطة', placeholder: 'عايز تعديل إيه؟' });
        var ed = el('button', { type: 'button', text: 'اطلب تعديل' });
        ed.onclick = function () { decide({ action: 'edit', notes: notes.value }); };
        detail.appendChild(el('div', {}, [ok, notes, ed]));
      }
      if (p.status === 'approved') {
        detail.appendChild(el('p', { text: 'الخطة اتوافق عليها. لوحة المهام دي للمتابعة بس، ومفيش بناء تلقائي من هنا.' }));
        var mk = el('button', { type: 'button', text: 'حوّل الميزات لمهام' });
        mk.onclick = function () { if (mk.disabled) return; mk.disabled = true; api('POST', '/api/plans/' + encodeURIComponent(selected) + '/tasks', {}).then(loadTasks).catch(function (e) { msg.textContent = e.message; }).then(function () { mk.disabled = false; }); };
        detail.appendChild(el('div', {}, [mk]));
        detail.appendChild(el('div', { id: 'taskBox', 'aria-live': 'polite' }));
        var bb = el('button', { type: 'button', text: 'ابدأ البناء' });
        bb.onclick = function () { if (bb.disabled) return; bb.disabled = true; api('POST', '/api/plans/' + encodeURIComponent(selected) + '/build', {}).then(loadBuild).catch(function (e) { msg.textContent = e.message; }).then(function () { bb.disabled = false; }); };
        detail.appendChild(el('div', {}, [bb]));
        detail.appendChild(el('div', { id: 'buildBox', 'aria-live': 'polite' }));
        loadBuild();
      }
    }).catch(function (e) { if (seq === showSeq) detail.appendChild(el('p', { role: 'alert', text: e.message })); });
  }

  var LBL = { queued: 'في الانتظار', running: 'شغّال', done: 'خلص', failed: 'فشل' };
  function loadTasks() {
    var box = document.getElementById('taskBox');
    if (!box || !selected) return;
    api('GET', '/api/tasks?plan=' + encodeURIComponent(selected)).then(function (items) {
      box.textContent = '';
      if (!items.length) { box.appendChild(el('p', { text: 'مفيش مهام لسه.' })); return; }
      box.appendChild(el('h4', { text: 'لوحة المهام' }));
      items.forEach(function (t) {
        var row = el('div', { 'data-task': t.id }, [el('span', { text: t.title + ' — ' + (LBL[t.status] || t.status) + ' ' })]);
        ['running', 'done', 'failed'].forEach(function (st) {
          var b = el('button', { type: 'button', text: LBL[st] });
          b.onclick = function () { api('PATCH', '/api/tasks/' + encodeURIComponent(t.id), { status: st }).then(loadTasks).catch(function (e) { msg.textContent = e.message; }); };
          row.appendChild(b);
        });
        box.appendChild(row);
      });
    }).catch(function () {});
  }

  var STEP_LBL = { done: 'خلص', running: 'شغّال', failed: 'فشل' };
  function loadBuild() {
    var box = document.getElementById('buildBox');
    if (!box || !selected) return;
    api('GET', '/api/builds/' + encodeURIComponent(selected)).then(function (b) {
      box.textContent = '';
      if (b.status === 'none') { box.appendChild(el('p', { text: 'البناء لسه ما بدأش.' })); return; }
      box.appendChild(el('h4', { text: 'البناء: ' + (b.status === 'done' ? 'خلص' : b.status === 'failed' ? 'وقف بسبب فشل' : 'شغّال') + ' (' + b.project_id + ')' }));
      box.appendChild(list(b.steps.map(function (s) { return s.agent + ' — المسؤول: ' + s.assignee + ' — ' + (STEP_LBL[s.status] || s.status) + ' — محاولات: ' + s.attempts; })));
      clearTimeout(buildTimer); buildTimer = b.status === 'running' ? setTimeout(loadBuild, 3000) : null;
    }).catch(function () {});
  }

  var deciding = false;
  function decide(body) {
    if (deciding) return;
    deciding = true;
    api('POST', '/api/plans/' + encodeURIComponent(selected) + '/decision', body).then(function () {
      msg.textContent = body.action === 'approve' ? 'اتوافق على الخطة.' : 'بعتّ التعديل للمدير.';
      refresh();
    }).catch(function (e) { msg.textContent = e.message; }).then(function () { deciding = false; });
  }

  function loadFeedback() {
    api('GET', '/api/feedback').then(function (items) {
      fbList.textContent = '';
      items.slice().reverse().forEach(function (f) { fbList.appendChild(el('li', { text: f.text })); });
    }).catch(function () {});
  }
  fbSend.onclick = function () {
    var t = fb.value.trim();
    if (t.length < 2) return;
    api('POST', '/api/feedback', { text: t }).then(function () { fb.value = ''; loadFeedback(); }).catch(function (e) { msg.textContent = e.message; });
  };

  refresh();
  loadFeedback();
})();
