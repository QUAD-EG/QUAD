'use strict';
// Chat upgrade: stream-json parsing, live SSE (delta/tool/done), stop, regenerate, safe uploads, NVIDIA streaming.
// The server runs as a COPY in a temp folder with a stub `claude` (CLAUDE_BIN); nothing touches the real data or network.
process.env.QUAD_ALLOW_PLAIN_TOKENS = '1';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { createStreamParser, createActionsFilter } = require('../streamparse.js');
const { createProviders } = require('../providers.js');

const SRC = path.join(__dirname, '..');
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function req(port, method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body));
    const h = { ...headers }; if (data !== undefined) { h['Content-Type'] = h['Content-Type'] || 'application/json'; h['Content-Length'] = Buffer.byteLength(data); }
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: h }, (res) => {
      const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(c) }));
    });
    r.on('error', reject); r.end(data);
  });
}
const json = (r) => JSON.parse(r.body.toString('utf8'));
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);

// ---- stub claude: NDJSON like `claude -p --output-format stream-json --verbose --include-partial-messages`
const STUB = `
let prompt = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', (c) => { prompt += c; });
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const delta = (t) => out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } } });
process.stdin.on('end', () => {
  out({ type: 'system', subtype: 'init' });
  out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: 'SECRET-PATH' } } } });
  delta('مرحبا ');
  const lastOwner = prompt.split('\\n').filter((l) => l.startsWith('owner:')).pop() || '';
  if (/SLOWSTREAM/.test(lastOwner)) { delta('جزء أول'); setInterval(() => {}, 1000); return; }
  delta('بالعالم');
  out({ type: 'result', subtype: 'success', is_error: false, result: 'مرحبا بالعالم', usage: { input_tokens: 3, output_tokens: 4 } });
});
`;
function makeStub(dir) {
  const js = path.join(dir, 'stub-claude.js'); fs.writeFileSync(js, STUB);
  if (process.platform === 'win32') { const cmd = path.join(dir, 'claude.cmd'); fs.writeFileSync(cmd, `@echo off\r\n"${process.execPath}" "${js}" %*\r\n`); return cmd; }
  const sh = path.join(dir, 'claude'); fs.writeFileSync(sh, `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`, { mode: 0o755 }); return sh;
}

async function startServer(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-chatup-'));
  const off = path.join(root, 'office'); fs.mkdirSync(path.join(off, 'static'), { recursive: true });
  for (const f of fs.readdirSync(SRC)) if (f.endsWith('.js') || f.endsWith('.json')) fs.copyFileSync(path.join(SRC, f), path.join(off, f));
  fs.writeFileSync(path.join(off, 'static', 'index.html'), '<!doctype html><title>stub</title>');
  fs.mkdirSync(path.join(root, 'company')); fs.writeFileSync(path.join(root, 'company', 'pricing.json'), '{}');
  const bin = makeStub(root);
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(off, 'server.js'), '--port', String(port)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CLAUDE_BIN: bin, QUAD_NO_TUNNEL: '1' } });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  t.after(() => { child.kill(); });
  for (let i = 0; i < 100 && !/Serving on/.test(log) && child.exitCode === null; i++) await sleep(50);
  assert.match(log, /Serving on/, log);
  return { port, root };
}

// SSE client that records named events
function sse(port, ch) {
  const events = []; let buf = '';
  const r = http.get({ host: '127.0.0.1', port, path: `/api/chat/${ch}/stream` }, (res) => {
    res.setEncoding('utf8');
    res.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n\n')) >= 0) { const f = buf.slice(0, i); buf = buf.slice(i + 2); const ev = /^event: (.+)$/m.exec(f), d = /^data: (.+)$/m.exec(f); if (ev && d) events.push({ event: ev[1], data: JSON.parse(d[1]) }); } });
  });
  r.on('error', () => {});
  const waitFor = async (pred, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const f = events.find(pred); if (f) return f; await sleep(40); } throw new Error('timeout waiting for SSE event; got ' + JSON.stringify(events.map((e) => e.event))); };
  return { events, waitFor, close: () => r.destroy() };
}

