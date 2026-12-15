/* File preview modal (window.QuadPreview.open(path)): read-only, served by GET /api/file-preview (realpath-bounded, secrets denied).
   Syntax colours come from highlight.js (span nodes only). DOM nodes only (createElement + textContent). */
(function () {
  'use strict';
  var overlay = null, lastFocus = null;
  var LANG = { js: 'js', mjs: 'js', cjs: 'js', jsx: 'js', ts: 'ts', tsx: 'ts', json: 'json', py: 'py', sh: 'sh', yml: 'yaml', yaml: 'yaml', sql: 'sql', css: 'css', html: 'html', md: 'md' };
  function el(t, c, txt) { var e = document.createElement(t); if (c) e.className = c; if (txt != null) e.textContent = txt; return e; }
  function close() { if (!overlay) return; overlay.remove(); overlay = null; document.removeEventListener('keydown', onKey, true); if (lastFocus && lastFocus.focus) { try { lastFocus.focus(); } catch (e) { /* gone */ } } }
  function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } }
  function open(p) {
    close(); lastFocus = document.activeElement;
    overlay = el('div', 'pv-overlay'); overlay.setAttribute('role', 'dialog'); overlay.setAttribute('aria-modal', 'true'); overlay.setAttribute('aria-label', 'معاينة ملف');
    var box = el('div', 'pv-box'), head = el('div', 'pv-head'), name = el('strong', null, p); name.dir = 'ltr';
    var copy = el('button', null, 'نسخ'); copy.type = 'button'; copy.disabled = true;
    var x = el('button', null, '✕'); x.type = 'button'; x.setAttribute('aria-label', 'إغلاق'); x.onclick = close;
    head.append(name, copy, x);
    var body = el('pre', 'pv-body', 'جارٍ التحميل…'); body.dir = 'ltr'; body.tabIndex = 0;
    box.append(head, body); overlay.appendChild(box);
    overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) close(); });
    document.addEventListener('keydown', onKey, true); document.body.appendChild(overlay); x.focus();
    fetch('/api/file-preview?path=' + encodeURIComponent(p), { cache: 'no-store' }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, status: r.status, j: j }; }); }).then(function (r) {
      if (!overlay) return;
      if (!r.ok) { body.textContent = r.status === 403 ? 'الملف ده محمي ومش بيتعرض.' : r.status === 404 ? 'الملف مش موجود.' : r.status === 415 ? 'ملف ثنائي مش قابل للعرض.' : r.status === 413 ? 'الملف كبير أوي.' : ((r.j.errors || [])[0] || 'فشل التحميل'); return; }
      name.textContent = r.j.path + (r.j.truncated ? ' (مقصوص)' : '');
      var ext = (/\.([A-Za-z0-9]+)$/.exec(r.j.path) || [])[1] || '', src = String(r.j.text || ''); body.textContent = '';
      if (window.QuadHL) { try { body.appendChild(window.QuadHL.render(document, src, LANG[ext.toLowerCase()] || '')); } catch (e) { body.textContent = src; } } else body.textContent = src;
      copy.disabled = false;
      copy.onclick = function () { if (navigator.clipboard) navigator.clipboard.writeText(src).then(function () { copy.textContent = '✓'; }, function () { copy.textContent = '✖'; }); setTimeout(function () { copy.textContent = 'نسخ'; }, 1500); };
    }).catch(function () { if (overlay) body.textContent = 'تعذر الاتصال بالسيرفر'; });
  }
  window.QuadPreview = { open: open, close: close };
})();
