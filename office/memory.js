'use strict';
// Shared memory search (Node stdlib only): case-insensitive multi-keyword search (Arabic + English) over a fixed whitelist of
// non-secret Markdown files. Every path is checked with realpath inside the root; secret locations are never read.
const fs = require('fs');
const path = require('path');

const MAX_FILE = 512 * 1024;
const MAX_RESULTS = 25;
const SECRET_PATH_RE = /(pricing-internal|[\\/]office[\\/]data[\\/]|[\\/]workspace[\\/]|[\\/]\.env|\.keys|telegram-token)/i;
const SECRET_LINE_RE = /\b(api[_-]?key|token|password|passwd|secret|min_price|internal_cost)\b\s*["']?\s*[:=]\s*\S+/ig;
const norm = (s) => String(s).toLowerCase().replace(/[ً-ٰٟـ]/g, '').replace(/[أإآ]/g, 'ا');

function listFiles(root) {
  const out = []; const add = (p) => out.push(p);
  const ls = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; } };
  for (const e of ls(path.join(root, 'projects'))) {
    if (!e.isDirectory() || !/^P-\d{1,6}$/.test(e.name)) continue;
    const p = path.join(root, 'projects', e.name);
    add(path.join(p, 'monitoring', 'lessons.md')); add(path.join(p, 'input', 'constraints.md')); add(path.join(p, 'input', 'meeting-context.md'));
    for (const f of ls(path.join(p, 'requirements'))) if (f.isFile() && /\.md$/i.test(f.name)) add(path.join(p, 'requirements', f.name));
  }
  for (const e of ls(path.join(root, 'skills'))) if (e.isDirectory()) add(path.join(root, 'skills', e.name, 'SKILL.md'));
  return out;
}

function searchMemory(rootDir, query, opts = {}) {
  const limit = Math.min(MAX_RESULTS, Math.max(1, opts.limit || MAX_RESULTS));
  const words = Array.from(new Set(norm(String(query || '').slice(0, 120)).split(/[\s,.;:!?؟،"'()\[\]{}]+/).filter((w) => w.length >= 2))).slice(0, 8);
  if (!words.length) return [];
  let rootReal; try { rootReal = fs.realpathSync(rootDir); } catch { return []; }
  const hits = [];
  for (const f of listFiles(rootDir)) {
    let real; try { real = fs.realpathSync(f); } catch { continue; }
    if (real !== rootReal && !real.startsWith(rootReal + path.sep)) continue;
    const rel = path.relative(rootReal, real).split(path.sep).join('/');
    if (SECRET_PATH_RE.test('/' + rel) || !/\.(md|txt)$/i.test(rel)) continue;
    let text; try { const st = fs.statSync(real); if (!st.isFile() || st.size > MAX_FILE) continue; text = fs.readFileSync(real, 'utf-8'); } catch { continue; }
    const pm = /^projects\/(P-\d+)\//.exec(rel);
    const title = pm ? pm[1] + ' / ' + path.basename(rel) : rel.split('/')[1] + ' (skill)';
    text.split(/\r?\n/).forEach((ln, i) => {
      const n = norm(ln); let score = 0;
      for (const w of words) if (n.includes(w)) score++;
      if (!score) return;
      let snip = ln.trim().replace(SECRET_LINE_RE, '[محجوب]');
      if (snip.length > 240) { const at = Math.max(0, n.indexOf(words.find((w) => n.includes(w))) - 80); snip = (at ? '…' : '') + snip.slice(at, at + 240) + '…'; }
      hits.push({ path: rel, projectId: pm ? pm[1] : null, title, snippet: snip, line: i + 1, score });
    });
  }
  hits.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.line - b.line);
  return hits.slice(0, limit).map(({ score, ...r }) => r);
}
module.exports = { searchMemory, MAX_RESULTS };
