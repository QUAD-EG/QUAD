// Window manager: the 3D office is always the background; every other tab is a floating glass window.
(function () {
  'use strict';
  var $ = function (s) { return document.querySelector(s); };
  var ICO = {
    chat: 'M4 5h16v11H9l-5 4z', team: 'M8 11a3 3 0 100-6 3 3 0 000 6zm8 0a3 3 0 100-6 3 3 0 000 6zM2 19c0-3 3-5 6-5s6 2 6 5zm12 0c0-1 0-2-1-3 1-1 2-1 3-1 3 0 6 2 6 4z',
    mic: 'M12 3a3 3 0 013 3v5a3 3 0 01-6 0V6a3 3 0 013-3zm-6 8h2a4 4 0 008 0h2a6 6 0 01-5 5.9V20h-2v-3.1A6 6 0 016 11z',
    folder: 'M3 6h7l2 2h9v11H3z', plan: 'M5 3h14v18H5zm3 4h8v2H8zm0 4h8v2H8zm0 4h5v2H8z', tag: 'M3 12l9-9h9v9l-9 9zm14-5a1.5 1.5 0 100 3 1.5 1.5 0 000-3z',
    org: 'M10 3h4v4h-1v2h5v4h1v4h-4v-4h1v-2h-4v2h1v4h-4v-4h1v-2H7v2h1v4H4v-4h1V9h5V7h-1z', bell: 'M12 3a6 6 0 016 6v4l2 3H4l2-3V9a6 6 0 016-6zm-2 15h4a2 2 0 01-4 0z',
    flow: 'M3 3h7v5H3zm11 0h7v5h-7zM8.500 10h7v4h-7zM3 16h7v5H3zm11 0h7v5h-7z',
    plug: 'M9 2h2v5h2V2h2v5h1v4a4 4 0 01-3 3.9V22h-2v-7.1A4 4 0 018 11V7h1z',
    cpu: 'M8 8h8v8H8zM9 2h2v4H9zm4 0h2v4h-2zM9 18h2v4H9zm4 0h2v4h-2zM2 9h4v2H2zm0 4h4v2H2zM18 9h4v2h-4zm0 4h4v2h-4z',
    user: 'M12 4a4 4 0 110 8 4 4 0 010-8zm-8 16c0-4 4-6 8-6s8 2 8 6z',
    grid: 'M4 4h7v7H4zm9 0h7v7h-7zM4 13h7v7H4zm9 0h7v7h-7z',
    team2: 'M12 2l9 5v10l-9 5-9-5V7zm0 4a3 3 0 100 6 3 3 0 000-6zm-5 11h10c0-2-2-3-5-3s-5 1-5 3z', plus: 'M11 4h2v7h7v2h-7v7h-2v-7H4v-2h7z', book: 'M5 3h12a2 2 0 012 2v16H7a2 2 0 01-2-2zm2 2v12h10V5z', wrench: 'M14 3a5 5 0 00-4.700 6.700L3 16v5h5l6.300-6.300A5 5 0 0021 10l-3 3-3-1-1-3 3-3a5 5 0 00-3-3z', brain: 'M9 3a3 3 0 00-3 3 3 3 0 00-2 3 3 3 0 001 2 3 3 0 002 5 3 3 0 006 0V4a2 2 0 00-4-1zm6 0a2 2 0 00-2 1v14a3 3 0 006 0 3 3 0 002-5 3 3 0 001-2 3 3 0 00-2-3 3 3 0 00-3-3z', send: 'M3 11l18-8-8 18-2-8z',
    phone: 'M8 2h8a2 2 0 012 2v16a2 2 0 01-2 2H8a2 2 0 01-2-2V4a2 2 0 012-2zm0 3v12h8V5zm4 14.200a1 1 0 100 2 1 1 0 000-2z'
  };
  function svgIcon(d) {
    var NS = 'http://www.w3.org/2000/svg', s = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); p.setAttribute('d', d || ''); s.appendChild(p); return s;
  }
  window.QuadIcon = svgIcon;
  document.querySelectorAll('#dock [data-ico], #dockMore [data-ico]').forEach(function (b) {
    b.insertBefore(svgIcon(ICO[b.dataset.ico]), b.firstChild);
  });

  // 3D office -> fixed background stage
  var o3 = $('#tab-office3d'); $('#stage').appendChild(o3);

  var KEY = 'quad.win.v1', saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { saved = {}; }
  function persist() { try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch (e) { /* ignore */ } }
  var wide = { pricing: 1, projects: 1, plans: 1, org: 1, flow: 1, coordinator: 1, providers: 1, monitor: 1, hire: 1, skills: 1, tools: 1, memory: 1, integrations: 1, focus: 1 };
  var z = 10, wins = {}, n = 0;

  // "المزيد" popover: secondary tabs, closes on outside click / Escape / choosing one
  var more = $('#dockMore'), moreBtn = $('#moreBtn');
  function moreSync() { var any = !!document.querySelector('#dockMore [data-tab].on'); moreBtn.classList.toggle('on', any); }
  function moreOpen(on) { more.hidden = !on; moreBtn.setAttribute('aria-expanded', on ? 'true' : 'false'); }
  moreBtn.addEventListener('click', function (e) { e.stopPropagation(); moreOpen(more.hidden); });
  more.addEventListener('click', function (e) { if (e.target.closest('[data-tab]')) moreOpen(false); });
  document.addEventListener('click', function (e) { if (!more.hidden && !e.target.closest('#dockMore')) moreOpen(false); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !more.hidden) { moreOpen(false); e.stopPropagation(); } }, true);

  function clamp(w) {
    var vw = innerWidth, vh = innerHeight;
    var width = Math.min(w.offsetWidth, vw - 8), height = Math.min(w.offsetHeight, vh - 8);
    w.style.width = width + 'px'; w.style.height = height + 'px';
    w.style.left = Math.max(4, Math.min(parseFloat(w.style.left) || 0, vw - width - 4)) + 'px';
    w.style.top = Math.max(4, Math.min(parseFloat(w.style.top) || 0, vh - height - 70)) + 'px';
  }
  function front(w) { w.style.zIndex = ++z; document.querySelectorAll('.win').forEach(function (x) { x.classList.toggle('top', x === w); }); }

  // a window with no saved position opens staggered from the ones already open, never exactly on top of them
  function cascade(w) {
    var open = document.querySelectorAll('.win:not([hidden])').length;
    var step = open % 6;
    w.style.left = Math.max(8, innerWidth - w.offsetWidth - 24 - step * 34) + 'px';
    w.style.top = (56 + step * 34) + 'px';
  }
  function make(sec, key) {
    var w = document.createElement('div'); w.className = 'win'; w.hidden = true; w.dataset.key = key;
    w.setAttribute('role', 'dialog'); w.setAttribute('aria-label', sec.dataset.title || key);
    var head = document.createElement('div'); head.className = 'win-head';
    var ttl = document.createElement('strong'); ttl.textContent = sec.dataset.title || key;
    var wbtn = document.createElement('button'); wbtn.type = 'button'; wbtn.className = 'wb'; wbtn.setAttribute('aria-label', 'تصغير'); wbtn.textContent = '–';
    head.append(ttl, wbtn);
    var body = document.createElement('div'); body.className = 'win-body';
    var rz = document.createElement('i'); rz.className = 'rz'; rz.setAttribute('aria-hidden', 'true');
    w.append(head, body, rz); body.appendChild(sec); $('#wins').appendChild(w);
    var g = saved[key], isW = wide[key], i = n++;
    w.style.width = (g && g.w || (isW ? 760 : 400)) + 'px'; w.style.height = (g && g.h || (isW ? 560 : 540)) + 'px';
    w.style.left = (g ? g.x : Math.max(8, innerWidth - 440 - (i % 5) * 36)) + 'px'; w.style.top = (g ? g.y : 56 + (i % 5) * 34) + 'px';
    function store() { saved[key] = { x: parseFloat(w.style.left), y: parseFloat(w.style.top), w: w.offsetWidth, h: w.offsetHeight }; persist(); }
    head.addEventListener('pointerdown', function (e) {
      if (e.target.closest('button')) return;
      front(w); var sx = e.clientX, sy = e.clientY, ox = parseFloat(w.style.left), oy = parseFloat(w.style.top);
      head.setPointerCapture(e.pointerId); w.classList.add('drag');
      function mv(ev) { w.style.left = (ox + ev.clientX - sx) + 'px'; w.style.top = (oy + ev.clientY - sy) + 'px'; }
      function up() { head.removeEventListener('pointermove', mv); head.removeEventListener('pointerup', up); w.classList.remove('drag'); clamp(w); store(); }
      head.addEventListener('pointermove', mv); head.addEventListener('pointerup', up);
    });
    rz.addEventListener('pointerdown', function (e) {
      front(w); e.preventDefault(); var sx = e.clientX, sy = e.clientY, ow = w.offsetWidth, oh = w.offsetHeight;
      rz.setPointerCapture(e.pointerId); w.classList.add('drag');
      function mv(ev) { w.style.width = Math.max(300, ow + ev.clientX - sx) + 'px'; w.style.height = Math.max(240, oh + ev.clientY - sy) + 'px'; }
      function up() { rz.removeEventListener('pointermove', mv); rz.removeEventListener('pointerup', up); w.classList.remove('drag'); clamp(w); store(); }
      rz.addEventListener('pointermove', mv); rz.addEventListener('pointerup', up);
    });
    w.addEventListener('pointerdown', function () { front(w); });
    head.querySelector('.wb').onclick = function () { sec.hidden = true; };
    head.addEventListener('dblclick', function () { sec.hidden = true; });
    var timer;
    function sync() {
      clearTimeout(timer);
      var btn = document.querySelector('#dock [data-tab="' + key + '"], #dockMore [data-tab="' + key + '"], #' + (key === 'waiting' ? 'waitBtn' : key === 'auth' ? 'authBtn' : '_'));
      if (btn) btn.classList.toggle('on', !sec.hidden);
      moreSync();
      if (!sec.hidden) { if (!w.dataset.placed) { w.dataset.placed = '1'; if (!saved[key]) cascade(w); } w.hidden = false; clamp(w); front(w); requestAnimationFrame(function () { w.classList.add('open'); }); }
      else { w.classList.remove('open'); timer = setTimeout(function () { w.hidden = true; }, 220); }
    }
    new MutationObserver(sync).observe(sec, { attributes: true, attributeFilter: ['hidden'] });
    sec.hidden = sec.hidden; wins[key] = { w: w, sec: sec };
    return w;
  }

  document.querySelectorAll('#wins > section[data-title]').forEach(function (s) { var k = s.id.replace('tab-', ''); s.hidden = true; make(s, k); });
  var wp = $('#waitPanel'); wp.hidden = true; wp.classList.remove('panel'); make(wp, 'waiting');
  wins.waiting.w.style.width = '360px'; wins.waiting.w.style.height = '380px';

  function toggle(sec) { sec.hidden = !sec.hidden; }
  document.querySelectorAll('#dock [data-tab], #dockMore [data-tab]').forEach(function (b) {
    b.addEventListener('click', function () {
      var k = b.dataset.tab, o = wins[k];
      if (o) { if (!o.sec.hidden && !o.w.classList.contains('top')) front(o.w); else toggle(o.sec); }
    });
  });
  $('#waitBtn').addEventListener('click', function () { toggle(wp); });
  window.QuadDesk = { open: function (k) { if (wins[k]) wins[k].sec.hidden = false; }, wins: wins, make: make };
  // other modules "go to the 3D tab": minimize everything so the office is visible
  var o3Btn = document.createElement('button'); o3Btn.hidden = true; o3Btn.dataset.tab = 'office3d'; document.body.appendChild(o3Btn);
  o3Btn.addEventListener('click', function () { Object.keys(wins).forEach(function (k) { wins[k].sec.hidden = true; }); });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    var t = document.querySelector('.win.top:not([hidden])'); if (t && !$('#o3Panel').offsetParent) wins[t.dataset.key].sec.hidden = true;
  });
  addEventListener('resize', function () { document.querySelectorAll('.win:not([hidden])').forEach(clamp); });

  // ---------- Claude sign-in, inside the app ----------
  var asec = document.createElement('section'); asec.id = 'tab-auth'; asec.dataset.title = 'حساب Claude'; asec.hidden = true;
  var auth = document.createElement('div'); auth.className = 'auth';
  var aico = document.createElement('div'); aico.className = 'auth-ico'; aico.appendChild(svgIcon(ICO.user));
  var amsg = document.createElement('div'); amsg.id = 'auMsg'; amsg.className = 'au-msg'; amsg.setAttribute('aria-live', 'polite'); amsg.textContent = '…';
  var ago = document.createElement('button'); ago.id = 'auGo'; ago.type = 'button'; ago.className = 'primary'; ago.hidden = true; ago.textContent = 'تسجيل الدخول';
  var amore = document.createElement('details'); amore.id = 'auMore'; amore.hidden = true;
  var asum = document.createElement('summary'); asum.textContent = 'لصق كود';
  var arow = document.createElement('div'); arow.className = 'chat-row';
  var acode = document.createElement('input'); acode.id = 'auCode'; acode.type = 'text'; acode.dir = 'ltr'; acode.placeholder = 'code';
  var asend = document.createElement('button'); asend.id = 'auSend'; asend.type = 'button'; asend.textContent = 'إرسال';
  arow.append(acode, asend); amore.append(asum, arow); auth.append(aico, amsg, ago, amore); asec.appendChild(auth);
  $('#wins').appendChild(asec); make(asec, 'auth'); wins.auth.w.style.width = '340px'; wins.auth.w.style.height = '300px';
  var popup = null, poll = null, loggedIn = null, shownOnce = false;
  function msg(t) { $('#auMsg').textContent = t; }
  function paint(s) {
    loggedIn = s.loggedIn; $('#authDot').className = 'dot ' + (!s.available ? 'off' : s.loggedIn ? 'ok' : 'bad');
    $('#auGo').hidden = !s.available || s.loggedIn;
    if (!s.available) msg('Claude Code غير موجود'); else if (s.loggedIn) msg('متصل ✓'); else if (!poll) msg('غير مسجّل');
  }
  function status(force) {
    return fetch('/api/claude/status' + (force ? '?force=1' : '')).then(function (r) { return r.json(); }).then(function (s) {
      paint(s);
      if (!s.loggedIn && s.available && !shownOnce) { shownOnce = true; asec.hidden = false; }
      if (s.loggedIn && poll) { stopPoll(); if (popup && !popup.closed) popup.close(); setTimeout(function () { asec.hidden = true; }, 1200); }
      return s;
    }).catch(function () {});
  }
  function stopPoll() { clearInterval(poll); poll = null; $('#auMore').hidden = true; }
  function post(u, b) { return fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) }).then(function (r) { return r.json(); }); }
  $('#auGo').onclick = function () {
    popup = window.open('', 'claude-login', 'popup=yes,width=520,height=720');
    if (popup) { try { popup.document.body.style.cssText = 'font:16px sans-serif;display:grid;place-items:center;height:100vh;margin:0;background:#111;color:#fff'; popup.document.body.textContent = '…'; } catch (e) { /* ignore */ } }
    msg('جارٍ التحضير…'); $('#auGo').hidden = true;
    post('/api/claude/login').then(function (j) {
      if (j.errors) { msg(j.errors[0]); $('#auGo').hidden = false; return; }
      var opened = false, ticks = 0;
      poll = setInterval(function () {
        ticks++;
        fetch('/api/claude/login').then(function (r) { return r.json(); }).then(function (l) {
          if (l.url && !opened) {
            opened = true; msg('كمّل الدخول في النافذة');
            if (popup && !popup.closed) popup.location.href = l.url;
            else { var a = document.createElement('a'); a.href = l.url; a.target = 'claude-login'; a.textContent = 'افتح صفحة الدخول'; a.className = 'primary linkbtn'; $('#auMsg').replaceChildren(a); }
            $('#auMore').hidden = false;
          }
          if (l.phase === 'error') { stopPoll(); msg('فشل: ' + (l.error || '')); $('#auGo').hidden = false; }
          if (opened && ticks % 2 === 0) status(true);
          if (opened && popup && popup.closed && !loggedIn && ticks % 4 === 0) status(true);
        });
      }, 1000);
    });
  };
  $('#auSend').onclick = function () { post('/api/claude/login/code', { code: $('#auCode').value }).then(function (j) { msg(j.errors ? 'الكود غير صحيح' : 'جارٍ التحقق…'); setTimeout(function () { status(true); }, 2500); }); };
  $('#authBtn').addEventListener('click', function () { toggle(asec); status(true); });
  window.QuadAuth = { open: function () { asec.hidden = false; status(true); } };
  status(); setInterval(function () { if (!document.hidden && !poll) status(); }, 30000);

  // start with the coordinator chat open
  window.QuadDesk.open('coordinator');
})();
