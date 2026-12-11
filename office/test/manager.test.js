'use strict';
// Run: node --test office/test   (the Claude run is stubbed; nothing here talks to a real model)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createManager, splitActions, parseJsonObj, FORBIDDEN_RE, END_RE, NEG_RE } = require('../manager.js');

function setup(answers) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-mgr-'));
  const DATA = path.join(root, 'data'), PROJECTS = path.join(root, 'projects');
  const chats = {}, team = [], calls = [];
  const mgr = createManager({
    DATA, PROJECTS, iso: () => '2026-12-08T10:00:00Z',
    runOnce: async (prompt, opts) => { calls.push({ prompt, opts }); const a = answers.shift(); return a === undefined ? { ok: false, err: 'no answer' } : a; },
    agentIds: () => ['backend', 'qa', 'orchestrator'],
    agentInfo: () => [{ id: 'backend', title: 'المبرمج' }, { id: 'qa', title: 'الجودة' }, { id: 'orchestrator', title: 'المدير' }],
    chatRead: (ch) => chats[ch] || [],
    chatAppend: (ch, from, text) => { (chats[ch] = chats[ch] || []).push({ from, text }); },
    say: (t) => team.push(t),
    projectList: () => [],
  });
  return { mgr, root, DATA, PROJECTS, chats, team, calls };
}
const ok = (text) => ({ ok: true, text });

test('splitActions extracts the last actions block and strips it', () => {
  const r = splitActions('تمام\n```actions\n[{"type":"post_team","text":"hi"}]\n```');
  assert.strictEqual(r.body, 'تمام');
  assert.strictEqual(r.actions.length, 1);
  assert.strictEqual(splitActions('x\n```actions\nnot json\n```').bad, true);
  assert.strictEqual(splitActions('plain').actions.length, 0);
});

test('forbidden work is refused and no project folder is made', async () => {
  const t = setup([]);
  assert.ok(FORBIDDEN_RE.test('build a forex signals bot'));
  assert.ok(FORBIDDEN_RE.test('منصة تداول'));
  const msg = await t.mgr.execAction({ type: 'create_project', request: 'forex trading bot for clients' });
  assert.match(msg, /^✖/);
  assert.strictEqual(fs.existsSync(t.PROJECTS), false);
});

test('manager chat: reply, create project, meeting, task, team post', async () => {
  const body = 'تمام يا فندم، هبدأ.\n```actions\n' + JSON.stringify([
    { type: 'create_project', title: 'عيادة', request: 'Website for a dental clinic with booking' },
    { type: 'create_meeting', title: 'تخطيط العيادة', attendees: ['backend', 'qa', 'nobody'] },
    { type: 'assign_task', owner: 'backend', task: 'API design', project: 'P-001', due: '2026-12-12' },
    { type: 'post_team', text: 'بدأنا مشروع جديد' },
    { type: 'rm_rf', path: '/' },
  ]) + '\n```';
  const t = setup([ok(body)]);
  t.chats.manager = [{ from: 'owner', text: 'ابدأ مشروع عيادة' }];
  assert.strictEqual(await t.mgr.replyManager('manager'), null);
  assert.strictEqual(t.calls[0].opts.tools.includes('WebSearch'), true);
  const msgs = t.chats.manager;
  assert.strictEqual(msgs[1].from, 'orchestrator');
  assert.strictEqual(msgs[1].text, 'تمام يا فندم، هبدأ.');
  assert.match(msgs[2].text, /P-001/);
  assert.match(msgs[3].text, /^✔/);
  assert.match(msgs[4].text, /^✔/);
  assert.match(msgs[5].text, /^✔/);
  assert.match(msgs[6].text, /^✖/); // unknown action rejected
  const dir = path.join(t.PROJECTS, 'P-001');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'input', 'request.txt'), 'utf-8').trim(), 'Website for a dental clinic with booking');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf-8')).state, 'queued');
  assert.deepStrictEqual(t.team, ['بدأنا مشروع جديد']);
  assert.strictEqual(t.mgr.listTasks().length, 1);
  const m = fs.readdirSync(path.join(t.DATA, 'meetings'));
  assert.strictEqual(m.length, 1);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(t.DATA, 'meetings', m[0]), 'utf-8')).attendees, ['backend', 'qa']);
  // second project gets P-002
  assert.strictEqual(t.mgr.nextProjectId(), 'P-002');
});

