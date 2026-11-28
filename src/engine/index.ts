import { createHash } from 'node:crypto'
import { availableParallelism } from 'node:os'
import { Worker } from 'node:worker_threads'
import { Node } from 'ts-morph'
import type { ProjectFacts } from '../shared/index.js'
import { Walker, context } from './analysis/walker.js'
import { scanLaravel } from './laravel/index.js'
import { discoverEntries } from './entries/index.js'
import { compiler, location } from './project/compiler.js'
import { discover, sourceExtension } from './project/files.js'
import { readInfrastructure } from './infrastructure/index.js'
import { readPipeline } from './pipeline/index.js'
import { accessedKey, importSite } from './project/syntax.js'
import { readSchema } from './schema/index.js'
import { readDrizzleSchema } from './drizzle/schema.js'
import { readSupabase } from './supabase/catalog.js'
import { detectStack } from './project/stack.js'
import { createSweep } from './sweep/index.js'
import { foreignData, noSchemaReason } from './sweep/foreign.js'

export interface ScanOptions {
  /** Worker threads for the per-feature analysis. Defaults to a count based on project size. 1 disables them. */
  workers?: number
  onWorkers?: (count: number) => void
}

/** Part of a scan, for features whose index is kept. */
export interface ShardResult {
  drizzleDatabase?: import('../shared/index.js').InfraItem
  facts: ProjectFacts
  /** Entries this part analysed, including ones dropped from the features. */
  ran: string[]
  index: number[]
}

export async function scanProject(root: string, onFiles?: (files: ReadonlyMap<string, string>) => void, fixedRoot = false, options: ScanOptions = {}): Promise<ProjectFacts> {
  const diagnostics: ProjectFacts['diagnostics'] = []
  const { files, config, others } = await discover(root, diagnostics, fixedRoot)
  onFiles?.(files)
  const workers = workerCount(files, options.workers)
  if (workers > 1) {
    try {
      const facts = await inWorkers(files, diagnostics, workers)
      options.onWorkers?.(workers)
      return withInfrastructure(facts, files, config, others)
    } catch {
      // A worker that fails or can't start leaves the scan to this thread.
    }
  }
  return withInfrastructure(await analyze(files, [...diagnostics], () => true), files, config, others)
}

/** Config files never reach the feature analysis. The reader runs once, after it, in this thread. */
function withInfrastructure(result: ShardResult, files: ReadonlyMap<string, string>, config: ReadonlyMap<string, string>, others: string[]) {
  const facts = finish(result)
  facts.reviewEvidenceVersion = 1
  facts.infrastructure = readInfrastructure(files, config, facts.stack, result.drizzleDatabase)
  facts.pipeline = readPipeline(files, config)
  if (others.length) facts.unparsedFiles = others
  return facts
}

function workerCount(files: ReadonlyMap<string, string>, requested: number | undefined) {
  // Workers load compiled modules, which a test running TypeScript sources doesn't have.
  if (!import.meta.url.endsWith('.js')) return 1
  const fromEnvironment = Number(process.env.PABALU_SCAN_WORKERS)
  if (requested ?? (Number.isInteger(fromEnvironment) && fromEnvironment > 0 ? fromEnvironment : undefined)) {
    return Math.max(1, Math.min(16, Math.floor(requested ?? fromEnvironment)))
  }
  // Each worker compiles the project again, so small projects stay on one thread.
  // Measured: four workers about halved scans of 160 to 220 files, and eight were no faster.
  const sources = [...files.keys()].filter(file => sourceExtension.test(file)).length
  return Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2), Math.floor(sources / 40)))
}

async function inWorkers(files: Map<string, string>, diagnostics: ProjectFacts['diagnostics'], count: number): Promise<ShardResult> {
  const shared = [...files]
  const parts = await Promise.all(Array.from({ length: count }, (_, shard) => new Promise<ShardResult>((resolve, reject) => {
    const worker = new Worker(new URL('./shard.js', import.meta.url), { workerData: { files: shared, diagnostics, shard, count } })
    worker.once('message', (message: { result?: ShardResult; error?: string }) => {
      void worker.terminate()
      if (message.result) resolve(message.result)
      else reject(new Error(message.error ?? 'Scan worker failed'))
    })
    worker.once('error', reject)
    worker.once('exit', code => reject(new Error('Scan worker exited with ' + code)))
  })))
  // Everything but the features is the same in every part.
  const first = parts[0]
  const features = parts.flatMap(part => part.facts.features.slice(0, part.index.length).map((feature, i) => ({ feature, at: part.index[i] })))
    .sort((a, b) => a.at - b.at).map(item => item.feature)
  const symbolHashes = { ...first.facts.symbolHashes }
  for (const part of parts) for (const id of part.ran) symbolHashes[id] = part.facts.symbolHashes[id]
  return { ...first, facts: { ...first.facts, features: [...features, ...first.facts.features.slice(first.index.length)], symbolHashes } }
}

