import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

const mysqlSchema = [
  'CREATE TABLE users (id INT PRIMARY KEY AUTO_INCREMENT, email VARCHAR(100) NOT NULL);',
  'CREATE TABLE posts (id INT PRIMARY KEY, user_id INT, FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE);',
].join('\n')
const sqliteSchema = 'CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT);\nCREATE TABLE tags (id INTEGER PRIMARY KEY, note_id INTEGER REFERENCES notes(id) ON DELETE CASCADE);'

async function scan(deps: Record<string, string>, source: Record<string, string>, migrations: Record<string, string>) {
  const facts = await scanProject(fixture({ 'package.json': JSON.stringify({ dependencies: { next: '15', ...deps } }), ...migrations, ...source }), undefined, false, { workers: 1 })
  const get = (name: string) => facts.features.find(item => item.name === name)!
  return {
    facts, get,
    reads: (name: string) => get(name).nodes.filter(node => node.kind === 'read').map(node => node.model),
    writes: (name: string) => get(name).nodes.filter(node => node.kind === 'write').map(node => node.model + '.' + node.op + (node.via ? '.' + node.via : '')),
    reasons: (name: string) => get(name).unknowns.map(item => item.reason),
  }
}

test('mysql2/promise: query and execute on a pool, a connection from it, and cascades', async () => {
  const { facts, reads, writes, reasons } = await scan({ mysql2: '3' }, {
    'lib/db.ts': "import mysql from 'mysql2/promise'\nexport const pool = mysql.createPool({ host: 'x' })\n",
    'app/actions.ts': [
      "'use server'", "import { pool } from '../lib/db'",
      "export async function list() { const [rows] = await pool.query('SELECT id, email FROM users WHERE id > ?', [1]); return rows }",
      "export async function add(email: string) { await pool.execute('INSERT INTO users (email) VALUES (?)', [email]) }",
      "export async function remove(id: number) { const conn = await pool.getConnection(); try { await conn.query('DELETE FROM users WHERE id = ?', [id]) } finally { conn.release() } }",
      "export async function dynamic(table: string) { await pool.query(`SELECT * FROM ${table}`) }",
    ].join('\n'),
  }, { 'db/migrations/001_init.sql': mysqlSchema })
  expect(facts.stack?.map(item => item.id)).toContain('mysql')
  expect(facts.models.map(model => model.name)).toEqual(['users', 'posts'])
  expect(reads('list')).toEqual(['users'])
  expect(writes('add')).toEqual(['users.create'])
  expect(writes('remove')).toEqual(['users.delete', 'posts.delete.cascade'])
  expect(reasons('list')).toEqual([])
  expect(reasons('add')).toEqual([])
  expect(reasons('dynamic').length).toBeGreaterThan(0)
})

test('mysql2 callback style records the effect and flags the callback', async () => {
  const { writes, reasons } = await scan({ mysql2: '3' }, {
    'lib/db.ts': "import mysql from 'mysql2'\nexport const db = mysql.createConnection({ host: 'x' })\n",
    'app/actions.ts': "'use server'\nimport { db } from '../lib/db'\nexport async function add(email: string) { db.query('INSERT INTO users (email) VALUES (?)', [email], () => {}) }\n",
  }, { 'db/001.sql': mysqlSchema })
  expect(writes('add')).toEqual(['users.create'])
  expect(reasons('add')).toEqual(["Pabalu doesn't follow SQL callbacks, which may run more effects"])
})

