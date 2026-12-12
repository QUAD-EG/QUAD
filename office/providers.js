'use strict';
// Per-agent model provider (Claude Code or NVIDIA NIM) and the NVIDIA API key store. Node stdlib only.
// The key is stored like the GitHub token (DPAPI on Windows, 0600 file elsewhere) and is never returned,
// logged or put into an error message: status() only exposes a masked form.
const fs = require('fs');
const path = require('path');
const https = require('https');
const { URL } = require('url');
const { createTokenStore, LEGACY_MESSAGE } = require('./tokenstore.js');

const VALID_PROVIDERS = ['claude', 'nvidia'];
// Offline fallback only (EOL models removed): the live list from GET /v1/models replaces it whenever a key exists.
const NVIDIA_PRESETS = ['deepseek-ai/deepseek-r1', 'mistralai/mistral-large-2-instruct'];
const MODELS_TTL_MS = 10 * 60 * 1000;
const NON_CHAT_RE = /embed|rerank|guard|safety|clip|parakeet|whisper|canary|riva|tts|asr|vlm-?encoder|nv-yolo|paddle|ocr|starcoder|codegemma|codellama|shieldgemma|neva|kosmos|deplot|paligemma|breeze|nemotron-.*-reward|reward|usdcode|vlm|vila|nvclip/i;
const PREFERRED_CHAT_PREFIXES = ['meta/llama-3.', 'nvidia/llama-3.', 'qwen/', 'deepseek-ai/', 'mistralai/', 'google/gemma-'];
const MAX_PROBES = 5;
const PROBE_TIMEOUT_MS = 25000;
// Chat candidates only: preferred prefixes first (in listed order), then the rest; non-chat families dropped.
function rankChatModels(models) {
  const chat = (models || []).filter((m) => !NON_CHAT_RE.test(m));
  const rank = (m) => { const i = PREFERRED_CHAT_PREFIXES.findIndex((p) => m.startsWith(p)); return i < 0 ? PREFERRED_CHAT_PREFIXES.length : i; };
  return chat.map((m, i) => [m, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map((x) => x[0]);
}
const CLAUDE_MODELS = ['haiku', 'sonnet'];
const NVIDIA_ENDPOINT = 'https://integrate.api.nvidia.com/v1/chat/completions';
const ROLE_RE = /^[a-z][a-z0-9-]{1,30}$/;
const MODEL_RE = /^[A-Za-z0-9._:/-]{1,80}$/;
const KEY_RE = /^[^\s\u0000-\u001f\u007f]{1,300}$/;
const MAX_BODY = 2 * 1024 * 1024;
const MAX_AGENTS = 40;

function cleanKey(k) {
  if (typeof k !== 'string') return '';
  const t = k.trim();
  return KEY_RE.test(t) ? t : '';
}
function maskKey(k) {
  if (!k) return '';
  const tail = k.length > 8 ? k.slice(-4) : '';
  return (k.startsWith('nvapi-') ? 'nvapi-' : '') + '••••' + tail;
}

function createProviders({ dataDir, platform = process.platform, exec, endpoint = NVIDIA_ENDPOINT, lib = null } = {}) {
  if (!dataDir) throw new Error('dataDir required');
  const keyFile = path.join(dataDir, 'nvidia-key');
  const agentsFile = path.join(dataDir, 'agent-providers.json');
  const store = createTokenStore(exec ? { file: keyFile, platform, exec } : { file: keyFile, platform });
  // Production is https only. A different endpoint/lib is injected by tests (local mock server) and never by server.js.
  let target;
  try { target = new URL(endpoint); } catch (_) { throw new Error('Invalid NVIDIA endpoint'); }
  if (!lib && target.protocol !== 'https:') throw new Error('NVIDIA endpoint must be https');
  const transport = lib || https;
  // GET <base>/models next to the chat endpoint (…/v1/chat/completions -> …/v1/models).
  const modelsUrl = new URL(target.pathname.replace(/\/chat\/completions\/?$/, '') + '/models', target);
  let modelsCache = null; // { key, at, models }

  const readKey = () => { try { return cleanKey(store.read()); } catch (_) { return ''; } };

  function loadAgents() {
    let raw; try { raw = JSON.parse(fs.readFileSync(agentsFile, 'utf8')); } catch (_) { return {}; }
    const out = {};
    const src = raw && typeof raw === 'object' && raw.agents && typeof raw.agents === 'object' ? raw.agents : {};
    for (const role of Object.keys(src)) {
      const v = src[role];
      if (ROLE_RE.test(role) && v && VALID_PROVIDERS.includes(v.provider) && typeof v.model === 'string' && MODEL_RE.test(v.model)) out[role] = { provider: v.provider, model: v.model };
    }
    return out;
  }

  function validateAgents(agents) {
    const errors = []; const clean = {};
    if (!agents || typeof agents !== 'object' || Array.isArray(agents)) return { ok: false, errors: ['agents must be an object'] };
    const roles = Object.keys(agents);
    if (roles.length > MAX_AGENTS) return { ok: false, errors: ['too many agents'] };
    for (const role of roles) {
      const v = agents[role];
      if (!ROLE_RE.test(role)) { errors.push('bad role'); continue; }
      if (!v || typeof v !== 'object') { errors.push(role + ': bad entry'); continue; }
      if (!VALID_PROVIDERS.includes(v.provider)) { errors.push(role + ': bad provider'); continue; }
      if (typeof v.model !== 'string' || !MODEL_RE.test(v.model)) { errors.push(role + ': bad model'); continue; }
      if (v.provider === 'claude' && !CLAUDE_MODELS.includes(v.model)) { errors.push(role + ': claude model must be haiku or sonnet'); continue; }
      if (v.provider === 'nvidia' && CLAUDE_MODELS.includes(v.model)) { errors.push(role + ': nvidia provider cannot use a Claude model (haiku/sonnet)'); continue; }
      clean[role] = { provider: v.provider, model: v.model };
    }
    return errors.length ? { ok: false, errors } : { ok: true, agents: clean };
  }

  function atomicWrite(file, text) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  function setAgents(agents) {
    const v = validateAgents(agents);
    if (!v.ok) return v;
    atomicWrite(agentsFile, JSON.stringify({ agents: v.agents }, null, 2));
    return { ok: true, agents: v.agents };
  }

  function getForAgent(role, defaultModel = 'haiku') {
    const a = ROLE_RE.test(String(role)) ? loadAgents()[role] : null;
    if (a && a.provider === 'nvidia') return { provider: 'nvidia', model: a.model };
    if (a && a.provider === 'claude' && CLAUDE_MODELS.includes(a.model)) return { provider: 'claude', model: a.model };
    return { provider: 'claude', model: defaultModel };
  }

  function setKey(apiKey) {
    const k = cleanKey(apiKey);
    if (!k) return { ok: false, error: 'مفتاح غير صالح' };
    modelsCache = null;
    try { store.save(k); } catch (e) { return { ok: false, error: 'تعذر حفظ المفتاح: ' + ((e && (e.code || e.message)) || 'سبب غير معروف') + (e && e.path ? ' (' + e.path + ')' : '') }; }
    return { ok: true, maskedKey: maskKey(k) };
  }
  function deleteKey() {
    modelsCache = null;
    try { fs.unlinkSync(keyFile); } catch (e) { if (e && e.code !== 'ENOENT') return { ok: false, error: 'تعذر حذف المفتاح' }; }
    return { ok: true };
  }
  function status() {
    const k = readKey();
    return { hasNvidiaKey: !!k, maskedKey: maskKey(k), agents: loadAgents(), ...(!k && store.legacy() ? { reenter: LEGACY_MESSAGE } : {}) };
  }

  // One chat completion. The key never appears in the result: errors are redacted.
  function post(apiKey, payload, timeoutMs, { onDelta = null, signal = null } = {}) {
    return new Promise((resolve) => {
      let done = false; let hard = null; let req = null;
      const redact = (s) => String(s == null ? '' : s).split(apiKey).join('***').slice(0, 300);
      const finish = (v) => { if (!done) { done = true; clearTimeout(hard); resolve(v); } };
      let acc = ''; // streamed text so far (a stop returns it as the partial answer)
      const stop = () => { finish({ ok: true, stopped: true, text: acc }); try { req && req.destroy(); } catch (_) { /* gone */ } };
      if (signal) { if (signal.aborted) return resolve({ ok: true, stopped: true, text: '' }); signal.addEventListener('abort', stop, { once: true }); }
      try {
        const body = Buffer.from(JSON.stringify(payload));
        req = transport.request(target, {
          method: 'POST', timeout: timeoutMs,
          headers: { 'Content-Type': 'application/json', Accept: onDelta ? 'text/event-stream' : 'application/json', 'Content-Length': body.length, Authorization: 'Bearer ' + apiKey },
        }, (res) => {
          if (onDelta && res.statusCode >= 200 && res.statusCode < 300) { // SSE: "data: {json}" lines until "data: [DONE]"
            let buf = '', usage = null; res.setEncoding('utf8');
            const lineIn = (l) => {
              l = l.trim(); if (!l.startsWith('data:')) return;
              const d = l.slice(5).trim();
              if (d === '[DONE]') return finish({ ok: true, status: res.statusCode, text: acc, tokens: usage });
              let j; try { j = JSON.parse(d); } catch (_) { return; }
              if (j && j.usage && Number.isFinite(j.usage.total_tokens)) usage = j.usage.total_tokens;
              const dl = j && Array.isArray(j.choices) && j.choices[0] && j.choices[0].delta;
              const t = dl && typeof dl.content === 'string' ? dl.content : '';
              if (t) { acc += t; if (acc.length > MAX_BODY) { finish({ ok: false, err: 'Response too large' }); req.destroy(); return; } try { onDelta({ type: 'delta', text: t }); } catch (_) { /* listener error */ } }
            };
            res.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); lineIn(l); } if (buf.length > MAX_BODY) { finish({ ok: false, err: 'Response too large' }); req.destroy(); } });
            res.on('error', (e) => finish({ ok: false, err: redact(e.message) }));
            res.on('end', () => { if (buf) lineIn(buf); finish(acc ? { ok: true, status: res.statusCode, text: acc, tokens: usage } : { ok: false, status: res.statusCode, err: 'Empty response' }); });
            return;
          }
          const chunks = []; let size = 0;
          res.on('data', (c) => {
            size += c.length;
            if (size > MAX_BODY) { finish({ ok: false, err: 'Response too large' }); req.destroy(); return; }
            chunks.push(c);
          });
          res.on('error', (e) => finish({ ok: false, err: redact(e.message) }));
          res.on('end', () => {
            const status = res.statusCode || 0; let j = null;
            try { j = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) { /* handled below */ }
            if (status < 200 || status >= 300) {
              const m = j && (j.error && (j.error.message || j.error) || j.detail || j.message);
              return finish({ ok: false, status, err: 'HTTP ' + status + (m ? ': ' + redact(typeof m === 'string' ? m : JSON.stringify(m)) : '') });
            }
            const ch = j && Array.isArray(j.choices) ? j.choices[0] : null;
            const text = ch && ch.message && typeof ch.message.content === 'string' ? ch.message.content : '';
            if (!text) return finish({ ok: false, status, err: j ? 'Empty response' : 'Non-JSON response' });
            const u = j.usage || {};
            finish({ ok: true, status, text, tokens: Number.isFinite(u.total_tokens) ? u.total_tokens : null });
          });
        });
        req.on('timeout', () => { finish({ ok: false, err: 'Timeout' }); req.destroy(); });
        req.on('error', (e) => finish({ ok: false, err: redact(e.message || e.code || 'Network error') }));
        hard = setTimeout(() => { finish({ ok: false, err: 'Timeout' }); req.destroy(); }, timeoutMs);
        req.write(body); req.end();
      } catch (e) { finish({ ok: false, err: redact(e.message) }); }
    });
  }

  async function callNvidia({ model, system, prompt, timeoutMs = 60000, maxTokens = 4096, onDelta = null, signal = null } = {}) {
    const key = readKey();
    if (!key) return { ok: false, err: 'NVIDIA API key is missing (add it in the Models tab)' };
    if (typeof model !== 'string' || !MODEL_RE.test(model)) return { ok: false, err: 'Invalid model' };
    if (typeof prompt !== 'string' || !prompt.trim()) return { ok: false, err: 'prompt is required' };
    const messages = [];
    if (system) messages.push({ role: 'system', content: String(system) });
    messages.push({ role: 'user', content: prompt });
    return post(key, { model, messages, max_tokens: maxTokens, temperature: 0.2, stream: Boolean(onDelta) }, timeoutMs, { onDelta, signal });
  }

  // GET /v1/models: the live list of model ids this key may use. Never leaks the key; cached 10 minutes per key.
  function getJson(apiKey, url, timeoutMs) {
    return new Promise((resolve) => {
      let done = false; let req = null; let hard = null;
      const redact = (x) => String(x == null ? '' : x).split(apiKey).join('***').slice(0, 300);
      const finish = (v) => { if (!done) { done = true; clearTimeout(hard); resolve(v); } };
      try {
        req = transport.request(url, { method: 'GET', timeout: timeoutMs, headers: { Accept: 'application/json', Authorization: 'Bearer ' + apiKey } }, (res) => {
          const chunks = []; let size = 0;
          res.on('data', (c) => { size += c.length; if (size > MAX_BODY) { finish({ ok: false, err: 'Response too large' }); req.destroy(); return; } chunks.push(c); });
          res.on('error', (e) => finish({ ok: false, err: redact(e.message) }));
          res.on('end', () => {
            const status = res.statusCode || 0; let j = null;
            try { j = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) { /* below */ }
            if (status < 200 || status >= 300) { const m = j && (j.error && (j.error.message || j.error) || j.detail || j.message); return finish({ ok: false, status, err: 'HTTP ' + status + (m ? ': ' + redact(typeof m === 'string' ? m : JSON.stringify(m)) : '') }); }
            finish({ ok: true, status, json: j });
          });
        });
        req.on('timeout', () => { finish({ ok: false, err: 'Timeout' }); req.destroy(); });
        req.on('error', (e) => finish({ ok: false, err: redact(e.message || e.code || 'Network error') }));
        hard = setTimeout(() => { finish({ ok: false, err: 'Timeout' }); req.destroy(); }, timeoutMs);
        req.end();
      } catch (e) { finish({ ok: false, err: redact(e.message) }); }
    });
  }
  async function fetchNvidiaModels(apiKeyOverride) {
    const key = apiKeyOverride === undefined ? readKey() : cleanKey(apiKeyOverride);
    if (!key) return { ok: false, models: [], err: 'NVIDIA API key is missing' };
    if (modelsCache && modelsCache.key === key && Date.now() - modelsCache.at < MODELS_TTL_MS) return { ok: true, models: modelsCache.models.slice(), cached: true };
    const r = await getJson(key, modelsUrl, 10000);
    if (!r.ok) return { ok: false, models: [], status: r.status, err: r.err };
    const data = r.json && Array.isArray(r.json.data) ? r.json.data : [];
    const models = [...new Set(data.map((m) => m && m.id).filter((id) => typeof id === 'string' && MODEL_RE.test(id)))].sort();
    modelsCache = { key, at: Date.now(), models };
    return { ok: true, models: models.slice() };
  }

  // A valid key is confirmed by GET /v1/models (200). A model completion is only an extra check: an EOL model never fails a valid key.
  async function testNvidia({ apiKey, model } = {}) {
    const key = apiKey === undefined ? readKey() : cleanKey(apiKey);
    if (!key) return { ok: false, err: apiKey === undefined ? 'NVIDIA API key is missing' : 'مفتاح غير صالح' };
    if (model !== undefined && (typeof model !== 'string' || !MODEL_RE.test(model))) return { ok: false, err: 'Invalid model' };
    const list = await fetchNvidiaModels(key);
    if (!list.ok) {
      if (list.status === 401 || list.status === 403) return { ok: false, err: list.err };
      if (model === undefined) return { ok: false, err: list.err }; // cannot reach NVIDIA at all
      const r = await post(key, { model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 8, temperature: 0, stream: false }, 20000);
      return r.ok ? { ok: true, model, modelOk: true } : { ok: false, model, err: r.err };
    }
    const ping = (m) => post(key, { model: m, messages: [{ role: 'user', content: 'ping' }], max_tokens: 8, temperature: 0, stream: false }, PROBE_TIMEOUT_MS);
    const n = list.models.length;
    if (model !== undefined) {
      const r = await ping(model);
      return r.ok ? { ok: true, keyValid: true, model, testedModel: model, modelOk: true, models: list.models }
        : { ok: true, keyValid: true, model, modelOk: false, warn: r.err, models: list.models };
    }
    const cands = rankChatModels(list.models).slice(0, MAX_PROBES);
    if (!cands.length) return { ok: true, keyValid: true, models: list.models };
    let lastErr = '';
    for (const m of cands) {
      const r = await ping(m);
      if (r.ok) return { ok: true, keyValid: true, model: m, testedModel: m, modelOk: true, models: list.models };
      lastErr = m + ': ' + r.err;
    }
    return { ok: true, keyValid: true, model: cands[0], modelOk: false, warn: lastErr, models: list.models };
  }

  return { status, getForAgent, setAgents, setKey, deleteKey, callNvidia, testNvidia, testKey: testNvidia, fetchNvidiaModels, validateAgents };
}