/** Runs in a worker: the part of a scan whose entries fall in this shard. */
export async function analyzeShard(files: Map<string, string>, diagnostics: ProjectFacts['diagnostics'], shard: number, count: number) {
  return analyze(files, diagnostics, index => index % count === shard, shard === 0)
}

/** Drops page links to features that were filtered out, once all features are known. */
function finish({ facts }: ShardResult): ProjectFacts {
  const visible = new Set(facts.features.map(feature => feature.id))
  for (const page of facts.pages) page.featureIds = page.featureIds.filter(id => visible.has(id))
  return facts
}

async function analyze(files: Map<string, string>, diagnostics: ProjectFacts['diagnostics'], keep: (index: number) => boolean, extras = true): Promise<ShardResult> {
  const project = compiler(files, diagnostics)
  const stack = detectStack(files, project)
  const enabled = new Set(stack.map(item => item.id))
  const prisma = readSchema(files, diagnostics)
  const { generated, possibleRelations } = prisma
  const supabase = await readSupabase(files, diagnostics, new Set(prisma.models.map(model => model.name)))
  const postgres = enabled.has('pg') || enabled.has('neon')
    ? await readSupabase(files, diagnostics, new Set([...prisma.models, ...supabase.models].map(model => model.name)), 'postgres')
    : undefined
  const models = [...prisma.models, ...supabase.models, ...(postgres?.models ?? [])]
  const drizzle = enabled.has('drizzle') ? readDrizzleSchema(project, files, diagnostics, new Set(models.map(model => model.name))) : undefined
  if (drizzle) {
    models.push(...drizzle.models)
    possibleRelations.push(...drizzle.possibleLinks)
  }
  const laravel = enabled.has('laravel') ? scanLaravel(files, diagnostics, new Set(models.map(model => model.name))) : undefined
  const declaredRelations = [...prisma.declaredRelations, ...supabase.relations, ...(postgres?.relations ?? []), ...(drizzle?.relations ?? [])]
  const schemaFiles = [...prisma.schemaFiles, ...supabase.schemaFiles, ...(postgres?.schemaFiles ?? []), ...(drizzle?.schemaFiles ?? [])]
  const schemaHashes = { ...prisma.symbolHashes, ...supabase.symbolHashes, ...postgres?.symbolHashes, ...drizzle?.symbolHashes }
  const { entries, pages, symbolHashes } = discoverEntries(project)
  const analysis = context(project, prisma.models, generated, supabase, enabled.has('supabase'), postgres)
  analysis.drizzle = drizzle
  const sweep = createSweep(project, generated)
  const sourceHashes = new Map<string, string>()
  const fingerprint = (file: string) => {
    if (!sourceHashes.has(file)) sourceHashes.set(file, createHash('sha256').update(files.get(file) ?? '').digest('hex'))
    return sourceHashes.get(file)
  }
  const foreignUse = foreignData(generated)
  const ran: string[] = []
  const index: number[] = []
  const features = entries.flatMap((entry, at) => keep(at) ? [{ entry, at }] : []).map(({ entry, at }) => {
    ran.push(entry.id)
    index.push(at)
    const walker = new Walker(analysis, entry.kind)
    const foreign = foreignUse()
    try {
      walker.walk(entry)
    } catch {
      walker.report(entry.site,'Unable to complete precise analysis. Additional effects may be reachable.')
    }
    try {
      sweep.scan(entry,{covered:walker.covered,unreachable:walker.unreachable,externalCalls:walker.externalCalls,queryResults:walker.queryResults,escapedAssignments:walker.escapedAssignments, renderRoots:walker.renderRoots}, (node,reason,dataReach) => dataReach ? walker.reportData(node,reason) : walker.report(node,reason),
        node => {
          walker.dependencySources.add(node.getSourceFile())
          foreign.inspect(node, walker.rawSqlCovered.has(node))
        })
    } catch {
      walker.report(entry.site,'Unable to complete the reference sweep. Additional effects may be reachable.')
    }
    const outside: NonNullable<ProjectFacts['features'][number]['outside']> = []
    for (const found of foreign.found()) {
      if (found.outside) outside.push({ ...location(found.node), reason: found.reason })
      else {
        const { file, line } = location(found.node)
        // The walk may already have reported this very call.
        const previous = walker.flow.unknowns.find(item => item.file === file && item.line === line)
        if (previous) {
          if (previous.reason === found.reason) previous.dataReach = true
        }
        else walker.reportData(found.node, found.reason)
      }
    }
    if (!entry.kind && !models.length && !supabase.schemaFiles.length && !postgres?.schemaFiles.length) walker.report(entry.site, noSchemaReason)
    const { reads, writes, nodes, edges, unknowns, exits, frameTable } = walker.flow
    const mayRead = [...walker.flow.mayRead].sort()
    const { id, name, file, line, triggers, route, method } = entry
    const dependencies = new Set([file, ...entry.roots.map(root => location(root).file),
      ...[...walker.dependencySources].map(source => location(source).file)])
    symbolHashes[id] = createHash('sha256').update(JSON.stringify([symbolHashes[id],
      ...(walker.builtQueries.length || [...writes.values()].some(write => write.attempt) ? [supabase.symbolHashes] : []),
      ...(walker.usedPostgres ? [postgres?.schemaFiles.map(path => [path, fingerprint(path)])] : []),
      [...dependencies].filter(path => files.has(path)).sort().map(path => [path, fingerprint(path)])])).digest('hex')
    const entryNode = nodes.find(node => node.kind === 'entry')
    if (entryNode) {
      const connected = new Set(edges.map(edge => edge.to))
      for (const node of nodes) if (node.kind === 'unknown' && !connected.has(node.id)) edges.push({from:entryNode.id,to:node.id,label:'may reach'})
    }
    return { id, name, file, line, triggers, route, method, ...(entry.kind && { kind: entry.kind }), exits: [...exits], reads:[...reads], writes:[...writes.values()], ...(frameTable.length && { frameTable }), nodes, edges, unknowns, ...(outside.length && { outside }), ...(mayRead.length && { mayRead }) }
  })
  const shown = features.flatMap((feature, i) => !feature.kind || feature.reads.length || feature.writes.length ||
    feature.mayRead?.length || feature.unknowns.length || feature.outside?.length ? [{ feature, at: index[i] }] : [])
  detectUnsupported(project.getSourceFiles(), diagnostics)
  return {
    ran, index: shown.map(item => item.at),
    ...(drizzle?.dialect && drizzle.dialectEvidence && {drizzleDatabase: {
      id:'drizzle:' + drizzle.dialect, label:({postgresql:'PostgreSQL',sqlite:'SQLite',mysql:'MySQL',turso:'Turso'})[drizzle.dialect] + ' via Drizzle',
      evidence:[drizzle.dialectEvidence],
    }}),
    facts: {
      features: [...shown.map(item => item.feature), ...(extras ? laravel?.features ?? [] : [])], models: [...models, ...(laravel?.models ?? [])],
      declaredRelations, possibleRelations, pages, schemaFiles: [...schemaFiles, ...(laravel?.schemaFiles ?? [])],
      ...(stack.length && { stack }), symbolHashes: { ...schemaHashes, ...symbolHashes, ...laravel?.symbolHashes }, diagnostics,
    },
  }
}