test('stream-json parser: deltas across chunk splits, tool names only, result, actions block hidden', () => {
  const lines = [
    JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', id: 'a', name: 'WebSearch', input: { q: 'SECRET' } } } }),
    JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'أهلا ' } } }),
    JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'يا عمرو' } } }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'WebSearch', input: {} }, { type: 'text', text: 'أهلا يا عمرو' }] } }),
    'not json at all',
    JSON.stringify({ type: 'result', result: 'أهلا يا عمرو', usage: { input_tokens: 1, output_tokens: 2 } }),
  ].join('\n') + '\n';
  const g2 = []; const p2 = createStreamParser((e) => g2.push(e)); const mid = lines.indexOf('يا') + 1;
  p2.push(lines.slice(0, mid)); p2.push(lines.slice(mid));
  const r = p2.end();
  assert.deepEqual(g2, [{ type: 'tool', tool: 'WebSearch' }, { type: 'delta', text: 'أهلا ' }, { type: 'delta', text: 'يا عمرو' }]);
  assert.equal(r.result.result, 'أهلا يا عمرو'); assert.equal(r.text, 'أهلا يا عمرو');
  assert.ok(!JSON.stringify(g2).includes('SECRET'), 'tool input must never be emitted');
  // without partial events, whole assistant messages become deltas
  const g3 = []; const p3 = createStreamParser((e) => g3.push(e));
  p3.push(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'كامل' }] } }) + '\n'); p3.end();
  assert.deepEqual(g3, [{ type: 'delta', text: 'كامل' }]);
  // actions block never reaches the live bubble, even when the marker is split across deltas
  const shown = []; const f = createActionsFilter((e) => shown.push(e.text));
  for (const t of ['رد قصير\n``', '`acti', 'ons\n[{"type":"x"}]\n```']) f({ type: 'delta', text: t });
  assert.equal(shown.join(''), 'رد قصير\n');
});

test('live chat: SSE delta/tool/done, message persisted, regenerate replaces the reply, stop keeps the partial', async (t) => {
  const { port } = await startServer(t);
  const es = sse(port, 'manager'); t.after(() => es.close());
  await es.waitFor((e) => e.event === 'chat');

  assert.equal((await req(port, 'POST', '/api/chat/manager', { text: 'اهلا' })).status, 200);
  const tool = await es.waitFor((e) => e.event === 'tool');
  assert.deepEqual(Object.keys(tool.data).sort(), ['id', 'tool']); assert.equal(tool.data.tool, 'Read');
  const done = await es.waitFor((e) => e.event === 'done');
  const text = es.events.filter((e) => e.event === 'delta' && e.data.id === done.data.id).map((e) => e.data.text).join('');
  assert.equal(text, 'مرحبا بالعالم');
  assert.equal(done.data.msg.text, 'مرحبا بالعالم');
  assert.ok(!JSON.stringify(es.events).includes('SECRET-PATH'));
  let msgs = json(await req(port, 'GET', '/api/chat/manager'));
  assert.deepEqual(msgs.map((m) => m.from), ['owner', 'orchestrator']); // persisted exactly once

  // regenerate: the old agent reply is dropped and a fresh one streamed
  const before = es.events.filter((e) => e.event === 'done').length;
  assert.deepEqual(json(await req(port, 'POST', '/api/chat/manager/regenerate', '{}')), { ok: true });
  await es.waitFor((e) => e.event === 'done' && es.events.filter((x) => x.event === 'done').length > before);
  msgs = json(await req(port, 'GET', '/api/chat/manager'));
  assert.deepEqual(msgs.map((m) => m.from), ['owner', 'orchestrator']);
  assert.equal((await req(port, 'POST', '/api/chat/nope/regenerate', '{}')).status, 404);

  // stop: partial text is kept, a done event (stopped) is emitted, nothing hangs
  await req(port, 'POST', '/api/chat/manager', { text: 'SLOWSTREAM please' });
  await es.waitFor((e) => e.event === 'delta' && /جزء/.test(e.data.text));
  const stopped = json(await req(port, 'POST', '/api/chat/manager/stop', '{}')); assert.equal(stopped.stopped, true);
  const d2 = await es.waitFor((e) => e.event === 'done' && e.data.stopped === true);
  assert.match(d2.data.msg.text, /مرحبا جزء أول/);
  assert.equal(json(await req(port, 'POST', '/api/chat/manager/stop', '{}')).stopped, false); // nothing running any more
  // the queue is free again: the next message is answered normally
  await req(port, 'POST', '/api/chat/manager', { text: 'تاني' });
  await es.waitFor((e) => e.event === 'done' && e.data.stopped === false && e.data.msg && e.data.msg.text === 'مرحبا بالعالم' && es.events.filter((x) => x.event === 'done').length >= 4);
});

