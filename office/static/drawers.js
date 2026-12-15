/* Drawers: Hire (blank or from a templates/roles preset), Skills (search + assign per agent), Tools (MCP/CLI per agent + Figma token),
   Shared Memory search, Integrations (Telegram next to the model providers). DOM nodes only (createElement + textContent). */
(function () {
  'use strict';
  function $(id) { return document.getElementById(id); }
  function el(t, c, txt) { var e = document.createElement(t); if (c) e.className = c; if (txt != null) e.textContent = txt; return e; }
  function api(method, url, body) {
    var o = { method: method, headers: { 'Content-Type': 'application/json' }, cache: 'no-store' };
    if (body !== undefined) o.body = JSON.stringify(body);
    return fetch(url, o).then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (j && typeof j === 'object' && !Array.isArray(j)) j._status = r.status; return j; }); });
  }
  function errOf(j) { return (j && j.errors && j.errors.join(' | ')) || (j && j.error) || 'فشل'; }
  function field(label, node) { var l = el('label', 'dw-field'); l.append(el('span', null, label), node); return l; }
  function input(id, ph, max) { var i = el('input'); i.type = 'text'; i.id = id; i.placeholder = ph || ''; i.maxLength = max || 80; i.autocomplete = 'off'; return i; }
  function onShow(sec, fn) {
    var first = true;
    new MutationObserver(function () { if (!sec.hidden) { fn(first); first = false; } }).observe(sec, { attributes: true, attributeFilter: ['hidden'] });
  }
  function agentsList() { return api('GET', '/api/roster').then(function (l) { return Array.isArray(l) ? l.filter(function (a) { return !a.isCoordinator; }) : []; }).catch(function () { return []; }); }
  function agentSelect(id, list, onchange) {
    var s = el('select'); s.id = id; s.setAttribute('aria-label', 'الموظف');
    if (!list.length) s.appendChild(el('option', null, 'مفيش موظفين متعيّنين'));
    list.forEach(function (a) { var o = el('option', null, (a.name || a.id) + ' (' + a.id + ')'); o.value = a.id; s.appendChild(o); });
    s.onchange = onchange; return s;
  }

  // ---------------- Hire ----------------
  (function () {
    var sec = $('tab-hire'); if (!sec) return;
    var presets = [], chosen = '', form = el('form', 'dw-form'), msg = el('div', 'pv-msg'), cards = el('div', 'dw-cards'), team = el('div', 'dw-team');
    msg.setAttribute('role', 'status');
    var id = input('hrId', 'id (حروف إنجليزي صغيرة وأرقام وشرطة)', 40), name = input('hrName', 'الاسم', 60), role = input('hrRole', 'الدور / الوظيفة', 120);
    id.dir = 'ltr'; var go = el('button', 'primary', 'عيّن'); go.type = 'submit'; go.id = 'hrGo';
    form.append(field('رقم الموظف', id), field('الاسم', name), field('الدور', role), go);
    sec.append(el('h3', null, 'تعيين موظف'), el('div', 'pv-note', 'اختار قالب جاهز من templates/roles أو عيّن موظف فاضي.'), cards, form, msg, el('h3', null, 'الفريق الحالي'), team);
    function paintCards() {
      cards.textContent = '';
      [{ id: '', description: 'موظف فاضي بدور تحدده بنفسك', blank: true }].concat(presets).forEach(function (p) {
        var c = el('button', 'dw-card' + (chosen === p.id ? ' sel' : '')); c.type = 'button'; c.dataset.preset = p.id; c.setAttribute('aria-pressed', chosen === p.id ? 'true' : 'false');
        c.append(el('strong', null, p.blank ? 'فاضي (Blank)' : p.id), el('small', null, (p.model ? p.model + ' · ' : '') + (p.description || '').slice(0, 110)));
        c.onclick = function () { chosen = p.id; if (p.id && !id.value) id.value = p.id; if (p.id && !role.value) role.value = p.id; paintCards(); };
        cards.appendChild(c);
      });
    }
    function paintTeam() {
      agentsList().then(function (l) {
        team.textContent = '';
        if (!l.length) team.appendChild(el('div', 'empty', 'لسه مفيش موظفين.'));
        l.forEach(function (a) {
          var r = el('div', 'dw-row'), fire = el('button', 'danger', 'فصل'); fire.type = 'button';
          r.append(el('strong', null, a.name || a.id), el('small', null, ' ' + a.id + (a.preset ? ' · ' + a.preset : '') + ' · ' + (a.model || '')), fire);
          fire.onclick = function () {
            if (fire.dataset.ask !== '1') { fire.dataset.ask = '1'; fire.textContent = 'تأكيد الفصل؟'; setTimeout(function () { fire.dataset.ask = ''; fire.textContent = 'فصل'; }, 3000); return; }
            api('DELETE', '/api/roster/' + encodeURIComponent(a.id)).then(function (j) { msg.textContent = j.ok ? 'اتفصل ' + a.id : errOf(j); msg.className = 'pv-msg' + (j.ok ? '' : ' err'); paintTeam(); });
          };
          team.appendChild(r);
        });
      });
    }
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var body = { id: id.value.trim().toLowerCase(), name: name.value.trim() || undefined, role: role.value.trim() || undefined };
      if (chosen) body.template = chosen;
      go.disabled = true; msg.textContent = 'بيتعيّن…'; msg.className = 'pv-msg';
      api('POST', '/api/roster', body).then(function (j) {
        go.disabled = false;
        if (!j.ok) { msg.textContent = errOf(j); msg.className = 'pv-msg err'; return; }
        msg.textContent = 'اتعيّن ✓ ' + body.id; id.value = name.value = role.value = ''; paintTeam();
        if (window.QuadCoordinator) window.QuadCoordinator.reload();
      }).catch(function () { go.disabled = false; msg.textContent = 'تعذر الاتصال بالسيرفر'; msg.className = 'pv-msg err'; });
    });
    onShow(sec, function () {
      api('GET', '/api/roster/presets').then(function (l) { presets = Array.isArray(l) ? l : []; paintCards(); }).catch(function () { paintCards(); });
      paintTeam();
    });
    paintCards();
  })();

  // ---------------- Skills ----------------
  (function () {
    var sec = $('tab-skills'); if (!sec) return;
    var agent = null, assigned = [], list = [], q = el('input'), res = el('div', 'dw-results'), msg = el('div', 'pv-msg'), sel = null, bar = el('div', 'pv-row'), cur = el('div', 'dw-cur');
    q.type = 'search'; q.placeholder = 'ابحث في الـ skills…'; q.setAttribute('aria-label', 'بحث skills'); q.id = 'skQ'; msg.setAttribute('role', 'status');
    var go = el('button', null, 'بحث'); go.type = 'button'; var save = el('button', 'primary', 'احفظ التوزيع'); save.type = 'button'; save.id = 'skSave';
    function say(t, bad) { msg.textContent = t; msg.className = 'pv-msg' + (bad ? ' err' : ''); }
    function paintRes() {
      res.textContent = '';
      if (!list.length) { res.appendChild(el('div', 'empty', 'مفيش نتائج')); return; }
      list.forEach(function (s) {
        var row = el('label', 'dw-res'), cb = el('input'); cb.type = 'checkbox'; cb.value = s.folder; cb.checked = assigned.indexOf(s.folder) >= 0; cb.disabled = !agent;
        cb.onchange = function () { var i = assigned.indexOf(s.folder); if (cb.checked && i < 0) assigned.push(s.folder); if (!cb.checked && i >= 0) assigned.splice(i, 1); paintCur(); };
        var t = el('div'); t.append(el('strong', null, s.name), el('small', null, ' ' + s.folder), el('p', null, (s.description || s.snippet || '').slice(0, 160)));
        row.append(cb, t); res.appendChild(row);
      });
    }
    function paintCur() { cur.textContent = agent ? 'متوزّع على ' + (agent.name || agent.id) + ': ' + (assigned.join('، ') || 'ولا skill') : ''; }
    function search() { api('GET', '/api/skills/search?q=' + encodeURIComponent(q.value.trim())).then(function (j) { list = (j && j.results) || []; paintRes(); }).catch(function () { say('البحث فشل', true); }); }
    go.onclick = search; q.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); search(); } });
    save.onclick = function () {
      if (!agent) return say('اختار موظف الأول', true);
      api('POST', '/api/roster/' + encodeURIComponent(agent.id) + '/skills', { skills: assigned }).then(function (j) { say(j.ok ? 'اتحفظ ✓' : errOf(j), !j.ok); if (j.ok) agent = j.agent; });
    };
    bar.append(q, go); sec.append(el('h3', null, 'الـ Skills'), el('div', 'pv-row', 'اختار الموظف:'), el('div', null), bar, cur, res, el('div', 'pv-row'), save, msg);
    var holder = sec.children[2];
    function pickAgent(agents, id) { agent = agents.find(function (a) { return a.id === id; }) || null; assigned = agent ? (agent.skills || []).slice() : []; paintCur(); paintRes(); }
    onShow(sec, function () {
      agentsList().then(function (l) {
        holder.textContent = ''; sel = agentSelect('skAgent', l, function () { pickAgent(l, sel.value); }); holder.appendChild(sel);
        pickAgent(l, l.length ? sel.value : ''); search();
      });
    });
  })();

  // ---------------- Tools ----------------
  (function () {
    var sec = $('tab-tools'); if (!sec) return;
    var msg = el('div', 'pv-msg'), body = el('div'); msg.setAttribute('role', 'status');
    sec.append(body, msg);
    function say(t, bad) { msg.textContent = t; msg.className = 'pv-msg' + (bad ? ' err' : ''); }
    function paint(st) {
      body.textContent = '';
      body.appendChild(el('h3', null, 'أدوات الموظفين (MCP & CLI)'));
      body.appendChild(el('div', 'pv-note', 'كل موظف بياخد أدوات دوره بس. الأداة لازم تكون مفعّلة من تحت علشان تشتغل.'));
      var agents = st.agents || [], catalog = st.catalog || [];
      if (!agents.length) body.appendChild(el('div', 'empty', 'مفيش موظفين متعيّنين.'));
      agents.forEach(function (sc) {
        var box = el('div', 'dw-agent'), boxes = [];
        box.appendChild(el('strong', null, sc.id + (sc.preset ? ' · ' + sc.preset : ' · بدون قالب')));
        var allowed = catalog.filter(function (c) { return (sc.allowed || []).indexOf(c.name) >= 0; });
        if (!allowed.length) box.appendChild(el('small', null, ' مفيش أدوات مسموحة لدوره'));
        allowed.forEach(function (c) {
          var lab = el('label', 'tl-row'), cb = el('input'); cb.type = 'checkbox'; cb.value = c.name; cb.checked = (sc.assigned || []).indexOf(c.name) >= 0; boxes.push(cb);
          lab.append(cb, el('span', 'tl-name', c.name), el('span', 'pv-badge' + ((sc.effective || []).indexOf(c.name) >= 0 ? ' on' : ''), (sc.effective || []).indexOf(c.name) >= 0 ? 'شغّالة' : 'غير فعّالة'), el('span', 'pv-note', c.rule.slice(0, 90)));
          box.appendChild(lab);
        });
        if (allowed.length) {
          var sv = el('button', null, 'حفظ'); sv.type = 'button'; sv.dataset.agent = sc.id;
          sv.onclick = function () { api('POST', '/api/roster/' + encodeURIComponent(sc.id) + '/tools', { tools: boxes.filter(function (b) { return b.checked; }).map(function (b) { return b.value; }) }).then(function (j) { say(j.ok ? 'اتحفظ ✓ ' + sc.id : errOf(j), !j.ok); if (j.ok) load(); }); };
          box.appendChild(sv);
        }
        body.appendChild(box);
      });
      if (window.QuadTools) { body.appendChild(window.QuadTools.node()); window.QuadTools.load(); }   // global toggles + Figma token
    }
    function load() { return api('GET', '/api/tools/status').then(function (j) { if (j && j.toggles) paint(j); }).catch(function () { say('تعذّر تحميل الأدوات', true); }); }
    onShow(sec, load);
  })();

  // ---------------- Shared memory ----------------
  (function () {
    var sec = $('tab-memory'); if (!sec) return;
    var q = el('input'), res = el('div', 'mon-res'), go = el('button', null, 'بحث'), bar = el('div', 'mon-mbar');
    q.type = 'search'; q.id = 'memQ'; q.placeholder = 'ابحث في الدروس والقيود والمتطلبات والـ skills…'; q.setAttribute('aria-label', 'بحث في ذاكرة الشركة'); go.type = 'button';
    bar.append(q, go); sec.append(el('h3', null, 'ذاكرة الشركة المشتركة'), bar, res);
    function run() {
      var t = q.value.trim(); res.textContent = ''; if (!t) return;
      res.appendChild(el('small', null, 'بنبحث…'));
      api('GET', '/api/memory/search?q=' + encodeURIComponent(t)).then(function (j) {
        res.textContent = ''; var r = (j && j.results) || [];
        if (!r.length) { res.appendChild(el('small', null, 'مفيش نتائج')); return; }
        r.forEach(function (h) { var d = el('details', 'mon-hit'); d.append(el('summary', null, h.title + ' · سطر ' + h.line), el('p', null, h.snippet), el('small', null, h.path)); res.appendChild(d); });
      }).catch(function () { res.textContent = ''; res.appendChild(el('small', null, 'البحث فشل')); });
    }
    go.onclick = run; q.addEventListener('keydown', function (e) { if (e.key === 'Enter') run(); });
  })();

  // ---------------- Integrations ----------------
  (function () {
    var sec = $('tab-integrations'); if (!sec) return;
    var host = el('div', 'dw-tg');
    var toProv = el('button', null, 'مفاتيح النماذج (NVIDIA وباقي المزوّدين)'); toProv.type = 'button'; toProv.onclick = function () { if (window.QuadDesk) window.QuadDesk.open('providers'); };
    sec.append(el('h3', null, 'التكاملات'), el('div', 'pv-note', 'إشعارات Telegram للموافقات والفشل والتسليم، ومفاتيح النماذج جنبها.'), host, el('div', 'pv-row'), toProv);
    onShow(sec, function () { if (window.officeTelegramMount) window.officeTelegramMount(host); });
  })();
})();
