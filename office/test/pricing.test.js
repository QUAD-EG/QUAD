'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const http = require('http');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { estimate, stripInternal, leaksInternal, validateInternal, migrate, INTERNAL_KEYS } = require('../pricing-calc.js');
const { check } = require('../guard.js');
const { STAGES, createPipeline, stripFloors } = require('../pipeline.js');

const ROOT = path.join(__dirname, '..', '..');
const rj = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf-8'));
const pub = rj('company/pricing.json'), internal = rj(fs.existsSync(path.join(ROOT, 'company', 'pricing-internal.json')) ? 'company/pricing-internal.json' : 'company/pricing-internal.example.json'); // CI clones only have the example
const AGENTS = path.join(ROOT, 'templates', 'roles');

test('JSON files are valid UTF-8 with intact Arabic', () => {
  for (const f of ['company/pricing.json', 'company/pricing-internal.example.json', 'company/pricing.defaults.json']) {
    const buf = fs.readFileSync(path.join(ROOT, f));
    assert.ok(!buf.includes(Buffer.from([0xef, 0xbf, 0xbd])), f + ' has replacement chars');
    JSON.parse(buf.toString('utf-8'));
  }
  assert.ok(/[؀-ۿ]/.test(pub.services[0].name_ar));
});

test('public pricing.json holds no internal numbers; the internal file holds them', () => {
  assert.strictEqual(leaksInternal(pub), false);
  const txt = JSON.stringify(pub);
  for (const k of INTERNAL_KEYS) assert.ok(!txt.includes(`"${k}"`), k + ' leaked into pricing.json');
  assert.ok(internal.min_price['landing-page'] > 0 && internal.min_estimate['erp-custom'] > 0);
  assert.ok(pub.services.every((s) => s.pricing_type !== 'custom'), 'custom replaced by estimate');
  assert.deepStrictEqual(pub.services.filter((s) => s.pricing_type === 'estimate').map((s) => s.id).sort(), ['erp-custom', 'saas-multi-tenant', 'system-integration-api']);
  assert.ok(pub.retainers.length >= 4 && pub.urgency.some((u) => u.percent === 35) && pub.risk.length >= 3);
  assert.deepStrictEqual(validateInternal(internal, pub), []);
  assert.deepStrictEqual(stripFloors(pub), pub);
});

test('stripFloors/stripInternal remove every internal key at any depth', () => {
  const dirty = { a: { min_price: 1, min_estimate: 2, x: [{ internal_cost_per_day: 3, retainer_costs: {}, keep: 4 }] }, target_margin_pct: 5 };
  for (const fn of [stripInternal, stripFloors]) assert.deepStrictEqual(fn(dirty), { a: { x: [{ keep: 4 }] } });
});

test('formula: base + extra units + add-ons, urgency/risk, then discount', () => {
  const r = estimate(pub, null, { service_id: 'landing-page', units: { screens: 3 }, urgency: 'rush', discount_pct: 10 });
  // 8000 + (3-1)*1200 = 10400; x1.35 = 14040; -10% = 12636
  assert.strictEqual(r.subtotal, 10400); assert.strictEqual(r.uplift, 3640); assert.strictEqual(r.price, 12636);
  assert.deepStrictEqual(r.warnings, []); assert.strictEqual(r.owner_view, undefined);
  const inc = estimate(pub, null, { service_id: 'landing-page', units: { screens: 1, 'extra-language': 1 } });
  assert.strictEqual(inc.price, 8000); // included units cost nothing
  const ad = estimate(pub, null, { service_id: 'landing-page', addons: [{ id: 'change-request-after-approval', qty: 2 }], risk: 'medium' });
  assert.strictEqual(ad.addons_total, 3000); assert.strictEqual(ad.price, Math.round(11000 * 1.1));
});

test('huge quantities are rejected instead of returning Infinity/null', () => {
  assert.throws(() => estimate(pub, null, { service_id: 'landing-page', units: { screens: 1e308 } }), /too large/);
});