test('uploads: allowlist, traversal, size, nosniff, per-message limit, text injected as untrusted', async (t) => {
  const { port, root } = await startServer(t);
  const up = (name, buf, extra = {}) => req(port, 'POST', '/api/chat/manager/upload', { name, mime: 'x/y', dataBase64: Buffer.from(buf).toString('base64'), ...extra });
  for (const bad of ['a.svg', 'a.html', 'a.htm', 'a.exe', 'a.bat', 'a.cmd', 'a.ps1', 'a.vbs', 'noext', 'a.txt.exe']) assert.equal((await up(bad, 'hello')).status, 415, bad);
  for (const bad of ['../evil.txt', '..\\evil.txt', 'a/b.txt', 'x\0.txt']) assert.equal((await up(bad, 'hello')).status, 400, bad);
  assert.equal((await up('fake.png', 'not a png')).status, 415);          // content must match the type
  assert.equal((await up('bin.txt', Buffer.from([65, 0, 66]))).status, 415);
  const big = await req(port, 'POST', '/api/chat/manager/upload', { name: 'big.txt', mime: 'text/plain', dataBase64: Buffer.alloc(5 * 1024 * 1024 + 1, 97).toString('base64') });
  assert.equal(big.status, 413);
  assert.equal((await req(port, 'POST', '/api/chat/nope/upload', { name: 'a.txt', dataBase64: 'aGk=' })).status, 404);

  const png = await up('pic one!.png', PNG); assert.equal(png.status, 200);
  const pj = json(png); assert.match(pj.file, /^[0-9a-f]{32}-pic_one_\.png$/); assert.equal(pj.mime, 'image/png');
  const txt = await up('notes.txt', 'سطر عربي\n<script>alert(1)</script>'); assert.equal(txt.status, 200);
  const tj = json(txt);
  assert.ok(fs.existsSync(path.join(root, 'office', 'data', 'uploads', 'manager', tj.file)));

  const g1 = await req(port, 'GET', `/api/chat/uploads/manager/${tj.file}`);
  assert.equal(g1.status, 200); assert.equal(g1.headers['x-content-type-options'], 'nosniff');
  assert.match(g1.headers['content-type'], /^text\/plain/); assert.match(g1.headers['content-disposition'], /^attachment/);
  assert.equal(g1.headers['cache-control'], 'no-store'); assert.match(g1.body.toString('utf8'), /سطر عربي/);
  const g2 = await req(port, 'GET', `/api/chat/uploads/manager/${pj.file}`);
  assert.equal(g2.status, 200); assert.equal(g2.headers['content-type'], 'image/png'); assert.equal(g2.headers['x-content-type-options'], 'nosniff'); assert.ok(!g2.headers['content-disposition']);
  assert.deepEqual(g2.body, PNG);
  for (const p of [`/api/chat/uploads/manager/..%2f..%2fchat%2fmanager.jsonl`, `/api/chat/uploads/manager/${tj.file.replace(/^./, 'z')}`, `/api/chat/uploads/team/${tj.file}`, `/api/chat/uploads/..%2fmanager/${tj.file}`, '/api/chat/uploads/manager/x']) assert.equal((await req(port, 'GET', p)).status, 404, p);
  assert.equal((await req(port, 'POST', '/api/chat/manager/upload', '{}', { 'Content-Type': 'text/plain' })).status, 415);

  // attachments on a message: validated, stored, max 3, unknown files refused
  const att = (j) => ({ file: j.file, name: j.name, mime: j.mime });
  assert.equal((await req(port, 'POST', '/api/chat/manager', { text: 'x', attachments: [att(pj), att(tj), att(tj), att(tj)] })).status, 400);
  assert.equal((await req(port, 'POST', '/api/chat/manager', { text: 'x', attachments: [{ file: '0'.repeat(32) + '-a.txt', name: 'a.txt', mime: 'text/plain' }] })).status, 400);
  assert.equal((await req(port, 'POST', '/api/chat/manager', { text: 'x', attachments: [{ file: '../../x', name: 'x' }] })).status, 400);
  const ok = await req(port, 'POST', '/api/chat/manager', { text: 'شوف الملفات', attachments: [att(pj), att(tj)] });
  assert.equal(ok.status, 200); assert.equal(json(ok).attachments.length, 2);
  const saved = json(await req(port, 'GET', '/api/chat/manager'))[0];
  assert.equal(saved.attachments[1].file, tj.file);
});

