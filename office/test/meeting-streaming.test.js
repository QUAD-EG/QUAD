'use strict';
// Turn-by-turn group chats (team + meet-<id>): speaker routing, sequential streaming, stop mid-round, per-agent providers, no price leak.
// Unit part: createManager with a stubbed runOnce. E2E part: a real server copy with a stub `claude` (CLAUDE_BIN); no network.
process.env.QUAD_ALLOW_PLAIN_TOKENS = '1';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { createManager } = require('../manager.js');
const { createActionsFilter } = require('../streamparse.js');

const SRC = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });

// ---------- unit: manager.replyGroup ----------
function setup(runOnce, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-grp-'));
  const chats = {}; const events = [];
  const mgr = createManager({
    DATA: path.join(root, 'data'), PROJECTS: path.join(root, 'projects'), iso: () => '2026-12-11T10:00:00Z',
    runOnce, agentIds: () => ['backend', 'qa', 'finance', 'orchestrator'],
    agentInfo: () => [{ id: 'backend', title: 'المبرمج' }, { id: 'qa', title: 'الجودة' }, { id: 'finance', title: 'المحاسب' }, { id: 'orchestrator', title: 'المدير' }],
    chatRead: (ch) => chats[ch] || [], chatAppend: (ch, from, text) => { (chats[ch] = chats[ch] || []).push({ from, text, at: 't' + (chats[ch] || []).length }); },
    say: () => {}, projectList: () => [], agentModel: (r) => (r === 'qa' ? 'sonnet' : 'haiku'), turnPauseMs: 0, ...extra,
  });
  const io = (signal) => ({ signal, push: (e, d) => events.push({ e, d }), filter: (cb) => createActionsFilter(cb) });
  return { mgr, chats, events, io };
}
const streamer = (text) => async (prompt, o) => { if (o.onDelta) for (const w of text.split(' ')) o.onDelta({ type: 'delta', text: w + ' ' }); return { ok: true, text }; };

test('team: speakers answer one after another, the second reads the first, SSE lifecycle per speaker', async () => {
  const prompts = [];
  const t = setup(async (prompt, o) => {
    if (/SPEAKER ROUTER/.test(prompt)) return { ok: true, text: '{"speakers":["backend","qa","ghost","backend"]}' };
    prompts.push({ role: o.role, prompt, o });
    const txt = o.role === 'backend' ? 'ده رأي الباك إند الأول' : 'وانا الجودة شفت كلام الباك';
    if (o.onDelta) for (const w of txt.split(' ')) o.onDelta({ type: 'delta', text: w + ' ' });
    return { ok: true, text: txt };
  });
  t.chats.team = [{ from: 'owner', text: 'إيه رأيكم في الخطة؟', at: 'o' }];
  assert.equal(await t.mgr.replyGroup('team', t.io()), null);
  assert.deepEqual(t.chats.team.map((m) => m.from), ['owner', 'backend', 'qa']);        // router ids filtered + deduped, max 3
  assert.match(prompts[1].prompt, /ده رأي الباك إند الأول/);                              // speaker 2 saw speaker 1's saved reply
  assert.ok(!/ده رأي الباك إند الأول/.test(prompts[0].prompt));
  const seq = t.events.map((x) => x.e + ':' + (x.d.role || ''));
  assert.deepEqual([...new Set(seq.map((s) => s.split(':')[0]))], ['speaker', 'delta', 'done']);
  const order = seq.filter((s) => !s.startsWith('delta'));
  assert.deepEqual(order, ['speaker:backend', 'done:backend', 'speaker:qa', 'done:qa']);
  assert.ok(seq.indexOf('done:backend') < seq.indexOf('speaker:qa'));
  const d1 = t.events.find((x) => x.e === 'done'); assert.equal(d1.d.msg.text, 'ده رأي الباك إند الأول'); assert.equal(d1.d.turn, true);
  const ids = t.events.filter((x) => x.e === 'delta').map((x) => x.d.id); assert.equal(new Set(ids).size, 2);
  assert.equal(prompts[1].o.role, 'qa'); assert.equal(prompts[1].o.model, 'sonnet');   // per-agent model + role (provider routing happens in runOnce by role)
});

test('mention routing is deterministic (no router call), ordered by first mention, max 3', async () => {
  const calls = [];
  const t = setup(async (prompt, o) => { calls.push(prompt); return { ok: true, text: 'تمام' }; });
  t.chats.team = [{ from: 'owner', text: 'qa الأول وبعدين backend وبعدهم finance وorchestrator' }];
  await t.mgr.replyGroup('team', t.io());
  assert.ok(!calls.some((p) => /SPEAKER ROUTER/.test(p)));
  assert.deepEqual(t.chats.team.slice(1).map((m) => m.from), ['qa', 'backend', 'finance']);
});

