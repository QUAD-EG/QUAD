'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { createMcpRegistry } = require('../mcp.js');
const guard = require('../guard.js');
const HL = require('../static/highlight.js');

const SRC = path.join(__dirname, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'quad-mcp-'));
const TOKEN = 'figd_SECRET_TOKEN_1234567890';

test('mcp registry: role scoping, files stay inside the data dir', () => {
  const dir = tmp(); const r = createMcpRegistry({ dataDir: dir, platform: 'linux' });
  assert.deepStrictEqual(r.configFor('qa'), null, 'nothing enabled -> no MCP flag');
  r.setToggles({ playwright: true, context7: true });
  const names = (role) => Object.keys(r.serversFor(role)).sort();
  assert.deepStrictEqual(names('qa'), ['playwright']);
  assert.deepStrictEqual(names('backend'), ['context7']);
  assert.deepStrictEqual(names('architecture'), ['context7']);
  assert.deepStrictEqual(names('uiux'), ['playwright']); // figma needs a token
  assert.deepStrictEqual(names('frontend'), ['context7']);
  assert.ok(r.setFigmaToken(TOKEN).ok);
  assert.deepStrictEqual(names('uiux'), ['figma', 'playwright']);
  assert.deepStrictEqual(names('frontend'), ['context7', 'figma']);
  for (const role of ['intake', 'finance', 'sales', 'account-manager', 'review', 'database', 'devops', 'monitoring', 'orchestrator']) {
    assert.strictEqual(r.configFor(role), null);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'mcp-' + role + '.json'), 'utf8')), { mcpServers: {} });
  }
  const c = r.configFor('qa'); assert.strictEqual(path.dirname(c.file), dir); assert.deepStrictEqual(c.names, ['playwright']);
  const cfg = JSON.parse(fs.readFileSync(c.file, 'utf8')).mcpServers.playwright;
  assert.deepStrictEqual(cfg.args.slice(0, 2), ['-y', '@playwright/mcp@0.0.87']);
  assert.ok(!JSON.stringify(cfg).includes(TOKEN));
  assert.ok(!fs.readdirSync(dir).some((f) => /^mcp-/.test(f) && fs.readFileSync(path.join(dir, f), 'utf8').includes(TOKEN)), 'token never written to mcp configs');
  assert.strictEqual(r.configFor('uiux').env.FIGMA_API_KEY, TOKEN);
  assert.ok(!/@latest/.test(JSON.stringify(cfg)));
  for (const f of fs.readdirSync(dir)) assert.ok(!f.includes('..'));
  assert.ok(!dir.startsWith(path.join(os.homedir(), '.claude')));
  r.setToggles({ playwright: false }); assert.deepStrictEqual(names('qa'), []);
  assert.strictEqual(r.setToggles({ evil: true }).ok, false);
  assert.strictEqual(r.setToggles({ playwright: 'yes' }).ok, false);
  assert.strictEqual(r.serversFor('../x').constructor, Object);
});

test('mcp registry: figma token masked, stored 0600, deletable', async () => {
  const dir = tmp(); const r = createMcpRegistry({ dataDir: dir, platform: 'linux', execFileImpl: (c, a, o, cb) => cb(new Error('absent')) });
  assert.strictEqual(r.setFigmaToken('x').ok, false);
  assert.ok(r.setFigmaToken(TOKEN).ok);
  const st = await r.status();
  assert.strictEqual(st.hasFigmaToken, true);
  assert.ok(!JSON.stringify(st).includes(TOKEN));
  assert.deepStrictEqual(st.availability, { npx: false, gh: false, sqlite3: false, psql: false });
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(path.join(dir, 'figma-token')).mode & 0o777, 0o600);
  assert.ok(r.deleteFigmaToken().ok); assert.strictEqual((await r.status()).hasFigmaToken, false);
});

const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });
function req(port, method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const h = Object.assign(body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}, headers);
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: h }, (res) => {
      const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(c) }));
    });
    r.on('error', reject); r.end(body);
  });
}