test('estimate services return a range, never a final price; discount limits warn', () => {
  const r = estimate(pub, null, { service_id: 'saas-multi-tenant', units: { entities: 10 }, discount_pct: 12 });
  const svc = pub.services.find((s) => s.id === 'saas-multi-tenant');
  const base = 150000 + 2 * 900;
  assert.strictEqual(r.subtotal, base);
  assert.strictEqual(r.price, Math.round(base * 0.88));
  assert.strictEqual(r.min_estimate, Math.round(r.price * (1 - svc.range_pct / 100)));
  assert.strictEqual(r.max_estimate, Math.round(r.price * (1 + svc.range_pct / 100)));
  assert.ok(r.min_estimate < r.price && r.price < r.max_estimate);
  assert.ok(r.warnings.includes('discount_needs_owner_approval') && !r.warnings.includes('discount_over_total_cap'));
  assert.ok(estimate(pub, null, { service_id: 'landing-page', discount_pct: 20 }).warnings.includes('discount_over_total_cap'));
  assert.strictEqual(r.needs_approval, true);
});

test('owner view: floor check and margin come only from the internal file', () => {
  const r = estimate(pub, Object.assign({}, internal, { internal_cost_per_day: 1000 }), { service_id: 'landing-page', days: 5 });
  assert.strictEqual(r.owner_view.floor, 5000); assert.strictEqual(r.owner_view.above_floor, true);
  assert.strictEqual(r.owner_view.cost, 5000); assert.strictEqual(r.owner_view.margin_pct, 37.5);
  const low = estimate(pub, internal, { service_id: 'landing-page', discount_pct: 40 });
  assert.strictEqual(low.owner_view.above_floor, false); // 4800 < 5000 floor
  assert.strictEqual(estimate(pub, internal, { service_id: 'landing-page' }).owner_view.margin_pct, null); // cost per day unknown
});

test('bad input is rejected', () => {
  for (const bad of [{ service_id: 'nope' }, { service_id: 'landing-page', urgency: 'x' }, { service_id: 'landing-page', discount_pct: 101 }, { service_id: 'landing-page', units: { screens: -1 } }, { service_id: 'landing-page', addons: [{ id: 'nope' }] }])
    assert.throws(() => estimate(pub, null, bad));
  assert.ok(validateInternal({ min_price: { a: -1 } }, pub).length);
  assert.ok(validateInternal({ min_price: { 'landing-page': 99999999 } }, pub).length); // floor above the listed price
});

test('agents: only finance may read pricing-internal.json; sales and account-manager use the public list', () => {
  const dis = (id) => /^disallowedTools:\s*(.*)$/m.exec(fs.readFileSync(path.join(AGENTS, id + '.md'), 'utf-8'))[1];
  for (const f of fs.readdirSync(AGENTS)) {
    const id = f.slice(0, -3);
    if (id === 'finance') assert.ok(!dis(id).includes('pricing-internal'), 'finance must be allowed');
    else assert.ok(dis(id).includes('Read(**/pricing-internal.json)'), id + ' must deny the internal file');
  }
  for (const id of ['sales', 'account-manager']) {
    const t = fs.readFileSync(path.join(AGENTS, id + '.md'), 'utf-8');
    assert.ok(/pricing\.public\.json|catalog\.public\.json/.test(t), id);
    assert.ok(!/min_price\s*[:=]\s*\d/.test(t));
  }
  const fin = fs.readFileSync(path.join(AGENTS, 'finance.md'), 'utf-8');
  assert.ok(/pricing-internal\.json/.test(fin) && /owner-margin\.json/.test(fin) && /Urgency|urgency/.test(fin));
  assert.ok(/pricing-internal/.test(fs.readFileSync(path.join(AGENTS, 'sales.md'), 'utf-8')) === true); // sales is told never to read it
  for (const id of ['backend', 'frontend']) assert.ok(dis(id).split(/,\s*/).includes('PowerShell'), id + ' keeps PowerShell disallowed');
});