test('NVIDIA streaming: SSE data lines become deltas, [DONE] ends, stop returns the partial', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-nv-'));
  const seen = [];
  const srv = http.createServer((rq, rs) => {
    let b = ''; rq.on('data', (c) => { b += c; });
    rq.on('end', () => {
      const body = JSON.parse(b); seen.push(body);
      if (!body.stream) { rs.writeHead(200, { 'Content-Type': 'application/json' }); return rs.end(JSON.stringify({ choices: [{ message: { content: 'plain' } }] })); }
      rs.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const send = (o) => rs.write('data: ' + (typeof o === 'string' ? o : JSON.stringify(o)) + '\n\n');
      send({ choices: [{ delta: { role: 'assistant' } }] });
      send({ choices: [{ delta: { content: 'أهلا ' } }] });
      if (/HANG/.test(body.messages[body.messages.length - 1].content)) return; // never finishes
      rs.write('data: {"choices":[{"delta":{"content":"ب'); setTimeout(() => { rs.write('العالم"}}]}\n\n'); send({ choices: [{ delta: {} }], usage: { total_tokens: 9 } }); send('[DONE]'); rs.end(); }, 30);
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => srv.close());
  const p = createProviders({ dataDir: dir, endpoint: `http://127.0.0.1:${srv.address().port}/v1/chat/completions`, lib: http });
  assert.equal(p.setKey('nvapi-testkey-123456').ok, true);
  const got = [];
  const r = await p.callNvidia({ model: 'meta/llama-3.3-70b-instruct', prompt: 'hi', onDelta: (e) => got.push(e) });
  assert.equal(r.ok, true); assert.equal(r.text, 'أهلا بالعالم'); assert.equal(r.tokens, 9);
  assert.deepEqual(got, [{ type: 'delta', text: 'أهلا ' }, { type: 'delta', text: 'بالعالم' }]);
  assert.equal(seen[0].stream, true);
  const r2 = await p.callNvidia({ model: 'meta/llama-3.3-70b-instruct', prompt: 'hi' });   // no onDelta: unchanged non-stream call
  assert.equal(r2.text, 'plain'); assert.equal(seen[1].stream, false);
  const ac = new AbortController(); const got2 = [];
  const pr = p.callNvidia({ model: 'meta/llama-3.3-70b-instruct', prompt: 'HANG', onDelta: (e) => { got2.push(e); ac.abort(); }, signal: ac.signal });
  const r3 = await pr; assert.equal(r3.stopped, true); assert.equal(r3.text, 'أهلا ');
});
