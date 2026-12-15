'use strict';
// Monitor/breaker are wired to real runs: a stub `claude` (CLAUDE_BIN) answers an employee chat, the manager chat and a pipeline stage; nothing touches the network.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const SRC = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });
function req(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body); const h = data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {};
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: h }, (res) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => { const b = Buffer.concat(c).toString('utf8'); let j = null; try { j = JSON.parse(b); } catch { /* not json */ } resolve({ status: res.statusCode, body: b, json: j }); }); });
    r.on('error', reject); r.end(data);
  });
}
const STUB = `
let prompt = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', (c) => { prompt += c; });
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const delta = (t) => out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } } });
process.stdin.on('end', () => {
  out({ type: 'system', subtype: 'init' });
  const own = prompt.split('\\n').filter((l) => l.startsWith('owner:')).pop() || prompt;
  delta('stub line one\\n');
  if (/SLOWSTREAM/.test(own)) { delta('slow part\\n'); setInterval(() => {}, 1000); return; }
  if (/STEERTEST/.test(own) && /OWNER STEERING NOTE/.test(prompt)) delta('steer-received\\n');
  if (/FAILRUN/.test(own)) process.exit(3);
  delta('stub done\\n');
  out({ type: 'result', subtype: 'success', is_error: false, result: 'stub answer', usage: { input_tokens: 30, output_tokens: 12 }, total_cost_usd: 0.002 });
});
`;
function makeStub(dir) {
  const js = path.join(dir, 'stub-claude.js'); fs.writeFileSync(js, STUB);
  if (process.platform === 'win32') { const cmd = path.join(dir, 'claude.cmd'); fs.writeFileSync(cmd, `@echo off\r\n"${process.execPath}" "${js}" %*\r\n`); return cmd; }
  const sh = path.join(dir, 'claude'); fs.writeFileSync(sh, `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`, { mode: 0o755 }); return sh;
}
async function startServer(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-monwire-'));
  const off = path.join(root, 'office'); fs.mkdirSync(path.join(off, 'static'), { recursive: true });
  for (const f of fs.readdirSync(SRC)) if (f.endsWith('.js') || f.endsWith('.json')) fs.copyFileSync(path.join(SRC, f), path.join(off, f));
  fs.writeFileSync(path.join(off, 'static', 'index.html'), '<!doctype html><title>stub</title>');
  fs.mkdirSync(path.join(root, 'company')); fs.writeFileSync(path.join(root, 'company', 'pricing.json'), '{}');
  const bin = makeStub(root); const port = await freePort();
  const child = spawn(process.execPath, [path.join(off, 'server.js'), '--port', String(port)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CLAUDE_BIN: bin, QUAD_NO_TUNNEL: '1' } });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  t.after(() => { child.kill(); });
  for (let i = 0; i < 100 && !/Serving on/.test(log) && child.exitCode === null; i++) await sleep(50);
  assert.match(log, /Serving on/, log);
  return { port, root };
}
async function until(fn, ms = 15000) { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timeout waiting'); await sleep(80); } }
const agent = async (port, role) => ((await req(port, 'GET', '/api/monitor/agents')).json.agents.find((a) => a.role === role));

test('employee chat: live lines, snapshot on connect, stop, tokens, steering, breaker', async (t) => {
  const { port } = await startServer(t);
  // a slow employee chat run is visible live, including to a client that connects afterwards (snapshot)
  await req(port, 'POST', '/api/chat/backend', { text: 'SLOWSTREAM go' });
  await until(async () => (await agent(port, 'backend')).status === 'running');
  await until(async () => (await req(port, 'GET', '/api/monitor/backend/lines')).json.lines.some((l) => /slow part/.test(l.text)));
  const snap = await new Promise((resolve) => {
    let buf = ''; const r = http.get({ host: '127.0.0.1', port, path: '/api/monitor/stream' }, (res) => { res.setEncoding('utf8'); res.on('data', (c) => { buf += c; const m = /data: (\{"type":"snapshot".*)\n/.exec(buf); if (m) { r.destroy(); resolve(JSON.parse(m[1])); } }); });
  });
  assert.strictEqual(snap.agents.find((a) => a.role === 'backend').status, 'running', 'snapshot carries runs started before the client connected');
  // stop-now kills the child and the run ends as stopped (not a breaker failure)
  assert.strictEqual((await req(port, 'POST', '/api/monitor/backend/stop', {})).json.stopped, 1);
  await until(async () => (await agent(port, 'backend')).status === 'stopped');
  assert.strictEqual((await agent(port, 'backend')).breaker.failures, 0);
  // steering reaches the next run; tokens and cost are metered
  await req(port, 'POST', '/api/monitor/backend/steer', { note: 'be brief' });
  await req(port, 'POST', '/api/chat/backend', { text: 'STEERTEST hello' });
  const a = await until(async () => { const x = await agent(port, 'backend'); return x.status === 'done' && x; });
  assert.ok((await req(port, 'GET', '/api/monitor/backend/lines')).json.lines.some((l) => /steer-received/.test(l.text)), 'steering note was delivered to the employee');
  assert.strictEqual(a.last.tokensIn + a.last.tokensOut, 42); assert.ok(a.breaker.tokensToday >= 42 && a.breaker.usdToday > 0);
  // daily cap blocks the next run before the CLI starts
  await req(port, 'POST', '/api/monitor/backend/limits', { maxDailyTokens: 10, maxDailyUsd: 5 });
  await req(port, 'POST', '/api/chat/backend', { text: 'after cap' });
  await until(async () => /الميزانية/.test(JSON.stringify((await req(port, 'GET', '/api/chat/backend')).json)) || /الميزانية/.test(JSON.stringify((await req(port, 'GET', '/api/chat/backend/status')).json)));
  // the coordinator chat (/api/chat/coordinator, alias /api/chat/manager) is monitored too, under its own role
  await req(port, 'POST', '/api/chat/coordinator', { text: 'hi coordinator' });
  await until(async () => { const m = await agent(port, 'coordinator'); return m && m.status === 'done'; });
  // stop-after-step blocks the next employee run (qa), breaker trips after 3 real failures
  for (let i = 0; i < 3; i++) { await req(port, 'POST', '/api/chat/qa', { text: 'FAILRUN ' + i }); await until(async () => (await agent(port, 'qa')).breaker.failures >= i + 1); }
  assert.strictEqual((await agent(port, 'qa')).breaker.circuitOpen, true);
  await req(port, 'POST', '/api/monitor/qa/reset-breaker', {});
  assert.strictEqual((await agent(port, 'qa')).breaker.circuitOpen, false);
});

test('pipeline stage registers in the monitor and the breaker meters it', async (t) => {
  const { port } = await startServer(t);
  const r = await req(port, 'POST', '/api/projects/new', { request: 'Build a small landing page for a bakery', title: 'Bakery', startNow: true });
  assert.strictEqual(r.status, 200, r.body);
  const a = await until(async () => { const x = await agent(port, 'intake'); return x && x.last && x.last.status !== 'running' && x; });
  assert.ok(a.last.projectId, 'stage run carries the project'); assert.ok(a.breaker.tokensToday > 0, 'tokens metered for the stage');
  // lines are flushed asynchronously after the run ends; wait instead of racing (CI ubuntu flake)
  assert.ok(await until(async () => (await req(port, 'GET', '/api/monitor/intake/lines')).json.lines.some((l) => /stub line one/.test(l.text)), 5000), 'live lines recorded for the stage');
});
