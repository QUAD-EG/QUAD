/* Meeting room tab: each meeting is a messenger-style group chat between the owner and the employees.
   Employees answer live; "end meeting" makes the manager write the minutes (decisions, tasks, owners, dates). */
(function () {
  'use strict';
  var sec = document.getElementById('tab-meeting'); if (!sec) return;
  var $ = function (id) { return document.getElementById(id); };
  var C = window.OfficeChat;
  var cur = null, chat = null, listTimer = null, speakOn = false, seen = -1;
  function el(t, c, txt) { var e = document.createElement(t); if (c) e.className = c; if (txt != null) e.textContent = txt; return e; }
  function msg(t, bad) { var m = $('mtMsg'); m.textContent = t || ''; m.className = bad ? 'chat-err' : 'ok'; }
  function nameOf(id) { return C ? C.nameOf(id) : id; }
  function hook(name, arg) { if (typeof window[name] === 'function') { try { window[name](arg); } catch (e) { /* 3D is optional */ } } }

  function loadAttendees() {
    var att = $('mtAttendees');
    (C ? C.loadAgents() : Promise.reject()).then(function (l) {
      att.textContent = '';
      l.forEach(function (a) {
        var lb = el('label', 'mt-att'), cb = el('input'); cb.type = 'checkbox'; cb.value = a.id;
        lb.append(cb, document.createTextNode(' ' + (a.title_ar || a.id))); att.append(lb);
      });
    }).catch(function () { att.textContent = 'تعذّر تحميل الموظفين.'; });
  }

  var listSeq = 0;
  function loadList() {
    var box = $('mtList'), my = ++listSeq; // only the newest response may draw (a slow old one must not bring back a deleted meeting)
    fetch('/api/meetings', { cache: 'no-store' }).then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (l) {
      if (my !== listSeq) return;
      box.textContent = '';
      if (!Array.isArray(l) || !l.length) { box.append(el('div', 'empty', 'مفيش اجتماعات لسه.')); return; }
      l.forEach(function (m) {
        var d = m.at ? new Date(m.at) : null, open = m.status === 'open';
        var wrap = el('div', 'mt-item-wrap');
        var it = el('button', 'mt-item' + (cur && cur.id === m.id ? ' on' : '')); it.type = 'button';
        it.append(el('strong', null, m.title || 'بدون عنوان'), el('span', 'mt-badge' + (open ? ' live' : ''), open ? 'شغال' : 'خلص'),
          el('small', null, (d && !isNaN(d) ? d.toLocaleString('ar-EG') : '') + ' · ' + (m.attendees || []).map(nameOf).join('، ')));
        it.onclick = function () { openMeeting(m.id); };
        var x = el('button', 'mt-del', '✕'); x.type = 'button'; x.title = 'حذف'; x.setAttribute('aria-label', 'حذف الاجتماع');   // sibling of the item button, never nested
        x.onclick = function (e) {
          e.stopPropagation();
          if (!x.classList.contains('ask')) { x.classList.add('ask'); x.textContent = 'تأكيد الحذف؟'; setTimeout(function () { x.classList.remove('ask'); x.textContent = '✕'; }, 3000); return; }
          fetch('/api/meetings/' + encodeURIComponent(m.id), { method: 'DELETE' }).then(function (r) {
            if (!r.ok) return r.json().catch(function () { return {}; }).then(function (j) { throw j.error || (j.errors || [])[0] || 0; });
            if (cur && cur.id === m.id) { cur = null; if (chat) { chat.stop(); chat = null; } $('mtRoom').hidden = true; $('mtEmpty').hidden = false; if (synth) synth.cancel(); }
            loadList();
          }).catch(function (e) { msg(typeof e === 'string' ? e : 'الحذف ماتمش. جرّب تاني.', true); });
        };
        wrap.append(it, x);
        box.append(wrap);
      });
    }).catch(function () { box.textContent = 'تعذّر تحميل الاجتماعات.'; });
  }

  function openMeeting(id) {
    fetch('/api/meetings/' + encodeURIComponent(id), { cache: 'no-store' }).then(function (r) { if (!r.ok) return r.json().catch(function () { return {}; }).then(function (j) { throw j.error || (j.errors || [])[0] || 0; }); return r.json(); })
      .then(function (m) {
        var switched = !cur || cur.id !== m.id; cur = m;
        $('mtEmpty').hidden = true; $('mtRoom').hidden = false;
        $('mtRoomTitle').textContent = m.title || 'بدون عنوان';
        $('mtRoomPeople').textContent = 'الحضور: أنت، ' + (m.attendees || []).map(nameOf).join('، ');
        var open = m.status === 'open';
        $('mtEnd').hidden = !open; $('mtEnd').disabled = false; $('mtEnd').textContent = 'إنهاء الاجتماع';
        if (switched || !chat) {
          if (chat) chat.stop();
          if (synth) synth.cancel();
          seen = -1; spoken = {};
          chat = C.mount($('mtChat'), 'meet-' + m.id, { typingName: 'الفريق', readOnly: !open, onMessages: speakNew, onTurn: speakTurn });
          chat.start();
        } else chat.setReadOnly(!open);
        renderMinutes(m);
        if (open) hook('office3dMeeting', m.attendees || []); else hook('office3dEndMeeting');
        loadList();
      }).catch(function (e) { msg(typeof e === 'string' ? e : 'تعذّر فتح الاجتماع.', true); });
  }

  function renderMinutes(m) {
    var box = $('mtMinutes'); box.textContent = '';
    var mn = m.minutes, old = !mn && (m.transcript || m.decisions);
    if (!mn && !old) { box.hidden = true; return; }
    box.hidden = false;
    box.append(el('h3', null, 'محضر الاجتماع'));
    if (mn && mn.summary) box.append(el('p', null, mn.summary));
    if (old && m.transcript) { var pre = el('div', 'mt-transcript', m.transcript); box.append(pre); }
    function lst(title, arr, f) {
      if (!Array.isArray(arr) || !arr.length) return;
      box.append(el('h4', null, title)); var ul = el('ul'); arr.forEach(function (x) { ul.append(el('li', null, f(x))); }); box.append(ul);
    }
    lst('القرارات', mn ? mn.decisions : m.decisions, String);
    lst('المهام', mn ? mn.tasks : m.actions, function (t) { return nameOf(t.owner || t.agent) + ': ' + t.task + (t.due ? ' (لحد ' + t.due + ')' : ''); });
    if (mn && m.status === 'closed') renderAttach(box, m, mn);
  }

  // Closed meeting -> new project draft, or attached to an existing project (optionally re-planning it).
  function renderAttach(box, m, mn) {
    var mk = el('button', null, 'إنشاء مشروع من الاجتماع'); mk.type = 'button';
    mk.onclick = function () {
      var L = [mn.summary || m.title || ''];
      if (mn.decisions && mn.decisions.length) { L.push('القرارات:'); mn.decisions.forEach(function (d) { L.push('- ' + d); }); }
      if (mn.tasks && mn.tasks.length) { L.push('المهام:'); mn.tasks.forEach(function (t) { L.push('- ' + nameOf(t.owner) + ': ' + t.task + (t.due ? ' (لحد ' + t.due + ')' : '')); }); }
      if (typeof window.officeDraft === 'function') window.officeDraft({ request: L.join('\n'), meeting: m.id, title: m.title });
    };
    var row = el('div', 'mt-attach'), sel = el('select'), cb = el('input'), lb = el('label'), go = el('button', null, 'إرفاق'), out = el('small');
    sel.setAttribute('aria-label', 'مشروع قائم'); cb.type = 'checkbox'; go.type = 'button'; out.setAttribute('role', 'status');
    lb.append(cb, document.createTextNode(' تحديث الخطة (إعادة التخطيط)'));
    fetch('/api/projects', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : []; }).then(function (l) {
      var o0 = el('option', null, 'إرفاق بمشروع قائم…'); o0.value = ''; sel.append(o0);
      (Array.isArray(l) ? l : []).forEach(function (p) { var o = el('option', null, p.id + (p.title ? ' - ' + p.title : '')); o.value = p.id; sel.append(o); });
    }).catch(function () { out.textContent = 'تعذّر تحميل المشاريع'; });
    go.onclick = function () {
      if (!sel.value) { out.textContent = 'اختار مشروع الأول'; return; }
      go.disabled = true; out.textContent = '…';
      fetch('/api/projects/' + encodeURIComponent(sel.value) + '/attach-meeting', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ meetingId: m.id, replan: cb.checked }) })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error((j.errors && j.errors[0]) || 'فشل'); return j; }); })
        .then(function (j) { out.textContent = 'اتضاف المحضر للمشروع' + (j.replanned ? ' واتجهّزت إعادة التخطيط' : ''); go.disabled = false; }, function (e) { out.textContent = e.message; go.disabled = false; });
    };
    row.append(mk, sel, lb, go, out); box.append(row);
  }

  // ---- read new replies aloud (Egyptian voices in Edge: Shakir / Salma) ----
  var synth = window.speechSynthesis, MALE = /shakir|hamed|male/i, FEMALE = /salma|hoda|zariyah|female/i, voices = [];
  function loadVoices() { voices = synth ? synth.getVoices() : []; }
  if (synth) { loadVoices(); synth.onvoiceschanged = loadVoices; }   // Edge/Chrome fill the voice list asynchronously
  function voiceFor(id) {
    if (!voices.length) loadVoices();
    var v = voices.filter(function (x) { return /^ar/i.test(x.lang); });
    var eg = v.filter(function (x) { return /^ar[-_]EG/i.test(x.lang); }), pool = eg.length ? eg : v;
    if (!pool.length) return null;
    var g = typeof window.office3dGender === 'function' ? window.office3dGender(id) : null;
    var hit = pool.filter(function (x) { return (g === 'f' ? FEMALE : MALE).test(x.name); });
    return hit[0] || pool[0];
  }
  // Long replies stall Edge/Chrome speech (it silently stops after ~15 s): speak sentence-sized chunks one after another.
  function chunks(text, max) {
    var parts = String(text || '').replace(/\s+/g, ' ').trim().split(/(?<=[.!?؟،,؛;:\n])\s+/), out = [], cur = '';
    parts.forEach(function (p) {
      while (p.length > max) { var cut = p.lastIndexOf(' ', max); if (cut < max / 2) cut = max; if (cur) { out.push(cur); cur = ''; } out.push(p.slice(0, cut)); p = p.slice(cut).trim(); }
      if (cur && (cur + ' ' + p).length > max) { out.push(cur); cur = ''; }
      cur = cur ? cur + ' ' + p : p;
    });
    if (cur) out.push(cur);
    return out.filter(Boolean);
  }
  // Each finished speaker message is read aloud (and the 3D speaker highlighted) as soon as its turn ends; utterances queue in order.
  var spoken = {};
  function keyOf(m) { return (m.from || '') + '|' + (m.at || '') + '|' + (m.text || ''); }
  function speakMsg(m) {
    if (!m || m.from === 'owner' || m.from === 'system' || !synth) return;
    var k = keyOf(m); if (spoken[k]) return; spoken[k] = true;
    var v = voiceFor(m.from);
    chunks(m.text, 180).forEach(function (part, i) {
      var u = new SpeechSynthesisUtterance(part);
      u.lang = 'ar-EG'; if (v) { u.voice = v; u.lang = v.lang; }
      if (i === 0) u.onstart = function () { hook('office3dMeetingSpeak', m.from); };
      synth.speak(u);
    });
  }
  function speakTurn(m) { if (speakOn) speakMsg(m); else if (m) spoken[keyOf(m)] = true; }
  function speakNew(msgs) {   // fallback for messages that arrived without a turn event (e.g. polling)
    if (seen < 0 || !speakOn) { msgs.forEach(function (m) { spoken[keyOf(m)] = true; }); seen = msgs.length; return; }
    msgs.slice(seen).forEach(speakMsg);
    seen = msgs.length;
  }
  $('mtSpeak').onclick = function () {
    if (!synth) { msg('المتصفح ده مش بيدعم القراءة بالصوت.', true); return; }
    speakOn = !speakOn; this.setAttribute('aria-pressed', speakOn ? 'true' : 'false');
    this.textContent = speakOn ? '🔇 وقّف الصوت' : '🔊 اسمع الردود';
    if (!speakOn) synth.cancel();
  };

  $('mtEnd').onclick = function () {
    if (!cur) return;
    var b = this; b.disabled = true; b.textContent = 'المدير بيكتب المحضر…';
    fetch('/api/meetings/' + encodeURIComponent(cur.id) + '/end', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw j.error || (j.errors || [])[0] || 'فشل'; return j; }); })
      .then(function (m) { msg('الاجتماع خلص والمحضر اتكتب.'); openMeeting(m.id); })
      .catch(function (e) { b.disabled = false; b.textContent = 'إنهاء الاجتماع'; msg(typeof e === 'string' ? e : 'المحضر ماتكتبش. جرّب تاني.', true); });
  };

  $('mtNew').onsubmit = function (e) {
    e.preventDefault();
    var title = $('mtTitle').value.trim();
    var ids = Array.prototype.map.call($('mtAttendees').querySelectorAll('input:checked'), function (c) { return c.value; });
    if (!title) { msg('اكتب عنوان الاجتماع الأول', true); $('mtTitle').focus(); return; }
    if (!ids.length) { msg('اختار موظف واحد على الأقل', true); return; }
    $('mtCreate').disabled = true;
    fetch('/api/meetings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: title, attendees: ids }) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw j.error || (j.errors || [])[0] || 0; return j; }); })
      .then(function (m) {
        $('mtTitle').value = ''; Array.prototype.forEach.call($('mtAttendees').querySelectorAll('input:checked'), function (c) { c.checked = false; });
        msg(''); openMeeting(m.id);
      })
      .catch(function (x) { msg(typeof x === 'string' ? x : 'الاجتماع ما اتعملش. جرّب تاني.', true); })
      .then(function () { $('mtCreate').disabled = false; });
  };

  new MutationObserver(function () {
    if (sec.hidden) {
      clearInterval(listTimer); if (chat) { chat.stop(); chat = null; }
      if (synth) synth.cancel(); hook('office3dEndMeeting');
      return;
    }
    if (!$('mtAttendees').querySelector('input')) loadAttendees();
    loadList(); clearInterval(listTimer); listTimer = setInterval(loadList, 10000);
    if (cur) openMeeting(cur.id);
  }).observe(sec, { attributes: true, attributeFilter: ['hidden'] });
})();
