/* "أدوات المشروع (MCP & CLI)" card inside the models tab. DOM built with createElement + textContent only. */
(function () {
  'use strict';
  var boxes = [], st = null, msg;
  function newBox() { var b = document.createElement('div'); b.className = 'tl-card'; boxes.push(b); if (st) build(b); return b; }
  function el(t, c, txt) { var e = document.createElement(t); if (c) e.className = c; if (txt != null) e.textContent = txt; return e; }
  function api(method, url, body) {
    var o = { method: method, headers: { 'Content-Type': 'application/json' }, cache: 'no-store' };
    if (body !== undefined) o.body = JSON.stringify(body);
    return fetch(url, o).then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { j._status = r.status; return j; }); });
  }
  function say(t, bad) { if (msg) { msg.textContent = t; msg.className = 'pv-msg' + (bad ? ' err' : ''); } }
  function badge(ok) { return el('span', 'pv-badge' + (ok ? ' on' : ''), ok ? 'متوفر' : 'غير مثبت'); }
  function toggleRow(key, label, avail, hint) {
    var row = el('label', 'tl-row'), cb = el('input'); cb.type = 'checkbox'; cb.checked = !!st.toggles[key];
    cb.onchange = function () {
      var b = {}; b[key] = cb.checked; cb.disabled = true;
      api('POST', '/api/tools/config', b).then(function (j) { cb.disabled = false; if (!j.ok) { cb.checked = !cb.checked; return say((j.errors || ['فشل']).join(' | '), true); } say('اتحفظ ✓'); }, function () { cb.disabled = false; cb.checked = !cb.checked; say('تعذر الاتصال بالسيرفر', true); });
    };
    row.append(cb, el('span', 'tl-name', label), badge(avail), el('span', 'pv-note', hint));
    return row;
  }
  function buildAll() { boxes = boxes.filter(function (b) { return b.isConnected || b === boxes[0]; }); boxes.forEach(build); }
  function build(box) {
    box.textContent = '';
    var a = st.availability || {};
    box.append(el('h3', null, 'أدوات المشروع (MCP & CLI)'), el('div', 'pv-note', 'كل الإعدادات داخل مجلد QUAD بس، ومفيش أي تغيير في إعدادات Claude العامة. لو الأداة مش مثبتة الموظف بيكمّل من غيرها.'));
    box.append(toggleRow('playwright', 'Playwright (QA & UI)', a.npx, 'متصفح حقيقي + لقطات شاشة'));
    box.append(toggleRow('context7', 'Context7 (Docs)', a.npx, 'وثائق الفريمورك الحية'));
    box.append(toggleRow('ghClientRepo', 'GitHub CLI (DevOps)', a.gh, 'ريبو خاص للعميل بعد موافقتك'));
    var db = el('div', 'tl-row'); db.append(el('span', 'tl-name', 'SQLite'), badge(a.sqlite3), el('span', 'tl-name', 'PostgreSQL'), badge(a.psql), el('span', 'pv-note', 'للتحقق من الـ migrations'));
    box.append(db);
    var fr = el('div', 'tl-row'), fin = el('input'), fs = el('span', 'pv-badge' + (st.hasFigmaToken ? ' on' : ''), st.hasFigmaToken ? 'Figma: ' + st.maskedFigmaToken : 'Figma: غير مضاف');
    fin.type = 'password'; fin.autocomplete = 'off'; fin.maxLength = 300; fin.placeholder = 'Figma Access Token'; fin.setAttribute('aria-label', 'Figma Access Token');
    var bs = el('button', null, 'حفظ'), bd = el('button', null, 'حذف'); bs.type = 'button'; bd.type = 'button';
    bs.onclick = function () {
      var v = fin.value.trim(); if (!v) return say('اكتب التوكن الأول', true);
      api('POST', '/api/tools/config', { figmaToken: v }).then(function (j) { fin.value = ''; if (!j.ok) return say((j.errors || ['فشل']).join(' | '), true); say('اتحفظ ✓'); load(); }, function () { fin.value = ''; say('تعذر الاتصال بالسيرفر', true); });
    };
    bd.onclick = function () { api('DELETE', '/api/tools/figma-token').then(function (j) { say(j.ok ? 'اتحذف التوكن' : (j.errors || ['فشل']).join(' | '), !j.ok); load(); }); };
    fr.append(fs, fin, bs, bd); box.append(fr);
    msg = el('div', 'pv-msg'); msg.setAttribute('role', 'status'); box.append(msg);
  }
  function load() { return api('GET', '/api/tools/status').then(function (j) { if (j && j.toggles) { st = j; buildAll(); } }).catch(function () {}); }
  document.querySelectorAll('[data-tab="providers"]').forEach(function (b) { b.addEventListener('click', load); });
  window.QuadTools = { node: newBox, load: load };
  load();
})();
