(function () {
  'use strict';
  var $ = function (s) { return document.querySelector(s); };
  var data = null, internal = {}, dirty = false, errs = [], confirmKey = null;
  var NUMF = ['listed_price', 'min_price', 'duration_days', 'range_pct'];
  var COLS = [
    ['id', 'المعرّف'], ['name_ar', 'الاسم'], ['category', 'التصنيف'], ['pricing_type', 'نوع التسعير'],
    ['listed_price', 'السعر الأساسي'], ['min_price', 'أقل سعر (سري)'], ['range_pct', 'نطاق التقدير ±%'], ['included', 'المشمول في الأساسي (مثال screens:5,entities:3)'], ['duration_days', 'المدة (أيام)'],
    ['unit', 'الوحدة'], ['notes_ar', 'ملاحظات'], ['active', 'مفعّل']
  ];
  var SEC = { services: 'الخدمات', addons: 'الإضافات' };
  var LBL = { percent: 'النسبة %' };
  var LISTS = {
    units: { box: 'units', add: 'وحدة', blank: { id: '', name_ar: '', unit_ar: '', price_per_unit: '', applies_to_txt: '*', active: true }, cols: [['id', 'المعرّف'], ['name_ar', 'الاسم'], ['unit_ar', 'الوحدة'], ['price_per_unit', 'سعر الوحدة', 1], ['applies_to_txt', 'تنطبق على (* = الكل، أو معرّفات بفاصلة)'], ['active', 'مفعّل']] },
    urgency: { box: 'urgency', add: 'معامل', blank: { id: '', name_ar: '', percent: '' }, cols: [['id', 'المعرّف'], ['name_ar', 'الاسم'], ['percent', 'الزيادة %', 1]] },
    risk: { box: 'risk', add: 'معامل', blank: { id: '', name_ar: '', percent: '' }, cols: [['id', 'المعرّف'], ['name_ar', 'الاسم'], ['percent', 'الزيادة %', 1]] },
    retainers: { box: 'retainers', add: 'باقة', blank: { id: '', name_ar: '', monthly_price: '', min_price: '', cost: '', sla_ar: '', active: true }, cols: [['id', 'المعرّف'], ['name_ar', 'الاسم'], ['monthly_price', 'السعر الشهري', 1], ['min_price', 'أقل سعر (سري)', 1], ['cost', 'تكلفتنا (سري)', 1], ['sla_ar', 'الـ SLA'], ['active', 'مفعّل']] }
  };
  Object.keys(LISTS).forEach(function (k) { LISTS[k].cols.forEach(function (c) { LBL[c[0]] = LBL[c[0]] || c[1]; }); }); COLS.forEach(function (c) { LBL[c[0]] = c[1]; });

  function el(t, a, kids) {
    var e = document.createElement(t);
    for (var k in (a || {})) { if (k === 'text') e.textContent = a[k]; else e.setAttribute(k, a[k]); }
    (kids || []).forEach(function (c) { e.appendChild(c); });
    return e;
  }
  function setState(msg, retry) {
    var s = $('#state'); s.textContent = msg || '';
    if (retry) { var b = el('button', { text: 'إعادة المحاولة' }); b.onclick = load; s.appendChild(document.createTextNode(' ')); s.appendChild(b); }
    s.className = msg ? 'empty' : '';
  }
  function setDirty(v) { dirty = v; $('#dirty').hidden = !v; if (v) $('#saved').textContent = ''; }

  window.addEventListener('beforeunload', function (e) { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

  /* ---------- waiting ---------- */
  function loadWaiting() {
    fetch('/api/waiting?scope=all').then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (j) {
      var items = Array.isArray(j) ? j : (j.items || j.waiting || []);
      $('#waitCount').textContent = items.length; $('#waitCount').classList.toggle('zero', !items.length);
      var l = $('#waitList'); if (window.officeTyping && window.officeTyping(l)) return; l.textContent = '';
      if (!items.length) l.appendChild(el('div', { 'class': 'empty', text: 'مفيش حاجة مستنياك' }));
      [['pricing', 'الأسعار'], ['other', 'موافقات تانية']].forEach(function (g) {
        var grp = items.filter(function (it) { return (it.kind === 'pricing' ? 'pricing' : 'other') === g[0]; });
        if (!grp.length) return;
        l.appendChild(el('h3', { text: g[1] + ' (' + grp.length + ')' }));
        grp.forEach(function (it) {
          l.appendChild(el('div', { 'class': 'item' }, [
            el('div', { text: 'المشروع: ' + (it.project || it.project_id || '-') }),
            el('div', { text: 'الوكيل: ' + (it.agent || '-') }),
            el('div', { text: 'السبب: ' + (it.approval_reason || it.summary_ar || '-') })].concat(
              it.gate && window.officeGate ? [window.officeGate(it.project, loadWaiting)]
                : window.officeResumeCmd && (it.project || it.project_id) ? [window.officeResumeCmd(it.project || it.project_id)] : [])));
        });
      });
    }).catch(function () { $('#waitCount').textContent = '؟'; $('#waitList').textContent = 'تعذّر تحميل القائمة'; });
  }
  new MutationObserver(function () { if (!$('#waitPanel').hidden) loadWaiting(); }).observe($('#waitPanel'), { attributes: true, attributeFilter: ['hidden'] });
  loadWaiting(); setInterval(function () { if (!document.hidden) loadWaiting(); }, 30000);
  $('#waitClose').onclick = function () { $('#waitPanel').hidden = true; };

  /* ---------- load ---------- */
  function load() {
    setState('جارٍ التحميل…'); $('#editor').hidden = true;
    Promise.all([fetch('/api/pricing').then(function (r) { if (!r.ok) throw 0; return r.json(); }),
      fetch('/api/pricing-internal').then(function (r) { return r.ok ? r.json() : {}; }).catch(function () { return {}; })]).then(function (both) {
      var j = both[0]; internal = both[1] || {};
      data = j; data.services = data.services || []; data.addons = data.addons || [];
      merge();
      data.discount_rules = data.discount_rules || {}; data.discount_rules.rules_ar = data.discount_rules.rules_ar || [];
      setState(''); $('#editor').hidden = false; setDirty(false);
      if (j.updated_at) $('#saved').textContent = 'آخر تحديث: ' + j.updated_at;
      renderAll();
    }).catch(function () { setState('تعذّر تحميل الأسعار.', true); });
  }

  // The secret floors/costs live in pricing-internal.json; here they are merged into the rows only for editing and split again on save.
  function incStr(o) { return Object.keys(o || {}).map(function (k) { return k + ':' + o[k]; }).join(','); }
  function incObj(t) { var o = {}; String(t || '').split(',').forEach(function (p) { var kv = p.split(':'); if (kv.length === 2 && kv[0].trim() && kv[1].trim() !== '' && !isNaN(Number(kv[1]))) o[kv[0].trim()] = Number(kv[1]); }); return o; }
  function merge() {
    ['units', 'urgency', 'risk', 'retainers'].forEach(function (k) { var key = k === 'units' ? 'complexity_units' : k; data[key] = data[key] || []; });
    data.services.forEach(function (r) {
      var m = internal[r.pricing_type === 'estimate' ? 'min_estimate' : 'min_price'] || {};
      r.min_price = m[r.id] == null ? null : m[r.id]; r.included = incStr(r.included_units);
    });
    data.complexity_units.forEach(function (u) { u.applies_to_txt = (u.applies_to || ['*']).join(','); });
    data.retainers.forEach(function (r) { r.min_price = (internal.retainer_min_price || {})[r.id]; r.cost = (internal.retainer_costs || {})[r.id]; if (r.min_price == null) r.min_price = ''; if (r.cost == null) r.cost = ''; });
    data.target_margin_pct = internal.target_margin_pct == null ? '' : internal.target_margin_pct;
    data.internal_cost_per_day = internal.internal_cost_per_day == null ? null : internal.internal_cost_per_day;
  }
  function dataKey(k) { return k === 'units' ? 'complexity_units' : k; }

  /* ---------- render ---------- */
  function renderAll() { renderCost(); renderTable('services'); renderTable('addons'); ['units', 'urgency', 'risk', 'retainers'].forEach(renderList); renderDiscount(); validate(); renderCalc(); }

  function fitSize(i) { var n = String(i.value).length; i.size = Math.min(70, Math.max(10, n + 2)); }
  function renderList(k) {
    var L = LISTS[k], box = $('#' + L.box); box.textContent = ''; var rows = data[dataKey(k)];
    var wrap = el('div', { 'class': 'tbl' });
    if (!rows.length) wrap.appendChild(el('div', { 'class': 'empty', text: 'مفيش عناصر لسه' }));
    else {
      var tr = el('tr'); L.cols.forEach(function (c) { tr.appendChild(el('th', { scope: 'col', text: c[1] })); }); tr.appendChild(el('th', { scope: 'col', text: 'حذف' }));
      var tb = el('tbody');
      rows.forEach(function (row, i) {
        var r = el('tr');
        L.cols.forEach(function (c) {
          var f = c[0], a = { 'data-lk': k, 'data-li': i, 'data-lf': f, 'aria-label': LBL[f] + ' - ' + (row.name_ar || row.id || 'صف ' + (i + 1)) }, inp;
          if (f === 'active') { a.type = 'checkbox'; inp = el('input', a); inp.checked = !!row[f]; }
          else { a.type = 'text'; if (c[2]) a.inputmode = 'decimal'; inp = el('input', a); inp.value = row[f] == null ? '' : row[f]; fitSize(inp); }
          r.appendChild(el('td', c[2] ? { 'class': 'num' } : {}, [inp]));
        });
        var b = el('button', { text: 'حذف', 'aria-label': 'حذف ' + (row.name_ar || row.id || 'الصف') });
        b.onclick = function () { rows.splice(i, 1); setDirty(true); renderAll(); };
        r.appendChild(el('td', {}, [b])); tb.appendChild(r);
      });
      wrap.appendChild(el('table', {}, [el('thead', {}, [tr]), tb]));
    }
    box.appendChild(wrap);
    var add = el('button', { text: '+ إضافة ' + L.add }); add.style.marginTop = '6px';
    add.onclick = function () { rows.push(JSON.parse(JSON.stringify(L.blank))); setDirty(true); renderAll(); };
    box.appendChild(add);
  }

  function cell(sec, i, f, row) {
    var v = row[f], a = { 'data-sec': sec, 'data-i': i, 'data-f': f, 'aria-label': LBL[f] + ' - ' + (row.name_ar || row.id || 'صف ' + (i + 1)) };
    var inp;
    if (f === 'pricing_type') {
      inp = el('select', a, [el('option', { value: 'fixed', text: 'ثابت' }), el('option', { value: 'estimate', text: 'تقديري (نطاق)' }), el('option', { value: 'custom', text: 'مخصص (قديم)' }), el('option', { value: 'percent', text: 'نسبة %' })]);
      inp.value = v === 'custom' || v === 'percent' || v === 'estimate' ? v : 'fixed';
    } else if (f === 'active') {
      a.type = 'checkbox'; inp = el('input', a); inp.checked = !!v;
    } else if (f === 'notes_ar') {
      inp = el('textarea', a); inp.rows = 1; inp.value = v == null ? '' : v;
    } else {
      a.type = 'text'; if (NUMF.indexOf(f) >= 0 || f === 'percent') a.inputmode = 'decimal';
      inp = el('input', a); inp.value = v == null ? '' : v; fitSize(inp);
    }
    return inp;
  }

  function renderTable(sec) {
    var box = $('#' + sec); box.textContent = '';
    var rows = data[sec];
    var wrap = el('div', { 'class': 'tbl' });
    if (!rows.length) wrap.appendChild(el('div', { 'class': 'empty', text: 'مفيش عناصر لسه' }));
    else {
      var tr = el('tr'); COLS.forEach(function (c) { tr.appendChild(el('th', { scope: 'col', text: c[1] })); });
      tr.appendChild(el('th', { scope: 'col', text: 'حذف' }));
      var tb = el('tbody');
      rows.forEach(function (row, i) {
        var r = el('tr'), custom = row.pricing_type === 'custom', pct = row.pricing_type === 'percent';
        COLS.forEach(function (c) {
          var f = c[0], td = el('td', NUMF.indexOf(f) >= 0 ? { 'class': 'num' } : {});
          if (custom && (f === 'listed_price' || f === 'min_price')) {
            if (f === 'listed_price') { td.colSpan = 2; td.appendChild(el('span', { 'class': 'custom', text: 'سعر بيحدده المدير لكل صفقة' })); }
            else return;
          } else if (pct && (f === 'listed_price' || f === 'min_price')) {
            if (f === 'listed_price') { td.colSpan = 2; td.appendChild(cell(sec, i, 'percent', row)); td.appendChild(document.createTextNode(' % من سعر المشروع')); }
            else return;
          } else if (f === 'range_pct' || f === 'included') { if (sec === 'services' && (f === 'included' || row.pricing_type === 'estimate')) td.appendChild(cell(sec, i, f, row)); }
          else if (f === 'min_price' && sec === 'addons') { /* add-ons have no floor */ }
          else td.appendChild(cell(sec, i, f, row));
          r.appendChild(td);
        });
        var d = el('td'), key = sec + i;
        if (confirmKey === key) {
          var y = el('button', { 'class': 'danger', text: 'تأكيد الحذف' }), n = el('button', { text: 'إلغاء' });
          y.onclick = function () { rows.splice(i, 1); confirmKey = null; setDirty(true); renderAll(); };
          n.onclick = function () { confirmKey = null; renderTable(sec); validate(); };
          d.appendChild(el('span', { 'class': 'confirm', role: 'alertdialog', 'aria-label': 'تأكيد حذف الصف' }, [y, n]));
        } else {
          var b = el('button', { text: 'حذف', 'aria-label': 'حذف ' + (row.name_ar || row.id || 'الصف') });
          b.onclick = function () { confirmKey = key; renderTable(sec); validate(); };
          d.appendChild(b);
        }
        r.appendChild(d); tb.appendChild(r);
      });
      wrap.appendChild(el('table', {}, [el('thead', {}, [tr]), tb]));
    }
    box.appendChild(wrap);
    var add = el('button', { text: '+ إضافة صف في ' + SEC[sec] });
    add.style.marginTop = '6px';
    add.onclick = function () {
      rows.push({ id: '', name_ar: '', category: '', pricing_type: 'fixed', listed_price: null, min_price: null, range_pct: null, included: '', duration_days: null, unit: '', notes_ar: '', active: true });
      setDirty(true); renderAll();
      var ins = box.querySelectorAll('tbody tr:last-child input'); if (ins[0]) ins[0].focus();
    };
    box.appendChild(add);
  }

  function renderCost() {
    var box = $('#cost'); box.textContent = '';
    var label = 'تكلفة يوم الشغل الداخلية (' + (data.currency || 'EGP') + ')';
    var i = el('input', { type: 'text', inputmode: 'decimal', 'data-c': 'internal_cost_per_day', 'aria-label': label });
    i.value = data.internal_cost_per_day == null ? '' : data.internal_cost_per_day;
    box.appendChild(el('div', { 'class': 'disc' }, [el('label', {}, [el('span', { text: label }), i])]));
    var m = el('input', { type: 'text', inputmode: 'decimal', 'data-c': 'target_margin_pct', 'aria-label': 'هامش الربح المستهدف (%)' }); m.value = data.target_margin_pct == null ? '' : data.target_margin_pct;
    box.firstChild.appendChild(el('label', {}, [el('span', { text: 'هامش الربح المستهدف % (سري)' }), m]));
    box.appendChild(el('p', { 'class': 'hint', text: 'دي تكلفة يوم شغل واحد عليك (مرتبات + مصاريف). المالية بتضربها في عدد الأيام عشان تطلّع التكلفة والهامش في كل عرض سعر. لو فاضية، التكلفة والهامش بيطلعوا "غير معروف".' }));
  }

  function renderDiscount() {
    var box = $('#discount'); box.textContent = ''; var d = data.discount_rules;
    function num(f, label) {
      var i = el('input', { type: 'text', inputmode: 'decimal', 'data-d': f, 'aria-label': label });
      i.value = d[f] == null ? '' : d[f];
      return el('label', {}, [el('span', { text: label }), i]);
    }
    box.appendChild(el('div', { 'class': 'disc' }, [
      num('max_discount_pct_without_approval', 'أقصى خصم بدون موافقة (%)'),
      num('max_total_discount_pct', 'أقصى خصم إجمالي (%)')]));
    var cb = el('input', { type: 'checkbox', 'aria-label': 'عدم البيع تحت أقل سعر' }); cb.checked = d.never_below_min_price !== false;
    cb.onchange = function () { d.never_below_min_price = cb.checked; setDirty(true); };
    box.appendChild(el('label', {}, [cb, document.createTextNode(' ممنوع البيع تحت أقل سعر')]));
    box.appendChild(el('h3', { text: 'القواعد' }));
    d.rules_ar.forEach(function (t, i) {
      var ta = el('textarea', { rows: 1, 'aria-label': 'قاعدة ' + (i + 1), 'data-r': i }); ta.value = t;
      var rm = el('button', { text: 'حذف', 'aria-label': 'حذف القاعدة ' + (i + 1) });
      rm.onclick = function () { d.rules_ar.splice(i, 1); setDirty(true); renderDiscount(); validate(); };
      box.appendChild(el('div', { 'class': 'rule' }, [ta, rm]));
    });
    var add = el('button', { text: '+ إضافة قاعدة' });
    add.onclick = function () { d.rules_ar.push(''); setDirty(true); renderDiscount(); var t = box.querySelectorAll('textarea'); t[t.length - 1].focus(); };
    box.appendChild(add);
  }

  /* ---------- edits ---------- */
  document.addEventListener('input', onEdit); document.addEventListener('change', onEdit);
  function onEdit(e) {
    var t = e.target;
    if (t.type === "text" && t.closest && t.closest(".tbl")) fitSize(t);
    if (t.dataset.sec) {
      var row = data[t.dataset.sec][+t.dataset.i], f = t.dataset.f;
      row[f] = t.type === 'checkbox' ? t.checked : t.value;
      setDirty(true);
      if (f === 'pricing_type' && e.type === 'change') { renderTable(t.dataset.sec); }
      validate();
    } else if (t.dataset.d) { data.discount_rules[t.dataset.d] = t.value; setDirty(true); validate(); }
    else if (t.dataset.c) { data[t.dataset.c] = t.value; setDirty(true); validate(); }
    else if (t.dataset.lk) { data[dataKey(t.dataset.lk)][+t.dataset.li][t.dataset.lf] = t.type === 'checkbox' ? t.checked : t.value; setDirty(true); validate(); }
    else if (t.dataset.cx) { renderCalcResult(); }
    else if (t.dataset.r) { data.discount_rules.rules_ar[+t.dataset.r] = t.value; setDirty(true); }
  }

  /* ---------- validation ---------- */
  function parse(v) {
    if (v == null || String(v).trim() === '') return null;
    var s = String(v).trim().replace(/[٠-٩]/g, function (c) { return c.charCodeAt(0) - 1632; });
    return /^\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
  }
  function validate() {
    errs = [];
    var seen = {}, kebab = /^[a-z0-9]+(-[a-z0-9]+)*$/;
    ['services', 'addons'].forEach(function (sec) {
      data[sec].forEach(function (row, i) {
        var w = SEC[sec] + ' #' + (i + 1) + ': ';
        function bad(f, m) { errs.push({ sec: sec, i: i, f: f, msg: w + m }); }
        var id = String(row.id || '');
        if (!kebab.test(id)) bad('id', 'المعرّف لازم يكون حروف إنجليزي صغيرة وأرقام وشرطات (kebab-case)');
        else if (seen[id]) bad('id', 'المعرّف "' + id + '" مكرر');
        seen[id] = 1;
        if (!String(row.name_ar || '').trim()) bad('name_ar', 'الاسم مطلوب');
        var p = {};
        NUMF.forEach(function (f) {
          if (f === 'range_pct' && row.pricing_type !== 'estimate') return;
          if (row.pricing_type !== 'fixed' && row.pricing_type !== 'estimate' && f !== 'duration_days') return;
          p[f] = parse(row[f]);
          if (p[f] !== null && isNaN(p[f])) bad(f, LBL[f] + ' لازم يكون رقم 0 أو أكتر أو فاضي');
        });
        if (row.pricing_type === 'percent') { var pc = parse(row.percent); if (pc === null || isNaN(pc) || pc > 100) bad('percent', 'النسبة لازم تكون رقم من 0 لـ 100'); }
        if ((row.pricing_type === 'fixed' || row.pricing_type === 'estimate') && p.listed_price === null) bad('listed_price', 'السعر الأساسي مطلوب');
        if (row.pricing_type === 'estimate' && (p.range_pct === null || p.range_pct > 100)) bad('range_pct', 'نطاق التقدير لازم يكون رقم من 0 لـ 100');
        if (row.pricing_type === 'fixed' && p.min_price != null && p.listed_price != null && !isNaN(p.min_price) && !isNaN(p.listed_price) && p.min_price > p.listed_price)
          bad('min_price', 'أقل سعر لازم يكون أقل من أو يساوي السعر المعلن');
      });
    });
    Object.keys(LISTS).forEach(function (k) {
      var seenL = {};
      data[dataKey(k)].forEach(function (row, i) {
        var w = LISTS[k].add + ' #' + (i + 1) + ': ';
        function bad(f, m) { errs.push({ lk: k, li: i, lf: f, msg: w + m }); }
        if (!kebab.test(String(row.id || ''))) bad('id', 'المعرّف لازم يكون kebab-case'); else if (seenL[row.id]) bad('id', 'المعرّف مكرر'); seenL[row.id] = 1;
        if (!String(row.name_ar || '').trim()) bad('name_ar', 'الاسم مطلوب');
        LISTS[k].cols.forEach(function (c) { if (c[2]) { var v = parse(row[c[0]]); if (c[0] === 'min_price' || c[0] === 'cost') { if (v !== null && isNaN(v)) bad(c[0], c[1] + ' لازم يكون رقم أو فاضي'); } else if (v === null || isNaN(v)) bad(c[0], c[1] + ' لازم يكون رقم 0 أو أكتر'); } });
      });
    });
    var tm = parse(data.target_margin_pct);
    if (tm !== null && (isNaN(tm) || tm > 99)) errs.push({ c: 'target_margin_pct', msg: 'هامش الربح المستهدف لازم يكون من 0 لـ 99' });
    var ic = parse(data.internal_cost_per_day);
    if (ic !== null && isNaN(ic)) errs.push({ c: 'internal_cost_per_day', msg: 'تكلفة يوم الشغل لازم تكون رقم 0 أو أكتر أو فاضية' });
    var d = data.discount_rules, a = parse(d.max_discount_pct_without_approval), b = parse(d.max_total_discount_pct);
    function dbad(f, m) { errs.push({ d: f, msg: 'قواعد الخصم: ' + m }); }
    [['max_discount_pct_without_approval', a], ['max_total_discount_pct', b]].forEach(function (x) {
      if (x[1] !== null && (isNaN(x[1]) || x[1] > 100)) dbad(x[0], 'النسبة لازم تكون من 0 لـ 100');
    });
    if (a != null && b != null && a <= 100 && b <= 100 && a > b) dbad('max_discount_pct_without_approval', 'الخصم بدون موافقة لازم يكون أقل من أو يساوي الخصم الإجمالي');
    paint();
  }
  function paint() {
    document.querySelectorAll('.bad').forEach(function (n) { n.classList.remove('bad'); n.removeAttribute('aria-invalid'); });
    errs.forEach(function (e) {
      var n = e.lk ? document.querySelector('[data-lk="' + e.lk + '"][data-li="' + e.li + '"][data-lf="' + e.lf + '"]') : e.c ? document.querySelector('[data-c="' + e.c + '"]') : e.d ? document.querySelector('[data-d="' + e.d + '"]') : document.querySelector('[data-sec="' + e.sec + '"][data-i="' + e.i + '"][data-f="' + e.f + '"]');
      if (n) { n.classList.add('bad'); n.setAttribute('aria-invalid', 'true'); }
    });
    var box = $('#errors'); box.textContent = ''; box.hidden = !errs.length;
    if (errs.length) {
      box.appendChild(el('strong', { text: 'لازم تصلّح الأخطاء دي قبل الحفظ:' }));
      var ul = el('ul'); errs.forEach(function (e) { ul.appendChild(el('li', { text: e.msg })); }); box.appendChild(ul);
    }
    $('#saveBtn').disabled = errs.length > 0;
  }

  /* ---------- build (public + internal split) ---------- */
  function build() {
    var out = JSON.parse(JSON.stringify(data)), inn = JSON.parse(JSON.stringify(internal || {}));
    inn.min_price = {}; inn.min_estimate = {}; inn.retainer_min_price = {}; inn.retainer_costs = {};
    ['services', 'addons'].forEach(function (sec) {
      out[sec].forEach(function (r) {
        var priced = r.pricing_type === 'fixed' || r.pricing_type === 'estimate';
        NUMF.forEach(function (f) { r[f] = (!priced && f !== 'duration_days') || (f === 'range_pct' && r.pricing_type !== 'estimate') ? null : parse(r[f]); });
        if (r.pricing_type === 'percent') r.percent = parse(r.percent);
        if (r.pricing_type !== 'estimate') delete r.range_pct;
        if (sec === 'services') {
          if (r.min_price != null && priced) inn[r.pricing_type === 'estimate' ? 'min_estimate' : 'min_price'][r.id] = r.min_price;
          r.included_units = incObj(r.included);
        }
        delete r.min_price; delete r.included;
        r.active = !!r.active;
      });
    });
    out.complexity_units.forEach(function (u) {
      u.price_per_unit = parse(u.price_per_unit);
      u.applies_to = String(u.applies_to_txt || '*').split(',').map(function (x) { return x.trim(); }).filter(Boolean); if (!u.applies_to.length) u.applies_to = ['*'];
      delete u.applies_to_txt; u.active = !!u.active;
    });
    ['urgency', 'risk'].forEach(function (k) { out[k].forEach(function (r) { r.percent = parse(r.percent); }); });
    out.retainers.forEach(function (r) {
      r.monthly_price = parse(r.monthly_price);
      var mp = parse(r.min_price), c = parse(r.cost);
      if (mp !== null) inn.retainer_min_price[r.id] = mp; if (c !== null) inn.retainer_costs[r.id] = c;
      delete r.min_price; delete r.cost; r.active = !!r.active;
    });
    inn.internal_cost_per_day = parse(out.internal_cost_per_day); inn.target_margin_pct = parse(out.target_margin_pct);
    delete out.internal_cost_per_day; delete out.target_margin_pct;
    var d = out.discount_rules;
    d.max_discount_pct_without_approval = parse(d.max_discount_pct_without_approval);
    d.max_total_discount_pct = parse(d.max_total_discount_pct);
    d.rules_ar = d.rules_ar.filter(function (t) { return String(t).trim(); });
    out.schema_version = 2;
    return { pub: out, inn: inn };
  }

  /* ---------- calculator (same formula as the server: pricing-calc.js) ---------- */
  var calcSt = { service: null, units: {}, addons: {}, urgency: 'normal', risk: 'low', discount: '0', days: '' };
  function field(label, node) { return el('label', {}, [el('span', { text: label }), node]); }
  function fmt(n) { return Number(n).toLocaleString('en-US'); }
  function renderCalc() {
    var box = $('#calc'); if (!box) return; box.textContent = '';
    if (!window.PricingCalc) { box.textContent = 'الحاسبة مش متاحة'; return; }
    var b; try { b = build(); } catch (e) { return; }
    var svcs = b.pub.services.filter(function (x) { return x.active !== false && (x.pricing_type === 'fixed' || x.pricing_type === 'estimate'); });
    if (!svcs.length) { box.appendChild(el('div', { 'class': 'empty', text: 'مفيش خدمة مفعّلة للحساب' })); return; }
    if (!svcs.some(function (x) { return x.id === calcSt.service; })) calcSt.service = svcs[0].id;
    var svc = svcs.filter(function (x) { return x.id === calcSt.service; })[0];
    var sel = el('select', { 'data-cx': 'service', 'aria-label': 'الخدمة' }, svcs.map(function (x) { return el('option', { value: x.id, text: x.name_ar || x.id }); }));
    sel.value = calcSt.service;
    sel.onchange = function () { calcSt.service = sel.value; calcSt.units = {}; renderCalc(); };
    var top = el('div', { 'class': 'disc' }, [field('الخدمة', sel)]);
    b.pub.complexity_units.forEach(function (u) {
      if (u.active === false || (u.applies_to.indexOf('*') < 0 && u.applies_to.indexOf(svc.id) < 0)) return;
      var inc = (svc.included_units || {})[u.id] || 0;
      var i = el('input', { type: 'text', inputmode: 'decimal', 'data-cx': 'unit-' + u.id, 'aria-label': u.name_ar }); i.value = calcSt.units[u.id] == null ? inc : calcSt.units[u.id];
      i.oninput = function () { calcSt.units[u.id] = i.value; renderCalcResult(); };
      top.appendChild(field(u.name_ar + ' (مشمول ' + inc + ')', i));
    });
    box.appendChild(top);
    var row2 = el('div', { 'class': 'disc' });
    [['urgency', 'الاستعجال'], ['risk', 'المخاطرة']].forEach(function (k) {
      var s2 = el('select', { 'data-cx': k[0], 'aria-label': k[1] }, b.pub[k[0]].map(function (x) { return el('option', { value: x.id, text: (x.name_ar || x.id) + ' (+' + x.percent + '%)' }); }));
      s2.value = calcSt[k[0]]; if (s2.value !== calcSt[k[0]]) { calcSt[k[0]] = k[0] === 'risk' ? 'low' : 'normal'; s2.value = calcSt[k[0]]; }
      s2.onchange = function () { calcSt[k[0]] = s2.value; renderCalcResult(); }; row2.appendChild(field(k[1], s2));
    });
    var disc = el('input', { type: 'text', inputmode: 'decimal', 'data-cx': 'discount', 'aria-label': 'الخصم %' }); disc.value = calcSt.discount;
    disc.oninput = function () { calcSt.discount = disc.value; renderCalcResult(); }; row2.appendChild(field('الخصم %', disc));
    var days = el('input', { type: 'text', inputmode: 'decimal', 'data-cx': 'days', 'aria-label': 'عدد أيام الشغل (للتكلفة والهامش)' }); days.value = calcSt.days;
    days.oninput = function () { calcSt.days = days.value; renderCalcResult(); }; row2.appendChild(field('أيام الشغل (للهامش)', days));
    box.appendChild(row2);
    var ad = el('div', { 'class': 'disc' });
    b.pub.addons.forEach(function (a) {
      if (a.active === false) return;
      var cb = el('input', { type: 'checkbox', 'data-cx': 'addon-' + a.id, 'aria-label': a.name_ar }); cb.checked = !!calcSt.addons[a.id];
      cb.onchange = function () { calcSt.addons[a.id] = cb.checked; renderCalcResult(); };
      ad.appendChild(el('label', {}, [cb, document.createTextNode(' ' + a.name_ar)]));
    });
    box.appendChild(ad);
    box.appendChild(el('div', { id: 'calcOut', 'aria-live': 'polite' }));
    box.appendChild(el('p', { 'class': 'hint', text: 'الحاسبة بتجرّب على الأرقام الحالية في الشاشة (حتى لو لسه ما اتحفظتش). النتيجة تجريبية: كل عرض سعر لازم موافقتك قبل ما يتبعت.' }));
    renderCalcResult();
  }
  function renderCalcResult() {
    var out = $('#calcOut'); if (!out || !window.PricingCalc) return; out.textContent = '';
    var b = build(), units = {};
    Object.keys(calcSt.units).forEach(function (k) { var v = parse(calcSt.units[k]); if (v !== null && !isNaN(v)) units[k] = v; });
    var input = { service_id: calcSt.service, units: units, urgency: calcSt.urgency, risk: calcSt.risk, discount_pct: parse(calcSt.discount) || 0,
      addons: Object.keys(calcSt.addons).filter(function (k) { return calcSt.addons[k]; }).map(function (k) { return { id: k }; }) };
    var dd = parse(calcSt.days); if (dd !== null && !isNaN(dd)) input.days = dd;
    var r;
    try { r = window.PricingCalc.estimate(b.pub, b.inn, input); } catch (e) { out.appendChild(el('div', { 'class': 'errors', text: 'مش قادر أحسب: ' + e.message })); return; }
    var cur = r.currency || 'EGP';
    var tb = el('tbody');
    r.lines.forEach(function (l) { tb.appendChild(el('tr', {}, [el('td', { text: (l.kind === 'base' ? 'الأساسي: ' : l.kind === 'unit' ? 'وحدات زيادة: ' : 'إضافة: ') + l.label + (l.kind === 'unit' ? ' × ' + l.qty : '') }), el('td', { 'class': 'num', text: fmt(Math.round(l.amount)) })])); });
    if (r.uplift) tb.appendChild(el('tr', {}, [el('td', { text: 'استعجال +' + r.urgency_pct + '% ومخاطرة +' + r.risk_pct + '%' }), el('td', { 'class': 'num', text: '+' + fmt(r.uplift) })]));
    if (r.discount) tb.appendChild(el('tr', {}, [el('td', { text: 'خصم ' + r.discount_pct + '%' }), el('td', { 'class': 'num', text: '-' + fmt(r.discount) })]));
    var total = r.min_estimate != null ? fmt(r.min_estimate) + ' – ' + fmt(r.max_estimate) + ' ' + cur + ' (نطاق ±' + r.range_pct + '%)' : fmt(r.price) + ' ' + cur;
    tb.appendChild(el('tr', { 'class': 'total' }, [el('th', { text: r.min_estimate != null ? 'النطاق التقديري' : 'السعر' }), el('th', { 'class': 'num', text: total })]));
    out.appendChild(el('div', { 'class': 'tbl' }, [el('table', {}, [tb])]));
    if (r.min_estimate != null) out.appendChild(el('p', { 'class': 'hint', text: 'خدمة تقديرية: بتحدد السعر النهائي جوه النطاق وتوافق عليه بنفسك.' }));
    var ov = r.owner_view;
    if (ov) {
      var parts = [];
      if (ov.floor != null) parts.push((ov.above_floor ? '✔ فوق' : '✖ تحت') + ' أقل سعر (' + fmt(ov.floor) + ')');
      if (ov.margin_pct != null) parts.push('الهامش المتوقع ' + ov.margin_pct + '%' + (ov.target_margin_pct != null ? ' (المستهدف ' + ov.target_margin_pct + '%)' : '') + ' — التكلفة ' + fmt(ov.cost));
      else parts.push('الهامش غير معروف (حط تكلفة يوم الشغل وأيام الشغل)');
      out.appendChild(el('p', { 'class': 'owner', text: 'للمالك بس: ' + parts.join(' | ') }));
    }
    r.warnings.forEach(function (w) { out.appendChild(el('p', { 'class': 'bad-note', text: w === 'discount_over_total_cap' ? '⚠ الخصم فوق السقف الإجمالي المسموح' : '⚠ الخصم ده محتاج موافقتك قبل ما يتقال للعميل' })); });
  }

  /* ---------- save ---------- */
  $('#saveBtn').onclick = function () {
    validate(); if (errs.length) return;
    var parts = build(), btn = $('#saveBtn'); btn.disabled = true; $('#saved').textContent = 'جارٍ الحفظ…';
    function put(url, body) {
      return fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, j: j }; }); });
    }
    put('/api/pricing-internal', parts.inn).then(function (xi) {
      if (!xi.ok) return xi;
      return put('/api/pricing', parts.pub).then(function (xp) { xp.internal = xi.j; return xp; });
    }).then(function (x) {
      if (!x.ok) {
        var m = (x.j && x.j.errors) || ['فشل الحفظ'];
        errs = m.map(function (s) { return { msg: 'من السيرفر: ' + s }; }); paint(); btn.disabled = false;
        $('#saved').textContent = ''; return;
      }
      internal = x.internal || parts.inn; data = x.j && x.j.services ? x.j : parts.pub;
      data.discount_rules = data.discount_rules || {}; data.discount_rules.rules_ar = data.discount_rules.rules_ar || [];
      data.addons = data.addons || []; merge();
      setDirty(false); renderAll();
      $('#saved').textContent = 'تم الحفظ' + (x.j.updated_at ? ' - آخر تحديث: ' + x.j.updated_at : '');
    }).catch(function () { btn.disabled = false; $('#saved').textContent = ''; errs = [{ msg: 'تعذّر الاتصال بالسيرفر' }]; paint(); });
  };

  load(); loadWaiting();
})();
