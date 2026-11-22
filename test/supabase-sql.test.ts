import { expect, test } from 'vitest'
import type { Diagnostic } from '../src/shared/index.js'
import { readSupabase } from '../src/engine/supabase/catalog.js'

async function read(...migrations: string[]) {
  return readMap(Object.fromEntries(migrations.map((sql, i) => [`supabase/migrations/000${i + 1}_step.sql`, sql])))
}

async function readMap(files: Record<string, string>) {
  const diagnostics: Diagnostic[] = []
  const catalog = await readSupabase(new Map(Object.entries(files)), diagnostics)
  return { catalog, diagnostics }
}

const writes = (effects: { writes: { table: string; op: string; via: string }[] }) =>
  effects.writes.map(write => `${write.table}.${write.op} ${write.via}`).sort()

test('tables, columns, keys and links come from the SQL', async () => {
  const { catalog, diagnostics } = await read(`-- café: positions are bytes, lines are lines
create table public.authors (id uuid primary key default gen_random_uuid(), name text not null);

create table books (
  id bigint generated always as identity primary key,
  author_id uuid not null references authors(id) on delete cascade,
  tags text[],
  code text unique
);
create table app.notes (a int, b int, primary key (a, b));`)
  expect(diagnostics).toEqual([])
  const books = catalog.models.find(model => model.name === 'books')!
  expect(books).toMatchObject({ file: 'supabase/migrations/0001_step.sql', line: 4, kind: 'model' })
  expect(books.fields).toMatchObject([
    { name: 'id', type: 'bigint', key: true, optional: false },
    { name: 'author_id', type: 'uuid', foreignKey: true, optional: false, line: 6 },
    { name: 'tags', type: 'text', list: true },
    { name: 'code', type: 'text', key: true, optional: true },
  ])
  expect(catalog.models.find(model => model.name === 'authors')!.fields[0].default).toBe('gen_random_uuid()')
  expect(catalog.models.find(model => model.name === 'app.notes')!.fields).toMatchObject([{ key: true }, { key: true }])
  expect(catalog.relations).toMatchObject([{ from: 'books', field: 'author_id', to: 'authors' }])
})

test('later migrations change what earlier ones created', async () => {
  const { catalog } = await read('create table a (id int primary key, old text, gone text); create table b (id int);',
    'alter table a rename column old to renamed; alter table a drop column gone, add column extra boolean not null default false; alter table a rename to things; drop table b;')
  expect(catalog.models.map(model => model.name)).toEqual(['things'])
  expect(catalog.models[0].fields).toMatchObject([{ name: 'id' }, { name: 'renamed' }, { name: 'extra', type: 'boolean', optional: false, default: 'false' }])
})

test('a declarative schema replaces a migration of the same table', async () => {
  const { catalog } = await readMap({
    'supabase/migrations/1_init.sql': 'create table a (id int);',
    'supabase/schemas/z.sql': 'alter table b add column a_id int references a(id);',
    'supabase/schemas/a.sql': 'create table a (id int primary key, title text); create table b (id int);',
  })
  expect(catalog.models.find(model => model.name === 'a')!.fields.map(field => field.name)).toEqual(['id', 'title'])
  expect(catalog.relations).toMatchObject([{ from: 'b', to: 'a' }])
})

test.each([
  ['broken', 'create table a (id int);\ncreate table b ('],
  ['dynamic DDL', "create table a (id int); do $$ begin execute 'create trigger x'; end $$;"],
  ['rule', 'create table a (id int); create rule r as on insert to a do instead nothing;'],
  ['partition', 'create table a (id int) partition by range (id);'],
])('SQL it cannot account for (%s) makes every query uncertain', async (_, sql) => {
  const { catalog, diagnostics } = await read(sql)
  expect(diagnostics).not.toEqual([])
  expect(catalog.effects('a', ['insert']).problems).not.toEqual([])
})

test('harmless setup stays readable', async () => {
  const { catalog, diagnostics } = await read(`create extension if not exists pgcrypto with schema extensions;
create type mood as enum ('ok');
create table a (id int, mood mood);
create index on a (id);
grant select on a to anon;
comment on table a is 'x';
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then perform cron.schedule('j', '* * * * *', 'select 1'); end if;
end $$;`)
  expect(diagnostics).toEqual([])
  expect(catalog.effects('a', ['insert'])).toEqual({ reads: [], writes: [], problems: [] })
})