test('meeting: only attendees speak; ending words close it; closed meeting stays silent', async () => {
  const t = setup(async (prompt) => (/MEETING MINUTES/.test(prompt) ? { ok: true, text: '{"summary":"s","decisions":[],"tasks":[]}' } : { ok: true, text: 'رد' }));
  const { meeting } = t.mgr.createMeeting('خطة', ['backend', 'qa']);
  const ch = 'meet-' + meeting.id;
  t.chats[ch].push({ from: 'owner', text: 'finance قولي رأيك' }); // not an attendee: nobody mapped, router default
  await t.mgr.replyGroup(ch, t.io());
  assert.ok(t.chats[ch].filter((m) => m.from !== 'owner' && m.from !== 'system').every((m) => ['backend', 'qa'].includes(m.from)));
  t.chats[ch].push({ from: 'owner', text: 'خلصنا الاجتماع' });
  await t.mgr.replyGroup(ch, t.io());
  assert.equal(t.mgr.readMeeting(meeting.id).status, 'closed');
  const n = t.chats[ch].length; await t.mgr.replyGroup(ch, t.io()); assert.equal(t.chats[ch].length, n);
});

test('stop mid-round: live speaker aborted (partial kept, actions dropped), later speakers never start', async () => {
  const ctrl = new AbortController(); const started = [];
  const t = setup(async (prompt, o) => {
    if (/SPEAKER ROUTER/.test(prompt)) return { ok: true, text: '{"speakers":["backend","qa"]}' };
    started.push(o.role);
    o.onDelta({ type: 'delta', text: 'جزء من الرد ' });
    await new Promise((r) => o.signal.addEventListener('abort', r, { once: true }));
    return { ok: true, text: 'جزء من الرد ```actions\n[{"type":"post_team","text":"x"}]', stopped: true };
  });
  t.chats.team = [{ from: 'owner', text: 'ابدأوا' }];
  const p = t.mgr.replyGroup('team', t.io(ctrl.signal));
  await sleep(30); ctrl.abort();
  assert.equal(await p, null);
  assert.deepEqual(started, ['backend']);
  assert.deepEqual(t.chats.team.map((m) => m.from), ['owner', 'backend']);              // no system line: the action did not run
  assert.equal(t.chats.team[1].text, 'جزء من الرد');
  // an already completed speaker is preserved when stop comes during the second one
  const c2 = new AbortController(); let n = 0;
  const t2 = setup(async (prompt, o) => {
    if (/SPEAKER ROUTER/.test(prompt)) return { ok: true, text: '{"speakers":["backend","qa"]}' };
    if (++n === 1) return { ok: true, text: 'خلصت' };
    await new Promise((r) => o.signal.addEventListener('abort', r, { once: true })); return { ok: false, err: 'stopped', stopped: true };
  });
  t2.chats.team = [{ from: 'owner', text: 'يلا' }];
  const p2 = t2.mgr.replyGroup('team', t2.io(c2.signal)); await sleep(30); c2.abort(); await p2;
  assert.deepEqual(t2.chats.team.map((m) => m.from), ['owner', 'backend']);
});

test('no group speaker (finance included) gets secret mode; prompts never carry the pricing-internal path', async () => {
  const seen = [];
  const t = setup(async (prompt, o) => { if (/SPEAKER ROUTER/.test(prompt)) return { ok: true, text: '{"speakers":["finance","orchestrator"]}' }; seen.push({ prompt, o }); return { ok: true, text: 'تمام' }; });
  t.chats.team = [{ from: 'owner', text: 'كام السعر الداخلي؟' }];
  await t.mgr.replyGroup('team', t.io());
  assert.equal(seen.length, 2);
  for (const s of seen) { assert.equal(Boolean(s.o.secret), false); assert.ok(!/pricing-internal/i.test(s.prompt)); }
});