test('meeting: employees reply from the group, owner stays out of the replies, minutes close it', async () => {
  const t = setup([]);
  const { meeting } = t.mgr.createMeeting('تخطيط', ['backend', 'qa']);
  const ch = 'meet-' + meeting.id;
  t.chats[ch].push({ from: 'owner', text: 'نبدأ بإيه؟' });
  t.calls.length = 0;
  const answers = [
    ok('{"speakers":["backend","qa","intruder","owner"]}'), ok('نبدأ بالـ API'), ok('وأنا أجهز الاختبارات'),
    ok('{"summary":"اتفقنا نبدأ بالـ API","decisions":["نبدأ بالـ API"],"tasks":[{"owner":"backend","task":"تصميم الـ API","due":"2026-12-15"},{"owner":"ghost","task":"x"}]}'),
  ];
  const t2 = { ...t };
  // re-point the stub queue
  const runOnceAnswers = answers;
  const mgr = createManager({
    DATA: t.DATA, PROJECTS: t.PROJECTS, iso: () => '2026-12-08T10:00:00Z',
    runOnce: async () => runOnceAnswers.shift(),
    agentIds: () => ['backend', 'qa'], agentInfo: () => [{ id: 'backend', title: 'المبرمج' }, { id: 'qa', title: 'الجودة' }],
    chatRead: (c) => t.chats[c] || [], chatAppend: (c, f, x) => { (t.chats[c] = t.chats[c] || []).push({ from: f, text: x }); },
    say: () => {}, projectList: () => [], turnPauseMs: 0,
  });
  assert.strictEqual(await mgr.replyMeeting(meeting.id), null);
  const froms = t.chats[ch].map((m) => m.from);
  assert.deepStrictEqual(froms, ['system', 'owner', 'backend', 'qa']);
  const r = await mgr.endMeeting(meeting.id);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.meeting.status, 'closed');
  assert.deepStrictEqual(r.meeting.minutes.tasks, [{ owner: 'backend', task: 'تصميم الـ API', due: '2026-12-15' }]);
  assert.strictEqual(mgr.listTasks().length, 1);
  assert.strictEqual(t.chats[ch][t.chats[ch].length - 1].from, 'orchestrator');
  // closed meetings no longer produce replies
  assert.strictEqual(await mgr.replyMeeting(meeting.id), null);
  assert.strictEqual(t2.calls.length, 0);
});

test('failed Claude run is reported, nothing is written as a reply', async () => {
  const t = setup([{ ok: false, err: 'not logged in' }]);
  t.chats.manager = [{ from: 'owner', text: 'hi' }];
  assert.strictEqual(await t.mgr.replyManager('manager'), 'not logged in');
  assert.strictEqual(t.chats.manager.length, 1);
});

async function openMeet(t, text) {
  const r = t.mgr.createMeeting('خطة', ['backend', 'qa']);
  t.chats['meet-' + r.meeting.id] = [{ from: 'owner', text }];
  return r.meeting.id;
}

test('meeting: addressing one person lets only that person reply', async () => {
  const t = setup([ok('تمام')]);
  const id = await openMeet(t, 'backend قولي رأيك');
  await t.mgr.replyMeeting(id);
  const out = t.chats['meet-' + id].filter((m) => m.from !== 'owner');
  assert.deepStrictEqual(out.map((m) => m.from), ['backend']);
  assert.strictEqual(t.calls.length, 1); assert.match(t.calls[0].prompt, /You are backend/);
});

test('meeting: group question goes through the router; ids are deduped and limited to attendees', async () => {
  const t = setup([ok('{"speakers":["backend","qa","backend","ghost"]}'), ok('x'), ok('y')]);
  const id = await openMeet(t, 'يا جماعة رأيكم؟');
  await t.mgr.replyMeeting(id);
  assert.deepStrictEqual(t.chats['meet-' + id].filter((m) => m.from !== 'owner').map((m) => m.from), ['backend', 'qa']);
});

test('meeting: ending words close it and write minutes', async () => {
  const t = setup([ok(JSON.stringify({ summary: 'ملخص', decisions: ['قرار'], tasks: [{ owner: 'qa', task: 'اختبر', due: '2026-12-10' }] }))]);
  const id = await openMeet(t, 'تمام كده خلصنا الاجتماع');
  assert.ok(t.mgr.isEndWords('خلصنا الاجتماع'));
  await t.mgr.replyMeeting(id);
  const m = t.mgr.readMeeting(id);
  assert.strictEqual(m.status, 'closed');
  assert.strictEqual(m.minutes.tasks.length, 1);
});

test('meeting minutes merge into a new and an existing project', async () => {
  const t = setup([ok(JSON.stringify({ summary: 'ملخص', decisions: ['استخدم RTL'], tasks: [] }))]);
  const id = await openMeet(t, 'x');
  await t.mgr.endMeeting(id);
  const r = await t.mgr.execAction({ type: 'create_project', title: 'موقع', request: 'موقع عيادة', meeting: id });
  assert.match(r, /✔/);
  const dir = path.join(t.PROJECTS, 'P-001');
  assert.match(fs.readFileSync(path.join(dir, 'input', 'constraints.md'), 'utf-8'), /استخدم RTL/);
  assert.match(fs.readFileSync(path.join(dir, 'input', 'request.txt'), 'utf-8'), /استخدم RTL/);
  const r2 = await t.mgr.execAction({ type: 'add_constraints', project: 'P-001', meeting: id });
  assert.match(r2, /✔/);
});

