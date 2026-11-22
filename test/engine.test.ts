import { symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { fixture } from './fixture.js'
import { scanProject } from '../src/engine/index.js'

const schema = `/** multi
 line */
model Post {
  id String @id
  authorId String
  tags Tag[]
  title String @default("/* literal */")
}
model Author {
  id String @id
}
model Tag {
  id String @id
  posts Post[]
}
`
const prefix = "'use server'; import { db } from './db'; "
const client = "import { PrismaClient } from '@prisma/client'; export const db = new PrismaClient()"
const query = 'db.post.create({data:{title:"draft"}})'
async function action(body: string, setup = '') {
  const facts = await scanProject(fixture({
    'prisma/schema.prisma': schema, 'db.ts': client,
    'actions.ts': prefix + setup + ' export async function run(flag:any, xs:any[]) { ' + body + ' }',
  }))
  expect(facts.features).toHaveLength(1)
  return facts.features[0]
}

test.each([
  ['branch', `if(flag) await ${query}`, true],
  ['short circuit', `flag && await ${query}`, true],
  ['right of coalesce', `flag ?? await ${query}`, true],
  ['right of or', `flag || await ${query}`, true],
  ['return from branch', `if(flag) return; await ${query}`, true],
  ['maybe empty for', `for(let index=0;index<flag;index++){await ${query};break}`, true],
  ['maybe empty for in', `for(const key in xs){await ${query};break}`, true],
  ['catch return', `try { if(flag) throw Error() } catch { return }; await ${query}`, true],
  ['switch return', `switch(flag){case 1:return;default:break} await ${query}`, true],
  ['switch branch', `switch(flag){case 1:await ${query}; break}`, true],
  ['catch write', `try { if(flag) throw Error() } catch { await ${query} }`, true],
  ['while', `while(flag){await ${query}; break}`, true],
  ['for of', `for(const x of xs){await ${query}}`, true],
  ['map', `xs.map(() => ${query})`, true],
  ['do', `do { await ${query} } while(flag)`, false],
  ['for forever', `for(;;) { await ${query}; break }`, false],
  ['while true', `while(true) { await ${query}; break }`, false],
  ['throw', `if(flag) throw Error("guard"); await ${query}`, false],
  ['return notFound wrapper', `if(flag) return missing(); await ${query}`, false],
  ['both alternatives', `if(flag) await ${query}; else await ${query}`, false],
] as const)('%s classifies successful paths', async (_name, body, conditional) => {
  const result = await action(body, "import {notFound} from 'next/navigation'; function missing(){return notFound()}")
  expect(result.writes).toEqual([expect.objectContaining({ model: 'Post', op: 'create', conditional })])
  expect(result.unknowns).toEqual([])
})

test('records steps, branches and caught stops, and removes unreachable effects', async () => {
  const result = await action(`try { if(flag) throw Error('guard') } catch { await ${query} }; return; db.tag.delete({})`)
  expect(result.nodes.map(step => step.kind)).toEqual(expect.arrayContaining(['entry','check','stop','write']))
  expect(result.edges.map(edge => edge.label)).toEqual(expect.arrayContaining(['true','false','catch']))
  expect(result.writes.map(write => write.model)).toEqual(['Post'])
  expect(result.unknowns).toEqual([])
})

test('entries, triggers, schema locations, pages and hashes', async () => {
  const result = await scanProject(fixture({
    'package.json': '{"prisma":{"schema":"schema folder"}}',
    'schema folder/post.prisma': '\uFEFF' + schema.replace('  tags Tag[]', '  tagId String\n  tags Tag @relation(fields: [tagId], references: [id])').replace(/\n/g,'\r\n'),
    'schema folder/more.prisma': 'enum Status {\n OPEN\n}\nview Listing {\n id String @unique\n}\ntype Address {\n street String\n}',
    'db.ts': client,
    'actions.ts': prefix + `const a = () => ${query}; export {a as save}; export default function(){return a()}; export {helper as other} from './helper'; export const wrapped = wrap(a); declare function wrap(x:any):any`,
    'helper.ts': `import {db} from './db'; export function helper(){return ${query}}`,
    'app/(shop)/[item]/with space/page.tsx': `import save, {other} from '../../../../actions'; export default function Page(){async function inline(){'use server';return other()} return <form action={inline}><button formAction={save} onClick={() => {other();fetch('/api/items')}} /></form>}`,
    'src/app/api/items/route.ts': `export {helper as GET, helper as POST} from '../../../../helper'`,
  }))
  expect(result.features.map(item => item.name).sort()).toEqual(['GET','POST','default','inline','other','save','wrapped'])
  expect(result.features.find(item => item.name === 'inline')?.triggers.map(item => item.kind)).toContain('action')
  expect(result.features.find(item => item.name === 'default')?.triggers.map(item => item.kind)).toContain('formAction')
  expect(result.features.find(item => item.name === 'GET')?.triggers.map(item => item.kind)).toContain('fetch')
  expect(result.models.find(model => model.name === 'Post')?.line).toBe(3)
  expect(result.models.find(model => model.name === 'Listing')?.kind).toBe('view')
  expect(result.possibleRelations).toEqual([expect.objectContaining({ from: 'Post', to: 'Author', field: 'authorId' })])
  expect(result.declaredRelations).toEqual([expect.objectContaining({ from: 'Post', field: 'tags', to: 'Tag' })])
  expect(result.pages).toEqual([expect.objectContaining({ route: '/[item]/with space' })])
  expect(result.symbolHashes['actions.ts#save']).toMatch(/^[a-f0-9]{64}$/)
  expect(result.symbolHashes['schema folder/post.prisma#Post']).toMatch(/^[a-f0-9]{64}$/)
  expect(result.models.find(model=>model.name==='Post')?.fields.find(field=>field.name==='title')?.default).toContain('/* literal */')
  expect(result.diagnostics).toEqual([])
})

test('helper/cache, paths, custom client, class, extensions, transactions, relations and typed spreads', async () => {
  const result = await scanProject(fixture({
    'prisma/schema.prisma': 'generator client {\n provider = "prisma-client"\n output = "../lib/generated"\n}\n' + schema,
    'tsconfig.json': '{"compilerOptions":{"paths":{"@/*":["./lib/*"]}}}',
    'lib/db.ts': `import {PrismaClient as Client} from './generated/client'; function create(){ return new Client() }; function factory(){return create()}; globalThis.cache ||= factory(); export const base = globalThis.cache || factory(); export {base as db}`,
    'lib/index.ts': "export {db as connection} from './db'",
    'actions.ts': `'use server'; import {connection} from '@/index'; import {cookies} from 'next/headers'; import path from 'node:path'; import {randomUUID} from 'node:crypto'; import {builder} from 'package'; import {Prisma} from './lib/generated/client';
     function standalone(tx: Prisma.TransactionClient){return tx.post.findMany({select:{tags:true},where:{tags:{some:{id:'x'}}}, orderBy:{tags:{_count:'asc'}}})}
     class Store { client = connection; run(flag:any, input:FormData) {
       const parser = builder().string().transform((s:string) => s.trim());
       const {skip,...rest} = parser.parse(input.get('name')?.toString()) as {skip:string; title:string};
       const title = path.join(process.cwd(), randomUUID(), new Date().toISOString(), rest.title.trim());
       return this.client.$extends({}).$transaction(async tx => {await standalone(tx); return tx.post.create({data:{...rest,...(flag ? {title} : {})}})})
     }}
     export async function run(flag:any,input:FormData){ (await cookies()).get('shop'); return new Store().run(flag,input) }
     export function annotated(tx: Prisma.TransactionClient){return standalone(tx)}
    `,
  }))
  const run = result.features.find(item => item.name === 'run')!
  expect(run.unknowns).toEqual([])
  expect(run.reads).toEqual(['Post','Tag'])
  expect(run.writes.map(item => item.model)).toEqual(['Post'])
  expect(run.nodes.map(item => item.kind)).toContain('transaction')
  expect(result.features.find(item => item.name === 'annotated')?.reads).toEqual(['Post','Tag'])
})

const shapes = [
  'f()', 'f.call(null)', 'f.apply(null,[])', 'f.bind(null)()', '({f})[key]()',
  '[f][key]()', '({get value(){return f()}}).value', '({set value(v){f()}}).value=1',
  'new class { constructor(){f()} }', 'new class { m(){ f() } }().m()',
  'pkg({option:[{callback:f}]})', 'new Promise(() => f())',
  'let g = () => {}; g = f; g()', "import('./helper').then(m=>m.f())",
  'pkg(f)()', '((g:any)=>g())(f)', 'f`draft`', 'for(const g of [f]) g()',
  'pkg().configured({callback:f}).run()',
]
test('generated programs always surface an effect or an unknown', { timeout: 20_000 }, async () => {
  const controls = [
    (s:string) => s, (s:string) => `if(flag){${s}}`, (s:string) => `flag && (()=>{${s}})()`,
    (s:string) => `try { ${s} } catch {}`, (s:string) => `try { throw 1 } catch { ${s} }`,
    (s:string) => `for(let i=0;i<key;i++){ ${s} }`, (s:string) => `switch(key){case 0: ${s} }`,
    (s:string) => `do { ${s} } while(false)`, (s:string) => `[flag].map(()=>{${s}})`,
    (s:string) => `flag ? (()=>{${s}})() : 0`, (s:string) => `while(flag){${s};break}`,
  ]
  const programs = controls.flatMap(wrap => shapes.map(shape => wrap(shape)))
  const facts = await scanProject(fixture({
    'prisma/schema.prisma': schema, 'db.ts': client,
    'helper.ts': `import {db} from './db'; export function f(){return ${query}}`,
    'actions.ts': "'use server';import {f} from './helper';import pkg from 'package';\n" +
      programs.map((body, index) => `export function action${index}(flag:any,key:any){${body}}`).join('\n'),
  }))
  expect(facts.features).toHaveLength(programs.length)
  for (const feature of facts.features) {
    expect(feature.writes.length + feature.unknowns.length, feature.name).toBeGreaterThan(0)
  }
})

test('independent sweep catches a package-configured callback and client escape', async () => {
  const result = await action('configured.run(); use({ client: db })', `
    import use from 'package';
    const configured = use().withOptions({ deep: [{ callback(){return ${query}} }] });
  `)
  expect(result.unknowns).toEqual(expect.arrayContaining([
    expect.objectContaining({ reason: expect.stringMatching(/may reach/i) }),
    expect.objectContaining({ reason: expect.stringMatching(/client/i) }),
  ]))
})

test('does not read secrets, ignored sources, build folders, or outside links', async () => {
  const outside = fixture({ 'actions.ts': "'use server';export function outside(){}" })
  const root = fixture({
    'prisma/schema.prisma': schema, '.env.ts': "'use server';export function secret(){}",
    '.gitignore': 'ignored/\n*.skip.ts\n', 'ignored/actions.ts': "'use server';export function ignored(){}",
    'lib/.gitignore': 'local.ts\n', 'lib/local.ts': "'use server';export function local(){}",
    'local.ts': "'use server';export function good(){}", 'one.skip.ts': "'use server';export function skipped(){}",
    '.next/server.ts': "'use server'; export function build(){}",
  })
  symlinkSync(outside, join(root, 'linked'), 'junction')
  expect((await scanProject(root)).features.map(item => item.name)).toEqual(['good'])
})

test('broken schema and source, recursion, and 300 files stay bounded', { timeout: 20_000 }, async () => {
  const start = Date.now()
  const result = await scanProject(fixture({
    ...Object.fromEntries(Array.from({length:300}, (_, i) => [`lib/file${i}.ts`, `export const x = ${i}`])),
    'prisma/schema/valid.prisma': schema, 'prisma/schema/broken.prisma': 'model Broken {\n a ??\n}',
    'broken.ts': 'const = ;',
    'actions.ts': prefix + 'export function run(){ cycle() }; function cycle(){cycle()}', 'db.ts': client,
  }))
  expect(Date.now() - start).toBeLessThan(20_000)
  expect(result.diagnostics).toEqual(expect.arrayContaining([
    expect.objectContaining({file:'broken.ts'}), expect.objectContaining({file:'prisma/schema/broken.prisma'}),
  ]))
  expect(result.features[0].unknowns.length).toBeGreaterThan(0)
})
