'use strict';
// OpenCode card must carry the key/CLI mode switch itself (no separate CLI card).
const test = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const path = require('path');
const js = fs.readFileSync(path.join(__dirname, '..', 'static', 'providers.js'), 'utf8');
test('opencode card has CLI toggle and no separate cliCard', () => {
  assert.ok(/pv-seg/.test(js) && /'CLI'/.test(js));
  assert.ok(!/sec\.append\(cliCard\(\)\)/.test(js));
  assert.ok(/p !== 'opencode'/.test(js) && /cliPanel\(\)/.test(js));
});