function detectUnsupported(sources: import('ts-morph').SourceFile[], diagnostics: ProjectFacts['diagnostics']) {
  const reported = new Set<string>()
  for (const source of sources) {
    source.forEachDescendant(node => {
      if (!Node.isCallExpression(node) && !Node.isNewExpression(node)) return
      const target = node.getExpression()
      const root = Node.isPropertyAccessExpression(target) || Node.isElementAccessExpression(target) ? target.getExpression() : undefined
      const imported = importSite(target) ?? (root && importSite(root))
      if (!imported) return
      const module = imported.module
      const name = root ? accessedKey(target) ?? imported.name : imported.name
      const unknownOrm = /^(?:typeorm$|sequelize$|@mikro-orm\/|mongoose$|knex$)/.test(module) &&
        /^(?:drizzle|DataSource|Sequelize|MikroORM|connect|createConnection|createPool|default|knex)$/.test(name)
      const framework = /^(?:express|fastify|koa|@nestjs\/core|@sveltejs\/kit|nuxt|hono)$/.test(module) &&
        /^(?:default|fastify|Hono|NestFactory|create|defineNuxtConfig)$/.test(name)
      if (!(unknownOrm || framework) || reported.has(module)) return
      reported.add(module)
      diagnostics.push({ ...location(node), message:'Unsupported ' + (unknownOrm ? 'ORM' : 'framework') + ' used through ' + module })
    })
  }
}
