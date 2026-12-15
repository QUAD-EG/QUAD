'use strict';
// Shared memory search (Node stdlib only): case-insensitive multi-keyword search (Arabic + English) over a fixed whitelist of
// non-secret Markdown files. Every path is checked with realpath inside the root; secret locations are never read.
const fs = require('fs');
const path = require('path');

const MAX_FILE = 512 * 1024;
const MAX_RESULTS = 25;
const SECRET_PATH_RE = /(pricing-internal|[\\/]office[\\/]data[\\/]|[\\/]workspace[\\/]|[\\/]\.env|\.keys|telegram-token|figma-token|[\\/]\.git[\\/]|[\\/]node_modules[\\/]|[\\/]secrets?[\\/]|credentials|id_rsa|\.pem$|\.key$)/i;
const SECRET_LINE_RE = /\b(api[_-]?key|token|password|passwd|secret|min_price|internal_cost)\b\s*["']?\s*[:=]\s*\S+/ig;
// Bare credentials pasted into notes (GitHub, Figma, OpenAI/Anthropic-style, Slack, NVIDIA, Telegram bot tokens) are masked too.
const SECRET_VALUE_RE = /\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|figd_[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{8,}|xox[abprs]-[A-Za-z0-9-]{8,}|nvapi-[A-Za-z0-9_-]{8,}|\d{6,12}:[A-Za-z0-9_-]{30,})/g;
const HIVE_ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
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
  // skills/**/SKILL.md (nested up to 4 levels, no dot folders)
  const walk = (dir, depth) => {
    for (const e of ls(dir)) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      if (e.isFile() && e.name === 'SKILL.md') add(path.join(dir, e.name));
      else if (e.isDirectory() && depth < 4) walk(path.join(dir, e.name), depth + 1);
    }
  };
  walk(path.join(root, 'skills'), 0);
  // hive/<agent>/memory.md: each hired agent's private notes (Phase 1 hive), shared read-only through search
  for (const e of ls(path.join(root, 'hive'))) if (e.isDirectory() && HIVE_ID_RE.test(e.name)) add(path.join(root, 'hive', e.name, 'memory.md'));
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
    const hm = /^hive\/([^/]+)\/memory\.md$/.exec(rel);
    if (!pm && !hm && !/^skills\//.test(rel)) continue; // only the whitelisted areas, even after realpath
    const title = pm ? pm[1] + ' / ' + path.basename(rel) : hm ? hm[1] + ' (memory)' : rel.split('/').slice(1, -1).join('/') + ' (skill)';
    text.split(/\r?\n/).forEach((ln, i) => {
      const n = norm(ln); let score = 0;
      for (const w of words) if (n.includes(w)) score++;
      if (!score) return;
      let snip = ln.trim().replace(SECRET_LINE_RE, '[محجوب]').replace(SECRET_VALUE_RE, '[محجوب]');
      if (snip.length > 240) { const at = Math.max(0, n.indexOf(words.find((w) => n.includes(w))) - 80); snip = (at ? '…' : '') + snip.slice(at, at + 240) + '…'; }
      hits.push({ path: rel, projectId: pm ? pm[1] : null, agentId: hm ? hm[1] : null, title, snippet: snip, line: i + 1, score });
    });
  }
  hits.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.line - b.line);
  return hits.slice(0, limit).map(({ score, ...r }) => r);
}
module.exports = { searchMemory, MAX_RESULTS, SECRET_PATH_RE };
