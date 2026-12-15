/* Telegram notifications card (inside the Models tab). DOM built with createElement + textContent only; the bot token is never stored in the browser. */
(function () {
  'use strict';
  var st = { enabled: false, hasToken: false, maskedToken: '', chatId: '', events: { approval: true, fail: true, done: true } };
  var uis = [];
  function el(t, c, txt) { var e = document.createElement(t); if (c) e.className = c; if (txt != null) e.textContent = txt; return e; }
  function api(method, url, body) {
    var o = { method: method, headers: { 'Content-Type': 'application/json' }, cache: 'no-store' };
    if (body !== undefined) o.body = JSON.stringify(body);
    return fetch(url, o).then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { j._status = r.status; return j; }); });
  }
  function say(ui, text, bad) { ui.msg.textContent = text; ui.msg.className = 'pv-msg' + (bad ? ' err' : ''); }
  function errText(j) { return (j.errors && j.errors.join(' | ')) || j.error || 'فشل'; }
  function paint() { uis.forEach(paintOne); }
  function paintOne(ui) {
    ui.badge.textContent = st.hasToken ? (st.enabled ? 'مُفعّل (' + st.maskedToken + ')' : 'موقوف (' + st.maskedToken + ')') : (st.reenter || 'غير مُضاف');
    ui.badge.className = 'pv-badge' + (st.enabled ? ' on' : '');
    if (document.activeElement !== ui.chat) ui.chat.value = st.chatId || '';
    ['approval', 'fail', 'done'].forEach(function (k) { ui.ev[k].checked = !!st.events[k]; });
    ui.del.disabled = !st.hasToken;
  }
  function load() {
    return api('GET', '/api/telegram/status').then(function (j) {
      if (j._status !== 200) return;
      st = { reenter: j.reenter || '', enabled: !!j.enabled, hasToken: !!j.hasToken, maskedToken: j.maskedToken || '', chatId: j.chatId || '', events: j.events || st.events }; uis = uis.filter(function (u) { return u.badge.isConnected; }); paint();
    }).catch(function () {});
  }
  function save(ui, test) {
    var body = { chatId: ui.chat.value.trim(), events: { approval: ui.ev.approval.checked, fail: ui.ev.fail.checked, done: ui.ev.done.checked }, enabled: true };
    var tok = ui.token.value.trim(); if (tok) body.token = tok;
    if (test) body.test = true;
    say(ui, test ? 'بيتحفظ ويتختبر…' : 'بيتحفظ…'); ui.token.value = '';
    api('POST', '/api/telegram/config', body).then(function (j) {
      if (!j.ok) return say(ui, errText(j), true);
      var t = j.testResult;
      if (test) say(ui, t && t.ok ? 'اتحفظ والرسالة وصلت ✓' : 'اتحفظ لكن الإرسال فشل: ' + ((t && t.err) || ''), !(t && t.ok)); else say(ui, 'اتحفظ ✓');
      load();
    }).catch(function () { say(ui, 'تعذر الاتصال بالسيرفر', true); });
  }
  window.officeTelegramMount = function (host) {
    host.textContent = '';
    var card = el('section', 'tg-card'); card.setAttribute('aria-label', 'إشعارات Telegram');
    var line = el('div', 'pv-row'), badge = el('span', 'pv-badge');
    line.append(el('strong', null, 'إشعارات Telegram'), badge);
    var hint = el('div', 'tg-hint', 'احصل على Token من @BotFather وChat ID من @userinfobot');
    var token = el('input'); token.type = 'password'; token.autocomplete = 'off'; token.placeholder = '123456789:ABC...'; token.maxLength = 150; token.setAttribute('aria-label', 'Bot Token');
    var chat = el('input'); chat.type = 'text'; chat.inputMode = 'numeric'; chat.autocomplete = 'off'; chat.placeholder = 'Chat ID'; chat.maxLength = 25; chat.setAttribute('aria-label', 'Chat ID');
    var r1 = el('div', 'pv-row'); r1.append(token, chat);
    var ev = {}, r2 = el('div', 'pv-row');
    [['approval', 'محتاج موافقتك'], ['fail', 'فشل'], ['done', 'خلص']].forEach(function (x) {
      var lab = el('label', 'tg-ev'), cb = el('input'); cb.type = 'checkbox'; cb.checked = true; ev[x[0]] = cb; lab.append(cb, el('span', null, x[1])); r2.append(lab);
    });
    var bTest = el('button', null, 'حفظ واختبار'), bSave = el('button', null, 'حفظ'), bDel = el('button', null, 'حذف التوكن');
    [bTest, bSave, bDel].forEach(function (b) { b.type = 'button'; });
    var r3 = el('div', 'pv-row'); r3.append(bTest, bSave, bDel);
    var msg = el('div', 'pv-msg'); msg.setAttribute('role', 'status');
    card.append(line, hint, r1, r2, r3, msg); host.append(card);
    var ui = { badge: badge, token: token, chat: chat, ev: ev, del: bDel, msg: msg };
    uis.push(ui); bTest.onclick = function () { save(ui, true); }; bSave.onclick = function () { save(ui, false); };
    bDel.onclick = function () { api('DELETE', '/api/telegram/token').then(function (j) { say(ui, j.ok ? 'اتحذف التوكن' : errText(j), !j.ok); load(); }); };
    paintOne(ui); load();
  };
})();
