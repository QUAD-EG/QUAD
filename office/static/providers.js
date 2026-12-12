/* Models tab: per-agent provider/model and NVIDIA NIM key. DOM built with createElement + textContent only. */
(function () {
  'use strict';
  var sec = document.getElementById('tab-providers'); if (!sec) return;
  var ROLES = ['manager', 'intake', 'finance', 'orchestrator', 'requirements', 'uiux', 'architecture', 'database', 'backend', 'frontend', 'review', 'qa', 'devops', 'sales', 'account-manager'];
  var SHELL = ['database', 'backend', 'frontend', 'qa', 'devops'];
  var CLAUDE = ['haiku', 'sonnet'];
  var st = { hasNvidiaKey: false, maskedKey: '', agents: {}, presets: [], live: [], workingModel: '' }, rows = {}, keyMsg, agMsg, badge;
  function el(t, c, txt) { var e = document.createElement(t); if (c) e.className = c; if (txt != null) e.textContent = txt; return e; }
  function api(method, url, body) {
    var o = { method: method, headers: { 'Content-Type': 'application/json' }, cache: 'no-store' };
    if (body !== undefined) o.body = JSON.stringify(body);
    return fetch(url, o).then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { j._status = r.status; return j; }); });
  }
  function say(node, text, bad) { node.textContent = text; node.className = 'pv-msg' + (bad ? ' err' : ''); }
  function errText(j) { return (j.errors && j.errors.join(' | ')) || j.error || 'فشل'; }
  function testText(t, pre) {
    if (!t || !t.ok) return (pre ? pre + ' لكن ' : '') + 'الاختبار فشل: ' + ((t && t.err) || '');
    if (t.modelOk && t.testedModel) st.workingModel = t.testedModel;
    var m = 'المفتاح سليم ✓' + (t.models ? ' (' + (Array.isArray(t.models) ? t.models.length : t.models) + ' موديل متاح)' : '');
    if (t.modelOk && t.testedModel) m += ' — الموديل ' + t.testedModel + ' شغال ✓';
    if (t.model && t.modelOk === false) m += ' — بس الموديل ' + t.model + ' مش شغال: ' + (t.warn || '') + '. اختار موديل تاني من القائمة.';
    return (pre ? pre + ' و' : '') + m;
  }
  function loadLive() {
    if (!st.hasNvidiaKey) { st.live = []; return Promise.resolve(); }
    return api('GET', '/api/providers/nvidia-models').then(function (j) {
      st.live = j && j.ok && Array.isArray(j.models) ? j.models : [];
      var dl = document.getElementById('pvNvModels');
      if (dl) { dl.textContent = ''; st.live.forEach(function (m) { var o = el('option'); o.value = m; dl.append(o); }); }
    }).catch(function () { st.live = []; });
  }
  function setBadge() {
    badge.textContent = st.hasNvidiaKey ? 'مُفعّل (' + st.maskedKey + ')' : (st.reenter || 'غير مُضاف');
    badge.className = 'pv-badge' + (st.hasNvidiaKey ? ' on' : '');
  }
  function nvList() { return st.live.length ? st.live : st.presets; }
  function isClaude(m) { return CLAUDE.indexOf(m) >= 0; }
  // Rebuild the model <select> for the row's provider and pick a valid value for cur (never blank, never haiku/sonnet under NVIDIA).
  function syncRow(role, cur) {
    var r = rows[role], prov = r.prov.value, nv = prov === 'nvidia', list = nv ? nvList() : CLAUDE;
    r.preset.textContent = '';
    list.forEach(function (m) { var o = el('option', null, m); o.value = m; r.preset.append(o); });
    if (nv) { var c = el('option', null, 'موديل مخصص…'); c.value = '__custom'; r.preset.append(c); }
    r.custom.hidden = true;
    if (!nv) { r.preset.value = isClaude(cur) ? cur : 'haiku'; return; }
    if (cur && !isClaude(cur) && list.indexOf(cur) < 0) { r.preset.value = '__custom'; r.custom.hidden = false; r.custom.value = cur; return; }
    var pick = cur && !isClaude(cur) ? cur : (st.workingModel && list.indexOf(st.workingModel) >= 0 ? st.workingModel : list[0]);
    if (pick) r.preset.value = pick; else { r.preset.value = '__custom'; r.custom.hidden = false; r.custom.value = ''; }
  }
  function curModel(role) { var r = rows[role]; return r.preset.value === '__custom' ? r.custom.value.trim() : r.preset.value; }
  function applyRow(role) {
    var r = rows[role], a = st.agents[role] || { provider: 'claude', model: '' };
    r.prov.value = a.provider; syncRow(role, a.model);
  }
  function build() {
    sec.textContent = '';
    var h1 = el('h3', null, 'إعدادات مفتاح NVIDIA NIM API');
    var line = el('div', 'pv-row'); badge = el('span', 'pv-badge'); line.append(el('span', null, 'الحالة:'), badge);
    var kin = el('input'); kin.type = 'password'; kin.autocomplete = 'off'; kin.placeholder = 'nvapi-...'; kin.maxLength = 300; kin.setAttribute('aria-label', 'مفتاح NVIDIA');
    var bSave = el('button', null, 'حفظ واختبار المفتاح'), bTest = el('button', null, 'اختبار الاتصال'), bDel = el('button', null, 'حذف المفتاح');
    [bSave, bTest, bDel].forEach(function (b) { b.type = 'button'; });
    var krow = el('div', 'pv-row'); krow.append(kin, bSave, bTest, bDel);
    keyMsg = el('div', 'pv-msg'); keyMsg.setAttribute('role', 'status');
    bSave.onclick = function () {
      var k = kin.value.trim(); if (!k) return say(keyMsg, 'اكتب المفتاح الأول', true);
      say(keyMsg, 'بيتحفظ ويتختبر…'); bSave.disabled = true;
      api('POST', '/api/providers/nvidia-key', { apiKey: k, test: true }).then(function (j) {
        bSave.disabled = false; kin.value = '';
        if (!j.ok) return say(keyMsg, errText(j), true);
        var t = j.testResult; say(keyMsg, testText(t, 'اتحفظ'), !(t && t.ok)); load();
      }).catch(function () { bSave.disabled = false; say(keyMsg, 'تعذر الاتصال بالسيرفر', true); });
    };
    bTest.onclick = function () {
      say(keyMsg, 'بيختبر…');
      api('POST', '/api/providers/test', {}).then(function (j) { say(keyMsg, j.ok ? testText(j, '') : 'فشل: ' + (j.err || errText(j)), !j.ok); load(); }).catch(function () { say(keyMsg, 'تعذر الاتصال بالسيرفر', true); });
    };
    bDel.onclick = function () {
      api('DELETE', '/api/providers/nvidia-key').then(function (j) { say(keyMsg, j.ok ? 'اتحذف المفتاح' : errText(j), !j.ok); load(); });
    };
    var h2 = el('h3', null, 'توزيع الموديلات على الوكلاء');
    var list = el('div');
    ROLES.forEach(function (role) {
      var row = el('div', 'pv-row'), prov = el('select'), preset = el('select'), custom = el('input');
      prov.setAttribute('aria-label', 'المزوّد - ' + role); preset.setAttribute('aria-label', 'الموديل - ' + role);
      [['claude', 'Claude Code'], ['nvidia', 'NVIDIA NIM']].forEach(function (p) { var o = el('option', null, p[1]); o.value = p[0]; prov.append(o); });
      custom.placeholder = 'org/model-name'; custom.maxLength = 80; custom.setAttribute('list', 'pvNvModels'); custom.hidden = true; custom.setAttribute('aria-label', 'موديل مخصص - ' + role);
      rows[role] = { prov: prov, preset: preset, custom: custom };
      prov.onchange = function () { syncRow(role, curModel(role)); };
      preset.onchange = function () { custom.hidden = preset.value !== '__custom'; };
      var bT = el('button', 'pv-test', 'اختبار الموديل'); bT.type = 'button';
      var tMsg = el('span', 'pv-msg'); tMsg.setAttribute('role', 'status');
      bT.onclick = function () {
        var m = curModel(role); if (!m) return say(tMsg, 'اختار موديل', true);
        say(tMsg, 'بيختبر…'); bT.disabled = true;
        api('POST', '/api/providers/test', { model: m }).then(function (j) {
          bT.disabled = false;
          if (!j.ok) return say(tMsg, 'فشل: ' + (j.err || ''), true);
          if (j.modelOk) { st.workingModel = m; say(tMsg, m + ' شغال ✓'); } else say(tMsg, 'مش شغال: ' + (j.warn || ''), true);
        }).catch(function () { bT.disabled = false; say(tMsg, 'تعذر الاتصال بالسيرفر', true); });
      };
      var syncT = function () { bT.hidden = prov.value !== 'nvidia'; if (bT.hidden) tMsg.textContent = ''; };
      prov.addEventListener('change', syncT); rows[role].syncT = syncT; syncT();
      row.append(el('span', 'pv-agent', role), prov, preset, custom, bT, tMsg);
      if (SHELL.indexOf(role) >= 0) row.append(el('span', 'pv-note', 'تنفيذ الكود/Bash محلياً بيحتاج Claude Code (أو Paperclip)'));
      list.append(row);
    });
    agMsg = el('div', 'pv-msg'); agMsg.setAttribute('role', 'status');
    function saveAgents() {
      var agents = {};
      ROLES.forEach(function (role) { agents[role] = { provider: rows[role].prov.value, model: curModel(role) }; });
      api('POST', '/api/providers/agents', { agents: agents }).then(function (j) {
        say(agMsg, j.ok ? 'اتحفظ التوزيع ✓' : errText(j), !j.ok); if (j.ok) load();
      }).catch(function () { say(agMsg, 'تعذر الاتصال بالسيرفر', true); });
    }
    var bAgTop = el('button', 'pv-save', 'حفظ التوزيع'), bAg = el('button', 'pv-save', 'حفظ التوزيع');
    bAgTop.type = 'button'; bAg.type = 'button'; bAgTop.onclick = saveAgents; bAg.onclick = saveAgents;
    var topBar = el('div', 'pv-row pv-savebar'); topBar.append(bAgTop);
    var dl = el('datalist'); dl.id = 'pvNvModels'; sec.append(dl);
    var tgHost = el('div', 'tg-host');
    sec.append(h1, line, krow, keyMsg, h2, topBar, agMsg, list, bAg, tgHost);
    if (window.officeTelegramMount) window.officeTelegramMount(tgHost);
    if (window.QuadTools) { sec.append(window.QuadTools.node()); window.QuadTools.load(); }
  }
  function load() {
    api('GET', '/api/providers').then(function (j) {
      if (!j || j.agents === undefined) return;
      st = { reenter: j.reenter || '', hasNvidiaKey: !!j.hasNvidiaKey, maskedKey: j.maskedKey || '', agents: j.agents || {}, presets: j.presets || [], live: st.live || [], workingModel: st.workingModel || '' };
      if (!badge) build();
      setBadge(); ROLES.forEach(function (x) { applyRow(x); rows[x].syncT(); });
      loadLive().then(function () { if (st.live.length) ROLES.forEach(function (x) { var cur = curModel(x); st.agents[x] && (cur = cur || st.agents[x].model); syncRow(x, cur); }); });
    });
  }
  document.querySelectorAll('[data-tab="providers"]').forEach(function (b) { b.addEventListener('click', load); });
  load();
})();
