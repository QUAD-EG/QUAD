'use strict';
// Live preview (static + npm start, env isolation, stop/idle) and clean client export (no internal files).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createPreview } = require('../preview.js');
const { exportDeliverable } = require('../deliver.js');

const get = (url) => new Promise((res, rej) => { http.get(url, (r) => { const c = []; r.on('data', (d) => c.push(d)); r.on('end', () => res({ status: r.statusCode, body: Buffer.concat(c).toString(), headers: r.headers })); }).on('error', rej); });
const mkProjects = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-pv-')); fs.mkdirSync(path.join(d, 'P-001', 'workspace'), { recursive: true }); return d; };
const w = (f, t) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); };

test('static preview serves workspace read-only on 127.0.0.1:91xx, blocks traversal, stops cleanly', async () => {
  const P = mkProjects(); w(path.join(P, 'P-001', 'workspace', 'index.html'), '<h1>مرحبا</h1>'); w(path.join(P, 'P-001', 'workspace', '.env'), 'SECRET=1'); w(path.join(P, 'P-001', 'stage.json'), '{"x":1}');
  const pv = createPreview({ projectsDir: P });
  assert.strictEqual((await pv.start('../etc')).ok, false); assert.strictEqual((await pv.start('P-002')).ok, false);
  const r = await pv.start('P-001'); assert.ok(r.ok, JSON.stringify(r));
  assert.match(r.url, /^http:\/\/127\.0\.0\.1:91\d\d$/); assert.ok(r.port >= 9100 && r.port <= 9199);
  const home = await get(r.url + '/'); assert.strictEqual(home.status, 200); assert.match(home.body, /مرحبا/);
  assert.strictEqual((await get(r.url + '/.env')).status, 404);
  assert.strictEqual((await get(r.url + '/..%2f..%2fstage.json')).status, 404);
  assert.strictEqual((await get(r.url + '/%2e%2e/stage.json')).status, 404);
  const post = await new Promise((res) => { const q = http.request(r.url, { method: 'POST' }, (x) => res(x.statusCode)); q.end(); }); assert.strictEqual(post, 405);
  assert.strictEqual(pv.status('P-001').running, true);
  // only one preview at a time: a second project replaces the first
  w(path.join(P, 'P-002', 'workspace', 'index.html'), 'two'); const r2 = await pv.start('P-002'); assert.ok(r2.ok);
  assert.ok(r2.port !== r.port || (await get(r2.url + '/')).body === 'two', 'first preview replaced by the second');
  assert.strictEqual(pv.status('P-001').running, false);
  pv.stop(); await assert.rejects(get(r2.url + '/')); assert.strictEqual(pv.status().running, false);
});

test('workspace symlink escaping projects/ is refused; empty workspace refused', async () => {
  const P = mkProjects(); const out = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-out-')); w(path.join(out, 'index.html'), 'x');
  const pv = createPreview({ projectsDir: P });
  assert.strictEqual((await pv.start('P-001')).ok, false, 'empty');
  fs.rmSync(path.join(P, 'P-001', 'workspace'), { recursive: true });
  try { fs.symlinkSync(out, path.join(P, 'P-001', 'workspace'), 'junction'); } catch { return; }
  assert.strictEqual((await pv.start('P-001')).ok, false); assert.strictEqual(pv.hasWorkspace('P-001'), false);
});