test('tech stack: architecture matrix covers every project type; stack skills exist and are short checklists', () => {
  const arch = fs.readFileSync(path.join(AGENTS, 'architecture.md'), 'utf-8');
  for (const s of pub.services) assert.ok(arch.includes('`' + s.id + '`'), s.id + ' missing from the tech matrix');
  for (const w of ['Flutter', 'PostgreSQL', 'FastAPI', 'Fastify', 'React', 'tsc --noEmit']) assert.ok(arch.includes(w), w);
  for (const k of ['typescript-node-backend', 'python-fastapi', 'postgres-migrations', 'mobile-flutter']) {
    const t = fs.readFileSync(path.join(ROOT, 'skills', k, 'SKILL.md'), 'utf-8');
    const n = t.split('\n').length;
    assert.ok(/^name: /m.test(t) && /^description: /m.test(t), k);
    assert.ok(n >= 15 && n <= 40, `${k} has ${n} lines`);
    assert.ok((t.match(/- \[ \]/g) || []).length >= 8, k + ' needs checklist items');
  }
  const cmds = fs.readFileSync(path.join(ROOT, 'office', 'shellrules.js'), 'utf-8');
  for (const c of ['flutter test', 'pytest', 'npx']) assert.ok(cmds.includes(c), c);
});

test('guard: Grep/Glob over a folder that holds a denied file is blocked; the secret copy is removed after finance', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-gg-'));
  fs.mkdirSync(path.join(root, 'company'), { recursive: true }); fs.writeFileSync(path.join(root, 'company', 'pricing-internal.json'), '{}');
  const env = { QUAD_GUARD_READ: path.join(root, 'company'), QUAD_GUARD_WRITE: path.join(root, 'company', 'sales'), QUAD_GUARD_DENY: path.join(root, 'company', 'pricing-internal.json') };
  for (const t of ['Grep', 'Glob']) assert.ok(check({ tool_name: t, tool_input: { pattern: 'min', path: path.join(root, 'company') }, cwd: path.join(root, 'company') }, env), t);
  assert.ok(check({ tool_name: 'Grep', tool_input: { pattern: 'x' }, cwd: path.join(root, 'company') }, env));
  fs.mkdirSync(path.join(root, 'company', 'sales'));
  assert.strictEqual(check({ tool_name: 'Grep', tool_input: { pattern: 'x', path: path.join(root, 'company', 'sales') } }, env), null);
});

test('guard blocks pricing-internal.json for non-finance employees, even via a symlink-free relative path', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-pg-'));
  fs.mkdirSync(path.join(root, 'company'), { recursive: true }); fs.mkdirSync(path.join(root, 'projects', 'P-001', 'input'), { recursive: true });
  const f = path.join(root, 'company', 'pricing-internal.json'); fs.writeFileSync(f, '{}');
  const env = { QUAD_GUARD_READ: [path.join(root, 'company'), path.join(root, 'projects', 'P-001')].join('|'), QUAD_GUARD_WRITE: path.join(root, 'company', 'sales'), QUAD_GUARD_DENY: [path.join(root, 'company', 'pricing.json'), f, path.join(root, 'projects', 'P-001', 'input', 'pricing-internal.json')].join('|') };
  assert.ok(check({ tool_name: 'Read', tool_input: { file_path: f } }, env));
  assert.ok(check({ tool_name: 'Read', tool_input: { file_path: 'company/../company/pricing-internal.json' }, cwd: root }, env));
  assert.ok(check({ tool_name: 'Grep', tool_input: { path: f, pattern: 'min' } }, env));
  assert.strictEqual(check({ tool_name: 'Read', tool_input: { file_path: path.join(root, 'company', 'catalog.public.json') } }, env), null);
});

