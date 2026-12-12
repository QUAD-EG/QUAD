'use strict';
// Secret storage with the Node.js standard library only: AES-256-GCM, no child process (no PowerShell, no icacls).
// A random 32-byte master key lives in <data>/.keys/master.key (created on first save, mode 0600 on POSIX; on
// Windows Node cannot set ACLs, so the key relies on the per-user profile folder). The ciphertext files hold only
// "aes1:" + base64(iv|tag|ciphertext), so a copy of one token file alone is useless. Writes are atomic.
// Old "dpapi:" files cannot be read without PowerShell: read() returns '' and legacy() is true, so the app asks the
// owner to enter the key/token once more (the old file is replaced on the next save).
// Legacy plain-text files are upgraded in place on first read. Extra options (platform, exec, ...) are accepted and ignored.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PREFIX = 'aes1:';
const LEGACY_PREFIX = 'dpapi:';
const LEGACY_MESSAGE = 'التوكن القديم كان متشفّر بطريقة ويندوز القديمة ومش هينفع يتقرا. دخّله مرة تانية من البطاقة وهيتحفظ بالتشفير الجديد.';

function atomicWrite(file, data, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, data, { mode });
  fs.renameSync(tmp, file);
}

function createTokenStore({ file, keyFile } = {}) {
  const kf = keyFile || path.join(path.dirname(file), '.keys', 'master.key');
  const aad = Buffer.from(path.basename(file));

  function loadKey(create) {
    try {
      const k = Buffer.from(fs.readFileSync(kf, 'utf8').trim(), 'hex');
      if (k.length === 32) return k;
    } catch { /* missing or unreadable */ }
    if (!create) return null;
    fs.mkdirSync(path.dirname(kf), { recursive: true });
    const key = crypto.randomBytes(32);
    const tmp = `${kf}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, key.toString('hex'), { mode: 0o600 });
    try { fs.linkSync(tmp, kf); } catch (e) { if (!e || e.code !== 'EEXIST') { try { fs.unlinkSync(tmp); } catch { /* gone */ } throw e; } }
    try { fs.unlinkSync(tmp); } catch { /* gone */ }
    return loadKey(false) || key;
  }

  function save(token) {
    const t = String(token || '').trim();
    if (!t) throw Object.assign(new Error('empty token'), { code: 'EEMPTY' });
    const key = loadKey(true);
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', key, iv);
    c.setAAD(aad);
    const ct = Buffer.concat([c.update(t, 'utf8'), c.final()]);
    atomicWrite(file, PREFIX + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64'));
    return 'aes';
  }

  function rawFile() { try { return fs.readFileSync(file, 'utf8').trim(); } catch { return ''; } }

  function read() {
    const raw = rawFile();
    if (!raw) return '';
    if (raw.startsWith(LEGACY_PREFIX)) return ''; // unreadable without PowerShell: needs re-entry
    if (raw.startsWith(PREFIX)) {
      try {
        const key = loadKey(false); if (!key) return '';
        const b = Buffer.from(raw.slice(PREFIX.length), 'base64');
        if (b.length < 29) return '';
        const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
        d.setAAD(aad); d.setAuthTag(b.subarray(12, 28));
        return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
      } catch { return ''; }
    }
    try { save(raw); } catch { /* keep the old plain file if encryption fails */ } // upgrade an old plain token in place
    return raw;
  }

  // true when the file is an old DPAPI one that the owner must re-enter
  function legacy() { return rawFile().startsWith(LEGACY_PREFIX); }
  return { save, read, legacy };
}
module.exports = { createTokenStore, PREFIX, LEGACY_PREFIX, LEGACY_MESSAGE };
