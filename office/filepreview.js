'use strict';
// Safe read-only file preview for the owner UI (clickable paths in the coordinator chat).
// The path is resolved with realpathSync and must stay inside the repo root; secrets, app data, keys and .git are never served.
const fs = require('fs');
const path = require('path');

const MAX_BYTES = 200 * 1024;   // larger files are cut at this size (flagged truncated)
const MAX_FILE = 5 * 1024 * 1024; // above this nothing is read at all

// Matched against the repo-relative path (forward slashes, lower-cased).
const DENY_SEGMENTS = new Set(['.git', '.keys', 'node_modules', '.ssh']);
const DENY_PREFIXES = ['office/data/', 'company/pricing-internal.json'];
const DENY_NAME = /^(\.env(\..*)?|.*\.(pem|key|p12|pfx|crt|enc)|id_(rsa|dsa|ecdsa|ed25519)|.*\.keystore|\.npmrc|\.netrc|credentials(\..*)?|.*secret.*|.*token.*\.(json|txt))$/i;

function deniedRel(rel) {
  const r = rel.split(path.sep).join('/').toLowerCase();
  const parts = r.split('/').filter(Boolean);
  if (!parts.length) return true;
  if (parts.some((p) => DENY_SEGMENTS.has(p))) return true;
  if (DENY_PREFIXES.some((p) => r === p.replace(/\/$/, '') || r.startsWith(p))) return true;
  return DENY_NAME.test(parts[parts.length - 1]);
}

// -> { code, body } ; body is { path, size, truncated, text } on success, { errors } otherwise
function previewFile(root, input) {
  if (typeof input !== 'string' || !input || input.length > 500 || input.includes('\0')) return { code: 400, body: { errors: ['bad path'] } };
  let base;
  try { base = fs.realpathSync(root); } catch { return { code: 500, body: { errors: ['no root'] } }; }
  const cand = path.isAbsolute(input) ? input : path.resolve(base, input);
  const lex = path.resolve(cand); // outside the repo by spelling: refuse before touching the disk (no existence leak, same answer on every OS)
  if (lex !== base && !lex.startsWith(base + path.sep) && !fs.existsSync(cand)) return { code: 403, body: { errors: ['outside the project'] } };
  let real;
  try { real = fs.realpathSync(cand); } catch { return { code: 404, body: { errors: ['not found'] } }; }
  if (real !== base && !real.startsWith(base + path.sep)) return { code: 403, body: { errors: ['outside the project'] } };
  const rel = path.relative(base, real);
  // judge the requested spelling too: a symlink must not launder a denied name into an allowed one
  let relReq = rel; try { relReq = path.relative(base, path.resolve(base, input)); } catch { /* same */ }
  if (deniedRel(rel) || (!relReq.startsWith('..') && deniedRel(relReq))) return { code: 403, body: { errors: ['not allowed'] } };
  let st; try { st = fs.statSync(real); } catch { return { code: 404, body: { errors: ['not found'] } }; }
  if (!st.isFile()) return { code: 400, body: { errors: ['not a file'] } };
  if (st.size > MAX_FILE) return { code: 413, body: { errors: ['file too large'] } };
  let buf;
  try { const fd = fs.openSync(real, 'r'); try { buf = Buffer.alloc(Math.min(st.size, MAX_BYTES)); fs.readSync(fd, buf, 0, buf.length, 0); } finally { fs.closeSync(fd); } } catch { return { code: 500, body: { errors: ['read failed'] } }; }
  if (buf.includes(0)) return { code: 415, body: { errors: ['binary file'] } };
  return { code: 200, body: { path: rel.split(path.sep).join('/'), size: st.size, truncated: st.size > MAX_BYTES, text: buf.toString('utf-8') } };
}

module.exports = { previewFile, deniedRel, MAX_BYTES };
