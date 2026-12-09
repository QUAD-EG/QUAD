'use strict';
// Static guards for UI bugs found by the deep e2e pass (no browser needed): each assertion names the bug it protects.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const S = path.join(__dirname, '..', 'static');
const rd = (f) => fs.readFileSync(path.join(S, f), 'utf-8');

test('closed meetings really hide the chat form (display:flex must not override [hidden])', () => {
  assert.match(rd('office.css'), /\.chat-form\[hidden\]\s*\{\s*display:\s*none/);
});

test('gate note typed by the owner survives list refreshes (draft kept per project, no rebuild while typing)', () => {
  const p = rd('projects.js');
  assert.match(p, /drafts\[id\]/);
  assert.match(p, /officeTyping\(box\)/g);
  assert.ok((p.match(/officeTyping\(box\)/g) || []).length >= 2, 'projects list and manager gates must both skip a rebuild while typing');
  assert.match(rd('pricing.js'), /officeTyping\(l\)/);
});

test('meeting list ignores stale responses (a slow old reply must not bring back a deleted meeting)', () => {
  const m = rd('meeting.js');
  assert.match(m, /listSeq/);
  assert.match(m, /my !== listSeq/);
});
