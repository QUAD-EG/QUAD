/* Monitor + shared memory tab: agent grid, Focus Mode (live stream, steer, stop) and memory search. DOM nodes only (createElement + textContent). */
(function () {
  'use strict';
  var sec = document.getElementById('tab-monitor'); if (!sec) return;
  var agents = [], focus = null, es = null, lines = [], pollT = null;
  function el(t, c, txt) { var e = document.createElement(t); if (c) e.className = c; if (txt != null) e.textContent = txt; return e; }
  function btn(txt, fn, c) { var b = el('button', c || null, txt); b.type = 'button'; b.onclick = fn; return b; }
  function api(path, method, body) {
    return fetch(path, { method: method || 'GET', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' })
      .then(function (r) { return r.json().catch(function () { return {}; }); });
  }
  var ST = { running: 'شغّال', idle: 'خامل', done: 'خلّص', failed: 'فشل', stopped: 'اتوقف', stopping: 'بيتوقف' };
  var grid = el('div', 'mon-grid'), drawer = el('div', 'mon-drawer'), mem = el('div', 'mon-mem');
  drawer.hidden = true;
  sec.append(el('h3', null, 'الموظفين'), grid, drawer, el('h3', null, 'ذاكرة الشركة'), mem);

  function fmt(n) { return n >= 1000 ? (n / 1000).toFixed(n >= 100000 ? 0 : 1) + 'k' : String(n); }
  function renderGrid() {
    grid.textContent = '';
    agents.forEach(function (a) {
      var b = a.breaker || {}, card = el('button', 'mon-card' + (b.circuitOpen ? ' open' : '') + (focus === a.role ? ' sel' : '')); card.type = 'button';
      var top = el('div', 'mon-top'); top.append(el('strong', null, a.title || a.role), el('i', 'mon-st ' + a.status, ST[a.status] || a.status));
      var tk = b.maxDailyTokens ? Math.min(100, Math.round((b.tokensToday || 0) / b.maxDailyTokens * 100)) : 0;
      var bar = el('div', 'mon-bar'); var fill = el('b'); fill.style.width = tk + '%'; bar.append(fill);
      var meta = el('small', null, 'توكنز ' + fmt(b.tokensToday || 0) + '/' + fmt(b.maxDailyTokens || 0) + ' · $' + (b.usdToday || 0).toFixed(2) + '/$' + (b.maxDailyUsd || 0));
      var badge = el('span', 'mon-badge ' + (b.circuitOpen ? 'bad' : 'ok'), b.circuitOpen ? 'مفتوح' : 'سليم');
      card.append(top, bar, meta, badge);
      card.onclick = function () { if (window.QuadFocus) window.QuadFocus.open(a.role); else open(a.role); };
      grid.append(card);
    });
  }
  function loadAgents() {
    return api('/api/monitor/agents').then(function (j) { if (j && j.agents) { agents = j.agents; renderGrid(); if (focus) renderDrawerHead(); } }).catch(function () {});
  }

  /* ---- Focus Mode ---- */
  var logBox = el('pre', 'mon-log'), head = el('div', 'mon-dhead'), ctrls = el('div', 'mon-ctrl');
  logBox.setAttribute('aria-live', 'polite'); logBox.setAttribute('dir', 'auto');
  var note = el('input'); note.type = 'text'; note.maxLength = 1000; note.placeholder = 'توجيه للخطوة الجاية…'; note.setAttribute('aria-label', 'توجيه للموظف');
  var saf = el('input'); saf.type = 'checkbox'; var safL = el('label', 'mon-saf'); safL.append(saf, document.createTextNode(' إيقاف بعد الخطوة'));
  var capT = el('input'); capT.type = 'number'; capT.min = '0'; capT.placeholder = 'حد التوكنز اليومي'; capT.setAttribute('aria-label', 'حد التوكنز اليومي');
  var capU = el('input'); capU.type = 'number'; capU.min = '0'; capU.step = '0.5'; capU.placeholder = 'حد الدولار اليومي'; capU.setAttribute('aria-label', 'حد الدولار اليومي');
  var msg = el('small', 'mon-msg');
  var resetB = btn('إعادة ضبط القاطع', function () { post('reset-breaker', {}, 'القاطع اتضبط'); }, 'warn');
  ctrls.append(
    note, btn('إرسال توجيه', function () { post('steer', { note: note.value }, 'التوجيه اتحفظ، هيوصل في الخطوة الجاية'); }),
    safL, btn('إيقاف فوري', function () { post('stop', {}, 'اتبعت أمر الإيقاف'); }, 'danger'), resetB,
    capT, capU, btn('حفظ الحدود', function () { post('limits', { maxDailyTokens: Number(capT.value), maxDailyUsd: Number(capU.value) }, 'الحدود اتحفظت'); })
  );
  saf.onchange = function () { post('stop-after-step', { on: saf.checked }, saf.checked ? 'هيقف بعد الخطوة' : 'اتلغى الإيقاف بعد الخطوة'); };
  drawer.append(head, logBox, ctrls, msg);
  function post(act, body, ok) {
    if (!focus) return;
    api('/api/monitor/' + encodeURIComponent(focus) + '/' + act, 'POST', body).then(function (j) { msg.textContent = j && j.ok ? ok : ((j && j.errors && j.errors[0]) || 'فشل'); loadAgents(); });
  }
  function renderDrawerHead() {
    var a = agents.find(function (x) { return x.role === focus; }) || { role: focus, breaker: {} };
    head.textContent = ''; head.append(el('strong', null, (a.title || a.role) + ' · ' + (ST[a.status] || a.status || '')), el('small', null, a.last ? (a.last.model + ' · ' + (a.last.projectId || '')) : ''));
    resetB.hidden = !(a.breaker && a.breaker.circuitOpen); saf.checked = !!a.stopAfterStep;
    if (document.activeElement !== capT) capT.value = a.breaker && a.breaker.maxDailyTokens != null ? a.breaker.maxDailyTokens : '';
    if (document.activeElement !== capU) capU.value = a.breaker && a.breaker.maxDailyUsd != null ? a.breaker.maxDailyUsd : '';
  }
  function addLine(l) {
    var d = el('div', 'ln ' + l.kind, l.text); logBox.append(d);
    while (logBox.childNodes.length > 300) logBox.removeChild(logBox.firstChild);
    logBox.scrollTop = logBox.scrollHeight;
  }
  function open(role) {
    focus = role; drawer.hidden = false; msg.textContent = ''; logBox.textContent = ''; renderGrid(); renderDrawerHead();
    if (window.QuadDesk) window.QuadDesk.open('monitor');
    loadLines(role); connect(); liveChip(role);
  }
  function loadLines(role) {
    api('/api/monitor/' + encodeURIComponent(role) + '/lines').then(function (j) { if (focus === role && j && j.lines) { logBox.textContent = ''; j.lines.forEach(addLine); } });
  }
  function mergeSnapshot(list) {
    list.forEach(function (n) { var a = agents.find(function (x) { return x.role === n.role; }); if (a) Object.assign(a, n); });
    if (!agents.length) loadAgents(); else { renderGrid(); if (focus) renderDrawerHead(); }
    liveChip(focus);
  }
  /* 3D office employee panel: live status chip for the selected employee */
  var chip = null;
  function liveChip(role) {
    var p = document.getElementById('o3Panel'); if (!p) return;
    if (!chip) { chip = el('small', 'mon-chip'); chip.setAttribute('aria-live', 'polite'); var t = document.getElementById('o3Title'); if (t && t.parentNode) t.parentNode.append(chip); else return; }
    var cur = p.dataset.agent; if (!cur) { chip.textContent = ''; return; }
    var a = agents.find(function (x) { return x.role === cur; });
    chip.textContent = a ? (ST[a.status] || a.status) + (a.last && a.last.tokensOut ? ' · ' + fmt((a.last.tokensIn || 0) + (a.last.tokensOut || 0)) + ' توكن' : '') : '';
  }
  function connect() {
    if (es || typeof EventSource === 'undefined') return;
    try { es = new EventSource('/api/monitor/stream'); } catch (e) { es = null; return; }
    es.onopen = function () { loadAgents(); if (focus) loadLines(focus); }; /* reconnect: runs that started while we were away */
    es.onmessage = function (m) {
      var ev; try { ev = JSON.parse(m.data); } catch (e) { return; }
      if (ev.type === 'snapshot' && ev.agents) { mergeSnapshot(ev.agents); return; }
      if (ev.type === 'line' && ev.role === focus) addLine(ev.line);
      else { if (ev.type === 'start' && ev.run && ev.run.role === focus) { logBox.textContent = ''; loadLines(focus); } loadAgents(); }
      if (ev.type === 'start' || ev.type === 'end') liveChip(ev.run && ev.run.role);
    };
    es.onerror = function () { /* EventSource retries by itself */ };
  }
  window.quadMonitorFocus = open;

  /* ---- Shared memory search ---- */
  var qIn = el('input'); qIn.type = 'search'; qIn.placeholder = 'ابحث في الدروس والقيود والمتطلبات والـ skills…'; qIn.setAttribute('aria-label', 'بحث في ذاكرة الشركة');
  var res = el('div', 'mon-res');
  var bar = el('div', 'mon-mbar'); bar.append(qIn, btn('بحث', go)); mem.append(bar, res);
  qIn.addEventListener('keydown', function (e) { if (e.key === 'Enter') go(); });
  function go() {
    var q = qIn.value.trim(); res.textContent = ''; if (!q) return;
    res.append(el('small', null, 'بنبحث…'));
    api('/api/memory/search?q=' + encodeURIComponent(q)).then(function (j) {
      res.textContent = '';
      var r = (j && j.results) || [];
      if (!r.length) { res.append(el('small', null, 'مفيش نتائج')); return; }
      r.forEach(function (h) {
        var d = el('details', 'mon-hit'), s = el('summary', null, h.title + ' · سطر ' + h.line);
        d.append(s, el('p', null, h.snippet), el('small', null, h.path)); res.append(d);
      });
    }).catch(function () { res.textContent = ''; res.append(el('small', null, 'البحث فشل')); });
  }

  /* 3D office: a "مراقبة" button on the employee panel opens Focus Mode on that agent */
  var close = document.getElementById('o3Close');
  if (close && close.parentNode) { var fb = btn('مراقبة', function () { var p = document.getElementById('o3Panel'); if (p && p.dataset.agent) { if (window.QuadFocus) window.QuadFocus.open(p.dataset.agent); else open(p.dataset.agent); } }, 'mon-o3'); close.parentNode.insertBefore(fb, close.nextSibling); }

  function sync() { if (!sec.hidden) { loadAgents(); if (!pollT) pollT = setInterval(loadAgents, 5000); connect(); } else { clearInterval(pollT); pollT = null; } }
  loadAgents(); connect();
  var o3p = document.getElementById('o3Panel'); if (o3p) new MutationObserver(function () { liveChip(); }).observe(o3p, { attributes: true, attributeFilter: ['data-agent', 'hidden'] });
  new MutationObserver(sync).observe(sec, { attributes: true, attributeFilter: ['hidden'] });
  sync();
})();
