// Engine status pill + per-agent Paperclip budgets (DOM built with createElement/textContent only).
(function () {
  var box = document.getElementById('ppBox');
  if (!box) return;
  function el(tag, cls, txt) { var n = document.createElement(tag); if (cls) n.className = cls; if (txt != null) n.textContent = txt; return n; }
  function num(v) { return typeof v === 'number' && isFinite(v) ? String(Math.round(v * 100) / 100) : '—'; }
  function render(j) {
    box.textContent = '';
    var on = j && j.engine === 'paperclip';
    var ok = on && j.health && j.health.ok;
    var pill = el('span', 'pp-pill ' + (on ? (ok ? 'pp-ok' : 'pp-bad') : 'pp-local'), on ? 'المحرك: Paperclip (' + (ok ? 'متصل' : 'غير متصل') + ')' : 'المحرك: محلي');
    pill.setAttribute('role', 'status');
    box.appendChild(pill);
    var list = on && j.budgets && Array.isArray(j.budgets.agents) ? j.budgets.agents : [];
    if (!list.length) return;
    var ul = el('ul', 'pp-budgets');
    list.slice(0, 30).forEach(function (a) {
      if (!a || typeof a !== 'object') return;
      var name = typeof a.agent === 'string' ? a.agent : (typeof a.name === 'string' ? a.name : '?');
      var spent = a.spent != null ? a.spent : a.spend;
      var budget = a.budget != null ? a.budget : a.limit;
      ul.appendChild(el('li', null, name + ': ' + num(spent) + ' / ' + num(budget)));
    });
    box.appendChild(ul);
  }
  function poll() {
    if (document.hidden) return;
    fetch('/api/paperclip/status', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) { if (j) render(j); }).catch(function () {});
  }
  poll();
  setInterval(poll, 15000);
})();