test('pipeline: only finance gets input/pricing-internal.json and may read it; sales gets the public copy', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-pi-'));
  fs.mkdirSync(path.join(root, 'company'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'company', 'pricing.json'), path.join(root, 'company', 'pricing.json'));
  fs.copyFileSync(path.join(ROOT, 'company', 'pricing-internal.example.json'), path.join(root, 'company', 'pricing-internal.json'));
  const PROJECTS = path.join(root, 'projects'), pd = path.join(PROJECTS, 'P-001');
  fs.mkdirSync(path.join(pd, 'input'), { recursive: true });
  fs.writeFileSync(path.join(pd, 'input', 'request.txt'), 'موقع بسيط');
  fs.writeFileSync(path.join(pd, 'status.json'), JSON.stringify({ project_id: 'P-001', state: 'queued', stages: [], pending_approval: null }));
  fs.writeFileSync(path.join(pd, 'log.md'), '# P-001\n');
  const seen = {};
  const pl = createPipeline({
    PROJECTS, DATA: path.join(root, 'data'), iso: () => new Date().toISOString(), agentBody: (a) => 'You are ' + a, say() {}, chatAppend() {}, chatRead: () => [],
    forbidden: /$^/, pricingFile: path.join(root, 'company', 'pricing.json'),
    runAgent: async (prompt, o) => {
      const name = /المخرج المطلوب: \S*[\\/]([\w-]+)[\\/] \+ stage\.json/.exec(prompt)[1];
      seen[name] = { prompt, guard: o.guard };
      fs.mkdirSync(path.join(o.cwd, name), { recursive: true });
      fs.writeFileSync(path.join(o.cwd, name, 'stage.json'), JSON.stringify({ agent: name, status: name === 'intake' ? 'done' : 'needs_approval', summary_ar: 'x', approval_reason: 'q' }));
      return { ok: true, text: 'ok', tokens: 1 };
    },
  });
  assert.ok(pl.start('P-001').ok);
  for (let i = 0; i < 200 && pl.isRunning('P-001'); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(!fs.existsSync(path.join(pd, 'input', 'pricing-internal.json')), 'no lingering secret copy');
  assert.ok(fs.existsSync(path.join(pd, 'input', 'pricing.public.json')));
  const pubCopy = fs.readFileSync(path.join(pd, 'input', 'pricing.public.json'), 'utf-8');
  assert.ok(!/"min_price"|min_estimate|internal_cost/.test(pubCopy));
  const fin = STAGES.find((s) => s.name === 'finance:quote'), salesStage = STAGES.find((s) => s.name === 'sales');
  assert.ok(fin.inputs.includes('input/pricing-internal.json'));
  for (const st of STAGES.filter((s) => s.agent !== 'finance')) assert.ok(!st.inputs.some((i) => /pricing-internal|input\/pricing\.json$/.test(i)), st.name);
  assert.ok(salesStage.inputs.includes('input/pricing.public.json'));
  assert.deepStrictEqual(seen.finance.guard.deny, []);
  const denyFor = (g) => (g && g.deny) || [];
  assert.ok(seen.intake && denyFor(seen.intake.guard).some((d) => d.endsWith('pricing-internal.json')), 'non-finance employees must have the internal file denied');
});

// ---------- migration of an old pricing.json (laptops keep their own prices) ----------
test('migrate moves min_price/cost out of an old pricing.json without losing them and adds the modular sections', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-mg-'));
  const old = { currency: 'EGP', internal_cost_per_day: 900, services: [{ id: 'a', name_ar: 'أ', pricing_type: 'fixed', listed_price: 100, min_price: 70, active: true }, { id: 'b', name_ar: 'ب', pricing_type: 'custom', listed_price: null, min_price: null, active: true }], addons: [], discount_rules: {} };
  const f = path.join(d, 'pricing.json'), fi = path.join(d, 'pricing-internal.json'), fd = path.join(ROOT, 'company', 'pricing.defaults.json');
  fs.writeFileSync(f, JSON.stringify(old));
  const w = (file, text) => fs.writeFileSync(file, text);
  assert.strictEqual(migrate(f, fi, fd, w), true);
  const p = JSON.parse(fs.readFileSync(f, 'utf-8')), i = JSON.parse(fs.readFileSync(fi, 'utf-8'));
  assert.strictEqual(leaksInternal(p), false);
  assert.strictEqual(i.min_price.a, 70); assert.strictEqual(i.internal_cost_per_day, 900);
  assert.ok(p.complexity_units.length && p.urgency.length && p.risk.length && p.retainers.length);
  assert.strictEqual(p.services[0].name_ar, 'أ'); assert.strictEqual(p.schema_version, 2);
  assert.strictEqual(migrate(f, fi, fd, w), false); // idempotent
});

// ---------- HTTP: estimate + internal endpoints on a copy of the server ----------
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });
const call = (port, method, p, body) => new Promise((resolve, reject) => {
  const data = body === undefined ? undefined : JSON.stringify(body);
  const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} }, (res) => { const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => { const t = Buffer.concat(c).toString(); let j = null; try { j = JSON.parse(t); } catch { /* not json */ } resolve({ status: res.statusCode, body: t, json: j }); }); });
  r.on('error', reject); r.end(data);
});

