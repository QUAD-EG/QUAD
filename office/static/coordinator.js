/* Main Coordinator window: streaming chat (SSE, via OfficeChat), inline Ask Me cards, live Hive & Task Board strip,
   slash-command autocomplete, spoken replies. Voice input (the mic) comes from OfficeChat -> voice.js.
   DOM nodes only (createElement + textContent). */
(function () {
  'use strict';
  var sec = document.getElementById('tab-coordinator'), C = window.OfficeChat; if (!sec || !C) return;
  var el = C.el;
  var SLASH = [['/status', 'حالة الشركة'], ['/agents', 'الموظفين'], ['/tasks', 'المهام'], ['/hive', 'آخر أحداث الخلية'], ['/skills', 'الـ skills'], ['/stop', 'إيقاف كل الشغل'], ['/clear', 'مسح الشات']];
  var ST_AR = { todo: 'جديدة', doing: 'شغّالة', blocked: 'واقفة', done: 'خلصت' };
  var handle = null, asksBox = null, asksSig = '', asks = [], tasks = [], events = [], timer = null, hiveEs = null, speakOn = false, spoken = Object.create(null), seen = -1;
  function api(method, url, body) {
    var o = { method: method, headers: { 'Content-Type': 'application/json' }, cache: 'no-store' };
    if (body !== undefined) o.body = JSON.stringify(body);
    return fetch(url, o).then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { j._status = r.status; return j; }); });
  }

  // ---------- layout ----------
  var head = el('div', { 'class': 'co-head' });
  var title = el('small', {}, ''), speakBtn = el('button', { type: 'button', 'class': 'co-speak', 'aria-pressed': 'false', title: 'اقرأ ردود المدير بالصوت' }, '🔊 اسمع الردود');
  head.append(title, speakBtn);
  var strip = el('div', { 'class': 'co-strip', 'aria-label': 'لوحة المهام والخلية' });
  var counts = el('div', { 'class': 'co-counts' }), cols = el('div', { 'class': 'co-cols' }), feed = el('ul', { 'class': 'co-feed', 'aria-live': 'polite' });
  strip.append(counts, cols, feed);
  var chatBox = el('div', { 'class': 'co-chat chat' });
  var slashMenu = el('ul', { 'class': 'co-slash', role: 'listbox', 'aria-label': 'الأوامر' }); slashMenu.hidden = true;
  var chatWrap = el('div', { 'class': 'co-chatwrap' }); chatWrap.append(chatBox, slashMenu);
  var gates = document.getElementById('mgrGates');
  sec.append(head, strip); if (gates) sec.appendChild(gates); sec.appendChild(chatWrap);

  // ---------- hive & task board strip ----------
  function paintStrip() {
    counts.textContent = '';
    ['todo', 'doing', 'blocked', 'done'].forEach(function (k) {
      var n = tasks.filter(function (t) { return t.status === k; }).length;
      var c = el('span', { 'class': 'co-count co-' + k }, ST_AR[k] + ' '); c.appendChild(el('b', {}, String(n))); counts.appendChild(c);
    });
    cols.textContent = '';
    ['todo', 'doing', 'blocked', 'done'].forEach(function (k) {
      var col = el('div', { 'class': 'co-col' }), list = tasks.filter(function (t) { return t.status === k; }).slice(-4).reverse();
      list.forEach(function (t) { var d = el('div', { 'class': 'co-task', title: t.title || '' }, (t.title || t.id)); if (t.assigneeId) d.appendChild(el('small', {}, ' ← ' + C.nameOf(t.assigneeId))); col.appendChild(d); });
      if (!list.length) col.appendChild(el('div', { 'class': 'co-none' }, '—'));
      cols.appendChild(col);
    });
    feed.textContent = '';
    events.slice(-5).reverse().forEach(function (e) {
      var txt = e.type === 'hive_msg' ? (C.nameOf(e.from) + ' ← ' + [].concat(e.to || []).map(C.nameOf).join('، ') + (e.subject ? ': ' + e.subject : ''))
        : e.type === 'task_status' ? (e.taskId + ' → ' + (ST_AR[e.status] || e.status)) : e.type === 'task_created' ? ('مهمة جديدة ' + e.taskId + (e.assigneeId ? ' لـ ' + C.nameOf(e.assigneeId) : '')) : e.type + (e.taskId ? ' ' + e.taskId : '');
      feed.appendChild(el('li', {}, txt));
    });
  }
  function loadStrip() {
    Promise.all([api('GET', '/api/hive/tasks'), api('GET', '/api/hive/events')]).then(function (r) {
      tasks = Array.isArray(r[0]) ? r[0] : []; events = Array.isArray(r[1]) ? r[1] : []; paintStrip();
    }).catch(function () {});
  }

  // ---------- Ask Me cards (inline, after the last message) ----------
  function askCard(c) {
    var open = c.status === 'open', card = el('div', { 'class': 'co-ask' + (open ? '' : ' done'), role: 'group', 'aria-label': 'سؤال من المدير' });
    card.appendChild(el('strong', {}, '❓ ' + (c.from && c.from !== 'coordinator' ? C.nameOf(c.from) + ': ' : '') + c.question));
    if (c.context) card.appendChild(el('small', {}, c.context));
    if (c.suggested && c.suggested.length && open) card.appendChild(el('small', {}, 'اقتراحات: ' + c.suggested.join(' / ')));
    var msg = el('div', { 'class': 'chat-err', role: 'alert' }); msg.hidden = true;
    if (!open) { card.appendChild(el('small', { 'class': 'co-ans' }, 'ردّك: ' + ({ approve: 'موافقة', edit: 'تعديل', reject: 'رفض' }[c.answer] || c.answer) + (c.note ? ' - ' + c.note : ''))); return card; }
    var note = el('input', { type: 'text', 'class': 'co-note', maxlength: '1000', placeholder: 'اكتب التعديل المطلوب…', 'aria-label': 'التعديل المطلوب' }); note.hidden = true;
    var row = el('div', { 'class': 'co-ask-btns' });
    function answer(a) {
      if (a === 'edit' && note.hidden) { note.hidden = false; note.focus(); return; }
      if (a === 'edit' && !note.value.trim()) { msg.hidden = false; msg.textContent = 'اكتب التعديل المطلوب'; return; }
      Array.prototype.forEach.call(row.children, function (b) { b.disabled = true; });
      api('POST', '/api/askme/' + encodeURIComponent(c.id), { answer: a, note: note.value.trim() }).then(function (j) {
        if (j._status !== 200) { msg.hidden = false; msg.textContent = (j.errors && j.errors[0]) || 'فشل'; Array.prototype.forEach.call(row.children, function (b) { b.disabled = false; }); return; }
        loadAsks(true); if (handle) handle.refresh();
      }).catch(function () { msg.hidden = false; msg.textContent = 'تعذر الاتصال بالسيرفر'; Array.prototype.forEach.call(row.children, function (b) { b.disabled = false; }); });
    }
    [['approve', 'موافقة', 'primary'], ['edit', 'تعديل', ''], ['reject', 'رفض', 'danger']].forEach(function (x) {
      var b = el('button', { type: 'button', 'class': 'co-btn-' + x[0] + (x[2] ? ' ' + x[2] : ''), 'data-answer': x[0] }, x[1]); b.onclick = function () { answer(x[0]); }; row.appendChild(b);
    });
    note.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); answer('edit'); } });
    card.append(row, note, msg); return card;
  }
  function paintAsks(force) {
    if (!asksBox) asksBox = el('div', { 'class': 'co-asks', 'aria-live': 'polite' });
    // keep a half-typed edit note alive: do not rebuild while the owner is typing in a card
    if (!force && asksBox.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
    asksBox.textContent = '';
    var open = asks.filter(function (c) { return c.status === 'open'; }), recent = asks.filter(function (c) { return c.status !== 'open'; }).slice(0, 2).reverse();
    open.concat(recent).slice(-6).forEach(function (c) { asksBox.appendChild(askCard(c)); });
    placeAsks();
  }
  function placeAsks() {
    if (!handle || !asksBox) return;
    var l = handle.list, stick = l.scrollTop + l.clientHeight >= l.scrollHeight - 40;
    if (asksBox.parentNode !== l || l.lastChild !== asksBox) l.appendChild(asksBox);
    if (stick || asksBox.childNodes.length) l.scrollTop = l.scrollHeight;
  }
  function loadAsks(force) { return api('GET', '/api/askme').then(function (j) { var n = Array.isArray(j) ? j.slice().reverse() : [], sig = JSON.stringify(n.map(function (c) { return [c.id, c.status, c.answer]; })); asks = n; if (sig === asksSig && asksBox && asksBox.parentNode && force !== true) return; asksSig = sig; paintAsks(force === true); }).catch(function () {}); }

  // ---------- slash-command autocomplete ----------
  var slashIdx = 0, slashList = [];
  function slashClose() { slashMenu.hidden = true; slashList = []; }
  function slashOpen(ta) {
    var v = ta.value; if (!/^\/[a-z]*$/i.test(v)) return slashClose();
    slashList = SLASH.filter(function (c) { return c[0].indexOf(v.toLowerCase()) === 0; });
    if (!slashList.length || (slashList.length === 1 && slashList[0][0] === v.toLowerCase())) return slashClose();
    slashIdx = Math.min(slashIdx, slashList.length - 1); slashMenu.textContent = '';
    slashList.forEach(function (c, i) {
      var li = el('li', { role: 'option', 'class': i === slashIdx ? 'on' : '', 'aria-selected': i === slashIdx ? 'true' : 'false' }); li.append(el('b', {}, c[0]), el('span', {}, ' ' + c[1]));
      li.addEventListener('mousedown', function (e) { e.preventDefault(); pick(ta, i); }); slashMenu.appendChild(li);
    });
    slashMenu.hidden = false;
  }
  function pick(ta, i) { ta.value = slashList[i][0] + ' '; slashClose(); ta.focus(); }
  function wireSlash(ta) {
    ta.addEventListener('input', function () { slashIdx = 0; slashOpen(ta); });
    ta.addEventListener('blur', function () { setTimeout(slashClose, 120); });
    ta.addEventListener('keydown', function (e) {
      if (slashMenu.hidden) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopImmediatePropagation(); slashIdx = (slashIdx + (e.key === 'ArrowDown' ? 1 : slashList.length - 1)) % slashList.length; slashOpen(ta); }
      else if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); e.stopImmediatePropagation(); pick(ta, slashIdx); }
      else if (e.key === 'Escape') { e.stopPropagation(); slashClose(); }
    }, true);
  }

  // ---------- spoken replies ----------
  var synth = window.speechSynthesis, voices = [];
  function loadVoices() { voices = synth ? synth.getVoices() : []; }
  if (synth) { loadVoices(); synth.onvoiceschanged = loadVoices; }
  function plain(t) { return String(t || '').replace(/```[\s\S]*?```/g, ' ').replace(/[`*_#>|]/g, '').replace(/\s+/g, ' ').trim(); }
  function speakMsg(m) {
    if (!m || !synth || m.from === 'owner' || m.from === 'system') return;
    var t = plain(m.text); if (!t) return;
    var parts = t.match(/[^.!؟?\n،]{1,180}[.!؟?\n،]?/g) || [t];   // sentence-sized chunks: long utterances stall in Chrome/Edge
    var v = voices.filter(function (x) { return /^ar/i.test(x.lang); })[0];
    parts.forEach(function (p) { var u = new SpeechSynthesisUtterance(p); u.lang = 'ar-EG'; if (v) u.voice = v; synth.speak(u); });
  }
  function keyOf(m) { return (m.from || '') + '|' + (m.at || '') + '|' + (m.text || ''); }
  function speakNew(msgs) {
    if (seen < 0 || !speakOn) { msgs.forEach(function (m) { spoken[keyOf(m)] = true; }); seen = msgs.length; return; }
    msgs.forEach(function (m) { var k = keyOf(m); if (!spoken[k]) { spoken[k] = true; speakMsg(m); } }); seen = msgs.length;
  }
  speakBtn.onclick = function () {
    if (!synth) { title.textContent = 'المتصفح ده مش بيدعم القراءة بالصوت'; return; }
    speakOn = !speakOn; speakBtn.setAttribute('aria-pressed', speakOn ? 'true' : 'false');
    speakBtn.textContent = speakOn ? '🔇 وقّف الصوت' : '🔊 اسمع الردود'; if (!speakOn) synth.cancel();
  };

  // ---------- lifecycle ----------
  function connectHive() {
    if (hiveEs || typeof EventSource === 'undefined') return;
    try { hiveEs = new EventSource('/api/hive/stream'); } catch (e) { hiveEs = null; return; }
    ['hive_msg', 'hive_task'].forEach(function (k) { hiveEs.addEventListener(k, loadStrip); });
    hiveEs.onerror = function () { /* retries by itself; the poll below covers gaps */ };
  }
  function stopHive() { if (hiveEs) { try { hiveEs.close(); } catch (e) { /* ignore */ } hiveEs = null; } }
  C.tabSync(sec, function () {
    if (!handle) {
      handle = C.mount(chatBox, 'coordinator', { typingName: 'المدير', showSender: false, afterRender: placeAsks, onMessages: speakNew });
      wireSlash(handle.textarea);
    }
    C.loadAgents().catch(function () {}).then(function () { handle.start(); loadStrip(); loadAsks(); });
    connectHive(); clearInterval(timer); timer = setInterval(function () { loadStrip(); loadAsks(); }, 6000);
  }, function () { if (handle) handle.stop(); stopHive(); clearInterval(timer); if (synth) synth.cancel(); });
  window.QuadCoordinator = { reload: function () { loadStrip(); loadAsks(); } };
})();
