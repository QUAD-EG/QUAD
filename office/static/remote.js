// Phone access: install icon, logout (on the phone), and the "from anywhere" window (on the laptop only). DOM nodes only (no HTML strings).
(function () {
  'use strict';
  var $ = function (s) { return document.querySelector(s); };
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(function () {});
  function api(u, b) {
    return fetch(u, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(function (r) { return r.json().then(function (j) { j.__ok = r.ok; return j; }); });
  }
  // h(tag, {attr: value}, child, child...) -> element; strings become text nodes
  function h(tag, attrs) {
    var e = document.createElement(tag), k;
    for (k in (attrs || {})) { if (k === 'text') e.textContent = attrs[k]; else if (attrs[k] === true) e.setAttribute(k, ''); else if (attrs[k] !== false && attrs[k] != null) e.setAttribute(k, attrs[k]); }
    for (var i = 2; i < arguments.length; i++) { var c = arguments[i]; if (c == null) continue; e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); }
    return e;
  }
  function dockBtn(id, label, path) {
    var b = document.createElement('button'); b.id = id; b.setAttribute('aria-label', label);
    var NS = 'http://www.w3.org/2000/svg', sv = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path');
    sv.setAttribute('viewBox', '0 0 24 24'); sv.setAttribute('aria-hidden', 'true'); p.setAttribute('d', path); sv.appendChild(p);
    b.append(sv, h('span', { text: label }));
    $('#dock').appendChild(b); return b;
  }
  var GLOBE = 'M12 3a9 9 0 100 18 9 9 0 000-18zm0 2c1.2 1.400 2 3.200 2.300 5H9.700C10 8.200 10.800 6.400 12 5zM5.300 10a7 7 0 014-4.500C8.700 6.700 8.300 8.300 8.200 10zm0 4h2.900c.1 1.700.5 3.300 1.100 4.500A7 7 0 015.300 14zm5 0h3.400c-.3 2-1.100 3.800-1.700 5-.600-1.200-1.400-3-1.700-5zm5.500 0h2.900a7 7 0 01-4 4.500c.6-1.200 1-2.800 1.100-4.500zm.1-4c-.1-1.700-.5-3.300-1.100-4.500a7 7 0 014 4.500z';
  var installEvt = null;
  addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); installEvt = e; var b = $('#instBtn'); if (b) b.hidden = false; });

  // Is this the phone (remote) session? The page is not served from localhost then.
  var local = /^(127\.0\.0\.1|localhost)$/.test(location.hostname);
  if (!local) {
    var hb = $('[data-tab="remote"]'); if (hb) hb.hidden = true;
    var out = dockBtn('outBtn', 'خروج', 'M5 3h8v2H7v14h6v2H5zm10 4l5 5-5 5v-4H9v-2h6z');
    out.onclick = function () { api('/api/remote/logout', {}).then(function () { location.replace('/login.html'); }); };
    var ib = dockBtn('instBtn', 'تثبيت', 'M12 3v10l3-3 1.4 1.4L12 16l-4.4-4.6L9 10l3 3zM5 18h14v3H5z'); ib.hidden = !installEvt;
    ib.onclick = function () { if (installEvt) { installEvt.prompt(); installEvt = null; ib.hidden = true; } };
    return;
  }

  var sbtn = $('[data-tab="remote"]'); // static dock button (index.html); the phone session has no remote window, so it is hidden there
  var sec = document.createElement('section'); sec.id = 'tab-remote'; sec.dataset.title = 'من الموبايل'; sec.hidden = true;
  sec.appendChild(h('div', { 'class': 'rmt', id: 'rmBody', text: '…' }));
  $('#wins').appendChild(sec); QuadDesk.make(sec, 'remote'); QuadDesk.wins.remote.w.style.width = '400px'; QuadDesk.wins.remote.w.style.height = '600px';
  if (sbtn) new MutationObserver(function () { if (!sec.hidden) paint(); }).observe(sec, { attributes: true, attributeFilter: ['hidden'] }); // desk.js toggles the window from the dock button
  else { var b = dockBtn('rmBtn', 'موبايل', GLOBE); b.onclick = function () { sec.hidden = !sec.hidden; if (!sec.hidden) paint(); }; }
  var timer = null;

  // QR as an <img> with a data: URL (no markup parsing)
  function qrNode(text) {
    try {
      var q = qrcode(0, 'M'); q.addData(text); q.make();
      return h('img', { src: q.createDataURL(4, 0), alt: 'QR', width: '180', height: '180' });
    } catch (e) { return h('div', { 'class': 'errors', text: 'تعذّر رسم الكود (' + (e && e.message) + '). انسخ الرابط يدويًا.' }); }
  }
  function copyBtn(url) { var c = h('button', { type: 'button', text: 'نسخ الرابط' }); c.onclick = function () { if (navigator.clipboard) navigator.clipboard.writeText(url); c.textContent = 'اتنسخ ✓'; }; return c; }
  function settings(box, s) {
    var say = function (t) { msg2.textContent = t; };
    var cur = h('input', { id: 'rmCur', type: 'password', autocomplete: 'current-password', placeholder: 'كلمة السر الحالية (سيبها فاضية لو نسيتها)' });
    var nw = h('input', { id: 'rmNew', type: 'password', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', autocomplete: 'new-password', placeholder: 'كلمة سر جديدة' });
    var chg = h('button', { id: 'rmChg', type: 'button', text: 'تغيير' });
    var host = h('input', { id: 'rmHost', dir: 'ltr', placeholder: 'النطاق الثابت (اختياري)' }); host.value = String(s.publicHost || '').replace(/[^a-z0-9.-]/g, '');
    var tok = h('input', { id: 'rmTok', dir: 'ltr', type: 'password', placeholder: 'Tunnel token (اختياري)' });
    var tun = h('button', { id: 'rmTun', type: 'button', text: 'حفظ الرابط الثابت' });
    var all = h('button', { id: 'rmAll', type: 'button', text: 'اطرد كل الأجهزة' });
    var off = h('button', { id: 'rmOff', type: 'button', 'class': 'danger', text: s.enabled ? 'قفل الدخول من بره' : 'تفعيل' });
    var msg2 = h('div', { id: 'rmMsg2', 'class': 'note', 'aria-live': 'polite' });
    box.appendChild(h('details', null, h('summary', { text: 'إعدادات' }), h('div', { 'class': 'rmt' }, cur, nw, chg, host, tok, tun, all, off, msg2)));
    chg.onclick = function () { api('/api/remote/password', { current: cur.value, password: nw.value }).then(function (j) { say(j.errors ? j.errors[0] : 'اتغيّرت ✓'); }); };
    tun.onclick = function () { api('/api/remote/config', { publicHost: host.value, tunnelToken: tok.value }).then(function (j) { say(j.errors ? j.errors[0] : 'اتحفظ ✓'); paint(); }); };
    all.onclick = function () { api('/api/remote/logout-all', {}).then(function () { say('تم ✓'); }); };
    off.onclick = function () { api('/api/remote/config', { enabled: !s.enabled }).then(paint); };
  }

  var tsPopup = null, tsSent = false, paintTok = 0;
  function tsPost(k) { return api('/api/remote/ts/' + k, {}); }
  function paintTs(box, s) {
    var tok = ++paintTok, b = h('div', { id: 'tsBody', text: '…' }); box.appendChild(h('div', { 'class': 'rmt' }, b));
    api('/api/remote/ts/status').then(function (t) {
      if (!b.isConnected || tok !== paintTok) return; var again = false, kids = [];
      var dot = function (c, tx) { var i = h('i'); i.style.background = c; return h('div', { 'class': 'tsst' }, i, tx); };
      var btn = function (id, text, fn, cls) { var x = h('button', { id: id, type: 'button', 'class': cls || false, text: text }); x.onclick = fn; return x; };
      var errBox = function (m) { return h('div', { 'class': 'errors', text: m }); };
      var tunnel = btn('tsTun', 'استخدم الرابط المؤقت', function () { api('/api/remote/config', { mode: 'tunnel' }).then(paint); });
      var tunnel2 = btn('tsTun', 'استخدم رابط مؤقت بدل Tailscale', function () { api('/api/remote/config', { mode: 'tunnel' }).then(paint); });
      if (t.platform !== 'win32') kids.push(dot('#94a3b8', 'Tailscale تلقائي على ويندوز بس'), tunnel);
      else if (t.phase === 'installing') { kids.push(dot('#f59e0b', 'جارٍ تحميل وتثبيت Tailscale… وافق على رسالة الويندوز لو ظهرت')); again = true; }
      else if (!t.installed) { kids.push(dot('#94a3b8', 'Tailscale مش متسطّب'), btn('tsInst', 'تحميل وتثبيت Tailscale', function () { tsPost('install').then(function () { paint(); }); }, 'primary')); if (t.error) kids.push(errBox(t.error)); }
      else if (!t.signedIn) {
        if (t.phase === 'logging-in') {
          kids.push(dot('#f59e0b', t.loginUrl ? 'كمّل تسجيل الدخول في النافذة' : 'جارٍ التحضير…')); again = true;
          if (t.loginUrl) { if (tsPopup && !tsPopup.closed) { if (!tsSent) { tsSent = true; tsPopup.location.href = t.loginUrl; } } else if (/^https:\/\//.test(t.loginUrl)) kids.push(h('a', { 'class': 'primary linkbtn', target: 'tsl', rel: 'noopener', href: t.loginUrl, text: 'افتح صفحة الدخول' })); }
        } else {
          kids.push(dot('#94a3b8', 'Tailscale متسطّب ومحتاج تسجيل دخول'), btn('tsLogin', 'تسجيل دخول Tailscale', function () {
            tsSent = false; tsPopup = window.open('', 'ts-login', 'popup=yes,width=520,height=720');
            if (tsPopup) { try { tsPopup.document.body.style.cssText = 'font:16px sans-serif;display:grid;place-items:center;height:100vh;margin:0;background:#111;color:#fff'; tsPopup.document.body.textContent = '…'; } catch (e) { /* ignore */ } }
            tsPost('login').then(function () { paint(); });
          }, 'primary'));
          if (t.error) kids.push(errBox(t.error));
        }
      } else if (!t.serving) {
        kids.push(dot('#f59e0b', 'مسجّل دخول' + (t.dns ? ' (' + t.dns + ')' : '')), btn('tsServe', 'شغّل الرابط', function () {
          this.disabled = true; tsPost('serve').then(function (j) { if (j.errors) b.appendChild(errBox(j.errors[0])); else paint(); });
        }, 'primary'));
        if (t.error) kids.push(errBox(t.error));
      } else {
        kids.push(dot('#22c55e', 'شغّال'), h('div', { 'class': 'qr', id: 'tsQr' }, t.url ? qrNode(t.url) : null), h('div', { 'class': 'url', id: 'tsUrl', text: t.url || '' }), t.url ? copyBtn(t.url) : null,
          h('div', { 'class': 'note', text: 'على الموبايل: نزّل Tailscale، وادخل بنفس الحساب، وافتح الرابط، وسجّل بكلمة السر.' }), btn('tsStop', 'إيقاف', function () { tsPost('stop').then(function () { paint(); }); }, 'danger'));
      }
      if (t.platform === 'win32' && !t.serving) kids.push(tunnel2);
      b.textContent = ''; kids.forEach(function (k) { if (k) b.appendChild(k); });
      if (t.signedIn && tsPopup && !tsPopup.closed) { try { tsPopup.close(); } catch (e) { /* ignore */ } }
      if (again) timer = setTimeout(function () { if (!sec.hidden) paint(); }, 2000);
    });
    settings(box, s);
  }
  function paint() {
    clearTimeout(timer);
    api('/api/remote/status').then(function (s) {
      var box = $('#rmBody'); box.replaceChildren();
      if (!s.hasPassword) {
        var pw = h('input', { id: 'rmPw', type: 'password', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', autocomplete: 'new-password', placeholder: 'كلمة السر' });
        var set = h('button', { id: 'rmSet', 'class': 'primary', type: 'button', text: 'تفعيل' }), er = h('div', { id: 'rmErr', 'class': 'errors', hidden: true });
        box.append(h('div', { text: 'اختار كلمة سر للدخول من الموبايل (8 حروف على الأقل)' }), pw, set, er);
        set.onclick = function () { api('/api/remote/password', { password: pw.value }).then(function (j) { if (j.errors) { er.hidden = false; er.textContent = j.errors[0]; } else paint(); }); };
        return;
      }
      if (s.enabled && s.mode === 'tailscale') { paintTs(box, s); return; }
      if (!s.enabled) { var on = h('button', { id: 'rmOn', 'class': 'primary', type: 'button', text: 'تفعيل' }); on.onclick = function () { api('/api/remote/config', { enabled: true }).then(paint); }; box.append(h('div', { text: 'الدخول من بره مقفول' }), on); }
      else if (s.url) box.append(h('div', { 'class': 'qr', id: 'rmQr' }, qrNode(s.url)), h('div', { 'class': 'url', text: s.url }), copyBtn(s.url), h('div', { 'class': 'note', text: 'امسح الكود بالموبايل، سجّل بكلمة السر، وبعدين من كروم اختار «تثبيت» عشان الأيقونة.' }));
      else box.append(h('div', { text: s.phase === 'error' ? 'تعذّر تشغيل النفق: ' + (s.error || '') : s.phase === 'downloading' ? 'بنحمّل أداة النفق (مرة واحدة)…' : 'جارٍ تشغيل الرابط…' }));
      if (s.enabled) { var bt = document.createElement('button'); bt.type = 'button'; bt.textContent = 'ارجع لـ Tailscale (الأفضل)'; bt.onclick = function () { api('/api/remote/config', { mode: 'tailscale' }).then(paint); }; box.appendChild(bt); }
      if (s.enabled && s.url && !s.stable) box.appendChild(h('div', { 'class': 'note', text: 'الرابط ده بيتغيّر لما اللاب توب يتقفل. الرابط بيتجدّد تلقائي وبيظهر هنا في الكود، فمفيش حاجة مطلوبة منك.' }));
      settings(box, s);
      if (s.enabled && !s.url) timer = setTimeout(function () { if (!sec.hidden) paint(); }, 2500);
    });
  }
})();
