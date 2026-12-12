/* Shared messenger-style chat thread (window.OfficeChat) + team chat tab + manager chat tab. */
(function () {
  'use strict';
  var titles = {}, agentList = [];
  function el(t, a, txt) {
    var e = document.createElement(t);
    for (var k in (a || {})) e.setAttribute(k, a[k]);
    if (txt != null) e.textContent = txt;
    return e;
  }
  function loadAgents() {
    return fetch('/api/agents', { cache: 'no-store' }).then(function (r) { if (!r.ok) throw 0; return r.json(); })
      .then(function (l) { agentList = l; l.forEach(function (a) { titles[a.id] = a.title_ar || a.id; }); return l; });
  }
  function fmt(at) { var d = at ? new Date(at) : null; return d && !isNaN(d) ? d.toLocaleTimeString('ar-EG', { hour: 'numeric', minute: '2-digit' }) : ''; }
  function hue(s) { var h = 0; s = String(s || ''); for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h % 360; }
  function nameOf(id) { return id === 'owner' ? 'أنت' : (titles[id] || id || 'موظف'); }
  function avatar(id) {
    var n = nameOf(id), a = el('span', { 'class': 'av', 'aria-hidden': 'true' }, id === 'owner' ? 'أ' : n.replace(/^ال/, '').charAt(0));
    a.style.background = id === 'owner' ? '#1d4ed8' : 'hsl(' + hue(id) + ',55%,42%)';
    return a;
  }

  // Safe Markdown: DOM nodes only (textContent), no HTML parsing. Supports headings, quotes, tables, ``` code blocks, `code`, **bold**, *italic*, [text](http(s) url), "- " lists.
  function inline(parent, text) {
    var re = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[[^\]\n]+\]\((?:https?:\/\/)[^)\s]+\))/g, last = 0, m;
    while ((m = re.exec(text))) {
      if (m.index > last) parent.appendChild(document.createTextNode(text.slice(last, m.index)));
      var t = m[0];
      if (t[0] === '`') parent.appendChild(el('code', {}, t.slice(1, -1)));
      else if (t.slice(0, 2) === '**') parent.appendChild(el('strong', {}, t.slice(2, -2)));
      else if (t[0] === '*') parent.appendChild(el('em', {}, t.slice(1, -1)));
      else { var k = /^\[([^\]]+)\]\((.+)\)$/.exec(t); var a = el('a', { href: k[2], target: '_blank', rel: 'noopener noreferrer' }, k[1]); parent.appendChild(a); }
      last = m.index + t.length;
    }
    if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
  }
  function flashBtn(b, label, fn) {
    b.onclick = function () {
      fn().then(function () { b.textContent = '✓'; }, function () { b.textContent = '✖'; })
        .then(function () { setTimeout(function () { b.textContent = label; }, 1500); });
    };
  }
  function cells(ln) { return ln.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(function (c) { return c.trim(); }); }
  function markdown(text) {
    var box = el('div', { 'class': 'msg-text' }), lines = String(text || '').split('\n'), i = 0, para = null, list = null;
    function flush() { para = null; list = null; }
    while (i < lines.length) {
      var ln = lines[i];
      if (/^```/.test(ln)) {
        var lang = (/^```\s*([\w+#-]{1,20})/.exec(lines[i]) || [])[1] || ''; flush(); var code = []; i++;
        while (i < lines.length && !/^```/.test(lines[i])) code.push(lines[i++]);
        i++; var wrapc = el('div', { 'class': 'msg-codewrap' }), src = code.join('\n');
        var cb = el('button', { type: 'button', 'class': 'code-copy' }, 'نسخ الكود'); flashBtn(cb, 'نسخ الكود', function () { return copyText(src); });
        var pre = el('pre', { 'class': 'msg-code', dir: 'ltr' }), cd = el('code', {}); if (window.QuadHL) { try { cd.appendChild(window.QuadHL.render(document, src, lang)); } catch (e) { cd.textContent = src; } } else cd.textContent = src; pre.appendChild(cd);
        wrapc.append(cb, pre); box.appendChild(wrapc); continue;
      }
      var hd = /^(#{1,3})\s+(.*)$/.exec(ln);
      if (hd) { flush(); var h = el('div', { 'class': 'msg-h msg-h' + hd[1].length, role: 'heading', 'aria-level': String(hd[1].length + 2) }); inline(h, hd[2]); box.appendChild(h); i++; continue; }
      if (/^\s*>\s?/.test(ln)) {
        flush(); var q = el('blockquote', { 'class': 'msg-quote' }), first = true;
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) { if (!first) q.appendChild(document.createElement('br')); inline(q, lines[i].replace(/^\s*>\s?/, '')); first = false; i++; }
        box.appendChild(q); continue;
      }
      if (/^\s*\|.*\|\s*$/.test(ln) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1]) && lines[i + 1].indexOf('-') >= 0) {
        flush(); var tw = el('div', { 'class': 'msg-tablewrap' }), tb = el('table', { 'class': 'msg-table' }), th = el('thead'), hr = el('tr');
        cells(ln).forEach(function (c) { var t = el('th'); inline(t, c); hr.appendChild(t); }); th.appendChild(hr); tb.appendChild(th);
        var tbody = el('tbody'); i += 2;
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { var tr = el('tr'); cells(lines[i]).forEach(function (c) { var d = el('td'); inline(d, c); tr.appendChild(d); }); tbody.appendChild(tr); i++; }
        tb.appendChild(tbody); tw.appendChild(tb); box.appendChild(tw); continue;
      }
      var li = /^\s*[-*]\s+(.*)$/.exec(ln);
      if (li) { if (!list) { para = null; list = el('ul', { 'class': 'msg-list' }); box.appendChild(list); } var item = el('li'); inline(item, li[1]); list.appendChild(item); i++; continue; }
      if (!ln.trim()) { flush(); i++; continue; }
      list = null;
      if (!para) { para = el('div', { 'class': 'msg-p' }); box.appendChild(para); } else para.appendChild(document.createElement('br'));
      inline(para, ln); i++;
    }
    return box;
  }
  function copyText(t) {
    if (navigator.clipboard && navigator.clipboard.writeText && window.isSecureContext) return navigator.clipboard.writeText(t);
    return new Promise(function (ok, no) {
      var x = el('textarea', { 'aria-hidden': 'true' }); x.value = t; x.style.cssText = 'position:fixed;opacity:0;top:0';
      document.body.appendChild(x); x.select();
      try { document.execCommand('copy') ? ok() : no(); } catch (e) { no(e); } document.body.removeChild(x);
    });
  }
  function copyBtn(text) {
    var b = el('button', { type: 'button', 'class': 'msg-copy', title: 'نسخ', 'aria-label': 'نسخ الرسالة' }, 'نسخ');
    flashBtn(b, 'نسخ', function () { return copyText(text); });
    return b;
  }
  var UP_EXT = /\.(txt|md|json|csv|js|ts|py|png|jpe?g|webp)$/i, UP_MAX = 5 * 1024 * 1024;
  function upUrl(ch, file) { return '/api/chat/uploads/' + encodeURIComponent(ch) + '/' + encodeURIComponent(file); }

  // mount(container, channel, opts{showSender, typingName, onMessages, onTurn, readOnly}) -> {start, stop, setReadOnly}
  function mount(box, channel, opts) {
    opts = opts || {};
    var uid = 'ch' + Math.random().toString(36).slice(2, 8);
    box.textContent = '';
    var list = el('div', { 'class': 'chat-list', role: 'log', 'aria-live': 'polite', 'aria-label': 'الرسائل' });
    var err = el('div', { 'class': 'chat-err', role: 'alert' }); err.hidden = true;
    var typing = el('div', { 'class': 'chat-typing', 'aria-live': 'polite' }); typing.hidden = true;
    var form = el('form', { 'class': 'chat-form' });
    var lb = el('label', { 'for': uid, 'class': 'sr-only' }, 'رسالتك');
    var ta = el('textarea', { id: uid, rows: '2', placeholder: 'اكتب أو اتكلم… (Enter للإرسال، Shift+Enter سطر جديد)' });
    var mic = el('button', { type: 'button', 'class': 'mic', 'aria-pressed': 'false', title: 'اتكلم بدل ما تكتب' }, '🎤 اتكلم');
    var btn = el('button', { type: 'submit', 'class': 'primary' }, 'إرسال');
    var stopBtn = el('button', { type: 'button', 'class': 'stop-btn', 'aria-label': 'إيقاف الرد' }, 'إيقاف'); stopBtn.hidden = true;
    var clip = el('button', { type: 'button', 'class': 'clip', title: 'أرفق ملف أو صورة', 'aria-label': 'أرفق ملف' }, '📎');
    var fileIn = el('input', { type: 'file', 'class': 'sr-only', accept: '.txt,.md,.json,.csv,.js,.ts,.py,.png,.jpg,.jpeg,.webp', multiple: 'multiple', tabindex: '-1', 'aria-hidden': 'true' });
    var chips = el('div', { 'class': 'chat-chips' }); chips.hidden = true;
    var search = el('input', { type: 'search', 'class': 'chat-search', placeholder: 'بحث في الرسائل...', 'aria-label': 'بحث في الرسائل' });
    var row = el('div', { 'class': 'chat-row' }); row.append(ta, clip, mic, stopBtn, btn);
    var vnote = el('div', { 'class': 'chat-err', role: 'status' }); vnote.hidden = true;
    form.append(lb, chips, row, fileIn, vnote); box.append(search, list, typing, err, form);
    var voice = window.OfficeVoice ? window.OfficeVoice.attach(ta, mic, vnote) : null;
    var timer = null, busy = false, loaded = false, fast = null, polling = false, active = true, es = null;

    var shown = [], prevFrom = null, lastMsg = null, sb = null, pending = [], upBusy = 0;
    function applySearch() {
      var q = search.value.trim().toLowerCase();
      Array.prototype.forEach.call(list.querySelectorAll('.msg-row'), function (r) { if (r.classList.contains('streaming')) return; r.hidden = Boolean(q) && (r.dataset.q || '').indexOf(q) < 0; });
    }
    search.addEventListener('input', applySearch);
    // "إعادة التوليد" only on the latest assistant message (and never while a reply is streaming)
    function markRegen() {
      Array.prototype.forEach.call(list.querySelectorAll('.msg-regen'), function (b) { b.parentNode.removeChild(b); });
      if (!lastMsg || lastMsg.from === 'owner' || lastMsg.from === 'system' || sb) return;
      var rows = list.querySelectorAll('.msg-row'); var foot = rows.length ? rows[rows.length - 1].querySelector('small') : null; if (!foot) return;
      var rb = el('button', { type: 'button', 'class': 'msg-copy msg-regen', 'aria-label': 'إعادة توليد الرد' }, 'إعادة التوليد');
      rb.onclick = function () {
        rb.disabled = true;
        fetch('/api/chat/' + encodeURIComponent(channel) + '/regenerate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
          .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw (j.errors || [])[0] || 'تعذّرت إعادة التوليد'; }); })
          .then(function () { err.hidden = true; poll(); })
          .catch(function (e) { rb.disabled = false; err.hidden = false; err.textContent = typeof e === 'string' ? e : 'تعذّرت إعادة التوليد'; });
      };
      foot.appendChild(rb);
    }
    // Live reply bubble, updated in place (no list rebuild) from SSE delta/tool events
    var roundOn = false;   // a multi-speaker round is running: the stop button stays on between speakers
    function setStreaming(on) { stopBtn.hidden = !(on || roundOn); if (!on && sb) { sb = null; } }
    var paintQ = false;
    function paintStream() {
      if (paintQ || !sb) return; paintQ = true;
      requestAnimationFrame(function () {
        paintQ = false; if (!sb) return;
        var stick = list.scrollTop + list.clientHeight >= list.scrollHeight - 40;
        sb.body.textContent = ''; if (sb.raw) sb.body.appendChild(markdown(sb.raw)); else sb.body.appendChild(el('span', { 'class': 'dots', 'aria-hidden': 'true' }, '●●●'));
        sb.pill.hidden = !sb.tool; sb.pill.textContent = sb.tool ? 'جاري استخدام: ' + sb.tool : '';
        if (stick) list.scrollTop = list.scrollHeight;
      });
    }
    // Live bubble for one speaker (group chats name the speaker: "<name> يتحدث الآن..." plus a role badge)
    function openBubble(d) {
      var group = Boolean(d.role);
      var rid = group ? d.role : (/^(team|manager|meet-)/.test(channel) ? 'orchestrator' : channel);
      var who = group ? (d.name || titles[d.role] || d.role) : (opts.typingName || titles[rid] || 'الموظف');
      var wrap = el('div', { 'class': 'msg-row theirs streaming' }), b = el('div', { 'class': 'msg msg-agent' });
      var body = el('div', { 'class': 'msg-live' }), pill = el('div', { 'class': 'tool-pill', role: 'status' }); pill.hidden = true;
      var head = el('strong', {}, who); b.appendChild(head);
      if (group) { b.appendChild(el('span', { 'class': 'role-badge' }, d.role)); b.appendChild(el('small', { 'class': 'speaking' }, who + ' يتحدث الآن...')); }
      b.append(body, pill); wrap.append(avatar(rid), b);
      var e0 = list.querySelector('.empty'); if (e0) list.removeChild(e0);
      sb = { id: d.id, wrap: wrap, body: body, pill: pill, raw: '', tool: '', base: shownAgents() };
      list.appendChild(wrap); setStreaming(true); markRegen();
    }
    function dropBubble() { if (sb) { try { list.removeChild(sb.wrap); } catch (e) { /* gone */ } sb = null; } }
    function onStream(kind, d) {
      if (!active || !d) return;
      if (kind === 'speaker') {   // a new speaker takes the floor: the previous bubble is finished first
        dropBubble(); roundOn = true; openBubble(d); paintStream();
      } else if (kind === 'delta' || kind === 'tool') {
        if (!sb || sb.id !== d.id) { dropBubble(); openBubble(d); }
        if (kind === 'delta') { sb.raw += d.text || ''; sb.tool = ''; } else sb.tool = String(d.tool || '');
        paintStream();
      } else if (d.turn) {   // one speaker finished inside a round: bubble replaced by the saved message, stop stays visible
        if (sb && sb.id === d.id) dropBubble();
        if (opts.onTurn && d.msg) { try { opts.onTurn(d.msg); } catch (e) { /* listener must not break the stream */ } }
        poll();
      } else {   // done (single reply or end of round) | error
        if (sb && (sb.id === d.id || d.round || kind === 'error')) dropBubble();
        roundOn = false; setStreaming(false); if (kind === 'error') { err.hidden = false; err.textContent = 'الرد ماوصلش: ' + (d.error || ''); }
        poll();
      }
    }
    function shownAgents() { return list.querySelectorAll('.msg-row.theirs:not(.streaming)').length; }
    function keyOf(m) { return (m.from || '') + '|' + (m.at || '') + '|' + (m.text || ''); }
    function addMsg(m) {
      if (m.from === 'system') { list.appendChild(el('div', { 'class': 'msg-sys' }, m.text || '')); prevFrom = null; return; }
      var own = m.from === 'owner', grouped = prevFrom === m.from;
      var wrap = el('div', { 'class': 'msg-row ' + (own ? 'mine' : 'theirs') + (grouped ? ' grouped' : '') });
      var b = el('div', { 'class': 'msg ' + (own ? 'msg-owner' : 'msg-agent') });
      if (!own && !grouped && opts.showSender !== false) b.appendChild(el('strong', {}, nameOf(m.from)));
      if (m.text) b.appendChild(markdown(m.text));
      (Array.isArray(m.attachments) ? m.attachments : []).forEach(function (a) {
        if (!a || typeof a.file !== 'string') return;
        var u = upUrl(channel, a.file);
        if (/^image\//.test(a.mime || '')) { var im = el('img', { 'class': 'msg-img', src: u, alt: a.name || 'صورة', loading: 'lazy' }); b.appendChild(im); }
        else b.appendChild(el('a', { 'class': 'att-chip', href: u, target: '_blank', rel: 'noopener noreferrer', download: a.name || 'file' }, '📄 ' + (a.name || 'ملف')));
      });
      var foot = el('small', {}, fmt(m.at)); foot.appendChild(copyBtn(m.text || '')); b.appendChild(foot);
      wrap.dataset.q = String(m.text || '').toLowerCase();
      wrap.append(grouped ? el('span', { 'class': 'av av-gap', 'aria-hidden': 'true' }) : avatar(m.from), b);
      list.appendChild(wrap); prevFrom = m.from;
    }
    // Incremental: when the new list only extends what is shown, append the new messages; otherwise rebuild.
    function render(msgs) {
      var keys = msgs.map(keyOf);
      if (loaded && keys.length === shown.length && keys.every(function (k, i) { return k === shown[i]; })) return;
      var stick = list.scrollTop + list.clientHeight >= list.scrollHeight - 30 || !loaded;
      var extend = loaded && keys.length > shown.length && shown.every(function (k, i) { return k === keys[i]; });
      if (!extend) { list.textContent = ''; prevFrom = null; shown = []; }
      if (!msgs.length) list.appendChild(el('div', { 'class': 'empty' }, 'مفيش رسايل لسه. ابدأ المحادثة.'));
      else { var e0 = list.querySelector('.empty'); if (e0) list.removeChild(e0); }
      if (sb) { try { list.removeChild(sb.wrap); } catch (e) { /* not attached */ } }
      msgs.slice(shown.length).forEach(addMsg);
      shown = keys;
      lastMsg = msgs.length ? msgs[msgs.length - 1] : null;
      var agents = msgs.filter(function (x) { return x.from !== 'owner' && x.from !== 'system'; }).length;
      if (sb && agents > sb.base) { sb = null; setStreaming(false); }   // the finished message arrived: the live bubble is replaced by it
      if (sb) list.appendChild(sb.wrap);
      markRegen(); applySearch();
      if (stick) list.scrollTop = list.scrollHeight;
      loaded = true;
      if (opts.onMessages) opts.onMessages(msgs);
    }
    function poll() {
      if (polling || !active) return;
      polling = true;
      if (!loaded) { list.textContent = ''; list.appendChild(el('div', { 'class': 'empty' }, 'جارٍ تحميل المحادثة…')); }
      fetch('/api/chat/' + encodeURIComponent(channel), { cache: 'no-store' })
        .then(function (r) { if (!r.ok) throw 0; return r.json(); })
        .then(function (m) { if (!active) return; err.hidden = true; render(Array.isArray(m) ? m : []); status(); })
        .catch(function () {
          if (!loaded) { list.textContent = ''; list.appendChild(el('div', { 'class': 'empty' }, 'تعذّر تحميل المحادثة.')); }
          err.hidden = false; err.textContent = 'مش قادر أوصل للسيرفر. هحاول تاني.';
        })
        .then(function () { polling = false; });
    }
    function status() {
      fetch('/api/chat/' + encodeURIComponent(channel) + '/status', { cache: 'no-store' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (st) {
          if (!st || !active) return;
          var who = opts.typingName || titles[st.responder] || st.responder || 'الموظف';
          typing.textContent = '';
          if (st.typing) { typing.hidden = false; typing.append(el('span', { 'class': 'dots', 'aria-hidden': 'true' }, '●●●'), document.createTextNode(' ' + who + ' بيكتب…')); }
          else if (!st.available) { typing.hidden = false; typing.textContent = 'Claude Code مش متسطّب على الجهاز، فالموظفين مش هيردوا هنا لوحدهم.'; }
          else if (st.error && /401|login|not logged|sign/i.test(st.error)) { typing.hidden = false; typing.textContent = 'Claude مش مسجّل. '; loginBtn(); }
          else if (st.error) { typing.hidden = false; typing.textContent = 'الرد ماوصلش: ' + st.error; }
          else typing.hidden = true;
          clearTimeout(fast); if (st.typing) fast = setTimeout(poll, 1500);
        }).catch(function () {});
    }
    // Live stream (SSE). While it is connected, polling slows to a safety net; on any failure we fall back to the 5 s poll.
    function setPoll(ms) { clearInterval(timer); if (active) timer = setInterval(poll, ms); }
    function closeStream() { if (es) { try { es.close(); } catch (e) { /* ignore */ } es = null; } }
    function openStream() {
      closeStream();
      if (!window.EventSource) return;
      try { es = new EventSource('/api/chat/' + encodeURIComponent(channel) + '/stream'); } catch (e) { es = null; return; }
      es.onopen = function () { setPoll(20000); };
      es.addEventListener('chat', function (ev) {
        if (!active) return;
        var d; try { d = JSON.parse(ev.data); } catch (e) { return; }
        err.hidden = true; render(Array.isArray(d.messages) ? d.messages : []); status();
      });
      ['speaker', 'delta', 'tool', 'done', 'error'].forEach(function (k) {
        es.addEventListener(k, function (ev) { var d = null; try { d = JSON.parse(ev.data); } catch (e) { return; } onStream(k, d); });
      });
      es.onerror = function () { setPoll(5000); };   // EventSource retries by itself; polling covers the gap
    }
    function loginBtn() {
      if (typing.querySelector('button')) return;
      var b = document.createElement('button'); b.type = 'button'; b.textContent = 'تسجيل الدخول';
      b.onclick = function () { if (window.QuadAuth) window.QuadAuth.open(); };
      typing.appendChild(b);
    }
    stopBtn.onclick = function () {
      stopBtn.disabled = true;
      fetch('/api/chat/' + encodeURIComponent(channel) + '/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
        .catch(function () {}).then(function () { stopBtn.disabled = false; });
    };
    // Attachments: uploaded one by one (JSON + base64) right after they are picked or pasted; chips show them until sent.
    function paintChips() {
      chips.textContent = ''; chips.hidden = !pending.length && !upBusy;
      pending.forEach(function (a, i) {
        var c = el('span', { 'class': 'att-chip' }, (/^image\//.test(a.mime) ? '🖼 ' : '📄 ') + a.name);
        var x = el('button', { type: 'button', 'class': 'att-x', 'aria-label': 'شيل المرفق ' + a.name }, '✕');
        x.onclick = function () { pending.splice(i, 1); paintChips(); };
        c.appendChild(x); chips.appendChild(c);
      });
      if (upBusy) chips.appendChild(el('span', { 'class': 'att-chip' }, 'جاري الرفع…'));
    }
    function addFile(f) {
      if (!f) return;
      if (pending.length + upBusy >= 3) { err.hidden = false; err.textContent = 'الحد الأقصى 3 مرفقات في الرسالة'; return; }
      var nm = f.name || ('image-' + Date.now() + '.png');
      if (!UP_EXT.test(nm)) { err.hidden = false; err.textContent = 'نوع الملف مش مسموح (txt, md, json, csv, js, ts, py, png, jpg, webp)'; return; }
      if (f.size > UP_MAX) { err.hidden = false; err.textContent = 'الملف أكبر من 5 ميجا'; return; }
      upBusy++; paintChips();
      var fr = new FileReader();
      fr.onload = function () {
        var b64 = String(fr.result || '').split(',')[1] || '';
        fetch('/api/chat/' + encodeURIComponent(channel) + '/upload', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: nm, mime: f.type || '', dataBase64: b64 }) })
          .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw (j.errors || [])[0] || 'الرفع فشل (' + r.status + ')'; return j; }); })
          .then(function (j) { pending.push({ file: j.file, name: j.name, mime: j.mime }); err.hidden = true; })
          .catch(function (e) { err.hidden = false; err.textContent = typeof e === 'string' ? e : 'الرفع فشل'; })
          .then(function () { upBusy--; paintChips(); });
      };
      fr.onerror = function () { upBusy--; paintChips(); err.hidden = false; err.textContent = 'تعذّرت قراءة الملف'; };
      fr.readAsDataURL(f);
    }
    clip.onclick = function () { fileIn.click(); };
    fileIn.addEventListener('change', function () { Array.prototype.forEach.call(fileIn.files || [], addFile); fileIn.value = ''; });
    ta.addEventListener('paste', function (e) {
      var items = (e.clipboardData && e.clipboardData.items) || [];
      Array.prototype.forEach.call(items, function (it) { if (it.kind === 'file' && /^image\/(png|jpeg|webp)$/.test(it.type)) { var f = it.getAsFile(); if (f) { e.preventDefault(); addFile(f); } } });
    });
    function send() {
      var text = ta.value.trim(); if ((!text && !pending.length) || busy || upBusy) return;
      if (voice && voice.active()) voice.stop();
      busy = true; btn.disabled = true;
      fetch('/api/chat/' + encodeURIComponent(channel), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(pending.length ? { text: text, attachments: pending } : { text: text }) })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw j.error || (j.errors || [])[0] || 'السيرفر رد بخطأ (' + r.status + ')'; }); })
        .then(function () { ta.value = ''; pending = []; paintChips(); err.hidden = true; poll(); })
        .catch(function (e) { err.hidden = false; err.textContent = typeof e === 'string' ? e : 'الرسالة ماتبعتتش. جرّب تاني.'; })
        .then(function () { busy = false; btn.disabled = false; });
    }
    form.addEventListener('submit', function (e) { e.preventDefault(); send(); });
    ta.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
    function setReadOnly(on) { form.hidden = on; if (on && voice) voice.stop(); }
    if (opts.readOnly) setReadOnly(true);
    return {
      start: function () { active = true; loaded = false; shown = []; poll(); clearInterval(timer); timer = setInterval(poll, 5000); openStream(); },
      stop: function () { active = false; sb = null; roundOn = false; stopBtn.hidden = true; clearTimeout(fast); fast = null; clearInterval(timer); timer = null; closeStream(); if (voice) voice.stop(); },
      setReadOnly: setReadOnly
    };
  }
  window.OfficeChat = { mount: mount, loadAgents: loadAgents, titles: titles, nameOf: nameOf, agents: function () { return agentList; } };

  function tabSync(sec, onShow, onHide) {
    if (!sec) return;
    function sync() { if (!sec.hidden && !document.hidden) onShow(); else onHide(); }
    new MutationObserver(sync).observe(sec, { attributes: true, attributeFilter: ['hidden'] });
    document.addEventListener('visibilitychange', sync);
  }

  // team chat tab
  var tsec = document.getElementById('tab-chat'), th = null;
  tabSync(tsec, function () {
    if (!th) th = mount(tsec.querySelector('#teamChat'), 'team');
    loadAgents().catch(function () {}).then(function () { th.start(); });
  }, function () { if (th) th.stop(); });

  // manager chat tab: the single control point (natural language, the manager runs the actions)
  var msec = document.getElementById('tab-manager'), mh = null, ttimer = null;
  var STATUS = { open: 'لسه', doing: 'شغالين', done: 'خلصت' };
  // A failed PATCH/DELETE shows the server's reason instead of silently reloading the old list.
  function taskDone(r, te) {
    if (r && r.ok) { te.hidden = true; return loadTasks(); }
    var p = r ? r.json().catch(function () { return {}; }) : Promise.resolve({});
    p.then(function (j) { te.hidden = false; te.textContent = (j && (j.error || (j.errors || [])[0])) || (r ? 'التعديل ماتمش (' + r.status + ')' : 'مش قادر أوصل للسيرفر'); loadTasks(); });
  }
  function loadTasks() {
    var box = document.getElementById('mgrTasks'); if (!box) return;
    var te = document.getElementById('mgrTaskErr');
    if (!te) { te = el('div', { id: 'mgrTaskErr', 'class': 'chat-err', role: 'alert' }); te.hidden = true; box.parentNode.insertBefore(te, box); }
    fetch('/api/manager/tasks', { cache: 'no-store' }).then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (l) {
      box.textContent = '';
      var open = l.filter(function (t) { return t.status !== 'done'; }).slice(-30).reverse();
      if (!open.length) { box.append(el('div', { 'class': 'empty' }, 'مفيش مهام مفتوحة. اطلب من المدير يوزّع الشغل.')); return; }
      open.forEach(function (t) {
        var it = el('div', { 'class': 'task' });
        it.append(el('strong', {}, nameOf(t.owner)), el('span', {}, ' ' + t.task + (t.project ? ' · ' + t.project : '') + (t.due ? ' · ' + t.due : '')));
        var sel = el('select', { 'aria-label': 'حالة المهمة' });
        Object.keys(STATUS).forEach(function (k) { var o = el('option', { value: k }, STATUS[k]); if (k === t.status) o.selected = true; sel.append(o); });
        sel.onchange = function () {
          fetch('/api/manager/tasks/' + encodeURIComponent(t.id), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: sel.value }) })
            .then(function (r) { return taskDone(r, te); }, function () { taskDone(null, te); });
        };
        it.append(sel);
        var x = el('button', { 'class': 'task-del', type: 'button', title: 'حذف' }, '✕');
        x.onclick = function () {
          if (x.textContent === '✕') { x.textContent = 'تأكيد الحذف؟'; setTimeout(function () { x.textContent = '✕'; }, 3000); return; }
          fetch('/api/manager/tasks/' + encodeURIComponent(t.id), { method: 'DELETE' }).then(function (r) { return taskDone(r, te); }, function () { taskDone(null, te); });
        };
        it.append(x); box.append(it);
      });
    }).catch(function () { box.textContent = 'تعذّر تحميل المهام.'; });
  }
  tabSync(msec, function () {
    if (!mh) mh = mount(msec.querySelector('#mgrChat'), 'manager', { typingName: 'المدير', showSender: false, onMessages: loadTasks });
    loadAgents().catch(function () {}).then(function () { mh.start(); loadTasks(); });
    clearInterval(ttimer); ttimer = setInterval(loadTasks, 10000);
  }, function () { if (mh) mh.stop(); clearInterval(ttimer); });
})();