test('a delete follows cascades, and triggers on what they change', async () => {
  const { catalog } = await read(`create table a (id int primary key);
create table b (id int primary key, a_id int references a on delete cascade);
create table c (b_id int references b on delete set null);
create table log (note text);
create function record_it() returns trigger language plpgsql as $$ begin insert into log values ('x'); return new; end $$;
create trigger t after update on c for each row execute function record_it();`)
  expect(writes(catalog.effects('a', ['delete']))).toEqual(['b.delete cascade', 'c.update cascade', 'log.create trigger'])
  expect(catalog.effects('a', ['insert']).writes).toEqual([])
})

test('a function reports reads and writes, through the functions it calls', async () => {
  const { catalog } = await read(`create table jobs (id int, state text);
create table audit (id int);
create table stock (id int);
create function inner_step(j int) returns void language sql as $$ insert into audit values (j) on conflict do nothing $$;
create function finish(j int) returns int language plpgsql security definer as $$
declare v jobs%rowtype; n int;
begin
  select * into v from jobs where id = j;
  n := (select count(*) from stock);
  perform inner_step(j);
  update public.jobs set state = 'done' where id = j;
  return n;
end $$;`)
  const effects = catalog.rpc('public', 'finish')
  expect(effects.problems).toEqual([])
  expect(effects.reads).toEqual(['jobs', 'stock'])
  expect(writes(effects)).toEqual(['audit.create function', 'jobs.update function'])
})

test('access rules and views add reads', async () => {
  const { catalog } = await read(`create table teams (id int);
create table members (team int);
create table posts (team int);
alter table posts enable row level security;
create policy p on posts for insert with check (exists (select 1 from members m where m.team = posts.team));
create view team_list as with busy as (select * from teams) select * from busy;`)
  expect(catalog.effects('posts', ['insert']).reads).toEqual(['members'])
  expect(catalog.effects('posts', ['delete']).reads).toEqual([])
  expect(catalog.effects('team_list', ['select']).reads).toEqual(['teams'])
  expect(catalog.effects('team_list', ['insert']).problems).not.toEqual([])
})

test.each([
  ['dynamic SQL', "create function f() returns void language plpgsql as $$ begin execute 'delete from a'; end $$;"],
  ['returned dynamic query', "create function f() returns setof int language plpgsql as $$ begin return query execute 'select 1'; end $$;"],
  ['other language', "create function f() returns void language plv8 as $$ plv8.execute('delete from a') $$;"],
  ['unknown function', 'create function f() returns void language sql as $$ select net.http_post() $$;'],
  ['undefined bare function', 'create function f() returns void language sql as $$ select mystery() $$;'],
])('%s in a function is a problem', async (_, sql) => {
  const { catalog } = await read('create table a (id int);' + sql)
  expect(catalog.rpc('public', 'f').problems).not.toEqual([])
})

test('a missing table or function is a problem, not "no effects"', async () => {
  const { catalog } = await read('create table a (id int);')
  expect(catalog.effects('missing', ['update']).problems).not.toEqual([])
  expect(catalog.rpc('public', 'missing').problems).not.toEqual([])
})

test('CALL runs the procedure it names', async () => {
  const { catalog } = await read(`create table log (n int);
create procedure p() language sql as $$ insert into log values (1) $$;
create function f() returns void language plpgsql as $$ begin call p(); end $$;`)
  expect(writes(catalog.rpc('public', 'f'))).toEqual(['log.create function'])
})

test('a WITH name hides a table only where Postgres says it does', async () => {
  const { catalog } = await read(`create table log (n int);
create function f() returns int language sql as $$ with log as (select * from log) select n from log $$;`)
  expect(catalog.rpc('public', 'f')).toEqual({ reads: ['log'], writes: [], problems: [] })
})

test('everyday PL/pgSQL forms parse', async () => {
  const { catalog } = await read(`create table t (id int, tags text[], updated_at timestamptz);
create function touch() returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end $$;
create function listing() returns table(n int) language plpgsql as $$
declare c cursor for select id from t; x int; arr int[];
begin
  arr[1] := 2;
  open c; fetch c into x; close c;
  get diagnostics x = row_count;
  return query select id from t;
end $$;
create trigger touch before update on t for each row execute function touch();`)
  expect(catalog.rpc('public', 'listing')).toEqual({ reads: ['t'], writes: [], problems: [] })
  expect(catalog.effects('t', ['update'])).toEqual({ reads: [], writes: [], problems: [] })
})

test('function effects keep the order of the source', async () => {
  const { catalog } = await read(`create table one (n int);
create table two (n int);
create function f() returns void language plpgsql as $$ begin insert into one values (1); update two set n = 2; end $$;`)
  expect(catalog.rpc('public', 'f').writes.map(write => write.table)).toEqual(['one', 'two'])
})