// Text context for providers that cannot read files: small text files under dir (never node_modules/workspace).
// The secret price file is included only when allowSecret (finance).
const real = (f) => { try { return fs.realpathSync(f); } catch (_) { return path.resolve(f); } };
const under = (f, r) => f === r || f.startsWith(r + path.sep);
function collectContext(dir, { allowSecret = false, deny = [], maxFile = 60000, maxTotal = 300000 } = {}) {
  const out = []; let total = 0;
  const denied = deny.map(real);
  const walk = (d, depth) => {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    ents.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of ents) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) { if (depth < 3 && !/^(node_modules|workspace|\.git)$/.test(e.name)) walk(f, depth + 1); continue; }
      if (!e.isFile() || !/\.(json|md|txt|csv|yml|yaml)$/i.test(e.name)) continue;
      if (/pricing-internal(\.example)?\.json$/i.test(e.name) && !allowSecret) continue;
      if (/pricing-internal\.example\.json$/i.test(e.name) && fs.existsSync(path.join(d, 'pricing-internal.json'))) continue; // the local file wins; the template is only a fallback
      const rf = real(f); if (denied.some((x) => under(rf, x))) continue;
      let t; try { t = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
      if (t.length > maxFile) t = t.slice(0, maxFile) + '\n…(truncated)';
      if (total + t.length > maxTotal) return;
      total += t.length;
      out.push('=== ' + path.relative(dir, f).split(path.sep).join('/') + ' ===\n' + t);
    }
  };
  walk(dir, 0);
  return out.join('\n\n');
}