test('employee chat runs actions with the same whitelist and screen', async () => {
  const t = setup([ok('حاضر\n```actions\n[{"type":"assign_task","owner":"qa","task":"t"},{"type":"create_project","request":"forex bot"}]\n```')]);
  t.chats.backend = [{ from: 'owner', text: 'كلّف qa' }];
  await t.mgr.replyManager('backend', { id: 'backend', title: 'المبرمج', body: '' });
  const out = t.chats.backend.map((m) => m.from + ':' + m.text);
  assert.ok(out.some((x) => x.startsWith('backend:حاضر')));
  assert.ok(out.some((x) => /✔ اتكلّف/.test(x)));
  assert.ok(out.some((x) => /ممنوع/.test(x)));
});

test('Arabic patterns are valid UTF-8 and match what they should', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'manager.js'), 'utf8');
  assert.ok(!src.includes('\ufffd'), 'no replacement characters in manager.js');
  for (const w of ['فوركس', 'تداول', 'كريبتو', 'كازينو', 'قمار', 'ربا', 'خمر', 'لحم خنزير', 'إباحي']) assert.ok(FORBIDDEN_RE.test('مشروع ' + w + ' للعميل'), w);
  assert.ok(!FORBIDDEN_RE.test('موقع عيادة أسنان'));
  for (const w of ['خلصنا الاجتماع', 'انهي الاجتماع', 'أنهي الاجتماع', 'إنهاء الاجتماع', 'اقفل الاجتماع', 'الاجتماع خلص', 'الاجتماع انتهى', 'end the meeting']) assert.ok(END_RE.test(w), w);
  assert.ok(!END_RE.test('ابدأ اجتماع جديد عن التصميم'));
  for (const w of ['لسه متخلصش', 'مش عايز أنهي الاجتماع', 'لا تنهي الاجتماع', "don't end the meeting"]) assert.ok(NEG_RE.test(w), w);
  assert.ok(!NEG_RE.test('خلصنا الاجتماع شكرا'));
});

test('parseJsonObj ignores braces in prose and prefers fenced JSON', () => {
  assert.deepStrictEqual(parseJsonObj('بص {كده} وبعدين ```json\n{"replies":[]}\n``` وكمان {تاني}'), { replies: [] });
  assert.deepStrictEqual(parseJsonObj('رد: استخدم {x} هنا. {"summary":"تمام","tasks":[]} خلص }', ['summary']), { summary: 'تمام', tasks: [] });
  assert.deepStrictEqual(parseJsonObj('{"a":"} {"}'), { a: '} {' });
  assert.strictEqual(parseJsonObj('no json {here'), null);
  assert.strictEqual(parseJsonObj('{"x":1}', ['replies']), null);
});

test('meeting speaker runs under its own role and agent model', async () => {
  const t = setup([ok('تمام')]);
  const { meeting } = t.mgr.createMeeting('x', ['backend']);
  t.chats['meet-' + meeting.id].push({ from: 'owner', text: 'قول رأيك يا backend' });
  t.calls.length = 0;
  assert.strictEqual(await t.mgr.replyMeeting(meeting.id), null);
  assert.strictEqual(t.calls[0].opts.role, 'backend');
  assert.strictEqual(t.calls[0].opts.model, 'haiku');
  assert.strictEqual(t.chats['meet-' + meeting.id].at(-1).text, 'تمام');
});

test('employee chat prompt has no skill actions; manager chat has them; models route', async () => {
  const t = setup([ok('تمام'), ok('تمام'), ok('تمام')]);
  await t.mgr.replyManager('backend', { id: 'backend', title: 'المبرمج', body: '' }, 'haiku');
  await t.mgr.replyManager('manager');
  await t.mgr.replyManager('backend', { id: 'backend', title: 'المبرمج', body: '' }, 'sonnet');
  assert.ok(!/install_skill|remove_skill/.test(t.calls[0].prompt));
  assert.ok(/install_skill/.test(t.calls[1].prompt));
  assert.deepStrictEqual(t.calls.map((c) => c.opts.model), ['haiku', 'sonnet', 'sonnet']);
});

test('endMeeting caps the history it sends to the model', async () => {
  const t = setup([ok(JSON.stringify({ summary: 's', decisions: [], tasks: [] }))]);
  const { meeting } = t.mgr.createMeeting('long', ['backend']);
  const ch = 'meet-' + meeting.id;
  for (let i = 0; i < 400; i++) t.chats[ch].push({ from: i % 2 ? 'backend' : 'owner', text: 'رسالة رقم ' + i + ' ' + 'ي'.repeat(3000) });
  t.calls.length = 0;
  const r = await t.mgr.endMeeting(meeting.id);
  assert.ok(r.ok);
  const p = t.calls[0].prompt;
  assert.strictEqual(t.calls[0].opts.model, 'sonnet');
  assert.ok(p.length < 100000, 'prompt length ' + p.length);
  assert.ok(p.includes('رسالة رقم 399') && !p.includes('رسالة رقم 100 '));
  assert.ok(/Summary of 341 earlier messages/.test(p));
});
