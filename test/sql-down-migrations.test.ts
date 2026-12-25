import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

const scan = (files: Record<string, string>) => scanProject(fixture(files), undefined, false, { workers: 1 })
const route = (body: string) => `export async function GET() { ${body}; return Response.json({}) }\n`

test('Knex reads tables from .sql migrations, and the undo files are not replayed', async () => {
  const facts = await scan({
    'package.json': JSON.stringify({ dependencies: { next: '15', knex: '3.1', mysql2: '3' } }),
    'migrations/001.do.users.sql': 'CREATE TABLE users (id INT AUTO_INCREMENT PRIMARY KEY, email VARCHAR(255) NOT NULL);',
    'migrations/001.undo.users.sql': 'DROP TABLE IF EXISTS users;',
    'migrations/002.do.tasks.sql': 'CREATE TABLE tasks (id INT PRIMARY KEY, author_id INT NOT NULL, FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE CASCADE);',
    'migrations/002.undo.tasks.sql': 'DROP TABLE IF EXISTS tasks;',
    'app/api/users/route.ts': "import knex from 'knex'\nconst db = knex({ client: 'mysql2' })\n" + route("await db('users').where({ id: 1 }).del()"),
  })
  expect(facts.models.map(model => model.name).sort()).toEqual(['tasks', 'users'])
  const feature = facts.features.find(item => item.route === '/api/users')!
  expect(feature.writes.map(write => write.model + '.' + write.op).sort()).toEqual(['tasks.delete', 'users.delete'])
  expect(feature.unknowns).toEqual([])
  expect(facts.schemaFiles!.filter(file => file.includes('undo'))).toEqual([])
  expect(new Set(facts.schemaFiles).size).toBe(facts.schemaFiles!.length)
})

test('down migrations do not empty a Postgres schema', async () => {
  const facts = await scan({
    'package.json': JSON.stringify({ dependencies: { pg: '8' } }),
    'db/migrations/001_init.up.sql': 'CREATE TABLE users (id serial PRIMARY KEY);',
    'db/migrations/001_init.down.sql': 'DROP TABLE users;',
  })
  expect(facts.models.map(model => model.name)).toEqual(['users'])
})

test('down sections inside one file are not replayed', async () => {
  const facts = await scan({
    'package.json': JSON.stringify({ dependencies: { pg: '8' } }),
    'db/migrations/001_users.sql': '-- migrate:up\nCREATE TABLE users (id serial PRIMARY KEY);\n\n-- migrate:down\nDROP TABLE users;\n',
    'db/migrations/002_tasks.sql': '-- +goose Up\nCREATE TABLE tasks (id serial PRIMARY KEY);\n-- +goose Down\nDROP TABLE tasks;\n',
    'db/migrations/003_tags.sql': '-- Up Migration\nCREATE TABLE tags (id serial PRIMARY KEY);\n-- Down Migration\nDROP TABLE tags;\n',
  })
  expect(facts.models.map(model => model.name).sort()).toEqual(['tags', 'tasks', 'users'])
})
