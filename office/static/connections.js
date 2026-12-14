/* "ربط" tab: MCP servers, REST APIs and skills, all from the UI. DOM built with createElement + textContent only. */
(function () {
  'use strict';
  var sec = document.getElementById('tab-connections'); if (!sec) return;
  var LBL = { 'mcp-http': 'MCP (رابط https)', 'mcp-npx': 'MCP (حزمة npm)', api: 'API (قراءة فقط)' };
  var AG = { intake: 'الاستقبال', finance: 'المالية', orchestrator: 'المنسق', requirements: 'المتطلبات', uiux: 'التصميم', architecture: 'المعمار', database: 'قواعد البيانات', backend: 'الباك إند', frontend: 'الفرونت', review: 'المراجعة', qa: 'الاختبار', devops: 'ديف أوبس', sales: 'المبيعات', 'account-manager': 'الحسابات', monitoring: 'المراقبة' };
  var data = null, cat = [], msg;
  function el(t, c, txt) { var e = document.createElement(t); if (c) e.className = c; if (txt != null) e.textContent = txt; return e; }
  function api(method, url, body) {
    var o = { method: method, headers: { 'Content-Type': 'application/json' }, cache: 'no-store' };
    if (body !== undefined) o.body = JSON.stringify(body);
    return fetch(url, o).then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { j._status = r.status; return j; }); });
  }
  function say(t, bad) { if (msg) { msg.textContent = t; msg.className = 'pv-msg' + (bad ? ' err' : ''); } }
  function errs(j) { return (j.errors && j.errors.join(' | ')) || 'فشل'; }
  function input(ph, type, w) { var i = el('input'); i.type = type || 'text'; i.placeholder = ph; i.setAttribute('aria-label', ph); i.autocomplete = 'off'; if (w) i.style.minWidth = w; return i; }
  function roleBoxes(sel) {
    var wrap = el('div', 'tl-row'), boxes = {};
    (data.roles || []).forEach(function (r) { var l = el('label'), c = el('input'); c.type = 'checkbox'; c.checked = sel.indexOf(r) >= 0; boxes[r] = c; l.append(c, el('span', null, ' ' + (AG[r] || r) + '  ')); wrap.append(l); });
    wrap.get = function () { return Object.keys(boxes).filter(function (r) { return boxes[r].checked; }); };
    return wrap;
  }
  function connCard(c) {
    var card = el('div', 'tl-card');
    var head = el('div', 'tl-row'), en = el('input'); en.type = 'checkbox'; en.checked = c.enabled; en.setAttribute('aria-label', 'تفعيل ' + c.name);
    en.onchange = function () { api('PUT', '/api/connections/' + c.id, { enabled: en.checked }).then(function (j) { if (!j.ok) { en.checked = !en.checked; return say(errs(j), true); } say('اتحفظ ✓'); }); };
    head.append(en, el('b', null, c.name), el('span', 'pv-badge', LBL[c.kind] || c.kind), el('span', 'pv-badge' + (c.hasToken ? ' on' : ''), c.hasToken ? 'توكن محفوظ' : 'من غير توكن'));
    card.append(head, el('div', 'pv-note', c.url || c.pkg));
    if (c.note) card.append(el('div', 'pv-note', c.note));
    var rb = roleBoxes(c.roles); card.append(el('div', 'pv-note', 'الموظفين المسموح لهم:'), rb);
    var tk = input('توكن جديد (اختياري)', 'password'), bs = el('button', null, 'حفظ'), bd = el('button', null, 'حذف'); bs.type = bd.type = 'button';
    bs.onclick = function () {
      var b = { roles: rb.get() }; if (tk.value.trim()) b.token = tk.value.trim();
      api('PUT', '/api/connections/' + c.id, b).then(function (j) { tk.value = ''; if (!j.ok) return say(errs(j), true); say('اتحفظ ✓'); load(); });
    };
    bd.onclick = function () { api('DELETE', '/api/connections/' + c.id).then(function (j) { say(j.ok ? 'اتحذف' : errs(j), !j.ok); load(); }); };
    var r2 = el('div', 'tl-row'); r2.append(tk, bs, bd); card.append(r2);
    return card;
  }
  function addForm() {
    var f = el('div', 'tl-card'), kind = el('select'), name = input('الاسم', 'text'), url = input('الرابط https://…', 'text', '260px'), pkg = input('حزمة npm بإصدار ثابت pkg@1.2.3', 'text', '220px'), hdr = input('اسم الـ header (اختياري، الافتراضي Authorization)', 'text'), tk = input('التوكن (بيتشفّر ومش بيظهر تاني)', 'password'), note = input('ملاحظة (اختياري)', 'text');
    Object.keys(LBL).forEach(function (k) { var o = el('option', null, LBL[k]); o.value = k; kind.append(o); });
    kind.setAttribute('aria-label', 'النوع');
    function sync() { var k = kind.value; url.hidden = k === 'mcp-npx'; pkg.hidden = k !== 'mcp-npx'; } kind.onchange = sync; sync();
    var rb = roleBoxes([]), b = el('button', 'primary', 'إضافة'); b.type = 'button';
    b.onclick = function () {
      var body = { kind: kind.value, name: name.value, url: url.value, pkg: pkg.value, header: hdr.value, token: tk.value, note: note.value, roles: rb.get(), enabled: true };
      api('POST', '/api/connections', body).then(function (j) { tk.value = ''; if (!j.ok) return say(errs(j), true); name.value = url.value = pkg.value = hdr.value = note.value = ''; say('اتضاف ✓'); load(); });
    };
    f.append(el('h4', null, 'إضافة ربط جديد'), el('div', 'tl-row').appendChild(kind).parentNode, name, url, pkg, hdr, tk, note, el('div', 'pv-note', 'الموظفين اللي هيستخدموه:'), rb, b);
    return f;
  }
  function skillsBox() {
    var b = el('div', 'tl-card');
    b.append(el('h3', null, 'الـ Skills'), el('div', 'pv-note', 'المثبّت حالياً. اللي من المكتب ينفع يتشال، واللي جاي مع QUAD لأ.'));
    var ul = el('div');
    cat.forEach(function (s) {
      var r = el('div', 'tl-row'); r.append(el('b', null, s.name), el('span', 'pv-badge' + (s.removable ? ' on' : ''), s.removable ? 'من المكتب' : 'أساسي'), el('span', 'pv-note', s.description));
      if (s.removable) { var x = el('button', null, 'شيل'); x.type = 'button'; x.onclick = function () { api('DELETE', '/api/skills/' + s.name).then(function (j) { say(j.ok ? 'اتشال' : errs(j), !j.ok); load(); }); }; r.append(x); }
      ul.append(r);
    });
    b.append(ul);
    var u = input('رابط SKILL.md على GitHub (https)', 'text', '320px'), bi = el('button', null, 'تنزيل وتثبيت'); bi.type = 'button';
    bi.onclick = function () { api('POST', '/api/skills/install', { url: u.value }).then(function (j) { if (!j.ok) return say(errs(j), true); u.value = ''; say('اتثبّت ✓ ' + j.name); load(); }); };
    var r1 = el('div', 'tl-row'); r1.append(u, bi); b.append(el('h4', null, 'تنزيل skill من GitHub'), r1);
    var n = input('اسم (حروف إنجليزي صغيرة)', 'text'), d = input('وصف: امتى تُستخدم؟', 'text', '280px'), body = el('textarea'), bc = el('button', 'primary', 'إنشاء skill'); bc.type = 'button';
    body.rows = 6; body.placeholder = 'خطوات الـ skill بصيغة markdown (من غير frontmatter)'; body.setAttribute('aria-label', 'محتوى الـ skill');
    bc.onclick = function () { api('POST', '/api/skills/create', { name: n.value, description: d.value, body: body.value }).then(function (j) { if (!j.ok) return say(errs(j), true); n.value = d.value = body.value = ''; say('اتعمل ✓ ' + j.name); load(); }); };
    b.append(el('h4', null, 'إنشاء skill جديد'), n, d, body, bc);
    return b;
  }
  function permsBox() {
    var b = el('div', 'tl-card'); b.append(el('h3', null, 'صلاحيات الموظفين'));
    var p = data.permissions || {};
    Object.keys(p).forEach(function (r) { var row = el('div', 'tl-row'); row.append(el('b', null, AG[r] || r), el('span', 'pv-note', p[r].length ? p[r].join('، ') : 'مفيش ربط إضافي')); b.append(row); });
    return b;
  }
  function build() {
    sec.textContent = '';
    sec.append(el('h3', null, 'ربط MCP وAPI وSkills'), el('div', 'pv-note', 'كل حاجة من هنا بس. التوكنات بتتشفّر داخل مجلد QUAD ومش بتظهر ولا بتتحفظ في الريبو. أي أداة بتبعت أو تنشر أو تدفع أو تمسح بتتمنع (مسودة لحد موافقتك)، والـ API للقراءة فقط، والموضوعات الممنوعة بتتمنع.'));
    (data.guardrails || []).forEach(function () { });
    data.connections.forEach(function (c) { sec.append(connCard(c)); });
    if (!data.connections.length) sec.append(el('div', 'pv-note', 'مفيش ربط مضاف لسه.'));
    sec.append(addForm(), permsBox(), skillsBox());
    var prev = msg ? { t: msg.textContent, c: msg.className } : null;
    msg = el('div', 'pv-msg'); msg.setAttribute('role', 'status'); if (prev) { msg.textContent = prev.t; msg.className = prev.c; } sec.append(msg);
  }
  function load() {
    return Promise.all([api('GET', '/api/connections'), api('GET', '/api/skills/catalog')]).then(function (r) {
      if (!r[0] || !r[0].connections) return; data = r[0]; cat = (r[1] && r[1].skills) || []; build();
    }).catch(function () {});
  }
  document.querySelectorAll('[data-tab="connections"]').forEach(function (b) { b.addEventListener('click', load); });
  load();
})();