// ---------- e2e: real server + stub claude ----------
const STUB = `
const fs = require('fs'); let prompt = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', (c) => { prompt += c; });
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const delta = (t) => out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } } });
process.stdin.on('end', () => {
  const model = process.argv[process.argv.indexOf('--model') + 1];
  const router = /SPEAKER ROUTER/.test(prompt);
  const role = (/You are (\\w+) \\(/.exec(prompt) || [])[1] || 'router';
  fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ role, model, router, prompt }) + '\\n');
  const lastOwner = prompt.split('\\n').filter((l) => l.startsWith('owner:')).pop() || '';
  let text;
  if (router) text = JSON.stringify({ speakers: /ROUTE3/.test(prompt) ? ['backend', 'qa', 'database'] : ['backend', 'qa'] });
  else if (/SLOWFIRST/.test(lastOwner) && role === 'backend') { delta('بدأت أتكلم '); setInterval(() => {}, 1000); return; }
  else text = 'رد-' + role + (prompt.includes('رد-backend') && role !== 'backend' ? ' بعد-backend' : '');
  if (!process.argv.includes('stream-json')) { process.stdout.write(text); return; }
  out({ type: 'system', subtype: 'init' });
  for (const w of text.split(' ')) delta(w + ' ');
  out({ type: 'result', subtype: 'success', is_error: false, result: text, usage: { input_tokens: 1, output_tokens: 1 } });
});
`;
function makeStub(dir) {
  const js = path.join(dir, 'stub-claude.js'); fs.writeFileSync(js, STUB);
  if (process.platform === 'win32') { const cmd = path.join(dir, 'claude.cmd'); fs.writeFileSync(cmd, `@echo off\r\n"${process.execPath}" "${js}" %*\r\n`); return cmd; }
  const sh = path.join(dir, 'claude'); fs.writeFileSync(sh, `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`, { mode: 0o755 }); return sh;
}
function req(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} }, (res) => {
      const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, json: (() => { try { return JSON.parse(Buffer.concat(c).toString('utf8')); } catch { return null; } })() }));
    });
    r.on('error', reject); r.end(data);
  });
}
function sse(port, ch) {
  const events = []; let buf = '';
  const r = http.get({ host: '127.0.0.1', port, path: `/api/chat/${ch}/stream` }, (res) => {
    res.setEncoding('utf8');
    res.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n\n')) >= 0) { const f = buf.slice(0, i); buf = buf.slice(i + 2); const ev = /^event: (.+)$/m.exec(f), d = /^data: (.+)$/m.exec(f); if (ev && d) events.push({ event: ev[1], data: JSON.parse(d[1]) }); } });
  });
  r.on('error', () => {});
  const waitFor = async (pred, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const f = events.find(pred); if (f) return f; await sleep(40); } throw new Error('timeout; got ' + JSON.stringify(events.map((e) => e.event))); };
  return { events, waitFor, close: () => r.destroy() };
}
async function startServer(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-grpe2e-'));
  const off = path.join(root, 'office'); fs.mkdirSync(path.join(off, 'static'), { recursive: true });
  for (const f of fs.readdirSync(SRC)) if (f.endsWith('.js') || f.endsWith('.json')) fs.copyFileSync(path.join(SRC, f), path.join(off, f));
  fs.writeFileSync(path.join(off, 'static', 'index.html'), '<!doctype html><title>stub</title>');
  fs.mkdirSync(path.join(root, 'company')); fs.writeFileSync(path.join(root, 'company', 'pricing.json'), '{}');
  fs.writeFileSync(path.join(root, 'company', 'pricing-internal.json'), '{"secret":"SECRETFLOOR-9931"}');
  fs.mkdirSync(path.join(off, 'data'), { recursive: true });
  fs.writeFileSync(path.join(off, 'data', 'agent-providers.json'), JSON.stringify({ agents: { backend: { provider: 'claude', model: 'sonnet' }, qa: { provider: 'claude', model: 'haiku' }, database: { provider: 'nvidia', model: 'meta/llama-3.1-8b-instruct' } } }));
  const log = path.join(root, 'stub.log'); fs.writeFileSync(log, '');
  const bin = makeStub(root); const port = await freePort();
  const child = spawn(process.execPath, [path.join(off, 'server.js'), '--port', String(port)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CLAUDE_BIN: bin, QUAD_NO_TUNNEL: '1', STUB_LOG: log } });
  let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  t.after(() => { child.kill(); });
  for (let i = 0; i < 100 && !/Serving on/.test(out) && child.exitCode === null; i++) await sleep(50);
  assert.match(out, /Serving on/, out);
  const calls = () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { port, root, calls };
}

