'use strict';
// Per-agent model provider (Claude Code, NVIDIA NIM, OpenAI, Gemini, OpenCode), their API key stores and the fallback order. Node stdlib only.
// Each key is stored encrypted by tokenstore.js (AES-256-GCM, never in the repo) and is never returned,
// logged or put into an error message: status() only exposes a masked form.
const fs = require('fs');
const path = require('path');
const https = require('https');
const { URL } = require('url');
const { createTokenStore, LEGACY_MESSAGE } = require('./tokenstore.js');

const VALID_PROVIDERS = ['claude', 'nvidia', 'openai', 'gemini', 'opencode', 'opencode-cli'];
// Model providers reachable over HTTPS with a Bearer key (OpenAI-style chat/completions). Keys live only in the token store, never in the repo.
// The model ids in `presets` are only suggestions: the Models tab loads the live list from each provider with the user's key.
const HTTP_PROVIDERS = {
  nvidia: { name: 'NVIDIA', label: 'NVIDIA NIM', chat: 'https://integrate.api.nvidia.com/v1/chat/completions', models: 'https://integrate.api.nvidia.com/v1/models', presets: ['deepseek-ai/deepseek-r1', 'mistralai/mistral-large-2-instruct'] },
  openai: { name: 'OpenAI', label: 'ChatGPT (OpenAI)', chat: 'https://api.openai.com/v1/chat/completions', models: 'https://api.openai.com/v1/models', presets: ['gpt-4.1-mini', 'gpt-4.1', 'gpt-4o-mini'] },
  gemini: { name: 'Gemini', label: 'Google Gemini', chat: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', models: 'https://generativelanguage.googleapis.com/v1beta/openai/models', presets: ['gemini-2.5-flash', 'gemini-2.5-pro'] },
  opencode: { name: 'OpenCode', label: 'OpenCode Zen', chat: 'https://opencode.ai/inference/openai/v1/chat/completions', models: 'https://opencode.ai/inference/v1/models', presets: ['kimi-k2.5', 'deepseek-v4-pro'] },
};
const HTTP_IDS = Object.keys(HTTP_PROVIDERS);
const MAX_FALLBACK = 4;
// Offline fallback only (EOL models removed): the live list from GET /v1/models replaces it whenever a key exists.
const NVIDIA_PRESETS = ['deepseek-ai/deepseek-r1', 'mistralai/mistral-large-2-instruct'];
const MODELS_TTL_MS = 10 * 60 * 1000;
const NON_CHAT_RE = /embed|rerank|guard|safety|clip|parakeet|whisper|canary|riva|tts|asr|vlm-?encoder|nv-yolo|paddle|ocr|dall-e|moderation|imagen|veo|image|audio|realtime|transcribe|starcoder|codegemma|codellama|shieldgemma|neva|kosmos|deplot|paligemma|breeze|nemotron-.*-reward|usdcode/i;
const PREFERRED_CHAT_PREFIXES = ['meta/llama-3.', 'nvidia/llama-3.', 'qwen/', 'deepseek-ai/', 'mistralai/', 'google/gemma-'];
const MAX_PROBES = 5;
const PROBE_TIMEOUT_MS = 25000;
// Chat candidates only: preferred prefixes first, then the rest in listed order; non-chat families dropped.
function rankChatModels(models) {
  const rank = (m) => { const i = PREFERRED_CHAT_PREFIXES.findIndex((x) => m.startsWith(x)); return i < 0 ? PREFERRED_CHAT_PREFIXES.length : i; };
  return (models || []).filter((m) => !NON_CHAT_RE.test(m)).map((m, i) => [m, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map((x) => x[0]);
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

function createProviders({ dataDir, platform = process.platform, exec, endpoint = NVIDIA_ENDPOINT, endpoints = {}, lib = null, cliAvailable = () => false } = {}) {
  if (!dataDir) throw new Error('dataDir required');
  const agentsFile = path.join(dataDir, 'agent-providers.json');
  // Production is https only. A different endpoint/lib is injected by tests (local mock server) and never by server.js.
  const transport = lib || https;
  const reg = {};
  for (const id of HTTP_IDS) {
    const def = HTTP_PROVIDERS[id];
    const chat = id === 'nvidia' ? endpoint : (endpoints[id] || def.chat);
    let target; try { target = new URL(chat); } catch (_) { throw new Error('Invalid ' + def.name + ' endpoint'); }
    if (!lib && target.protocol !== 'https:') throw new Error(def.name + ' endpoint must be https');
    // GET <base>/models next to the chat endpoint (…/v1/chat/completions -> …/v1/models) when overridden, else the provider's own models URL.
    const modelsUrl = chat !== def.chat ? new URL(target.pathname.replace(/\/chat\/completions\/?$/, '') + '/models', target) : new URL(def.models);
    const keyFile = path.join(dataDir, id + '-key');
    reg[id] = { id, def, target, modelsUrl, keyFile, store: createTokenStore(exec ? { file: keyFile, platform, exec } : { file: keyFile, platform }), cache: null };
  }
  const readKey = (id = 'nvidia') => { try { return cleanKey(reg[id].store.read()); } catch (_) { return ''; } };

  function loadAgents() {
    let raw; try { raw = JSON.parse(fs.readFileSync(agentsFile, 'utf8')); } catch (_) { return {}; }
    const out = {};
    const src = raw && typeof raw === 'object' && raw.agents && typeof raw.agents === 'object' ? raw.agents : {};
    for (const role of Object.keys(src)) {
      const v = src[role];
      if (ROLE_RE.test(role) && v && VALID_PROVIDERS.includes(v.provider) && typeof v.model === 'string' && MODEL_RE.test(v.model) && (v.provider !== 'claude' || CLAUDE_MODELS.includes(v.model))) out[role] = { provider: v.provider, model: v.model };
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
      if (v.provider !== 'claude' && CLAUDE_MODELS.includes(v.model)) { errors.push(role + ': ' + v.provider + ' provider cannot use a Claude model (haiku/sonnet)'); continue; }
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

  // Fallback order: when an employee's chosen provider has no key or its call fails, the next entries are tried, then Claude Haiku.
  function loadFallback() {
    let raw; try { raw = JSON.parse(fs.readFileSync(agentsFile, 'utf8')); } catch (_) { return []; }
    const v = validateFallback(raw && raw.fallback);
    return v.ok ? v.fallback : [];
  }
  function validateFallback(list) {
    if (list === undefined || list === null) return { ok: true, fallback: [] };
    if (!Array.isArray(list) || list.length > MAX_FALLBACK) return { ok: false, errors: ['fallback must be a short list'] };
    const clean = [];
    for (const e of list) {
      if (!e || typeof e !== 'object' || !VALID_PROVIDERS.includes(e.provider) || typeof e.model !== 'string' || !MODEL_RE.test(e.model)) return { ok: false, errors: ['bad fallback entry'] };
      if (e.provider === 'claude' && !CLAUDE_MODELS.includes(e.model)) return { ok: false, errors: ['claude model must be haiku or sonnet'] };
      if (e.provider !== 'claude' && CLAUDE_MODELS.includes(e.model)) return { ok: false, errors: [e.provider + ' provider cannot use a Claude model (haiku/sonnet)'] };
      if (clean.some((c) => c.provider === e.provider)) continue;
      clean.push({ provider: e.provider, model: e.model });
    }
    return { ok: true, fallback: clean };
  }
  function setAgents(agents, fallback) {
    const v = validateAgents(agents);
    if (!v.ok) return v;
    const f = fallback === undefined ? { ok: true, fallback: loadFallback() } : validateFallback(fallback);
    if (!f.ok) return f;
    atomicWrite(agentsFile, JSON.stringify({ agents: v.agents, fallback: f.fallback }, null, 2));
    return { ok: true, agents: v.agents, fallback: f.fallback };
  }

  // The route for one employee. A provider without a key is skipped: the fallback list is walked, the last resort is Claude on the default model (Haiku).
  const usable = (e) => e && (e.provider === 'claude' ? CLAUDE_MODELS.includes(e.model) : e.provider === 'opencode-cli' ? !!cliAvailable() : HTTP_IDS.includes(e.provider) && !!readKey(e.provider));
  // pref = the hired agent's roster entry ({ provider }): a non-Claude roster provider wins over agent-providers.json, with the model
  // set for that role in the Models tab when it is the same provider, else the provider's first preset. A roster "claude" (the roster
  // default) keeps the Models tab choice.
  function prefRoute(role, pref) {
    const p = pref && typeof pref.provider === 'string' ? pref.provider : '';
    if (!HTTP_IDS.includes(p)) return null; // 'claude' (or nothing) = no roster preference
    const a = ROLE_RE.test(String(role)) ? loadAgents()[role] : null;
    return { provider: p, model: a && a.provider === p ? a.model : HTTP_PROVIDERS[p].presets[0] };
  }
  function getForAgent(role, defaultModel = 'haiku', pref = null) {
    const pr = prefRoute(role, pref);
    const a = ROLE_RE.test(String(role)) ? loadAgents()[role] : null;
    for (const e of [pr, a]) if (usable(e)) return { provider: e.provider, model: e.model };
    if (pr || (a && a.provider !== 'claude')) { const f = loadFallback().find(usable); if (f) return { provider: f.provider, model: f.model }; }
    return { provider: 'claude', model: defaultModel };
  }
  // Routes to try after `current` failed at run time (same walk, never the one that just failed, Claude Haiku last).
  function nextRoutes(role, failed, defaultModel = 'haiku', pref = null) {
    const out = []; const seen = new Set(failed || []);
    const a = ROLE_RE.test(String(role)) ? loadAgents()[role] : null;
    for (const e of [prefRoute(role, pref), a].concat(loadFallback())) { if (usable(e) && !seen.has(e.provider)) { seen.add(e.provider); out.push({ provider: e.provider, model: e.model }); } }
    if (!seen.has('claude')) out.push({ provider: 'claude', model: defaultModel });
    return out;
  }

  const known = (id) => (HTTP_IDS.includes(id) ? reg[id] : null);
  function setProviderKey(id, apiKey) {
    const r = known(id); if (!r) return { ok: false, error: 'مزوّد غير معروف' };
    const k = cleanKey(apiKey);
    if (!k) return { ok: false, error: 'مفتاح غير صالح' };
    r.cache = null;
    try { r.store.save(k); } catch (e) { return { ok: false, error: 'تعذر حفظ المفتاح: ' + ((e && (e.code || e.message)) || 'سبب غير معروف') + (e && e.path ? ' (' + e.path + ')' : '') }; }
    return { ok: true, maskedKey: maskKey(k) };
  }
  function deleteProviderKey(id) {
    const r = known(id); if (!r) return { ok: false, error: 'مزوّد غير معروف' };
    r.cache = null;
    try { fs.unlinkSync(r.keyFile); } catch (e) { if (e && e.code !== 'ENOENT') return { ok: false, error: 'تعذر حذف المفتاح' }; }
    return { ok: true };
  }
  const setKey = (k) => setProviderKey('nvidia', k);
  const deleteKey = () => deleteProviderKey('nvidia');
  function status() {
    const k = readKey('nvidia'); const prov = {};
    for (const id of HTTP_IDS) { const kk = readKey(id); prov[id] = { label: HTTP_PROVIDERS[id].label, hasKey: !!kk, maskedKey: maskKey(kk), presets: HTTP_PROVIDERS[id].presets.slice(), ...(!kk && reg[id].store.legacy() ? { reenter: LEGACY_MESSAGE } : {}) }; }
    return { cliAvailable: !!cliAvailable(), hasNvidiaKey: !!k, maskedKey: maskKey(k), agents: loadAgents(), fallback: loadFallback(), providers: prov, ...(!k && reg.nvidia.store.legacy() ? { reenter: LEGACY_MESSAGE } : {}) };
  }

  // One chat completion. The key never appears in the result: errors are redacted.
  function post(apiKey, payload, timeoutMs, { onDelta = null, signal = null, target = reg.nvidia.target } = {}) {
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

  async function callHttp(id, { model, system, prompt, timeoutMs = 60000, maxTokens = 4096, onDelta = null, signal = null } = {}) {
    const r = known(id); if (!r) return { ok: false, err: 'Unknown provider' };
    const key = readKey(id);
    if (!key) return { ok: false, err: r.def.name + ' API key is missing (add it in the Models tab)' };
    if (typeof model !== 'string' || !MODEL_RE.test(model)) return { ok: false, err: 'Invalid model' };
    if (typeof prompt !== 'string' || !prompt.trim()) return { ok: false, err: 'prompt is required' };
    const messages = [];
    if (system) messages.push({ role: 'system', content: String(system) });
    messages.push({ role: 'user', content: prompt });
    // Newer OpenAI models reject max_tokens and temperature; the others take them as before.
    const body = id === 'openai' ? { model, messages, max_completion_tokens: maxTokens, stream: Boolean(onDelta) } : { model, messages, max_tokens: maxTokens, temperature: 0.2, stream: Boolean(onDelta) };
    return post(key, body, timeoutMs, { onDelta, signal, target: r.target });
  }
  const callNvidia = (o) => callHttp('nvidia', o);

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
  async function fetchModels(id, apiKeyOverride) {
    const r = known(id); if (!r) return { ok: false, models: [], err: 'Unknown provider' };
    const key = apiKeyOverride === undefined ? readKey(id) : cleanKey(apiKeyOverride);
    if (!key) return { ok: false, models: [], err: r.def.name + ' API key is missing' };
    if (r.cache && r.cache.key === key && Date.now() - r.cache.at < MODELS_TTL_MS) return { ok: true, models: r.cache.models.slice(), cached: true };
    const g = await getJson(key, r.modelsUrl, 10000);
    if (!g.ok) return { ok: false, models: [], status: g.status, err: g.err };
    const j = g.json; const data = j && Array.isArray(j.data) ? j.data : j && Array.isArray(j.models) ? j.models : [];
    const models = [...new Set(data.map((m) => m && (m.id || m.name)).filter((x) => typeof x === 'string').map((x) => x.replace(/^models\//, '')).filter((x) => MODEL_RE.test(x)))].sort();
    r.cache = { key, at: Date.now(), models };
    return { ok: true, models: models.slice() };
  }
  const fetchNvidiaModels = (k) => fetchModels('nvidia', k);

  // A valid key is confirmed by GET /models (200). A model completion is only an extra check: an EOL model never fails a valid key.
  async function testHttp(id, { apiKey, model } = {}) {
    const r = known(id); if (!r) return { ok: false, err: 'Unknown provider' };
    const key = apiKey === undefined ? readKey(id) : cleanKey(apiKey);
    if (!key) return { ok: false, err: apiKey === undefined ? r.def.name + ' API key is missing' : 'مفتاح غير صالح' };
    if (model !== undefined && (typeof model !== 'string' || !MODEL_RE.test(model))) return { ok: false, err: 'Invalid model' };
    const ping = (m) => post(key, id === 'openai' ? { model: m, messages: [{ role: 'user', content: 'ping' }], max_completion_tokens: 16, stream: false } : { model: m, messages: [{ role: 'user', content: 'ping' }], max_tokens: 8, temperature: 0, stream: false }, PROBE_TIMEOUT_MS, { target: r.target });
    const list = await fetchModels(id, key);
    if (!list.ok) {
      if (list.status === 401 || list.status === 403) return { ok: false, err: list.err };
      if (model === undefined) return { ok: false, err: list.err }; // cannot reach the provider at all
      const p = await ping(model);
      return p.ok ? { ok: true, model, modelOk: true } : { ok: false, model, err: p.err };
    }
    if (model !== undefined) {
      const p = await ping(model);
      return p.ok ? { ok: true, keyValid: true, model, testedModel: model, modelOk: true, models: list.models }
        : { ok: true, keyValid: true, model, modelOk: false, warn: p.err, models: list.models };
    }
    const cands = rankChatModels(list.models).slice(0, MAX_PROBES);
    if (!cands.length) return { ok: true, keyValid: true, models: list.models };
    let lastErr = '';
    for (const m of cands) {
      const p = await ping(m);
      if (p.ok) return { ok: true, keyValid: true, model: m, testedModel: m, modelOk: true, models: list.models };
      lastErr = m + ': ' + p.err;
    }
    return { ok: true, keyValid: true, model: cands[0], modelOk: false, warn: lastErr, models: list.models };
  }
  const testNvidia = (o) => testHttp('nvidia', o);

  return { status, getForAgent, nextRoutes, setAgents, setKey, deleteKey, setProviderKey, deleteProviderKey, callHttp, testHttp, fetchModels, callNvidia, testNvidia, testKey: testNvidia, fetchNvidiaModels, validateAgents, validateFallback };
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

module.exports = { createProviders, HTTP_PROVIDERS, NON_CHAT_RE, PREFERRED_CHAT_PREFIXES, rankChatModels, VALID_PROVIDERS, NVIDIA_PRESETS, collectContext, applyFiles, maskKey };
