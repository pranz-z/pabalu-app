import { expect, test } from 'vitest'
import { readSql, type Dialect } from '../src/engine/sqlmigrations/index.js'

const schema = [
  'CREATE TABLE users (id INT PRIMARY KEY, email VARCHAR(100));',
  'CREATE TABLE posts (id INT PRIMARY KEY, user_id INT, FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE ON UPDATE CASCADE);',
  'CREATE TABLE comments (id INT PRIMARY KEY, post_id INT, FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE SET NULL);',
  'CREATE TABLE audit (id INT PRIMARY KEY);',
  'CREATE TABLE logged (id INT);',
  'CREATE TRIGGER logged_t AFTER INSERT ON logged FOR EACH ROW INSERT INTO audit VALUES (1);',
].join('\n')

function run(sql: string, dialect: Dialect = 'mysql') {
  const files = new Map([['db/001.sql', schema]])
  const catalog = readSql(dialect, files, ['db/001.sql'], [], new Set())
  const found = catalog.query(sql, { file: 'app.ts', line: 7 })
  return {
    reads: found.directReads, writes: found.directWrites.map(item => item.table + '.' + item.op),
    cascades: found.writes.map(item => item.table + '.' + item.op + '.' + item.via), problems: found.problems.map(item => item.reason),
  }
}

test('select reads each table in FROM, JOIN and subqueries', () => {
  expect(run('SELECT u.email FROM users u INNER JOIN posts p ON p.user_id = u.id LEFT JOIN (SELECT post_id FROM comments) c ON c.post_id = p.id').reads).toEqual(['users', 'posts', 'comments'])
  expect(run('select * from users, audit where users.id in (select id from logged)').reads).toEqual(['users', 'audit', 'logged'])
  expect(run('SELECT 1').reads).toEqual([])
})

test('FROM inside EXTRACT, TRIM and IS DISTINCT FROM is not a table', () => {
  const found = run("SELECT EXTRACT(YEAR FROM created), TRIM(BOTH ' ' FROM email), a IS DISTINCT FROM b FROM users")
  expect(found.reads).toEqual(['users'])
  expect(found.problems).toEqual([])
})

test('insert, upsert and replace', () => {
  expect(run("INSERT INTO users (id, email) VALUES (1, 'a')").writes).toEqual(['users.create'])
  expect(run('INSERT IGNORE INTO `users` VALUES (1)').writes).toEqual(['users.create'])
  expect(run('INSERT INTO users VALUES (1) ON DUPLICATE KEY UPDATE email = 1').writes).toEqual(['users.upsert'])
  expect(run('INSERT INTO users VALUES (1) ON CONFLICT (id) DO UPDATE SET email = 2', 'sqlite').writes).toEqual(['users.upsert'])
  expect(run('INSERT INTO users VALUES (1) ON CONFLICT DO NOTHING', 'sqlite').writes).toEqual(['users.create'])
  expect(run('INSERT OR REPLACE INTO users VALUES (1)', 'sqlite').writes).toEqual(['users.upsert'])
  const copy = run('INSERT INTO audit SELECT id FROM logged')
  expect([copy.writes, copy.reads]).toEqual([['audit.create'], ['logged']])
})

test('update writes the table and reads the tables in its subqueries', () => {
  const found = run('UPDATE users SET email = (SELECT email FROM audit_copy) WHERE id IN (SELECT user_id FROM posts)')
  expect(found.writes).toEqual(['users.update'])
  expect(found.reads).toEqual(['posts'])
  expect(found.problems).toEqual(["The table audit_copy isn't in the migrations Pabalu read"])
})

test('delete follows ON DELETE CASCADE and SET NULL down the foreign keys', () => {
  const found = run('DELETE FROM users WHERE id = ?')
  expect(found.writes).toEqual(['users.delete'])
  expect(found.cascades).toEqual(['posts.delete.cascade', 'comments.update.cascade'])
  expect(run('TRUNCATE TABLE audit').writes).toEqual(['audit.delete'])
})

test('update follows ON UPDATE CASCADE only when it changes a key column', () => {
  expect(run('UPDATE users SET email = 1 WHERE id = 2').cascades).toEqual([])
  expect(run('UPDATE users SET id = 5 WHERE id = 2').cascades).toEqual(['posts.update.cascade'])
})

test('a trigger on a written table is a problem at the trigger', () => {
  expect(run('INSERT INTO logged VALUES (1)').problems).toEqual(['The table logged has a trigger, which may run more effects'])
})

test('multi-table, WITH, CALL, runtime DDL and unknown tables give problems and no guessed edge', () => {
  expect(run('UPDATE users u JOIN posts p ON p.user_id = u.id SET u.email = 1')).toMatchObject({ writes: [], problems: ["Pabalu doesn't follow SQL UPDATE statements on more than one table"] })
  expect(run('DELETE u FROM users u JOIN posts p ON p.user_id = u.id')).toMatchObject({ writes: [], problems: ["Pabalu doesn't follow SQL DELETE statements on more than one table"] })
  expect(run('WITH x AS (SELECT 1) SELECT * FROM x')).toMatchObject({ reads: [], problems: ["Pabalu doesn't follow SQL WITH statements"] })
  expect(run('CALL cleanup()').problems).toEqual(["Pabalu doesn't follow SQL CALL statements"])
  expect(run('CREATE TABLE z (id INT)').problems).toEqual(["Pabalu doesn't follow SQL CREATE statements"])
  expect(run('SELECT * FROM nothing')).toMatchObject({ reads: [], problems: ["The table nothing isn't in the migrations Pabalu read"] })
  expect(run('SELECT * FROM json_each(x)').problems).toEqual(["SQL reads from the function json_each, which Pabalu doesn't follow"])
})

test('transactions, pragmas and system tables are harmless; several statements each count', () => {
  expect(run('BEGIN; SELECT * FROM users; INSERT INTO audit VALUES (1); COMMIT')).toMatchObject({ reads: ['users'], writes: ['audit.create'], problems: [] })
  expect(run("PRAGMA foreign_keys = ON; SELECT name FROM sqlite_master", 'sqlite')).toMatchObject({ reads: [], problems: [] })
  expect(run('SELECT * FROM information_schema.tables')).toMatchObject({ reads: [], problems: [] })
})

test('a schema name in front of a table is ignored', () => {
  expect(run('SELECT * FROM shop.users').reads).toEqual(['users'])
})