test('server: tools routes (local only writes) and the screenshot route', async (t) => {
  const root = tmp(), off = path.join(root, 'office');
  fs.mkdirSync(path.join(off, 'static'), { recursive: true });
  for (const f of fs.readdirSync(SRC)) if (f.endsWith('.js')) fs.copyFileSync(path.join(SRC, f), path.join(off, f));
  fs.copyFileSync(path.join(SRC, 'chat-settings.json'), path.join(off, 'chat-settings.json'));
  fs.writeFileSync(path.join(off, 'static', 'index.html'), '<!doctype html><title>stub</title>');
  fs.mkdirSync(path.join(root, 'company')); fs.writeFileSync(path.join(root, 'company', 'pricing.json'), '{}');
  const shots = path.join(root, 'projects', 'P-001', 'qa', 'screenshots'); fs.mkdirSync(shots, { recursive: true });
  const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
  fs.writeFileSync(path.join(shots, 'home-375.png'), PNG); fs.writeFileSync(path.join(shots, 'notes.txt'), 'x');
  fs.writeFileSync(path.join(root, 'projects', 'P-001', 'secret.png'), 'SECRET');
  try { fs.symlinkSync(path.join(root, 'projects', 'P-001', 'secret.png'), path.join(shots, 'link.png')); } catch { /* no symlinks (windows without rights) */ }
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(off, 'server.js'), '--port', String(port)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, QUAD_NO_TUNNEL: '1', QUAD_ALLOW_PLAIN_TOKENS: '1' } });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  t.after(() => { child.kill(); });
  for (let i = 0; i < 100 && !/Serving on/.test(log) && child.exitCode === null; i++) await new Promise((r) => setTimeout(r, 50));
  assert.match(log, /Serving on/);

  let r = await req(port, 'GET', '/api/tools/status');
  assert.strictEqual(r.status, 200); let j = JSON.parse(r.body);
  assert.strictEqual(j.toggles.playwright, false); assert.ok('npx' in j.availability && 'psql' in j.availability);
  r = await req(port, 'POST', '/api/tools/config', JSON.stringify({ playwright: true, figmaToken: TOKEN }));
  assert.strictEqual(r.status, 200); j = JSON.parse(r.body);
  assert.strictEqual(j.toggles.playwright, true); assert.strictEqual(j.hasFigmaToken, true);
  assert.ok(!r.body.toString().includes(TOKEN));
  assert.ok(!(await req(port, 'GET', '/api/tools/status')).body.toString().includes(TOKEN));
  assert.strictEqual((await req(port, 'POST', '/api/tools/config', JSON.stringify({ bogus: true }))).status, 400);
  // remote requests (foreign Host) never change anything
  for (const [m, p, b] of [['POST', '/api/tools/config', JSON.stringify({ playwright: false })], ['DELETE', '/api/tools/figma-token']]) {
    const x = await req(port, m, p, b, { Host: 'evil.example.com' });
    assert.ok([401, 403].includes(x.status), m + ' remote -> ' + x.status);
  }
  assert.strictEqual(JSON.parse((await req(port, 'GET', '/api/tools/status')).body).toggles.playwright, true);
  assert.strictEqual((await req(port, 'DELETE', '/api/tools/figma-token')).status, 200);
  assert.strictEqual(JSON.parse((await req(port, 'GET', '/api/tools/status')).body).hasFigmaToken, false);

  r = await req(port, 'GET', '/api/projects/P-001/screenshot/home-375.png');
  assert.strictEqual(r.status, 200); assert.strictEqual(r.headers['content-type'], 'image/png'); assert.strictEqual(r.headers['x-content-type-options'], 'nosniff');
  assert.deepStrictEqual(r.body, PNG);
  for (const bad of ['..%2Fsecret.png', '%2e%2e%2fsecret.png', '..%5Csecret.png', 'notes.txt', 'home-375.png%00.png', '.png', 'a/b.png']) {
    const x = await req(port, 'GET', '/api/projects/P-001/screenshot/' + bad);
    assert.ok([400, 404].includes(x.status) && !x.body.toString().includes('SECRET'), bad + ' -> ' + x.status);
  }
  if (fs.existsSync(path.join(shots, 'link.png'))) { const x = await req(port, 'GET', '/api/projects/P-001/screenshot/link.png'); assert.strictEqual(x.status, 404); }
  r = await req(port, 'GET', '/api/projects/P-001/screenshots');
  assert.deepStrictEqual(JSON.parse(r.body).files.filter((f) => f === 'home-375.png'), ['home-375.png']);
  assert.ok(!JSON.parse(r.body).files.includes('notes.txt'));
});