test('server: /api/pricing never exposes internal numbers; estimate and internal endpoints work; old files are migrated on start', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-ps-'));
  const off = path.join(root, 'office'), co = path.join(root, 'company');
  fs.mkdirSync(path.join(off, 'static'), { recursive: true }); fs.mkdirSync(co, { recursive: true });
  for (const f of fs.readdirSync(path.join(ROOT, 'office'))) if (f.endsWith('.js')) fs.copyFileSync(path.join(ROOT, 'office', f), path.join(off, f));
  fs.copyFileSync(path.join(ROOT, 'office', 'chat-settings.json'), path.join(off, 'chat-settings.json'));
  fs.writeFileSync(path.join(off, 'static', 'index.html'), '<!doctype html><title>stub</title>');
  fs.copyFileSync(path.join(ROOT, 'company', 'pricing.defaults.json'), path.join(co, 'pricing.defaults.json'));
  // start from the OLD shape: min_price inside pricing.json
  const oldShape = JSON.parse(JSON.stringify(pub)); oldShape.services[0].min_price = 4321; delete oldShape.schema_version; delete oldShape.retainers;
  fs.writeFileSync(path.join(co, 'pricing.json'), JSON.stringify(oldShape));
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(off, 'server.js'), '--port', String(port)], { cwd: root, stdio: 'ignore' });
  t.after(() => child.kill());
  for (let i = 0; i < 100; i++) { try { if ((await call(port, 'GET', '/api/pricing')).status === 200) break; } catch { /* wait */ } await new Promise((r) => setTimeout(r, 100)); }
  const g = await call(port, 'GET', '/api/pricing');
  assert.strictEqual(g.status, 200);
  assert.ok(!g.body.includes('"min_price"') && !g.body.includes('4321'), 'public API must not leak the floor');
  assert.ok(Array.isArray(g.json.retainers) && g.json.retainers.length);
  const gi = await call(port, 'GET', '/api/pricing-internal');
  assert.strictEqual(gi.json.min_price[oldShape.services[0].id], 4321); // migrated, not lost
  const e = await call(port, 'POST', '/api/pricing/estimate', { service_id: 'landing-page', units: { screens: 3 }, urgency: 'rush', discount_pct: 10 });
  assert.strictEqual(e.status, 200); assert.strictEqual(e.json.price, 12636); assert.ok(e.json.owner_view);
  assert.strictEqual((await call(port, 'POST', '/api/pricing/estimate', { service_id: 'zzz' })).status, 400);
  // PUT public with an internal key is refused; PUT internal validates
  const bad = JSON.parse(JSON.stringify(g.json)); bad.services[0].min_price = 5;
  assert.strictEqual((await call(port, 'PUT', '/api/pricing', bad)).status, 400);
  assert.strictEqual((await call(port, 'PUT', '/api/pricing-internal', { min_price: { x: -5 } })).status, 400);
  const okp = await call(port, 'PUT', '/api/pricing-internal', Object.assign({}, gi.json, { internal_cost_per_day: 800 }));
  assert.strictEqual(okp.status, 200);
  assert.strictEqual((await call(port, 'GET', '/api/pricing-internal')).json.internal_cost_per_day, 800);
  assert.strictEqual((await call(port, 'PUT', '/api/pricing', g.json)).status, 200);
  const js = await call(port, 'GET', '/pricing-calc.js');
  assert.strictEqual(js.status, 200); assert.ok(js.body.includes('window.PricingCalc'));
});

test('clean clone: pricing-internal.json is seeded from the example and never overwritten', () => {
  const { ensureInternal } = require('../pricing-calc.js');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-seed-'));
  const real = path.join(d, 'pricing-internal.json'), ex = path.join(d, 'pricing-internal.example.json');
  assert.strictEqual(ensureInternal(real, ex), false); // no example, nothing to do
  fs.copyFileSync(path.join(ROOT, 'company', 'pricing-internal.example.json'), ex);
  assert.strictEqual(ensureInternal(real, ex), true);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(real, 'utf8')), JSON.parse(fs.readFileSync(ex, 'utf8')));
  fs.writeFileSync(real, '{"schema_version":1,"mine":true}');
  assert.strictEqual(ensureInternal(real, ex), false);
  assert.ok(JSON.parse(fs.readFileSync(real, 'utf8')).mine);
  assert.deepStrictEqual(validateInternal(JSON.parse(fs.readFileSync(ex, 'utf8')), pub), []);
});
