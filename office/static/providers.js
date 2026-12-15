/* Models tab: connect OpenAI (ChatGPT) / Gemini / OpenCode / NVIDIA with a key, pick provider+model per employee, fallback order.
   Keys go only to the local server (encrypted token store); the page never shows them again. DOM built with createElement + textContent only. */
(function () {
  'use strict';
  var sec = document.getElementById('tab-providers'); if (!sec) return;
  var ROLES = ['manager', 'intake', 'finance', 'orchestrator', 'requirements', 'uiux', 'architecture', 'database', 'backend', 'frontend', 'review', 'qa', 'devops', 'sales', 'account-manager'];
  var SHELL = ['database', 'backend', 'frontend', 'qa', 'devops'];
  var CLAUDE = ['haiku', 'sonnet'];
  var HTTP = ['openai', 'gemini', 'opencode', 'nvidia'];
  var NAMES = { claude: 'Claude Code', openai: 'ChatGPT (OpenAI)', gemini: 'Google Gemini', opencode: 'OpenCode', 'opencode-cli': 'OpenCode (CLI)', nvidia: 'NVIDIA NIM' };
  var HINT = { openai: 'sk-...', gemini: 'AIza...', opencode: 'مفتاح OpenCode', nvidia: 'nvapi-...' };
  var FB_SLOTS = 3;
  var st = { agents: {}, fallback: [], providers: {}, live: {}, working: {} }, rows = {}, fbRows = [], badges = {}, keyMsgs = {}, agMsg;
  function el(t, c, txt) { var e = document.createElement(t); if (c) e.className = c; if (txt != null) e.textContent = txt; return e; }
  function api(method, url, body) {
    var o = { method: method, headers: { 'Content-Type': 'application/json' }, cache: 'no-store' };
    if (body !== undefined) o.body = JSON.stringify(body);
    return fetch(url, o).then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { j._status = r.status; return j; }); });
  }
  function say(node, text, bad) { node.textContent = text; node.className = 'pv-msg' + (bad ? ' err' : ''); }
  function errText(j) { return (j.errors && j.errors.join(' | ')) || j.error || 'فشل'; }
  function testText(t, pre, p) {
    if (p && t && t.ok && t.modelOk && t.testedModel) st.working[p] = t.testedModel;
    if (!t || !t.ok) return (pre ? pre + ' لكن ' : '') + 'الاختبار فشل: ' + ((t && t.err) || '');
    var m = 'المفتاح سليم ✓' + (t.models ? ' (' + (Array.isArray(t.models) ? t.models.length : t.models) + ' موديل متاح)' : '');
    if (t.modelOk && t.testedModel) m += ' — الموديل ' + t.testedModel + ' شغال ✓';
    if (t.model && t.modelOk === false) m += ' — بس الموديل ' + t.model + ' مش شغال: ' + (t.warn || '') + '. اختار موديل تاني من القائمة.';
    return (pre ? pre + ' و' : '') + m;
  }
  function hasKey(p) { return !!(st.providers[p] && st.providers[p].hasKey); }
  function modelsFor(p) {
    if (p === 'claude') return CLAUDE;
    if (p === 'opencode-cli') return st.live[p] && st.live[p].length ? st.live[p] : ['opencode/big-pickle'];
    var live = st.live[p] || [], pre = (st.providers[p] && st.providers[p].presets) || [];
    return live.length ? live : pre;
  }
  function loadLive(p) {
    if (p === 'opencode-cli') return st.cli && st.cli.found ? api('GET', '/api/providers/cli/models').then(function (j) { st.live[p] = j && j.ok && Array.isArray(j.models) ? j.models : []; }).catch(function () { st.live[p] = []; }) : Promise.resolve();
    if (!hasKey(p)) { st.live[p] = []; return Promise.resolve(); }
    return api('GET', '/api/providers/models/' + p).then(function (j) { st.live[p] = j && j.ok && Array.isArray(j.models) ? j.models : []; }).catch(function () { st.live[p] = []; });
  }
  // a provider select + model select (+ free-text model) pair, used by every employee row and every fallback slot
  function pair(withNone, label) {
    var prov = el('select'), preset = el('select'), custom = el('input');
    prov.setAttribute('aria-label', 'المزوّد - ' + label); preset.setAttribute('aria-label', 'الموديل - ' + label);
    if (withNone) { var n = el('option', null, '— مفيش —'); n.value = ''; prov.append(n); }
    ['claude'].concat(HTTP, ['opencode-cli']).forEach(function (p) { var o = el('option', null, NAMES[p]); o.value = p; prov.append(o); });
    custom.placeholder = 'اسم الموديل'; custom.maxLength = 80; custom.hidden = true; custom.setAttribute('aria-label', 'موديل مخصص - ' + label);
    var x = { prov: prov, preset: preset, custom: custom };
    var bT = el('button', 'pv-test', 'اختبار الموديل'); bT.type = 'button'; bT.hidden = true;
    var tMsg = el('span', 'pv-msg'); tMsg.setAttribute('role', 'status');
    bT.onclick = function () {
      var v = val(x); if (!v || !v.model) return say(tMsg, 'اختار موديل', true);
      say(tMsg, 'بيختبر…'); bT.disabled = true;
      api('POST', '/api/providers/test', { provider: v.provider, model: v.model }).then(function (j) {
        bT.disabled = false;
        if (!j.ok) return say(tMsg, 'فشل: ' + (j.err || errText(j)), true);
        if (j.modelOk) { st.working[v.provider] = v.model; say(tMsg, v.model + ' شغال ✓'); } else say(tMsg, 'مش شغال: ' + (j.warn || ''), true);
      }).catch(function () { bT.disabled = false; say(tMsg, 'تعذر الاتصال بالسيرفر', true); });
    };
    x.testBtn = bT; x.testMsg = tMsg;
    prov.onchange = function () { var v = val(x); fill(x, v && v.model); };
    preset.onchange = function () { custom.hidden = preset.value !== '__custom'; };
    return x;
  }
  function isClaude(m) { return CLAUDE.indexOf(m) >= 0; }
  // Rebuild the model <select> for the provider and pick a valid value (never blank; haiku/sonnet only under Claude).
  function fill(x, model) {
    var p = x.prov.value; x.preset.textContent = ''; x.custom.hidden = true; x.preset.hidden = !p;
    if (x.testBtn) x.testBtn.hidden = !p || p === 'claude';
    if (!p) return;
    var list = modelsFor(p);
    list.forEach(function (m) { var o = el('option', null, m); o.value = m; x.preset.append(o); });
    if (p === 'claude') { x.preset.value = isClaude(model) ? model : 'haiku'; return; }
    var c = el('option', null, 'موديل مخصص…'); c.value = '__custom'; x.preset.append(c);
    if (model && !isClaude(model) && list.indexOf(model) < 0) { x.preset.value = '__custom'; x.custom.hidden = false; x.custom.value = model; return; }
    var pick = model && !isClaude(model) ? model : (st.working[p] && list.indexOf(st.working[p]) >= 0 ? st.working[p] : list[0]);
    if (pick) x.preset.value = pick; else { x.preset.value = '__custom'; x.custom.hidden = false; x.custom.value = ''; }
  }
  function val(x) { var p = x.prov.value; if (!p) return null; return { provider: p, model: x.preset.value === '__custom' ? x.custom.value.trim() : x.preset.value }; }
  function setBadge(p) {
    var b = badges[p], pr = st.providers[p] || {};
    b.textContent = pr.hasKey ? 'مُفعّل (' + pr.maskedKey + ')' : (pr.reenter || 'غير مُضاف'); b.className = 'pv-badge' + (pr.hasKey ? ' on' : '');
  }
  function card(p) {
    var box = el('div', 'pv-card'), head = el('div', 'pv-row'), badge = el('span', 'pv-badge');
    badges[p] = badge; head.append(el('strong', null, NAMES[p]), badge);
    var kin = el('input'); kin.type = 'password'; kin.autocomplete = 'off'; kin.placeholder = HINT[p]; kin.maxLength = 300; kin.setAttribute('aria-label', 'مفتاح ' + NAMES[p]);
    var bSave = el('button', null, 'حفظ واختبار'), bTest = el('button', null, 'اختبار الاتصال'), bDel = el('button', null, 'حذف المفتاح');
    [bSave, bTest, bDel].forEach(function (b) { b.type = 'button'; });
    var krow = el('div', 'pv-row'); krow.append(kin, bSave, bTest, bDel);
    var msg = el('div', 'pv-msg'); msg.setAttribute('role', 'status'); keyMsgs[p] = msg;
    bSave.onclick = function () {
      var k = kin.value.trim(); if (!k) return say(msg, 'اكتب المفتاح الأول', true);
      say(msg, 'بيتحفظ ويتختبر…'); bSave.disabled = true;
      api('POST', '/api/providers/key/' + p, { apiKey: k, test: true }).then(function (j) {
        bSave.disabled = false; kin.value = '';
        if (!j.ok) return say(msg, errText(j), true);
        var t = j.testResult; say(msg, testText(t, 'اتحفظ', p), !(t && t.ok)); load();
      }).catch(function () { bSave.disabled = false; say(msg, 'تعذر الاتصال بالسيرفر', true); });
    };
    bTest.onclick = function () {
      say(msg, 'بيختبر…');
      api('POST', '/api/providers/test', { provider: p }).then(function (j) { say(msg, j.ok ? testText(j, '', p) : 'فشل: ' + (j.err || errText(j)), !j.ok); load(); }).catch(function () { say(msg, 'تعذر الاتصال بالسيرفر', true); });
    };
    bDel.onclick = function () { api('DELETE', '/api/providers/key/' + p).then(function (j) { say(msg, j.ok ? 'اتحذف المفتاح' : errText(j), !j.ok); load(); }); };
    var keyPane = el('div'); keyPane.append(krow, msg);
    if (p !== 'opencode') { box.append(head, keyPane); return box; }
    // OpenCode: one card, a clear mode switch (key / CLI) right beside the name.
    var seg = el('div', 'pv-seg'), bKey = el('button', null, 'مفتاح'), bCli = el('button', null, 'CLI');
    bKey.type = 'button'; bCli.type = 'button'; bKey.dataset.mode = 'key'; bCli.dataset.mode = 'cli'; seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'طريقة تشغيل OpenCode');
    seg.append(bKey, bCli); head.append(seg);
    var cliPane = cliPanel();
    function mode(m) { keyPane.hidden = m !== 'key'; cliPane.hidden = m !== 'cli'; bKey.className = m === 'key' ? 'on' : ''; bCli.className = m === 'cli' ? 'on' : ''; bKey.setAttribute('aria-pressed', m === 'key'); bCli.setAttribute('aria-pressed', m === 'cli'); }
    bKey.onclick = function () { mode('key'); }; bCli.onclick = function () { mode('cli'); };
    box.append(head, keyPane, cliPane); mode('cli');
    return box;
  }
  function cliPanel() {
    var box = el('div'), head = el('div', 'pv-row'), badge = el('span', 'pv-badge');
    badges['opencode-cli'] = badge; head.append(el('strong', null, 'وضع CLI (من غير مفتاح)'), badge);
    var note = el('p', 'pv-note', 'بيستخدم برنامج opencode المثبّت عندك وتسجيل دخولك أنت. لو مش مثبّت الموظف بيرجع لـ Claude (Haiku).');
    var pin = el('input'); pin.placeholder = 'مسار opencode (اختياري، مش لازم)'; pin.maxLength = 400; pin.setAttribute('aria-label', 'مسار opencode');
    var bDet = el('button', null, 'ابحث تاني'), bTest = el('button', null, 'اختبار الاتصال'), bPath = el('button', null, 'حفظ المسار'), bInst = el('button', null, 'تثبيت OpenCode');
    [bDet, bTest, bPath, bInst].forEach(function (b) { b.type = 'button'; });
    bDet.dataset.act = 'search'; bInst.dataset.act = 'install';
    var row = el('div', 'pv-row'); row.append(bDet, bTest, bInst);
    var row2 = el('div', 'pv-row'); row2.append(pin, bPath);
    var msg = el('div', 'pv-msg'); msg.setAttribute('role', 'status'); keyMsgs['opencode-cli'] = msg;
    var list = el('div', 'pv-steps'); list.setAttribute('aria-label', 'أماكن البحث عن opencode');
    var log = el('pre', 'pv-log'); log.hidden = true;
    function show(d) { st.cli = d; badge.textContent = d && d.found ? (d.versionOk === false ? 'لقيته بس مبيشتغل' : 'متلاقي' + (d.version ? ' (' + d.version + ')' : '')) : 'مش متلاقي'; badge.className = 'pv-badge' + (d && d.found && d.versionOk !== false ? ' on' : ''); steps(d); }
    function steps(d) {
      list.textContent = '';
      ((d && d.steps) || []).forEach(function (s) {
        var det = el('details', 'pv-step pv-' + s.status); var sum = el('summary', null); sum.dir = 'rtl'; sum.textContent = ((s.status === 'found' ? '✓ ' : s.status === 'skipped' ? '– ' : '✗ ') + s.label + ' — ' + (s.status === 'found' ? 'لقيته' : s.reason || (s.status === 'skipped' ? 'اتخطّى' : 'مفيش')));
        if (s.status === 'found') det.open = true;
        det.append(sum);
        (s.checked || []).forEach(function (c) { det.append(el('div', 'pv-chk' + (c.ok ? ' ok' : ''), (c.ok ? '✓ ' : '✗ ') + c.path + (c.reason ? ' — ' + c.reason : ''))); });
        if (s.note) det.append(el('div', 'pv-chk', 'ملحوظة: ' + s.note));
        list.append(det);
      });
    }
    function search(label) {
      say(msg, label || 'بيدوّر في كل الأماكن…'); bDet.disabled = true;
      return api('GET', '/api/providers/cli').then(function (d) {
        bDet.disabled = false; show(d);
        say(msg, d.found && d.versionOk !== false ? 'لقيت opencode: ' + d.path + (d.via ? ' (من: ' + d.via + ')' : '') : (d.reason || 'opencode مش موجود'), !(d.found && d.versionOk !== false));
        return loadLive('opencode-cli').then(apply);
      }).catch(function () { bDet.disabled = false; say(msg, 'تعذر الاتصال بالسيرفر (السيرفر مقفول؟)', true); });
    }
    bDet.onclick = function () { search(); };
    bTest.onclick = function () { say(msg, 'بيختبر…'); api('POST', '/api/providers/cli/test', {}).then(function (j) { if (j.steps) steps(j); if (j.found) show(j); say(msg, j.ok ? 'شغال ✓ ' + (j.version || '') + ' — ' + (j.models || []).length + ' موديل' + (j.warn ? ' (' + j.warn + ')' : '') : 'فشل: ' + (j.err || ''), !j.ok); if (j.ok) { st.live['opencode-cli'] = j.models || []; apply(); } }).catch(function () { say(msg, 'تعذر الاتصال بالسيرفر', true); }); };
    bPath.onclick = function () { api('POST', '/api/providers/cli/path', { path: pin.value.trim() }).then(function (j) { say(msg, j.ok ? 'اتحفظ المسار' : errText(j), !j.ok); if (j.ok) search(); }); };
    bInst.onclick = function () {
      say(msg, 'بينزّل OpenCode (npm i -g opencode-ai)… ممكن ياخد دقيقة أو اتنين'); bInst.disabled = true; log.hidden = true;
      api('POST', '/api/providers/cli/install', {}).then(function (j) {
        bInst.disabled = false; log.hidden = false; log.textContent = j.log || j.err || '';
        if (j.detect) show(j.detect);
        say(msg, j.ok ? 'اتثبّت ✓ ' + (j.detect && j.detect.path || '') : (j.err || 'فشل التثبيت'), !j.ok);
        if (j.ok) loadLive('opencode-cli').then(apply);
      }).catch(function () { bInst.disabled = false; say(msg, 'تعذر الاتصال بالسيرفر', true); });
    };
    box.append(head, note, row, msg, list, log, row2);
    search();
    return box;
  }
  function build() {
    sec.textContent = '';
    sec.append(el('h3', null, 'ربط مزوّدي الموديلات'), el('p', 'pv-note', 'المفاتيح بتتخزن مشفّرة على جهازك بس، ومش بتظهر تاني. من غير مفتاح الموظف بيرجع تلقائي لـ Claude (Haiku).'));
    HTTP.forEach(function (p) { sec.append(card(p)); });
    var topBar = el('div', 'pv-row pv-savebar');
    agMsg = el('div', 'pv-msg'); agMsg.setAttribute('role', 'status');
    sec.append(el('h3', null, 'توزيع الموديلات على الموظفين'), topBar);
    var list = el('div');
    ROLES.forEach(function (role) {
      var row = el('div', 'pv-row'), x = pair(false, role); rows[role] = x;
      row.append(el('span', 'pv-agent', role), x.prov, x.preset, x.custom, x.testBtn, x.testMsg);
      if (SHELL.indexOf(role) >= 0) row.append(el('span', 'pv-note', 'تنفيذ الكود/Bash محلياً بيحتاج Claude Code (أو Paperclip)، غير كده بيرجع لـ Claude'));
      list.append(row);
    });
    sec.append(list, el('h3', null, 'ترتيب البدائل (لو المزوّد وقع أو مفيش مفتاح)'), el('p', 'pv-note', 'بتتجرّب بالترتيب، وآخر حل Claude Haiku.'));
    var fb = el('div');
    for (var i = 0; i < FB_SLOTS; i++) { var row2 = el('div', 'pv-row'), x2 = pair(true, 'بديل ' + (i + 1)); fbRows.push(x2); row2.append(el('span', 'pv-agent', 'بديل ' + (i + 1)), x2.prov, x2.preset, x2.custom, x2.testBtn, x2.testMsg); fb.append(row2); }
    function saveAgents() {
      var agents = {}, fallback = [];
      ROLES.forEach(function (role) { agents[role] = val(rows[role]); });
      fbRows.forEach(function (x) { var v = val(x); if (v) fallback.push(v); });
      api('POST', '/api/providers/agents', { agents: agents, fallback: fallback }).then(function (j) {
        say(agMsg, j.ok ? 'اتحفظ التوزيع ✓' : errText(j), !j.ok); if (j.ok) load();
      }).catch(function () { say(agMsg, 'تعذر الاتصال بالسيرفر', true); });
    }
    var bAgTop = el('button', 'pv-save', 'حفظ التوزيع والبدائل'), bAg = el('button', 'pv-save', 'حفظ التوزيع والبدائل');
    bAgTop.type = 'button'; bAg.type = 'button'; bAgTop.onclick = saveAgents; bAg.onclick = saveAgents;
    topBar.append(bAgTop, agMsg);
    var tgHost = el('div', 'tg-host');
    sec.append(fb, bAg, tgHost);
    if (window.officeTelegramMount) window.officeTelegramMount(tgHost);
    if (window.QuadTools) { sec.append(window.QuadTools.node()); window.QuadTools.load(); }
  }
  function apply() {
    HTTP.forEach(setBadge);
    ROLES.forEach(function (role) { var a = st.agents[role] || { provider: 'claude', model: '' }; rows[role].prov.value = a.provider; fill(rows[role], a.model); });
    fbRows.forEach(function (x, i) { var f = st.fallback[i]; x.prov.value = f ? f.provider : ''; fill(x, f && f.model); });
  }
  function load() {
    api('GET', '/api/providers').then(function (j) {
      if (!j || j.agents === undefined) return;
      st.agents = j.agents || {}; st.fallback = j.fallback || []; st.providers = j.providers || {};
      if (!j.providers) { st.providers = { nvidia: { hasKey: !!j.hasNvidiaKey, maskedKey: j.maskedKey || '', presets: j.presets || [] } }; }
      if (!badges.openai) build();
      apply();
      Promise.all(HTTP.map(loadLive)).then(apply);
    });
  }
  document.querySelectorAll('[data-tab="providers"]').forEach(function (b) { b.addEventListener('click', load); });
  load();
})();
