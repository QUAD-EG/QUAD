'use strict';
// Zero-dependency JSON API: GET /health, GET /items, POST /items {name}. Reads PORT/HOST from the environment.
const http = require('http');
const path = require('path');
const { openDb } = require('./db.js');

function createApp(db) {
  return http.createServer((req, res) => {
    const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(body)); };
    const url = req.url.split('?')[0];
    if (req.method === 'GET' && url === '/health') return send(200, { ok: true });
    if (req.method === 'GET' && url === '/items') return send(200, db.list());
    if (req.method === 'POST' && url === '/items') {
      const chunks = []; let n = 0;
      req.on('data', (c) => { n += c.length; if (n > 64 * 1024) { send(413, { error: 'too large' }); req.destroy(); } else chunks.push(c); });
      req.on('end', () => {
        if (res.writableEnded) return;
        let d; try { d = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(400, { error: 'invalid JSON' }); }
        const name = d && typeof d.name === 'string' ? d.name.trim() : '';
        if (name.length < 1 || name.length > 200) return send(400, { error: 'name must be 1 to 200 characters' });
        send(201, { id: db.add(name), name });
      });
      return;
    }
    send(404, { error: 'not found' });
  });
}
module.exports = { createApp };
if (require.main === module) {
  const db = openDb(process.env.DB_FILE || path.join(__dirname, 'data.db'));
  const port = Number(process.env.PORT) || 3000, host = process.env.HOST || '127.0.0.1';
  createApp(db).listen(port, host, () => console.log(`API on http://${host}:${port} (${db.kind})`));
}
