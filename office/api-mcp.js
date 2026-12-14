'use strict';
// Tiny stdio MCP server (Node stdlib) that gives an employee GET-only access to ONE owner-approved REST API.
// Config comes from env set by office/connections.js: QUAD_API_BASE (https), QUAD_API_TOKEN, QUAD_API_HEADER, QUAD_API_NAME.
// Only api_get exists: no POST/PUT/DELETE, so an API can never send, publish or spend through an employee.
const https = require('https');
const cfg = () => ({ BASE: process.env.QUAD_API_BASE || '', TOKEN: process.env.QUAD_API_TOKEN || '', HEADER: process.env.QUAD_API_HEADER || 'Authorization' });
const NAME = process.env.QUAD_API_NAME || 'api', MAX = 200000;
const FORBIDDEN = /forex|فوركس|trading|تداول|crypto|casino|betting/i;

function buildUrl(p) {
  const base = new URL(cfg().BASE);
  if (base.protocol !== 'https:') throw new Error('base must be https');
  const rel = String(p || '').trim();
  if (/^[a-z]+:/i.test(rel) || rel.startsWith('//')) throw new Error('path must be relative to the API base');
  const root = base.pathname.endsWith('/') ? base.pathname : base.pathname + '/';
  const u = new URL(rel.replace(/^\/+/, ''), base.origin + root);
  if (u.hostname !== base.hostname || !u.pathname.startsWith(root)) throw new Error('path escapes the API base');
  if (FORBIDDEN.test(u.toString())) throw new Error('forbidden topic');
  return u;
}
function get(u) {
  const { TOKEN, HEADER } = cfg();
  return new Promise((resolve, reject) => {
    const headers = { 'User-Agent': 'quad-office', Accept: 'application/json, text/plain' };
    if (TOKEN) headers[HEADER] = HEADER.toLowerCase() === 'authorization' && !/^\w+\s/.test(TOKEN) ? 'Bearer ' + TOKEN : TOKEN;
    const req = https.get(u, { headers, timeout: 20000 }, (res) => {
      let n = 0; const chunks = [];
      res.on('data', (c) => { n += c.length; if (n <= MAX) chunks.push(c); });
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8'), truncated: n > MAX }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout'))); req.on('error', reject);
  });
}
const TOOL = { name: 'api_get', description: `GET request to the "${NAME}" API (read-only). Give a path relative to the API base, e.g. "items?limit=5".`, inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } };
async function handle(m) {
  if (m.method === 'initialize') return { protocolVersion: (m.params && m.params.protocolVersion) || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'quad-api', version: '1.0.0' } };
  if (m.method === 'tools/list') return { tools: [TOOL] };
  if (m.method === 'tools/call') {
    const p = m.params || {};
    if (p.name !== 'api_get') return { isError: true, content: [{ type: 'text', text: 'unknown tool' }] };
    try {
      const r = await get(buildUrl((p.arguments || {}).path));
      return { isError: r.status >= 400, content: [{ type: 'text', text: `HTTP ${r.status}${r.truncated ? ' (truncated)' : ''}\n${r.body}` }] };
    } catch (e) { return { isError: true, content: [{ type: 'text', text: 'request failed: ' + e.message }] }; }
  }
  if (m.method === 'ping') return {};
  return undefined;
}
if (require.main === module) {
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => {
    buf += c; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.id === undefined) continue; // notifications
      handle(m).then((result) => process.stdout.write(JSON.stringify(result === undefined ? { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'method not found' } } : { jsonrpc: '2.0', id: m.id, result }) + '\n'));
    }
  });
}
module.exports = { buildUrl, handle };
