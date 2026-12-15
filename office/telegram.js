'use strict';
// Telegram Bot notifications (Node stdlib only). The bot token is stored like the NVIDIA key (DPAPI on
// Windows, 0600 file elsewhere) and is never returned, logged or put into an error message: status()
// exposes only a masked form. Alerts are short Arabic texts and never contain prices or costs.
const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const { URL } = require('url');
const { createTokenStore, LEGACY_MESSAGE } = require('./tokenstore.js');

const TOKEN_RE = /^\d{5,15}:[A-Za-z0-9_-]{20,100}$/;
const CHAT_RE = /^-?\d{5,20}$/;
const EVENTS = ['approval', 'fail', 'done'];
const MAX_TEXT = 3500;
const MAX_RESP = 1024 * 1024;
const TIMEOUT_MS = 5000;

function maskToken(t) { return t ? t.split(':')[0].slice(0, 3) + '••••' + t.slice(-4) : ''; }
// Never let internal pricing or credentials reach a chat: redact bot tokens, key-like strings, and any text near min_price / pricing-internal.
const SECRET_RES = [/\d{5,15}:[A-Za-z0-9_-]{20,100}/g, /\b(?:sk|nvapi|ghp|gho|github_pat|xox[bp]|AIza)[-_A-Za-z0-9]{12,}/g, /min_price\s*["':=]*\s*[\d.,]+/gi, /pricing-internal(?:\.json)?/gi, /\bmin_price\b/gi, /\b(?:floor|cost)_(?:price|egp|usd)\s*["':=]*\s*[\d.,]+/gi];
const redact = (s) => SECRET_RES.reduce((a, re) => a.replace(re, '[محجوب]'), String(s == null ? '' : s));
const clean = (s, n) => redact(String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, n);

function createTelegram({ dataDir, platform = process.platform, exec, allowPlainFallback = false, opts = {} } = {}) {
  if (!dataDir) throw new Error('dataDir required');
  const tokenFile = path.join(dataDir, 'telegram-token');
  const cfgFile = path.join(dataDir, 'telegram.json');
  const store = createTokenStore(exec ? { file: tokenFile, platform, exec, allowPlainFallback } : { file: tokenFile, platform, allowPlainFallback });
  // baseUrl override exists for unit tests (local mock server); server.js never passes it.
  const base = new URL(opts.baseUrl || 'https://api.telegram.org');
  const lib = base.protocol === 'http:' ? http : https;
  if (base.protocol === 'http:' && !opts.baseUrl) throw new Error('https only');

  const readToken = () => { try { const t = String(store.read() || '').trim(); return TOKEN_RE.test(t) ? t : ''; } catch (_) { return ''; } };
  function readCfg() {
    let raw; try { raw = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); } catch (_) { raw = {}; }
    const ev = raw && typeof raw.events === 'object' && raw.events ? raw.events : {};
    return { enabled: raw.enabled === true, chatId: CHAT_RE.test(String(raw.chatId || '')) ? String(raw.chatId) : '', events: { approval: ev.approval !== false, fail: ev.fail !== false, done: ev.done !== false } };
  }
  function writeCfg(c) {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = cfgFile + '.' + process.pid + '.' + Date.now() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(c, null, 2) + '\n', { mode: 0o600 }); fs.renameSync(tmp, cfgFile);
  }

  function status() {
    const c = readCfg(), t = readToken();
    return { enabled: c.enabled && !!t && !!c.chatId, hasToken: !!t, reenter: !t && store.legacy() ? LEGACY_MESSAGE : '', maskedToken: maskToken(t), chatId: c.chatId, events: c.events };
  }

  // body: { token?, chatId?, events?, enabled? }. Token is optional on updates once one is stored.
  function configure(body) {
    const b = body && typeof body === 'object' ? body : {};
    const errors = [];
    const cur = readCfg();
    let token = null;
    if (b.token != null && b.token !== '') {
      const t = String(b.token).trim();
      if (!TOKEN_RE.test(t)) errors.push('التوكن شكله غلط (مثال 123456789:ABC...)'); else token = t;
    }
    let chatId = cur.chatId;
    if (b.chatId != null && b.chatId !== '') {
      const c = String(b.chatId).trim();
      if (!CHAT_RE.test(c)) errors.push('Chat ID لازم أرقام بس'); else chatId = c;
    }
    const events = Object.assign({}, cur.events);
    if (b.events && typeof b.events === 'object') for (const k of EVENTS) if (typeof b.events[k] === 'boolean') events[k] = b.events[k];
    if (errors.length) return { ok: false, errors };
    if (token) { try { store.save(token); } catch (e) { return { ok: false, errors: ['تعذر حفظ التوكن بشكل مشفّر'] }; } }
    if (!readToken()) return { ok: false, errors: ['اكتب التوكن الأول'] };
    if (!chatId) return { ok: false, errors: ['اكتب Chat ID'] };
    writeCfg({ enabled: b.enabled === false ? false : true, chatId, events });
    return { ok: true, status: status() };
  }

  function deleteToken() {
    try { fs.unlinkSync(tokenFile); } catch (e) { if (e.code !== 'ENOENT') return { ok: false, error: 'تعذر حذف التوكن' }; }
    try { const c = readCfg(); writeCfg({ enabled: false, chatId: c.chatId, events: c.events }); } catch (_) { /* ignore */ }
    return { ok: true };
  }

  // Resolves { ok } or { ok:false, err } (err never contains the token). Never rejects.
  function send(text) {
    return new Promise((resolve) => {
      const token = readToken(), chat = readCfg().chatId;
      if (!token || !chat) return resolve({ ok: false, err: 'not configured' });
      const payload = JSON.stringify({ chat_id: chat, text: String(text == null ? '' : text).slice(0, MAX_TEXT), disable_web_page_preview: true });
      let done = false;
      const fin = (r) => { if (!done) { done = true; resolve(r); } };
      let req;
      try {
        req = lib.request({
          protocol: base.protocol, hostname: base.hostname, port: base.port || undefined, method: 'POST',
          path: (base.pathname.replace(/\/$/, '')) + '/bot' + token + '/sendMessage',
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(payload) }, timeout: TIMEOUT_MS,
        }, (res) => {
          let n = 0; const chunks = [];
          res.on('data', (c) => { n += c.length; if (n > MAX_RESP) { res.destroy(); return fin({ ok: false, err: 'response too large' }); } chunks.push(c); });
          res.on('end', () => {
            let j = {}; try { j = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) { /* ignore */ }
            if (res.statusCode === 200 && j.ok === true) return fin({ ok: true });
            fin({ ok: false, err: clean(j.description, 120) || 'HTTP ' + res.statusCode });
          });
          res.on('error', () => fin({ ok: false, err: 'network error' }));
        });
        req.on('timeout', () => { req.destroy(); fin({ ok: false, err: 'timeout' }); });
        req.on('error', () => fin({ ok: false, err: 'network error' }));
        req.end(payload);
      } catch (_) { fin({ ok: false, err: 'network error' }); }
    });
  }

  function format(e) {
    const proj = clean(e.projectId, 20), title = clean(e.title, 80), stage = clean(e.stage, 40), agent = clean(e.agent, 40), reason = clean(e.reason, 300);
    const head = e.kind === 'task' ? { done: '✅ مهمة خلصت', fail: '🔴 مهمة فشلت', approval: '🟡 محتاج موافقتك' }[e.event] : { approval: '🟡 محتاج موافقتك', fail: '🔴 المشروع فشل', done: '✅ المشروع خلص' }[e.event] || 'إشعار';
    return [head + (proj ? ' - ' + proj : '') + (title ? ' (' + title + ')' : ''), stage ? 'المرحلة: ' + stage + (agent && agent !== stage ? ' / ' + agent : '') : '', reason, e.event === 'approval' ? 'افتح "في انتظارك" في المكتب.' : ''].filter(Boolean).join('\n');
  }

  // Fire-and-forget: never throws, never blocks the pipeline.
  function notifyEvent(e) {
    try {
      if (!e || !EVENTS.includes(e.event)) return Promise.resolve({ ok: false, err: 'bad event' });
      const c = readCfg();
      if (!c.enabled || !c.events[e.event]) return Promise.resolve({ ok: false, err: 'disabled' });
      return send(format(e)).catch(() => ({ ok: false, err: 'error' }));
    } catch (_) { return Promise.resolve({ ok: false, err: 'error' }); }
  }

  return { status, configure, deleteToken, send, notifyEvent, format };
}
module.exports = { createTelegram, redact, TOKEN_RE, CHAT_RE, maskToken };