test('e2e team chat: router -> backend then qa, per-speaker speaker/delta/done, per-agent model, qa saw backend, no price leak', async (t) => {
  const { port, calls } = await startServer(t);
  const es = sse(port, 'team'); t.after(() => es.close());
  await es.waitFor((e) => e.event === 'chat');
  assert.equal((await req(port, 'POST', '/api/chat/team', { text: 'يا جماعة إيه الخطة؟' })).status, 200);
  await es.waitFor((e) => e.event === 'done' && e.data.round);
  const seq = es.events.filter((e) => ['speaker', 'delta', 'done'].includes(e.event)).map((e) => e.event + ':' + (e.data.role || 'round'));
  const collapsed = seq.filter((s, i) => i === 0 || s !== seq[i - 1]);
  assert.deepEqual(collapsed, ['speaker:backend', 'delta:backend', 'done:backend', 'speaker:qa', 'delta:qa', 'done:qa', 'done:round']);
  const msgs = (await req(port, 'GET', '/api/chat/team')).json;
  assert.deepEqual(msgs.map((m) => m.from), ['owner', 'backend', 'qa']);
  assert.equal(msgs[1].text, 'رد-backend'); assert.equal(msgs[2].text, 'رد-qa بعد-backend');
  const c = calls(); const by = (r) => c.find((x) => x.role === r && !x.router);
  assert.equal(by('backend').model, 'sonnet'); assert.equal(by('qa').model, 'haiku'); assert.equal(c.find((x) => x.router).model, 'haiku');
  assert.ok(!c.some((x) => /SECRETFLOOR-9931|pricing-internal\.json" *:/.test(x.prompt)));
});

test('e2e stop mid-round: POST /stop aborts the live speaker, the queued one never starts', async (t) => {
  const { port, calls } = await startServer(t);
  const es = sse(port, 'team'); t.after(() => es.close());
  await es.waitFor((e) => e.event === 'chat');
  await req(port, 'POST', '/api/chat/team', { text: 'SLOWFIRST ابدأوا' });
  await es.waitFor((e) => e.event === 'delta' && e.data.role === 'backend' && /بدأت/.test(e.data.text));
  const st = await req(port, 'POST', '/api/chat/team/stop', {});
  assert.equal(st.json.stopped, true);
  const end = await es.waitFor((e) => e.event === 'done' && e.data.round);
  assert.equal(end.data.stopped, true);
  await sleep(600);
  assert.ok(!calls().some((x) => x.role === 'qa'), 'qa must not start after stop');
  assert.ok(!es.events.some((e) => e.event === 'speaker' && e.data.role === 'qa'));
  const msgs = (await req(port, 'GET', '/api/chat/team')).json;
  assert.deepEqual(msgs.map((m) => m.from), ['owner', 'backend']);
  assert.match(msgs[1].text, /بدأت/);
});

test('e2e meeting: sequential round, regenerate replaces the whole round, speaker with a provider that has no key falls back to Claude Haiku, stopped meeting chat', async (t) => {
  const { port, calls } = await startServer(t);
  const mt = (await req(port, 'POST', '/api/meetings', { title: 'خطة', attendees: ['backend', 'qa', 'database'] })).json;
  const ch = 'meet-' + mt.id;
  const es = sse(port, ch); t.after(() => es.close());
  await es.waitFor((e) => e.event === 'chat');
  await req(port, 'POST', '/api/chat/' + ch, { text: 'يا جماعة رأيكم؟' });
  await es.waitFor((e) => e.event === 'done' && e.data.round);
  let msgs = (await req(port, 'GET', '/api/chat/' + ch)).json.filter((m) => m.from !== 'system');
  assert.deepEqual(msgs.map((m) => m.from), ['owner', 'backend', 'qa']);
  // regenerate: last round dropped and produced again (2 more speaker turns)
  const rounds = es.events.filter((e) => e.event === 'done' && e.data.round).length;
  assert.equal((await req(port, 'POST', `/api/chat/${ch}/regenerate`, {})).status, 200);
  await es.waitFor((e) => e.event === 'done' && e.data.round && es.events.filter((x) => x.event === 'done' && x.data.round).length > rounds);
  msgs = (await req(port, 'GET', '/api/chat/' + ch)).json.filter((m) => m.from !== 'system');
  assert.deepEqual(msgs.map((m) => m.from), ['owner', 'backend', 'qa']);
  // provider routing inside one round: database is set to NVIDIA but has no key, so it falls back to Claude on the default model (Haiku), never an error
  await req(port, 'POST', '/api/chat/' + ch, { text: 'ROUTE3 كملوا' });
  await es.waitFor((e) => e.event === 'done' && e.data.role === 'database');
  const dbRun = calls().filter((x) => x.role === 'database').pop();
  assert.ok(dbRun, 'database ran'); assert.equal(dbRun.model, 'haiku');
  assert.ok(!calls().some((x) => /SECRETFLOOR-9931/.test(x.prompt)));
});
