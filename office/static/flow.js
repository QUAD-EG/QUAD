/* Flow tab: draws the company flow (Mermaid flowchart text from /api/flow) as SVG, offline, no library.
   Supports the small Mermaid subset the server emits: id["t"], id{"t"}, id(["t"]), id[("t")], a --> b, a -.-> b, a -. "t" .-> b. */
(function () {
  'use strict';
  var sec = document.getElementById('tab-flow'); if (!sec) return;
  var NS = 'http://www.w3.org/2000/svg', W = 170, H = 50, GX = 24, GY = 64;
  var COL = { done: '#bbf7d0', running: '#bfdbfe', in_progress: '#bfdbfe', needs_approval: '#fde68a', failed: '#fecaca', skipped: '#e5e7eb', pending: '#fff' };
  var LBL = { done: 'خلص', running: 'شغّال', in_progress: 'شغّال', needs_approval: 'مستني موافقتك', failed: 'فشل', skipped: 'اتخطى', pending: 'لسه' };
  var cur = null;
  function el(t, c, txt) { var e = document.createElement(t); if (c) e.className = c; if (txt != null) e.textContent = txt; return e; }
  function sv(t, a) { var e = document.createElementNS(NS, t); for (var k in a) e.setAttribute(k, a[k]); return e; }

  function parse(src) {
    var nodes = {}, order = [], edges = [];
    function node(id, shape, label) { if (!nodes[id]) { nodes[id] = { id: id, shape: 'box', label: id }; order.push(id); } if (shape) { nodes[id].shape = shape; nodes[id].label = label; } }
    String(src).split('\n').slice(1).forEach(function (ln) {
      var m;
      ln = ln.trim();
      if ((m = /^(\w+)\(\["(.*)"\]\)$/.exec(ln))) return node(m[1], 'pill', m[2]);
      if ((m = /^(\w+)\[\("(.*)"\)\]$/.exec(ln))) return node(m[1], 'db', m[2]);
      if ((m = /^(\w+)\{"(.*)"\}$/.exec(ln))) return node(m[1], 'gate', m[2]);
      if ((m = /^(\w+)\["(.*)"\]$/.exec(ln))) return node(m[1], 'box', m[2]);
      if ((m = /^(\w+) --> (\w+)$/.exec(ln))) { node(m[1]); node(m[2]); return edges.push({ a: m[1], b: m[2], dash: false, t: '' }); }
      if ((m = /^(\w+) -\.-> (\w+)$/.exec(ln))) { node(m[1]); node(m[2]); return edges.push({ a: m[1], b: m[2], dash: true, t: '' }); }
      if ((m = /^(\w+) -\. "(.*)" \.-> (\w+)$/.exec(ln))) { node(m[1]); node(m[3]); return edges.push({ a: m[1], b: m[3], dash: true, t: m[2] }); }
    });
    return { nodes: nodes, order: order, edges: edges };
  }

  function layout(g) {
    var solid = g.edges.filter(function (e) { return !e.dash; }), layer = {}, i, changed = true, guard = 0;
    var inSolid = {}; solid.forEach(function (e) { inSolid[e.a] = inSolid[e.b] = true; });
    g.order.forEach(function (n) { if (inSolid[n]) layer[n] = 0; });
    while (changed && guard++ < 60) { changed = false; solid.forEach(function (e) { if (layer[e.b] < layer[e.a] + 1) { layer[e.b] = layer[e.a] + 1; changed = true; } }); }
    var rows = [], aside = [];
    g.order.forEach(function (n) { if (inSolid[n]) (rows[layer[n]] = rows[layer[n]] || []).push(n); else aside.push(n); });
    var maxN = 1; rows.forEach(function (r) { if (r) maxN = Math.max(maxN, r.length); });
    var mainW = maxN * (W + GX), asideX = mainW + 20;
    rows.forEach(function (r, y) { if (!r) return; var w = r.length * (W + GX) - GX, x0 = (mainW - GX - w) / 2; r.forEach(function (n, k) { g.nodes[n].x = x0 + k * (W + GX); g.nodes[n].y = y * (H + GY); }); });
    aside.forEach(function (n, k) { g.nodes[n].x = asideX; g.nodes[n].y = (k + 1) * (H + GY) * 1.5; });
    return { w: asideX + (aside.length ? W : 0) + 10, h: rows.length * (H + GY) };
  }

  function draw(d) {
    var g = parse(d.mermaid), size = layout(g), st = d.status || {};
    var svg = sv('svg', { viewBox: '0 0 ' + size.w + ' ' + (size.h + 10), width: size.w, height: size.h + 10, role: 'img', 'aria-label': 'مخطط سير الشغل في الشركة', 'class': 'flow-svg' });
    var defs = sv('defs', {}), mk = sv('marker', { id: 'fa', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' });
    mk.appendChild(sv('path', { d: 'M0 0L10 5L0 10z', fill: '#6b7280' })); defs.appendChild(mk); svg.appendChild(defs);
    g.edges.forEach(function (e) {
      var a = g.nodes[e.a], b = g.nodes[e.b]; if (!a || !b || a.x == null || b.x == null) return;
      var back = b.y <= a.y, x1 = a.x + W / 2, y1 = a.y + (back ? 0 : H), x2 = b.x + W / 2, y2 = b.y + (back ? H : 0), my = (y1 + y2) / 2;
      var p = sv('path', { d: 'M' + x1 + ' ' + y1 + ' C' + x1 + ' ' + my + ' ' + x2 + ' ' + my + ' ' + x2 + ' ' + y2, fill: 'none', stroke: e.dash ? '#9ca3af' : '#6b7280', 'stroke-width': 1.4, 'marker-end': 'url(#fa)' });
      if (e.dash) p.setAttribute('stroke-dasharray', '5 4');
      svg.appendChild(p);
      if (e.t) { var tx = sv('text', { x: (x1 + x2) / 2, y: my - 3, 'font-size': 10, fill: '#6b7280', 'text-anchor': 'middle' }); tx.textContent = e.t; svg.appendChild(tx); }
    });
    g.order.forEach(function (id) {
      var n = g.nodes[id]; if (n.x == null) return;
      var key = id.indexOf('s_') === 0 ? id.slice(2).replace(/_/g, ':') : null;
      var stage = d.stages.filter(function (s) { return s.name.replace(/[^a-z0-9]/gi, '_') === id.slice(2); })[0];
      var s = stage ? (st[stage.name] || 'pending') : null, fill = s ? (COL[s] || '#fff') : (n.shape === 'pill' ? '#ede9fe' : '#f3f4f6');
      var gEl = sv('g', {}); var lines = n.label.split('<br/>');
      if (n.shape === 'gate') gEl.appendChild(sv('polygon', { points: [n.x + W / 2, n.y, n.x + W, n.y + H / 2, n.x + W / 2, n.y + H, n.x, n.y + H / 2].join(' '), fill: fill, stroke: '#b45309', 'stroke-width': 1.5 }));
      else gEl.appendChild(sv('rect', { x: n.x, y: n.y, width: W, height: H, rx: n.shape === 'pill' ? H / 2 : n.shape === 'db' ? 4 : 8, fill: fill, stroke: n.shape === 'db' ? '#7c3aed' : '#4b5563', 'stroke-width': 1.2 }));
      lines.forEach(function (l, k) {
        var t = sv('text', { x: n.x + W / 2, y: n.y + (lines.length > 1 ? 21 + k * 14 : H / 2 + 4), 'font-size': k ? 10 : 12, 'font-weight': k ? 400 : 600, fill: '#111827', 'text-anchor': 'middle' });
        t.textContent = l.length > 30 ? l.slice(0, 29) + '…' : l; gEl.appendChild(t);
      });
      if (s) { var tt = sv('title', {}); tt.textContent = stage.name + ' — ' + (LBL[s] || s); gEl.appendChild(tt); }
      svg.appendChild(gEl);
    });
    return svg;
  }

  function render(d) {
    sec.textContent = '';
    var bar = el('div', 'flow-bar'), sel = el('select'); sel.setAttribute('aria-label', 'المشروع');
    sel.appendChild(el('option', null, 'الشكل العام')); sel.firstChild.value = '';
    (d.projects || []).forEach(function (p) { var o = el('option', null, p); o.value = p; if (p === d.project) o.selected = true; sel.appendChild(o); });
    sel.onchange = function () { load(sel.value); };
    var leg = el('span', 'flow-leg'); ['done', 'running', 'needs_approval', 'failed', 'pending'].forEach(function (k) { var i = el('i'); i.style.background = COL[k]; leg.append(i, ' ' + LBL[k] + '  '); });
    bar.append(el('strong', null, 'مسؤول المشروع: ' + d.owner), sel, leg);
    var note = el('p', 'flow-note', 'المعين = بوابة موافقتك. الخط المنقط = لفّة إصلاح أو تسليم مباشر بين موظفين. أي رد بيعدّي ' + 3 + ' مرات أو رفض أو طلب قرار بيروح للمسؤول.');
    sec.append(bar, note);
    if (d.escalations && d.escalations.length) { var u = el('ul', 'flow-esc'); d.escalations.forEach(function (e) { u.appendChild(el('li', null, e.from + ' ← ' + e.to + ': ' + e.reason)); }); sec.appendChild(u); }
    var box = el('div', 'flow-box'); box.appendChild(draw(d)); sec.appendChild(box);
    var det = el('details'), sm = el('summary', null, 'نص Mermaid'), pre = el('pre', null, d.mermaid); det.append(sm, pre); sec.appendChild(det);
  }
  function load(project) {
    fetch('/api/flow' + (project ? '?project=' + encodeURIComponent(project) : ''), { cache: 'no-store' }).then(function (r) { if (!r.ok) throw 0; return r.json(); })
      .then(function (d) { cur = d; render(d); sec.setAttribute('aria-busy', 'false'); })
      .catch(function () { sec.textContent = 'حصلت مشكلة وإحنا بنحمّل المخطط.'; });
  }
  new MutationObserver(function () { if (!sec.hidden) load(cur && cur.project); }).observe(sec, { attributes: true, attributeFilter: ['hidden'] });
})();
