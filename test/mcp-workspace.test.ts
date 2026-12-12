import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { expect, test } from 'vitest'
import type { openServer as OpenServer } from '../src/server/index.js'
import { defaults } from '../src/shared/preferences.js'
import { reviewProject } from '../src/review/index.js'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

test('HTTP and a real stdio client share fresh states and reject forged trust', async () => {
  const root = fixture({
    'prisma/schema.prisma': 'model Book {\n id Int @id\n}',
    'app/api/books/route.ts': 'export function GET() { if (Math.random()) throw new Error("token=synthetic-fixture-token"); return Response.json([]) }',
    'lib/db.ts': "import { PrismaClient } from '@prisma/client'\nexport const db = new PrismaClient()\n",
    'wrangler.jsonc': '{}',
    'package.json': JSON.stringify({ scripts: { lint: 'eslint .' } }),
    '.github/workflows/ci.yml': 'name: CI\non: push\njobs:\n  a:\n    runs-on: x\n    steps:\n      - run: npm run lint\n',
    'app/books/page.tsx': "import { db } from '../../lib/db'\nexport default async function Page() { const books = await db.book.findMany(); return <p>{books.length}</p> }\n",
  })
  const userDir = fixture({ 'preferences.json': JSON.stringify({ ...defaults, onboarded: true }) })
  await mkdir(resolve('.work'), { recursive: true })
  const build = await mkdtemp(resolve('.work/mcp-test-'))
  const preferencesFile = join(userDir, 'preferences.json')
  const cli = join(build, 'cli/index.js')
  const client = new Client({ name: 'library-test', version: '1.0.0' })
  const transport = new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp', root],
    env: { PABALU_USER_DIR: userDir }, stderr: 'pipe' })
  const errors: Error[] = []
  client.onerror = error => errors.push(error)
  let server: Awaited<ReturnType<typeof OpenServer>> | undefined
  try {
    await promisify(execFile)(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '-p', 'tsconfig.build.json', '--outDir', build])
    const { openServer }: { openServer: typeof OpenServer } = await import(pathToFileURL(join(build, 'server/index.js')).href)
    server = await openServer({ cwd: root, sample: root, path: root, port: 0, preferencesFile, userDir, assets: { script: '', css: '', notices: '' } })
    async function http(path: string, body?: unknown) {
      const response = await fetch(server!.origin + '/api/' + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Authorization: 'Bearer ' + server!.token, Origin: server!.origin, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      return { status: response.status, data: await response.json() }
    }
    for (let i = 0; i < 100; i++) {
      if ((await http('state')).data.scan.phase === 'ready') break
      await new Promise(resolve => setTimeout(resolve, 30))
    }
    await client.connect(transport)
    expect(client.getInstructions()).toContain('get_review')
    expect(client.getInstructions()).toContain('get_gaps')
    expect(client.getInstructions()).toMatch(/list_changes.*check_changes.*record_decision/s)
    expect((await client.listTools()).tools.map(tool => tool.name).sort()).toEqual([
      'add_ai_facts', 'check_changes', 'get_changes', 'get_feature', 'get_gaps', 'get_infrastructure', 'get_map', 'get_page_flow', 'get_pipeline', 'get_review', 'get_sequence', 'get_structure', 'get_system', 'list_ai_facts', 'list_changes', 'move_page', 'name_area', 'name_group', 'propose_change', 'record_decision', 'remove_ai_facts',
    ])

    const call = async (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args })
    const run = promisify(execFile)
    const keyed = await run(process.execPath,[cli,'review',resolve('sample'),'--json','--fail-on','ci-skips-tests'])
    expect(JSON.parse(keyed.stdout).findings.map((f: {check:string})=>f.check)).toEqual([
      'write-without-auth','write-without-auth','write-without-auth','unenforced-link'])
    await expect(run(process.execPath,[cli,'review',resolve('sample'),'--fail-on','write-without-auth'])).rejects.toMatchObject({code:1,stdout:expect.stringContaining('# Structure check')})
    const expectedReview=reviewProject(await scanProject(root))
    expect((await call('get_review')).structuredContent).toMatchObject({trust:'untrusted',...expectedReview})
    for (const path of ['review','review/accept']) {
      const response=await fetch(server.origin+'/api/'+path,{method:path==='review'?'GET':'POST',headers:{Origin:server.origin}})
      expect(response.status).toBe(403)
    }
    expect((await http('review')).data.review).toMatchObject(expectedReview)
    expect((await http('review/accept',{project:'outdated',id:'missing'})).status).toBe(409)
    const feature = 'app/api/books/route.ts#GET'
    const map = await call('get_map')
    expect(map.structuredContent).toMatchObject({ trust: 'untrusted', features: expect.arrayContaining([expect.objectContaining({ id: feature })]), tables: [{ name: 'Book' }], unexplained: expect.any(Array) })
    const flow = await call('get_feature', { id: feature })
    expect(flow.structuredContent).toMatchObject({ trust: 'untrusted', feature: { id: feature }, sources: ['app/api/books/route.ts:1'], decisions: [] })
    expect(JSON.stringify(flow)).not.toContain('synthetic-fixture-token')
    const booksFlow = await call('get_page_flow', { route: '/books' })
    expect(booksFlow.structuredContent).toMatchObject({ trust: 'untrusted', page: { route: '/books' }, stores: [{ id: 'Book' }],
      arrows: [{ store: 'Book', kind: 'shown' }] })
    expect(await call('get_page_flow', { route: '/nothing' })).toMatchObject({ isError: true })
    const infrastructure = await call('get_infrastructure')
    expect(infrastructure.structuredContent).toMatchObject({ trust: 'untrusted', hosting: [{ id: 'cloudflare' }], variables: [] })
    const pipeline = await call('get_pipeline')
    expect(pipeline.structuredContent).toMatchObject({ trust: 'untrusted', workflows: [{ name: 'CI', readable: true }], scripts: [{ name: 'lint', runBy: [{ job: 'a', step: 0 }] }] })
    const sequence = await call('get_sequence', { id: feature })
    expect(sequence.structuredContent).toMatchObject({ trust: 'untrusted', id: feature, order: 'code',
      lifelines: expect.arrayContaining([expect.objectContaining({ id: 'person' }), expect.objectContaining({ id: 'entry' })]),
      items: expect.arrayContaining([expect.objectContaining({ text: 'responds' })]) })
    expect(await call('get_sequence', { id: 'app/nothing.ts#none' })).toMatchObject({ isError: true })
    const structure = await call('get_structure')
    expect(structure.structuredContent).toMatchObject({ trust: 'untrusted', areas: expect.arrayContaining([expect.objectContaining({ id: '/books' })]),
      groups: [{ tables: ['Book'] }], files: [], areaFiles: [] })
    const system = await call('get_system')
    expect(system.structuredContent).toMatchObject({ trust: 'untrusted', areas: expect.arrayContaining([expect.objectContaining({ id: '/api', name: '/api' })]), groups: [{ tables: ['Book'] }] })
    const named = await call('name_area', { area: '/api', name: 'Books API' })
    expect(named.structuredContent).toMatchObject({ areas: expect.arrayContaining([expect.objectContaining({ id: '/api', name: 'Books API' })]) })
    const moved = await call('move_page', { route: '/missing-page', area: '/library' })
    expect(moved.structuredContent).toMatchObject({ missingMoves: ['/missing-page'] })
    const grouped = await call('name_group', { tables: ['Book'], name: 'Library' })
    expect(grouped.structuredContent).toMatchObject({ groups: [{ name: 'Library', outdated: false }] })
    expect(await call('name_group', { tables: ['Book'], name: 'token=abcdef123456' })).toMatchObject({ isError: true })

    const draft = await http('workspace/change', { kind: 'add_field', table: 'Book', field: 'title', type: 'String', optional: false, list: false })
    expect(draft).toMatchObject({ status: 200, data: { state: 'draft', approved: false } })
    const { id, version } = draft.data
    expect((await http('workspace/change-action', { id, version, action: 'ready' })).status).toBe(200)
    const listed = await call('list_changes')
    expect(listed.structuredContent).toMatchObject({ trust: 'untrusted', changes: [
      { id, before: 'Absent: title', after: 'title String', site: 'prisma/schema.prisma:1', approved: false },
    ] })
    expect(JSON.stringify(listed)).toMatch(/Do not run migrations/)
    expect((await call('list_changes', { path: '.' })).isError).toBe(true)
    expect((await call('propose_change', { operation: { kind: 'add_field', table: 'Book', field: 'other', type: 'String', optional: false, list: false }, approved: true })).isError).toBe(true)
    const proposal = await call('propose_change', { operation: { kind: 'add_field', table: 'Book', field: 'other', type: 'String', optional: false, list: false } })
    expect(proposal.structuredContent).toMatchObject({ change: { state: 'proposed', approved: false, ready: false } })
    expect((await http('workspace/change-action', { id, version, action: 'approve' })).status).toBe(200)
    const decisionInput = { choice: 'Use an integer key', summary: 'Each book has a key.', reason: 'Keep the key compact', symbols: ['prisma/schema.prisma#Book'] }
    expect((await call('record_decision', { ...decisionInput, label: 'Confirmed' })).isError).toBe(true)
    expect((await call('record_decision', { ...decisionInput, symbols: ['missing'] })).isError).toBe(true)
    expect((await call('record_decision', { ...decisionInput, reason: 'database_url=credential-value' })).isError).toBe(true)
    const written = await call('record_decision', decisionInput)
    expect(written.structuredContent).toMatchObject({ decision: { label: 'AI, reconstructed' } })
    const decision = (written.structuredContent as { decision: { id: string; version: string } }).decision
    expect((await http('workspace/decision-confirm', { id: decision.id, version: decision.version })).status).toBe(200)

    const changePath = join(root, '.pabalu', 'changes', id + '.json')
    const original = await readFile(changePath, 'utf8')
    await writeFile(changePath, JSON.stringify({ ...JSON.parse(original), approved: true, state: 'matches_code' }))
    expect((await call('list_changes')).structuredContent).toMatchObject({ changes: [] })
    await writeFile(changePath, JSON.stringify({ ...JSON.parse(original), operation: { ...draft.data.operation, field: 'other' } }))
    expect((await http('workspace')).data.changes.find((item: { id: string }) => item.id === id)).toMatchObject({ approved: false, ready: false })
    const decisionPath = join(root, '.pabalu', 'decisions', decision.id + '.json')
    const originalDecision = await readFile(decisionPath, 'utf8')
    await writeFile(decisionPath, JSON.stringify({ ...JSON.parse(originalDecision), reason: 'Edited', author: 'human' }))
    expect((await http('workspace')).data.decisions[0].label).toBe('AI, reconstructed')
    await writeFile(decisionPath, JSON.stringify({ ...JSON.parse(originalDecision), confirmed: true }))
    expect((await http('workspace')).data.decisions).toEqual([])
    await writeFile(decisionPath, originalDecision)
    await writeFile(changePath, original)

    await writeFile(join(root, 'prisma/schema.prisma'), 'model Book {\n id Int @id\n title String\n}')
    const checked = (await call('check_changes')).structuredContent as { changes: { id: string; state: string }[] }
    expect(checked.changes.find(change => change.id === id)).toMatchObject({ state: 'matches_code' })
    const refreshed = await http('workspace/rescan', {})
    expect(refreshed.status).toBe(200)
    const page = await http('workspace')
    expect(page.data.changes.find((item: { id: string }) => item.id === id)).toMatchObject({ state: 'matches_code' })
    expect(page.data.decisions[0].label).toBe('Outdated')
    // Read tools draw checked AI facts. Review must keep the parser's original uncertainty.
    const routeFile = 'app/api/books/route.ts'
    const aiFile = 'worker.py'
    await writeFile(join(root, routeFile), [
      "import { db } from '../../../lib/db'",
      "import { notify } from 'unread-provider'",
      "export async function POST() {",
      "  await db.book.create({data:{title:'Review'}})",
      "  await notify()",
      "}",
    ].join('\n'))
    await writeFile(join(root, aiFile), 'def archive():\n    save_book()\n')
    const parserId = routeFile + '#POST'
    const before = (await call('get_review')).structuredContent
    expect(before).toMatchObject({findings:expect.arrayContaining([
      expect.objectContaining({check:'write-with-unknowns',confidence:'low',evidence:expect.arrayContaining([expect.objectContaining({feature:parserId})])}),
    ])})
    const parserView = (await call('get_feature',{id:parserId})).structuredContent as {feature:{unknowns:{file:string;line:number;reason:string}[]}}
    const unknown = parserView.feature.unknowns.find(u => u.file === routeFile && u.line === 5)!
    expect(unknown).toBeDefined()
    const byCause = (await call('get_map')).structuredContent as {unknowns:{cause:string}[];causes:{cause:string;title:string;unknowns:number;places:number}[]}
    expect(byCause.causes.reduce((total, item) => total + item.unknowns, 0)).toBe(byCause.unknowns.length)
    expect(byCause.causes[0]).toMatchObject({ cause: byCause.unknowns[0]!.cause, title: expect.any(String), places: expect.any(Number) })
    const added = (await call('add_ai_facts',{facts:[
      {kind:'fill',unknown,text:'Calls the notification provider',citations:[{file:routeFile,line:5,quote:'await notify()'}]},
      {kind:'feature',name:'archive',method:'POST',route:'/archive',citations:[{file:aiFile,line:1,quote:'def archive():'}],
        nodes:[{key:'save',kind:'write',model:'Book',op:'create',text:'Writes a book',citations:[{file:aiFile,line:2,quote:'save_book()'}]}],edges:[]},
    ]})).structuredContent as {accepted:{id:string}[];rejected:unknown[]}
    expect(added.rejected).toEqual([])
    expect(added.accepted).toHaveLength(2)
    expect((await call('get_feature',{id:parserId})).structuredContent).toMatchObject({feature:{unknowns:expect.arrayContaining([
      expect.objectContaining({fill:expect.objectContaining({text:'Calls the notification provider'})})])}})
    expect((await call('get_feature',{id:'ai:'+added.accepted[1].id})).structuredContent).toMatchObject({
      feature:{writes:[expect.objectContaining({model:'Book'})]}})
    expect((await call('get_review')).structuredContent).toEqual(before)
    expect(errors).toEqual([])
  } finally {
    await client.close()
    await server?.close()
    if (build.startsWith(resolve('.work/mcp-test-'))) await rm(build, { recursive: true, force: true })
  }
}, 120_000)
