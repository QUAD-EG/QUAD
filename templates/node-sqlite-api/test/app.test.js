'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createApp } = require('../server.js');
const { openDb } = require('../db.js');

async function withServer(fn) {
  const db = openDb(':memory:'), srv = createApp(db);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try { await fn('http://127.0.0.1:' + srv.address().port); } finally { srv.close(); db.close(); }
}
test('health, create and list items (Arabic text survives)', async () => {
  await withServer(async (u) => {
    assert.deepStrictEqual(await (await fetch(u + '/health')).json(), { ok: true });
    const r = await fetch(u + '/items', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'عنصر' }) });
    assert.strictEqual(r.status, 201);
    const list = await (await fetch(u + '/items')).json();
    assert.strictEqual(list.length, 1); assert.strictEqual(list[0].name, 'عنصر');
  });
});
test('rejects bad input', async () => {
  await withServer(async (u) => {
    assert.strictEqual((await fetch(u + '/items', { method: 'POST', body: '{' })).status, 400);
    assert.strictEqual((await fetch(u + '/items', { method: 'POST', body: JSON.stringify({ name: '' }) })).status, 400);
    assert.strictEqual((await fetch(u + '/nope')).status, 404);
  });
});
