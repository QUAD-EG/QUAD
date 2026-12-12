'use strict';
// Code fingerprint: SHA-1 over every office/*.js and office/static file (name + bytes). A running server and the launcher on disk
// compare it, so an update that changes code is noticed even when the human-readable BUILD label was not bumped. Stdlib only.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function codeStamp(officeDir) {
  const h = crypto.createHash('sha1');
  const walk = (dir, rel) => {
    let names = []; try { names = fs.readdirSync(dir).sort(); } catch { return; }
    for (const n of names) {
      const f = path.join(dir, n);
      let st; try { st = fs.statSync(f); } catch { continue; }
      if (st.isDirectory()) { if (rel === '' && n === 'static') walk(f, 'static/'); continue; }
      if (!/\.(js|html|css|json|webmanifest)$/.test(n)) continue;
      h.update(rel + n + '\0'); try { h.update(fs.readFileSync(f)); } catch { /* unreadable */ }
    }
  };
  walk(officeDir, '');
  return h.digest('hex').slice(0, 12);
}
module.exports = { codeStamp };
