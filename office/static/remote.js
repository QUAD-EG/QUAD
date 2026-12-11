// Phone access: install icon, logout (on the phone), and the "from anywhere" window (on the laptop only).
(function () {
  'use strict';
  var $ = function (s) { return document.querySelector(s); };
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(function () {});
  function api(u, b) {
    return fetch(u, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(function (r) { return r.json().then(function (j) { j.__ok = r.ok; return j; }); });
  }
  function dockBtn(id, label, path) {
    var b = document.createElement('button'); b.id = id; b.setAttribute('aria-label', label);
    b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + path + '"/></svg><span>' + label + '</span>';
    $('#dock').appendChild(b); return b;
  }
  var GLOBE = 'M12 3a9 9 0 100 18 9 9 0 000-18zm0 2c1.2 1.400 2 3.200 2.300 5H9.700C10 8.200 10.800 6.400 12 5zM5.300 10a7 7 0 014-4.500C8.700 6.700 8.300 8.300 8.200 10zm0 4h2.900c.1 1.700.5 3.300 1.100 4.500A7 7 0 015.300 14zm5 0h3.400c-.3 2-1.100 3.800-1.700 5-.600-1.200-1.400-3-1.700-5zm5.500 0h2.900a7 7 0 01-4 4.500c.6-1.200 1-2.800 1.100-4.500zm.1-4c-.1-1.700-.5-3.300-1.100-4.500a7 7 0 014 4.500z';
  var installEvt = null;
  addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); installEvt = e; var b = $('#instBtn'); if (b) b.hidden = false; });

  // Is this the phone (remote) session? The page is not served from localhost then.
  var local = /^(127\.0\.0\.1|localhost)$/.test(location.hostname);
  if (!local) {
    var hb = $('#dock [data-tab="remote"]'); if (hb) hb.hidden = true;
    var out = dockBtn('outBtn', 'خروج', 'M5 3h8v2H7v14h6v2H5zm10 4l5 5-5 5v-4H9v-2h6z');
    out.onclick = function () { api('/api/remote/logout', {}).then(function () { location.replace('/login.html'); }); };
    var ib = dockBtn('instBtn', 'تثبيت', 'M12 3v10l3-3 1.4 1.4L12 16l-4.4-4.6L9 10l3 3zM5 18h14v3H5z'); ib.hidden = !installEvt;
    ib.onclick = function () { if (installEvt) { installEvt.prompt(); installEvt = null; ib.hidden = true; } };
    return;
  }

  var sbtn = $('#dock [data-tab="remote"]'); // static dock button (index.html); the phone session has no remote window, so it is hidden there
  var sec = document.createElement('section'); sec.id = 'tab-remote'; sec.dataset.title = 'من الموبايل'; sec.hidden = true;
  sec.innerHTML = '<div class="rmt" id="rmBody">…</div>';
  $('#wins').appendChild(sec); QuadDesk.make(sec, 'remote'); QuadDesk.wins.remote.w.style.width = '400px'; QuadDesk.wins.remote.w.style.height = '600px';
  if (sbtn) new MutationObserver(function () { if (!sec.hidden) paint(); }).observe(sec, { attributes: true, attributeFilter: ['hidden'] }); // desk.js toggles the window from the dock button
  else { var b = dockBtn('rmBtn', 'موبايل', GLOBE); b.onclick = function () { sec.hidden = !sec.hidden; if (!sec.hidden) paint(); }; }
  var timer = null;

  function qrSvg(text) {
    try {
      var q = qrcode(0, 'M'); q.addData(text); q.make();
      return q.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
    } catch (e) { return '<div class="errors">تعذّر رسم الكود (' + esc(e && e.message) + '). انسخ الرابط يدويًا.</div>'; }
  }
  function el(h) { var d = document.createElement('div'); d.innerHTML = h; return d; }
  function settings(box, s) {
      var more = el('<details><summary>إعدادات</summary><div class="rmt"><input id="rmCur" type="password" autocomplete="current-password" placeholder="كلمة السر الحالية (سيبها فاضية لو نسيتها)"><input id="rmNew" type="password" autocapitalize="off" autocorrect="off" spellcheck="false" autocomplete="new-password" placeholder="كلمة سر جديدة"><button id="rmChg" type="button">تغيير</button>' +
        '<input id="rmHost" dir="ltr" placeholder="النطاق الثابت (اختياري)" value="' + (s.publicHost || '').replace(/[^a-z0-9.-]/g, '') + '"><input id="rmTok" dir="ltr" type="password" placeholder="Tunnel token (اختياري)"><button id="rmTun" type="button">حفظ الرابط الثابت</button>' +
        '<button id="rmAll" type="button">اطرد كل الأجهزة</button><button id="rmOff" type="button" class="danger">' + (s.enabled ? 'قفل الدخول من بره' : 'تفعيل') + '</button><div id="rmMsg2" class="note" aria-live="polite"></div></div></details>');
      box.appendChild(more);
      var say = function (t) { $('#rmMsg2').textContent = t; };
      if ($('#rmOn')) $('#rmOn').onclick = function () { api('/api/remote/config', { enabled: true }).then(paint); };
      $('#rmChg').onclick = function () { api('/api/remote/password', { current: $('#rmCur').value, password: $('#rmNew').value }).then(function (j) { say(j.errors ? j.errors[0] : 'اتغيّرت ✓'); }); };
      $('#rmTun').onclick = function () { api('/api/remote/config', { publicHost: $('#rmHost').value, tunnelToken: $('#rmTok').value }).then(function (j) { say(j.errors ? j.errors[0] : 'اتحفظ ✓'); paint(); }); };
      $('#rmAll').onclick = function () { api('/api/remote/logout-all', {}).then(function () { say('تم ✓'); }); };
      $('#rmOff').onclick = function () { api('/api/remote/config', { enabled: !s.enabled }).then(paint); };
  }

  var tsPopup = null, tsSent = false, paintTok = 0;
  function esc(x) { return String(x == null ? '' : x).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
  function tsPost(k) { return api('/api/remote/ts/' + k, {}); }
  function paintTs(box, s) {
    var tok = ++paintTok; var wrap = el('<div class="rmt"><div id="tsBody">…</div></div>'); box.appendChild(wrap);
    api('/api/remote/ts/status').then(function (t) {
      var b = $('#tsBody'); if (!b || tok !== paintTok) return; var h = '', again = false;
      var dot = function (c, tx) { return '<div class="tsst"><i style="background:' + c + '"></i>' + tx + '</div>'; };
      if (t.platform !== 'win32') h = dot('#94a3b8', 'Tailscale تلقائي على ويندوز بس') + '<button id="tsTun" type="button">استخدم الرابط المؤقت</button>';
      else if (t.phase === 'installing') { h = dot('#f59e0b', 'جارٍ تحميل وتثبيت Tailscale… وافق على رسالة الويندوز لو ظهرت'); again = true; }
      else if (!t.installed) h = dot('#94a3b8', 'Tailscale مش متسطّب') + '<button id="tsInst" class="primary" type="button">تحميل وتثبيت Tailscale</button>' + (t.error ? '<div class="errors">' + esc(t.error) + '</div>' : '');
      else if (!t.signedIn) {
        if (t.phase === 'logging-in') { h = dot('#f59e0b', t.loginUrl ? 'كمّل تسجيل الدخول في النافذة' : 'جارٍ التحضير…'); again = true; if (t.loginUrl) { if (tsPopup && !tsPopup.closed) { if (!tsSent) { tsSent = true; tsPopup.location.href = t.loginUrl; } } else h += '<a class="primary linkbtn" target="tsl" href="' + esc(t.loginUrl) + '">افتح صفحة الدخول</a>'; } }
        else h = dot('#94a3b8', 'Tailscale متسطّب ومحتاج تسجيل دخول') + '<button id="tsLogin" class="primary" type="button">تسجيل دخول Tailscale</button>' + (t.error ? '<div class="errors">' + esc(t.error) + '</div>' : '');
      } else if (!t.serving) h = dot('#f59e0b', 'مسجّل دخول' + (t.dns ? ' (' + esc(t.dns) + ')' : '')) + '<button id="tsServe" class="primary" type="button">شغّل الرابط</button>' + (t.error ? '<div class="errors">' + esc(t.error) + '</div>' : '');
      else h = dot('#22c55e', 'شغّال') + '<div class="qr" id="tsQr"></div><div class="url" id="tsUrl"></div><button id="tsCopy" type="button">نسخ الرابط</button><div class="note">على الموبايل: نزّل Tailscale، وادخل بنفس الحساب، وافتح الرابط، وسجّل بكلمة السر.</div><button id="tsStop" type="button" class="danger">إيقاف</button>';
      if (t.platform === 'win32' && !t.serving) h += '<button id="tsTun" type="button">استخدم رابط مؤقت بدل Tailscale</button>';
      b.innerHTML = h;
      var on = function (id, f) { var x = $('#' + id); if (x) x.onclick = f; };
      on('tsInst', function () { tsPost('install').then(function () { paint(); }); });
      on('tsLogin', function () {
        tsSent = false; tsPopup = window.open('', 'ts-login', 'popup=yes,width=520,height=720');
        if (tsPopup) { try { tsPopup.document.body.style.cssText = 'font:16px sans-serif;display:grid;place-items:center;height:100vh;margin:0;background:#111;color:#fff'; tsPopup.document.body.textContent = '…'; } catch (e) { /* ignore */ } }
        tsPost('login').then(function () { paint(); });
      });
      on('tsServe', function () { this.disabled = true; tsPost('serve').then(function (j) { if (j.errors) b.insertAdjacentHTML('beforeend', '<div class="errors"></div>'), b.lastChild.textContent = j.errors[0]; else paint(); }); });
      on('tsStop', function () { tsPost('stop').then(function () { paint(); }); });
      on('tsTun', function () { api('/api/remote/config', { mode: 'tunnel' }).then(paint); });
      if (t.serving && t.url) { $('#tsUrl').textContent = t.url; $('#tsQr').innerHTML = qrSvg(t.url); $('#tsCopy').onclick = function () { navigator.clipboard && navigator.clipboard.writeText(t.url); this.textContent = 'اتنسخ ✓'; }; }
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
        box.appendChild(el('<div>اختار كلمة سر للدخول من الموبايل (8 حروف على الأقل)</div><input id="rmPw" type="password" autocapitalize="off" autocorrect="off" spellcheck="false" autocomplete="new-password" placeholder="كلمة السر"><button id="rmSet" class="primary" type="button">تفعيل</button><div id="rmErr" class="errors" hidden></div>'));
        $('#rmSet').onclick = function () {
          api('/api/remote/password', { password: $('#rmPw').value }).then(function (j) { if (j.errors) { $('#rmErr').hidden = false; $('#rmErr').textContent = j.errors[0]; } else paint(); });
        };
        return;
      }
      var h = '';
      if (s.enabled && s.mode === 'tailscale') { paintTs(box, s); return; }
      if (!s.enabled) h += '<div>الدخول من بره مقفول</div><button id="rmOn" class="primary" type="button">تفعيل</button>';
      else if (s.url) h += '<div class="qr" id="rmQr"></div><div class="url">' + '</div><button id="rmCopy" type="button">نسخ الرابط</button><div class="note">امسح الكود بالموبايل، سجّل بكلمة السر، وبعدين من كروم اختار «تثبيت» عشان الأيقونة.</div>';
      else h += '<div>' + (s.phase === 'error' ? 'تعذّر تشغيل النفق: ' + (s.error || '') : s.phase === 'downloading' ? 'بنحمّل أداة النفق (مرة واحدة)…' : 'جارٍ تشغيل الرابط…') + '</div>';
      box.appendChild(el(h));
      if (s.enabled) { var bt = document.createElement('button'); bt.type = 'button'; bt.textContent = 'ارجع لـ Tailscale (الأفضل)'; bt.onclick = function () { api('/api/remote/config', { mode: 'tailscale' }).then(paint); }; box.appendChild(bt); }
      if (s.enabled && s.url) {
        box.querySelector('.url').textContent = s.url; $('#rmQr').innerHTML = qrSvg(s.url);
        $('#rmCopy').onclick = function () { navigator.clipboard && navigator.clipboard.writeText(s.url); this.textContent = 'اتنسخ ✓'; };
        if (!s.stable) box.appendChild(el('<div class="note">الرابط ده بيتغيّر لما اللاب توب يتقفل. الرابط بيتجدّد تلقائي وبيظهر هنا في الكود، فمفيش حاجة مطلوبة منك.</div>'));
      }
      settings(box, s);
      if (s.enabled && !s.url) timer = setTimeout(function () { if (!sec.hidden) paint(); }, 2500);
    });
  }
})();
