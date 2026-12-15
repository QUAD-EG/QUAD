/* Focus Mode: one hired agent in full view (live streaming output, tokens/cost vs cap, breaker, steer box, stop / restart-session)
   plus the Monitor bar (one chip per hired agent). Opened from the 3D office, the Monitor bar or the Monitor window.
   DOM nodes only (createElement + textContent). */
(function () {
  'use strict';
  var sec = document.getElementById('tab-focus'), bar = document.getElementById('mbar'); if (!sec) return;
  var role = null, es = null, info = null, roster = [], agents = [], pollT = null;
  var ST = { running: 'شغّال', idle: 'خامل', done: 'خلّص', failed: 'فشل', stopped: 'اتوقف', stopping: 'بيتوقف' };
  function el(t, c, txt) { var e = document.createElement(t); if (c) e.className = c; if (txt != null) e.textContent = txt; return e; }
  function btn(txt, fn, c) { var b = el('button', c || null, txt); b.type = 'button'; b.onclick = fn; return b; }
  function api(method, url, body) {
    return fetch(url, { method: method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { j._status = r.status; return j; }); });
  }
  function fmt(n) { n = Number(n) || 0; return n >= 1000 ? (n / 1000).toFixed(n >= 100000 ? 0 : 1) + 'k' : String(n); }
  function pct(a, b) { return b > 0 ? Math.min(100, Math.round((a || 0) / b * 100)) : 0; }

  // ---------- panel ----------
  var title = el('h3', 'fc-title'), sub = el('small', 'fc-sub'), badge = el('span', 'mon-badge ok', 'سليم');
  var top = el('div', 'fc-top'); top.append(title, badge, sub);
  var meters = el('div', 'fc-meters');
  var log = el('pre', 'mon-log fc-log'); log.setAttribute('aria-live', 'polite'); log.dir = 'auto'; log.tabIndex = 0;
  var msg = el('small', 'mon-msg'); msg.setAttribute('role', 'status');
  var ctrls = el('div', 'fc-ctrls');
  var saf = btn('إيقاف بعد الخطوة', function () { act('stop-after-step', { on: saf.getAttribute('aria-pressed') !== 'true' }, null); }); saf.setAttribute('aria-pressed', 'false'); saf.id = 'fcStopAfter';
  var now = btn('إيقاف فوري', function () { act('stop', {}, 'اتبعت أمر الإيقاف'); }, 'danger'); now.id = 'fcStopNow';
  var rs = btn('إعادة تشغيل الجلسة', function () { actRaw('POST', '/api/monitor/' + encodeURIComponent(role) + '/reset-session', {}, 'الجلسة اتصفّرت، الشغل الجاي هيبدأ جلسة جديدة'); }); rs.id = 'fcResetSession';
  var rb = btn('إعادة ضبط القاطع', function () { act('reset-breaker', {}, 'القاطع اتضبط'); }, 'warn'); rb.hidden = true;
  ctrls.append(saf, now, rs, rb);
  var steer = el('form', 'fc-steer'); var note = el('input'); note.type = 'text'; note.maxLength = 1000; note.id = 'fcSteer'; note.placeholder = 'توجيه للوكيل…'; note.setAttribute('aria-label', 'توجيه للوكيل');
  var go = el('button', 'primary', 'توجيه للوكيل'); go.type = 'submit'; steer.append(note, go);
  sec.append(top, meters, log, msg, ctrls, steer);

  function say(t, bad) { msg.textContent = t || ''; msg.className = 'mon-msg' + (bad ? ' err' : ''); }
  function actRaw(method, url, body, ok) {
    if (!role) return; say('…');
    return api(method, url, body).then(function (j) { say(j && (j.ok || j._status === 200) && !j.errors ? (ok || 'تمام') : ((j.errors && j.errors[0]) || 'فشل'), !!(j.errors) || j._status >= 400); refresh(); return j; }).catch(function () { say('تعذر الاتصال بالسيرفر', true); });
  }
  function act(a, body, ok) { return actRaw('POST', '/api/monitor/' + encodeURIComponent(role) + '/' + a, body, ok); }
  steer.addEventListener('submit', function (e) {
    e.preventDefault(); var t = note.value.trim(); if (!t || !role) return;
    api('POST', '/api/roster/' + encodeURIComponent(role) + '/steer', { note: t }).then(function (j) {
      if (j.ok) { note.value = ''; say('التوجيه اتبعت لصندوق الوارد بتاع الوكيل'); } else say((j.errors && j.errors[0]) || 'فشل', true);
    }).catch(function () { say('تعذر الاتصال بالسيرفر', true); });
  });

  function meter(label, used, cap, money) {
    var wrap = el('div', 'fc-meter'), line = el('div', 'fc-mline');
    var u = money ? '$' + (Number(used) || 0).toFixed(2) : fmt(used), c = money ? '$' + (Number(cap) || 0) : fmt(cap);
    line.append(el('span', null, label), el('b', null, u + ' / ' + c));
    var b = el('div', 'mon-bar'), f = el('b'); f.style.width = pct(used, cap) + '%'; b.appendChild(f);
    if (pct(used, cap) >= 90) b.classList.add('hot');
    wrap.append(line, b); return wrap;
  }
  function paint() {
    if (!role) return;
    var r = roster.find(function (x) { return x.id === role; }) || {}, a = agents.find(function (x) { return x.role === role; }) || { breaker: {} }, b = a.breaker || {};
    title.textContent = (r.name || a.title || role);
    sub.textContent = ' ' + (ST[a.status] || a.status || '') + ' · ' + (r.model || '') + (r.provider && r.provider !== 'claude' ? ' · ' + r.provider : '') + (a.session ? ' · جلسة محفوظة' : '');
    badge.textContent = b.circuitOpen ? 'القاطع مفتوح' + (b.reason ? ' (' + b.reason + ')' : '') : 'القاطع سليم'; badge.className = 'mon-badge ' + (b.circuitOpen ? 'bad' : 'ok');
    meters.textContent = ''; meters.append(meter('توكنز اليوم', b.tokensToday, b.maxDailyTokens, false), meter('التكلفة اليوم', b.usdToday, b.maxDailyUsd, true));
    rb.hidden = !b.circuitOpen; saf.setAttribute('aria-pressed', a.stopAfterStep ? 'true' : 'false'); saf.classList.toggle('on', !!a.stopAfterStep);
    chips();
  }
  function refresh() { return api('GET', '/api/monitor/agents').then(function (j) { if (j && j.agents) { agents = j.agents; paint(); } }).catch(function () {}); }
  function addLine(l) {
    log.appendChild(el('div', 'ln ' + (l.kind || ''), l.text)); while (log.childNodes.length > 300) log.removeChild(log.firstChild);
    log.scrollTop = log.scrollHeight;
  }
  function loadLines() {
    var mine = role; return api('GET', '/api/monitor/' + encodeURIComponent(role) + '/lines').then(function (j) { if (mine === role && j && j.lines) { log.textContent = ''; j.lines.forEach(addLine); } });
  }
  function connect() {
    if (es || typeof EventSource === 'undefined') return;
    try { es = new EventSource('/api/monitor/stream'); } catch (e) { es = null; return; }
    es.onopen = function () { refresh(); if (role) loadLines(); };
    es.onmessage = function (m) {
      var ev; try { ev = JSON.parse(m.data); } catch (e) { return; }
      if (ev.type === 'snapshot' && ev.agents) { ev.agents.forEach(function (n) { var a = agents.find(function (x) { return x.role === n.role; }); if (a) Object.assign(a, n); }); paint(); return; }
      if (ev.type === 'line') { if (ev.role === role) addLine(ev.line); return; }
      if (ev.type === 'start' && ev.run && ev.run.role === role) { log.textContent = ''; loadLines(); }
      refresh();
    };
  }
  function disconnect() { if (es) { try { es.close(); } catch (e) { /* ignore */ } es = null; } }

  function open(id) {
    role = id; log.textContent = ''; say(''); paint();
    if (window.QuadDesk) window.QuadDesk.open('focus'); else sec.hidden = false;
    loadRoster().then(function () { paint(); return refresh(); }); loadLines(); connect();
  }
  function loadRoster() { return api('GET', '/api/roster').then(function (l) { roster = Array.isArray(l) ? l.filter(function (a) { return !a.isCoordinator; }) : roster; chips(); }).catch(function () {}); }
  var sync = function () {
    if (!sec.hidden) { clearInterval(pollT); pollT = setInterval(refresh, 5000); connect(); }
    else { clearInterval(pollT); pollT = null; disconnect(); }
  };
  new MutationObserver(sync).observe(sec, { attributes: true, attributeFilter: ['hidden'] });
  window.QuadFocus = { open: open, current: function () { return role; } };

  // ---------- Monitor bar ----------
  function chips() {
    if (!bar) return;
    var active = document.activeElement; if (bar.contains(active)) { /* keep keyboard focus: update in place */ }
    bar.textContent = ''; bar.hidden = !roster.length;
    roster.forEach(function (r) {
      var a = agents.find(function (x) { return x.role === r.id; }) || {}, b = a.breaker || {};
      var c = el('button', 'mb-chip' + (role === r.id ? ' sel' : '') + (b.circuitOpen ? ' open' : '')); c.type = 'button'; c.dataset.agent = r.id; c.setAttribute('aria-label', 'تركيز على ' + (r.name || r.id));
      var d = el('i', 'mb-dot ' + (a.status || 'idle')); c.append(d, el('span', null, r.name || r.id)); c.onclick = function () { open(r.id); }; bar.appendChild(c);
    });
  }
  loadRoster().then(refresh);
  setInterval(function () { if (!document.hidden) { loadRoster(); refresh(); } }, 8000);
  try { var rs2 = new EventSource('/api/roster/stream'); rs2.addEventListener('roster', loadRoster); rs2.onerror = function () { /* retries */ }; } catch (e) { /* polling covers it */ }
  // the Monitor window's cards and the 3D employee panel open the same Focus Mode
  window.quadMonitorFocus = open;
})();