// Writes the files an NVIDIA run returned in a ```quad-files JSON block, only inside allowed dirs.
function applyFiles(text, cwd, allowedDirs, { allowSecretName = false, deny = [] } = {}) {
  const m = /```quad-files\s*([\s\S]*?)```/.exec(text || '');
  const written = [];
  if (!m) return written;
  let j; try { j = JSON.parse(m[1]); } catch (_) { return written; }
  const files = j && Array.isArray(j.files) ? j.files.slice(0, 30) : [];
  const roots = allowedDirs.map((d) => path.resolve(d));
  const denied = deny.map((d) => path.resolve(d));
  for (const f of files) {
    if (!f || typeof f.path !== 'string' || typeof f.content !== 'string' || f.content.length > 300000) continue;
    const abs = path.resolve(cwd, f.path);
    if (!allowSecretName && /pricing-internal/i.test(abs)) continue;
    if (!roots.some((r) => abs === r || abs.startsWith(r + path.sep))) continue;
    if (denied.some((x) => under(abs, x))) continue;
    try {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      // a symlink inside an allowed folder must not lead outside it
      const rdir = real(path.dirname(abs));
      if (!roots.some((r) => under(rdir, real(r))) || denied.some((x) => under(path.join(rdir, path.basename(abs)), real(x)))) continue;
      fs.writeFileSync(path.join(rdir, path.basename(abs)), f.content, 'utf8'); written.push(path.relative(cwd, abs));
    } catch (_) { /* skip */ }
  }
  return written;
}

module.exports = { createProviders, NON_CHAT_RE, PREFERRED_CHAT_PREFIXES, rankChatModels, VALID_PROVIDERS, NVIDIA_PRESETS, collectContext, applyFiles, maskKey };