test('npm start preview runs with a stripped environment (no secrets) and is killed on stop', async () => {
  const P = mkProjects(); const ws = path.join(P, 'P-001', 'workspace');
  w(path.join(ws, 'package.json'), JSON.stringify({ scripts: { start: 'node s.js' } }));
  w(path.join(ws, 's.js'), "require('http').createServer((q,r)=>{const e=process.env;r.end(JSON.stringify({sec:['NVIDIA_API_KEY','TELEGRAM_TOKEN','PAPERCLIP_TOKEN','GITHUB_TOKEN','MY_SECRET'].filter(k=>e[k]),port:e.PORT,host:e.HOST}));}).listen(+process.env.PORT,process.env.HOST);");
  const env = Object.assign({}, process.env, { NVIDIA_API_KEY: 'a', TELEGRAM_TOKEN: 'b', PAPERCLIP_TOKEN: 'c', GITHUB_TOKEN: 'd', MY_SECRET: 'e' });
  const pv = createPreview({ projectsDir: P, env });
  const ce = pv.cleanEnv({ PORT: '1' }); for (const k of ['NVIDIA_API_KEY', 'TELEGRAM_TOKEN', 'PAPERCLIP_TOKEN', 'GITHUB_TOKEN', 'MY_SECRET']) assert.ok(!(k in ce), k);
  const r = await pv.start('P-001'); assert.ok(r.ok, JSON.stringify(r)); assert.strictEqual(r.kind, 'node');
  const j = JSON.parse((await get(r.url + '/')).body);
  assert.deepStrictEqual(j.sec, []); assert.strictEqual(j.port, String(r.port)); assert.strictEqual(j.host, '127.0.0.1');
  pv.stop(); await new Promise((x) => setTimeout(x, 800));
  await assert.rejects(get(r.url + '/'), 'process tree must be dead');
});

test('preview auto-stops when idle', async () => {
  const P = mkProjects(); w(path.join(P, 'P-001', 'workspace', 'index.html'), 'x');
  const pv = createPreview({ projectsDir: P, idleMs: 150 }); const r = await pv.start('P-001'); assert.ok(r.ok);
  await new Promise((x) => setTimeout(x, 500)); assert.strictEqual(pv.status().running, false); await assert.rejects(get(r.url + '/'));
});

test('export copies only client files: no stage.json, log.md, intake, finance, pricing-internal, secrets, deps', () => {
  const P = mkProjects(); const pd = path.join(P, 'P-001'), ws = path.join(pd, 'workspace');
  w(path.join(ws, 'index.html'), 'ok'); w(path.join(ws, 'src', 'app.js'), 'ok'); w(path.join(ws, 'node_modules', 'x', 'i.js'), 'bad'); w(path.join(ws, '.git', 'HEAD'), 'bad');
  w(path.join(ws, '.env'), 'S=1'); w(path.join(ws, '.env.local'), 'S=1'); w(path.join(ws, 'app.db-wal'), 'bad'); w(path.join(ws, 'app.db'), 'ok');
  w(path.join(ws, 'stage.json'), '{}'); w(path.join(ws, 'log.md'), 'x'); w(path.join(ws, 'pricing-internal.json'), '{}'); w(path.join(ws, 'intake', 'brief.json'), '{}'); w(path.join(ws, 'finance', 'q.json'), '{}'); w(path.join(ws, 'office', 'data', 'telegram-token'), 'tok');
  w(path.join(pd, 'stage.json'), '{}'); w(path.join(pd, 'log.md'), 'x'); w(path.join(pd, 'finance', 'quote.json'), '{}'); w(path.join(pd, 'README-CLIENT.md'), '# hi');
  try { fs.symlinkSync(path.join(pd, 'log.md'), path.join(ws, 'link.md')); } catch { /* no symlink rights */ }
  const r = exportDeliverable(P, 'P-001'); assert.ok(r.ok, JSON.stringify(r));
  assert.strictEqual(r.path, 'projects/P-001/deliverable');
  const all = []; (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else all.push(path.relative(path.join(pd, 'deliverable'), f).split(path.sep).join('/')); } })(path.join(pd, 'deliverable'));
  assert.deepStrictEqual(all.sort(), ['README-CLIENT.md', 'app.db', 'index.html', 'src/app.js']);
  assert.strictEqual(r.filesCount, all.length);
  // re-export replaces atomically and leaves no temp folders
  w(path.join(ws, 'new.html'), 'n'); assert.ok(exportDeliverable(P, 'P-001').ok);
  assert.ok(fs.existsSync(path.join(pd, 'deliverable', 'new.html')));
  assert.deepStrictEqual(fs.readdirSync(pd).filter((n) => /tmp|old/.test(n)), []);
  assert.strictEqual(exportDeliverable(P, 'P-9').ok, false); assert.strictEqual(exportDeliverable(P, '../x').ok, false);
});
