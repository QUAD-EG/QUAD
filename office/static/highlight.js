/* Tiny syntax tokenizer for chat code blocks. Pure function (no DOM, no HTML parsing): returns [{t, s}] with t in
   kw | str | com | num | '' and s the exact source text, so joining all s gives back the input. */
(function (root) {
  'use strict';
  var KW = {};
  ('abstract async await break case catch class const continue debugger default delete do else enum export extends false final finally for from function if implements import in instanceof interface let new null of package private protected public return static super switch this throw true try typeof undefined var void while with yield ' +
   'def elif except lambda None True False pass raise global nonlocal not and or is print self ' +
   'func fn go defer chan map range struct type impl mod pub use mut match loop where trait unsafe ' +
   'select insert update delete create table alter drop primary key foreign references values set join left right inner outer group order by having limit offset union index unique view into as on distinct count ' +
   'SELECT INSERT UPDATE DELETE CREATE TABLE ALTER DROP PRIMARY KEY FOREIGN REFERENCES VALUES SET JOIN LEFT RIGHT INNER OUTER GROUP ORDER BY HAVING LIMIT OFFSET UNION INDEX UNIQUE VIEW INTO AS ON DISTINCT FROM WHERE AND OR NOT NULL IF EXISTS INTEGER TEXT').split(' ').forEach(function (w) { if (w) KW[w] = 1; });
  var HASH = /^(py|python|sh|bash|shell|zsh|yaml|yml|rb|ruby|toml|dockerfile|ps1|powershell|conf|ini|make|makefile)$/;
  var DASH = /^(sql|sqlite|psql|lua)$/;
  function tokenize(src, lang) {
    src = String(src == null ? '' : src); lang = String(lang || '').toLowerCase();
    var out = [], i = 0, n = src.length, plain = '';
    function flush() { if (plain) { out.push({ t: '', s: plain }); plain = ''; } }
    function push(t, s) { flush(); out.push({ t: t, s: s }); }
    if (n > 20000) return [{ t: '', s: src }]; // very large blocks are shown plain
    while (i < n) {
      var c = src[i], c2 = src.substr(i, 2), j;
      if ((c2 === '//' && !HASH.test(lang) && !DASH.test(lang) && src[i - 1] !== ':') || (c === '#' && (HASH.test(lang) || (!lang && /^#\s/.test(src.substr(i, 2))))) || (c2 === '--' && DASH.test(lang))) {
        j = src.indexOf('\n', i); if (j < 0) j = n; push('com', src.slice(i, j)); i = j; continue;
      }
      if (c2 === '/*') { j = src.indexOf('*/', i + 2); j = j < 0 ? n : j + 2; push('com', src.slice(i, j)); i = j; continue; }
      if (c2 === '<!' && src.substr(i, 4) === '<!--') { j = src.indexOf('-->', i + 4); j = j < 0 ? n : j + 3; push('com', src.slice(i, j)); i = j; continue; }
      if (c === '"' || c === "'" || c === '`') {
        j = i + 1;
        while (j < n && src[j] !== c && (c === '`' || src[j] !== '\n')) { if (src[j] === '\\') j++; j++; }
        j = Math.min(j + 1, n); push('str', src.slice(i, j)); i = j; continue;
      }
      if (/[0-9]/.test(c) && !/[\w$]/.test(src[i - 1] || '')) {
        j = i + 1; while (j < n && /[0-9a-fA-FxX._]/.test(src[j])) j++; push('num', src.slice(i, j)); i = j; continue;
      }
      if (/[A-Za-z_$]/.test(c)) {
        j = i + 1; while (j < n && /[\w$]/.test(src[j])) j++;
        var w = src.slice(i, j); if (KW[w] === 1) push('kw', w); else plain += w; i = j; continue;
      }
      plain += c; i++;
    }
    flush(); return out;
  }
  // DOM rendering: spans + textContent only.
  function render(doc, src, lang) {
    var frag = doc.createDocumentFragment();
    tokenize(src, lang).forEach(function (k) {
      if (!k.t) { frag.appendChild(doc.createTextNode(k.s)); return; }
      var sp = doc.createElement('span'); sp.className = 'tok-' + k.t; sp.textContent = k.s; frag.appendChild(sp);
    });
    return frag;
  }
  var api = { tokenize: tokenize, render: render };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.QuadHL = api;
})(typeof window !== 'undefined' ? window : this);
