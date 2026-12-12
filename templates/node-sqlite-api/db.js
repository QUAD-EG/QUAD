'use strict';
// Tiny items store. Uses node:sqlite when this Node has it, otherwise a JSON file (same interface).
const fs = require('fs');
const path = require('path');

function openDb(file) {
  let sqlite = null;
  try { sqlite = require('node:sqlite'); } catch { /* fallback below */ }
  if (sqlite && file !== ':json:') {
    const db = new sqlite.DatabaseSync(file);
    db.exec('CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, created_at TEXT NOT NULL)');
    return {
      kind: 'sqlite',
      list: () => db.prepare('SELECT id, name, created_at FROM items ORDER BY id').all().map((r) => ({ id: r.id, name: r.name, created_at: r.created_at })),
      add: (name) => { const r = db.prepare('INSERT INTO items (name, created_at) VALUES (?, ?)').run(name, new Date().toISOString()); return Number(r.lastInsertRowid); },
      close: () => db.close(),
    };
  }
  const jf = file === ':json:' || file === ':memory:' ? null : file.replace(/\.db$/, '') + '.json';
  let rows = []; try { if (jf) rows = JSON.parse(fs.readFileSync(jf, 'utf8')); } catch { rows = []; }
  const flush = () => { if (!jf) return; fs.mkdirSync(path.dirname(jf), { recursive: true }); fs.writeFileSync(jf + '.tmp', JSON.stringify(rows)); fs.renameSync(jf + '.tmp', jf); };
  return {
    kind: 'json',
    list: () => rows.slice(),
    add: (name) => { const id = rows.length ? rows[rows.length - 1].id + 1 : 1; rows.push({ id, name, created_at: new Date().toISOString() }); flush(); return id; },
    close: () => {},
  };
}
module.exports = { openDb };