test('@planetscale/database execute and a transaction callback', async () => {
  const { writes, reads, reasons } = await scan({ '@planetscale/database': '1' }, {
    'lib/db.ts': "import { connect } from '@planetscale/database'\nexport const conn = connect({ url: 'x' })\n",
    'app/actions.ts': [
      "'use server'", "import { conn } from '../lib/db'",
      "export async function find() { return (await conn.execute('SELECT * FROM posts')).rows }",
      "export async function move(id: number) { await conn.transaction(async tx => { await tx.execute('UPDATE posts SET user_id = ? WHERE id = ?', [1, id]); await tx.execute('SELECT id FROM users') }) }",
    ].join('\n'),
  }, { 'db/001.sql': mysqlSchema })
  expect(reads('find')).toEqual(['posts'])
  expect(writes('move')).toEqual(['posts.update'])
  expect(reads('move')).toEqual(['users'])
  expect(reasons('find')).toEqual([])
  expect(reasons('move')).toEqual([])
})

test('better-sqlite3 prepared statements run where they are run', async () => {
  const { reads, writes, reasons } = await scan({ 'better-sqlite3': '11' }, {
    'lib/db.ts': "import Database from 'better-sqlite3'\nexport const db = new Database('app.db')\n",
    'app/actions.ts': [
      "'use server'", "import { db } from '../lib/db'",
      "export async function list() { return db.prepare('SELECT * FROM notes').all() }",
      "export async function add(body: string) { db.prepare('INSERT INTO notes (body) VALUES (?)').run(body) }",
      "export async function prepared() { const stmt = db.prepare('DELETE FROM notes WHERE id = ?'); void stmt }",
      "export async function remove(id: number) { const stmt = db.prepare('DELETE FROM notes WHERE id = ?'); stmt.run(id) }",
      "export async function many() { db.exec('INSERT INTO tags (note_id) VALUES (1); SELECT * FROM notes') }",
      "export async function tx(id: number) { const run = db.transaction((value: number) => { db.prepare('DELETE FROM tags WHERE id = ?').run(value) }); run(id) }",
    ].join('\n'),
  }, { 'migrations/001.sql': sqliteSchema })
  expect(reads('list')).toEqual(['notes'])
  expect(writes('add')).toEqual(['notes.create'])
  expect(writes('prepared')).toEqual([])
  expect(writes('remove')).toEqual(['notes.delete', 'tags.delete.cascade'])
  expect([writes('many'), reads('many')]).toEqual([['tags.create'], ['notes']])
  expect(writes('tx')).toEqual(['tags.delete'])
  for (const name of ['list', 'add', 'prepared', 'remove', 'many', 'tx']) expect(reasons(name)).toEqual([])
})

test('sqlite3 callbacks and the sqlite wrapper', async () => {
  const { writes, reads, reasons } = await scan({ sqlite3: '5', sqlite: '5' }, {
    'lib/old.ts': "import sqlite3 from 'sqlite3'\nexport const old = new (sqlite3.verbose().Database)('a.db')\n",
    'lib/new.ts': "import sqlite3 from 'sqlite3'\nimport { open } from 'sqlite'\nexport const modern = open({ filename: 'a.db', driver: sqlite3.Database })\n",
    'app/actions.ts': [
      "'use server'", "import { old } from '../lib/old'", "import { modern } from '../lib/new'",
      "export async function oldAdd(body: string) { old.run('INSERT INTO notes (body) VALUES (?)', [body], err => { if (err) throw err }) }",
      "export async function newList() { const db = await modern; return db.all('SELECT * FROM notes') }",
      "export async function newRemove(id: number) { const db = await modern; await db.run('DELETE FROM tags WHERE id = ?', id) }",
    ].join('\n'),
  }, { 'migrations/001.sql': sqliteSchema })
  expect(writes('oldAdd')).toEqual(['notes.create'])
  expect(reasons('oldAdd')).toEqual(["Pabalu doesn't follow SQL callbacks, which may run more effects"])
  expect(reads('newList')).toEqual(['notes'])
  expect(writes('newRemove')).toEqual(['tags.delete'])
  expect(reasons('newList')).toEqual([])
})