test('guard: sqlite3/psql arguments and the gated client repo commands', () => {
  const ok = (c, e = {}) => guard.check({ tool_name: 'Bash', tool_input: { command: c } }, Object.assign({ QUAD_GUARD_SHELL: '1' }, e));
  assert.strictEqual(ok('sqlite3 -readonly workspace/v.db .tables'), null);
  for (const c of ['sqlite3 -init a.sql x.db', 'sqlite3 workspace/app.db .schema']) assert.ok(ok(c), c);
  for (const c of ['sqlite3 x.db .shell id', 'sqlite3 x.db -cmd .shell', 'sqlite3 x.db .read evil.sql', 'psql -c drop', 'psql postgres://u@h/db', 'psql -h evil -f a.sql', 'psql -f database/migrations/001_init.sql']) assert.ok(ok(c), c);
  assert.strictEqual(ok('psql --version'), null);
  const gh = 'cd deliverable && git init && git add . && git -c user.name=QUAD -c user.email=quad@local commit -m init && gh repo create acme-site --private --source=. --push';
  assert.ok(ok(gh), 'blocked without the owner approval flag');
  assert.strictEqual(ok(gh, { QUAD_GUARD_GH: '1', QUAD_GUARD_GH_NAME: 'acme-site' }), null);
  assert.ok(ok(gh, { QUAD_GUARD_GH: '1', QUAD_GUARD_GH_NAME: 'other' }), 'name must match the approval');
  assert.ok(ok(gh.replace('cd deliverable && ', ''), { QUAD_GUARD_GH: '1' }), 'must start with cd deliverable');
  for (const c of ['gh repo create x --public --source=. --push', 'gh repo create x --private --source=/etc --push', 'gh auth token', 'gh api user', 'git push', 'git push origin main', 'git remote add o u']) assert.ok(ok(c, { QUAD_GUARD_GH: '1' }), c);
  assert.ok(ok('git push', { QUAD_GUARD_GH: '1' }) && ok('git init'));
});

test('highlight tokenizer: kinds, round trip, no HTML interpretation', () => {
  const src = 'const a = "x<b>"; // note\nlet n = 42; /* c */';
  const t = HL.tokenize(src, 'js');
  assert.strictEqual(t.map((k) => k.s).join(''), src);
  const kind = (s) => (t.find((k) => k.s === s) || {}).t;
  assert.strictEqual(kind('const'), 'kw'); assert.strictEqual(kind('"x<b>"'), 'str'); assert.strictEqual(kind('// note'), 'com'); assert.strictEqual(kind('42'), 'num'); assert.strictEqual(kind('/* c */'), 'com');
  assert.strictEqual(HL.tokenize('# hi\nx = 1', 'py')[0].t, 'com');
  assert.strictEqual(HL.tokenize('select 1 -- c', 'sql').slice(-1)[0].t, 'com');
  for (const s of ['"unterminated', '/* open', '`tpl', '\\', '']) assert.strictEqual(HL.tokenize(s, '').map((k) => k.s).join(''), s);
  const big = 'a'.repeat(30000); assert.strictEqual(HL.tokenize(big)[0].t, '');
  // DOM render uses text nodes + spans only
  const made = [];
  const doc = { createDocumentFragment: () => ({ kids: [], appendChild(c) { this.kids.push(c); } }), createTextNode: (s) => ({ text: s }), createElement: (n) => { const e = { n, set textContent(v) { this.text = v; }, appendChild() {} }; made.push(e); return e; } };
  const f = HL.render(doc, '<img onerror=x> if', 'js');
  assert.ok(f.kids.every((k) => k.text !== undefined) && made.every((e) => e.n === 'span' && !('innerHTML' in e)));
  for (const f of ['highlight.js', 'chat.js', 'tools.js']) assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(fs.readFileSync(path.join(SRC, 'static', f), 'utf8')), f);
  const css = fs.readFileSync(path.join(SRC, 'static', 'office.css'), 'utf8');
  for (const c of ['.tok-kw', '.tok-str', '.tok-com', '.tok-num']) assert.ok(css.includes(c));
  assert.ok(/نسخ الكود/.test(fs.readFileSync(path.join(SRC, 'static', 'chat.js'), 'utf8')));
});
