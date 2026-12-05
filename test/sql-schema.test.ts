import { expect, test } from 'vitest'
import { readSql, type Dialect } from '../src/engine/sqlmigrations/index.js'

function read(dialect: Dialect, sql: Record<string, string>, taken: string[] = []) {
  const files = new Map(Object.entries(sql))
  const diagnostics: { file: string; line: number; message: string }[] = []
  const catalog = readSql(dialect, files, [...files.keys()].sort(), diagnostics, new Set(taken))
  const fields = (name: string) => catalog.models.find(model => model.name === name)?.fields.map(field => [field.name, field.type, field.optional, !!field.key, !!field.foreignKey])
  return { catalog, diagnostics, fields, names: catalog.models.map(model => model.name) }
}

test('MySQL create table gives typed columns, keys and a foreign key', () => {
  const { catalog, fields, diagnostics } = read('mysql', {
    'db/001_init.sql': [
      'CREATE TABLE `users` (',
      '  id INT UNSIGNED NOT NULL AUTO_INCREMENT,',
      '  email VARCHAR(255) NOT NULL,',
      '  bio TEXT DEFAULT NULL,',
      '  PRIMARY KEY (id),',
      '  UNIQUE KEY uq_email (email)',
      ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;',
      'CREATE TABLE posts (id INT PRIMARY KEY, user_id INT NOT NULL, title VARCHAR(100),',
      '  CONSTRAINT fk_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE);',
    ].join('\n'),
  })
  expect(fields('users')).toEqual([['id', 'int unsigned', false, true, false], ['email', 'varchar(255)', false, true, false], ['bio', 'text', true, false, false]])
  expect(fields('posts')).toEqual([['id', 'int', false, true, false], ['user_id', 'int', false, false, true], ['title', 'varchar(100)', true, false, false]])
  expect(catalog.relations.map(item => [item.from, item.field, item.to])).toEqual([['posts', 'user_id', 'users']])
  expect(diagnostics).toEqual([])
})

test('SQLite create table, inline references and quoted names', () => {
  const { fields, catalog } = read('sqlite', {
    'migrations/0001.sql': 'CREATE TABLE IF NOT EXISTS "notes" (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL, owner INTEGER REFERENCES users(id) ON DELETE SET NULL);\nCREATE TABLE users (id INTEGER PRIMARY KEY, [name] TEXT);',
  })
  expect(fields('notes')).toEqual([['id', 'integer', false, true, false], ['body', 'text', false, false, false], ['owner', 'integer', true, false, true]])
  expect(fields('users')).toEqual([['id', 'integer', false, true, false], ['name', 'text', true, false, false]])
  expect(catalog.relations.map(item => [item.from, item.to])).toEqual([['notes', 'users']])
})

test('alter, rename and drop in file order', () => {
  const { fields, names, diagnostics } = read('mysql', {
    'migrations/001.sql': 'CREATE TABLE a (id INT PRIMARY KEY, old_name VARCHAR(10), gone INT);\nCREATE TABLE b (id INT);',
    'migrations/002.sql': [
      'ALTER TABLE a ADD COLUMN extra TEXT, DROP COLUMN gone, CHANGE old_name new_name VARCHAR(20) NOT NULL;',
      'ALTER TABLE a RENAME COLUMN extra TO more;',
      'RENAME TABLE b TO c;',
      'ALTER TABLE c ADD INDEX idx (id);',
      'DROP TABLE IF EXISTS nothing;',
    ].join('\n'),
  })
  expect(fields('a')).toEqual([['id', 'int', false, true, false], ['new_name', 'varchar(20)', false, false, false], ['more', 'text', true, false, false]])
  expect(names).toEqual(['a', 'c'])
  expect(diagnostics).toEqual([])
})

test('a statement Pabalu cannot read is a diagnostic and marks the table', () => {
  const { diagnostics, catalog } = read('mysql', {
    'migrations/001.sql': 'CREATE TABLE a (id INT);\nALTER TABLE a PARTITION BY HASH(id);\nCREATE FOO bar;',
  })
  expect(diagnostics.map(item => [item.line, item.message])).toEqual([[2, "Pabalu can't read this SQL statement"], [3, "Pabalu can't read this SQL statement"]])
  expect(catalog.query('SELECT * FROM a', { file: 'x.ts', line: 1 }).problems.map(item => item.reason)).toEqual(["The table a may have changed in SQL Pabalu can't read"])
})

test('a trigger body keeps its semicolons, and DELIMITER scripts are read', () => {
  const { names, catalog, diagnostics } = read('mysql', {
    'db/001.sql': [
      'CREATE TABLE a (id INT);',
      'CREATE TABLE log (id INT);',
      'DELIMITER $$',
      'CREATE TRIGGER a_after AFTER INSERT ON a FOR EACH ROW BEGIN',
      '  INSERT INTO log VALUES (1);',
      '  IF NEW.id > 1 THEN INSERT INTO log VALUES (2); END IF;',
      'END$$',
      'DELIMITER ;',
      'CREATE TABLE after_it (id INT);',
    ].join('\n'),
  })
  expect(names).toEqual(['a', 'log', 'after_it'])
  expect(diagnostics).toEqual([])
  expect(catalog.query('INSERT INTO a VALUES (1)', { file: 'x.ts', line: 1 }).problems.map(item => [item.file, item.line, item.reason])).toEqual([['db/001.sql', 4, 'The table a has a trigger, which may run more effects']])
})

test('a SQLite trigger with CASE inside is one statement', () => {
  const { names, diagnostics } = read('sqlite', {
    'migrations/1.sql': 'CREATE TABLE t (id INTEGER);\nCREATE TRIGGER x AFTER INSERT ON t BEGIN SELECT CASE WHEN 1 THEN 1 ELSE 2 END; UPDATE t SET id = 1; END;\nCREATE TABLE u (id INTEGER);',
  })
  expect(names).toEqual(['t', 'u'])
  expect(diagnostics).toEqual([])
})

test('a name another reader uses gets the dialect as a prefix', () => {
  const { names } = read('sqlite', { 'migrations/1.sql': 'CREATE TABLE User (id INTEGER);' }, ['User'])
  expect(names).toEqual(['sqlite.User'])
})

test('a view is a view, and dropping a table drops its foreign keys', () => {
  const { catalog } = read('mysql', {
    'migrations/1.sql': 'CREATE TABLE a (id INT);\nCREATE TABLE b (id INT, a_id INT, FOREIGN KEY (a_id) REFERENCES a(id));\nCREATE VIEW v (id) AS SELECT id FROM a;\nDROP TABLE b;',
  })
  expect(catalog.models.map(model => [model.name, model.kind])).toEqual([['a', 'model'], ['v', 'view']])
  expect(catalog.relations).toEqual([])
})