test('@libsql/client execute, batch and an interactive transaction', async () => {
  const { reads, writes, reasons } = await scan({ '@libsql/client': '0.14' }, {
    'lib/db.ts': "import { createClient } from '@libsql/client'\nexport const db = createClient({ url: 'file:a.db' })\n",
    'app/actions.ts': [
      "'use server'", "import { db } from '../lib/db'",
      "export async function list() { return (await db.execute('SELECT * FROM notes')).rows }",
      "export async function add(body: string) { await db.execute({ sql: 'INSERT INTO notes (body) VALUES (?)', args: [body] }) }",
      "export async function both() { await db.batch(['INSERT INTO tags (note_id) VALUES (1)', { sql: 'DELETE FROM notes', args: [] }], 'write') }",
      "export async function tx() { const t = await db.transaction('write'); await t.execute('DELETE FROM tags'); await t.commit() }",
    ].join('\n'),
  }, { 'migrations/001.sql': sqliteSchema })
  expect(reads('list')).toEqual(['notes'])
  expect(writes('add')).toEqual(['notes.create'])
  expect(writes('both')).toEqual(['tags.create', 'notes.delete', 'tags.delete.cascade'])
  expect(writes('tx')).toEqual(['tags.delete'])
  for (const name of ['list', 'add', 'both', 'tx']) expect(reasons(name)).toEqual([])
})

test('a SQL app with no migrations says so, and draws no edge', async () => {
  const { writes, reasons, facts } = await scan({ 'better-sqlite3': '11' }, {
    'lib/db.ts': "import Database from 'better-sqlite3'\nexport const db = new Database('app.db')\n",
    'app/actions.ts': "'use server'\nimport { db } from '../lib/db'\nexport async function add() { db.prepare('INSERT INTO notes (body) VALUES (?)').run('x') }\n",
  }, {})
  expect(writes('add')).toEqual([])
  expect(reasons('add').join(' ')).toContain('No SQL migrations were found')
  expect(facts.models).toEqual([])
})

test('a Drizzle project keeps its own reader: no MySQL or SQLite stack, no change', async () => {
  const { facts } = await scan({ 'drizzle-orm': '0.44', 'better-sqlite3': '11' }, {
    'lib/db.ts': "import Database from 'better-sqlite3'\nimport { drizzle } from 'drizzle-orm/better-sqlite3'\nexport const db = drizzle(new Database('a.db'))\n",
  }, { 'migrations/001.sql': sqliteSchema })
  expect(facts.stack?.map(item => item.id)).not.toContain('sqlite')
  expect(facts.models).toEqual([])
})

test('a project that has both databases sends each migration folder to its own', async () => {
  const { facts } = await scan({ mysql2: '3', 'better-sqlite3': '11' }, {
    'lib/db.ts': "import mysql from 'mysql2/promise'\nimport Database from 'better-sqlite3'\nexport const a = mysql.createPool({})\nexport const b = new Database('x')\n",
  }, { 'db/mysql/001.sql': mysqlSchema, 'db/sqlite/001.sql': sqliteSchema })
  expect(facts.models.map(model => model.name)).toEqual(['users', 'posts', 'notes', 'tags'])
})

test('a schema.sql in an app folder and a helper that wraps the pool are both followed', async () => {
  const { writes, reads, facts } = await scan({ mysql2: '3' }, {
    'src/lib/db.ts': "import mysql from 'mysql2/promise'\nconst pool = mysql.createPool({ uri: 'x' })\nexport async function query(sql: string, params?: unknown[]) { const [rows] = await pool.query(sql, params as any[]); return rows }\n",
    'app/actions.ts': "'use server'\nimport { query } from '../src/lib/db'\nexport async function list() { return query('SELECT * FROM users') }\nexport async function drop(id: number) { await query('DELETE FROM users WHERE id = ?', [id]) }\n",
  }, { 'src/lib/schema.sql': mysqlSchema })
  expect(facts.models.map(model => model.name)).toEqual(['users', 'posts'])
  expect(reads('list')).toEqual(['users'])
  expect(writes('drop')).toEqual(['users.delete', 'posts.delete.cascade'])
})
