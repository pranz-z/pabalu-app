import { createHash } from 'node:crypto'
import { availableParallelism } from 'node:os'
import { Worker } from 'node:worker_threads'
import { Node } from 'ts-morph'
import type { Feature, InfraItem, NextEntryKind, ProjectFacts } from '../shared/index.js'
import { Walker, context } from './analysis/walker.js'
import { scanLaravel } from './laravel/index.js'
import { discoverEntries } from './entries/index.js'
import { readFlutter } from './flutter/index.js'
import { readSwift } from './swift/index.js'
import { discoverScreens } from './reactnative/index.js'
import { discoverServerRoutes } from './server/index.js'
import type { FastifyInstances } from './server/fastify.js'
import { compiler, location } from './project/compiler.js'
import { discover, sourceExtension } from './project/files.js'
import { readInfrastructure } from './infrastructure/index.js'
import { readPipeline } from './pipeline/index.js'
import { accessedKey, importSite } from './project/syntax.js'
import { readSchema } from './schema/index.js'
import { readDrizzleSchema } from './drizzle/schema.js'
import { readFirestore } from './firestore/collections.js'
import { readMongo } from './mongodb/collections.js'
import { readEntities } from './typeorm/entities.js'
import { readModels as readSequelize } from './sequelize/models.js'
import { readQuerySchema } from './querybuilder/schema.js'
import { migrationsFor, readSql, type SqlCatalog } from './sqlmigrations/index.js'
import { readSupabase } from './supabase/catalog.js'
import { detectStack } from './project/stack.js'
import { createSweep } from './sweep/index.js'
import { foreignData, noSchemaReason } from './sweep/foreign.js'

export interface ScanOptions {
  /** Worker threads for the per-feature analysis. Defaults to a count based on project size. 1 disables them. */
  workers?: number
  onWorkers?: (count: number) => void
  /** Called once, before any feature, with everything but the features. */
  onSkeleton?: (skeleton: ScanSkeleton) => void
  /** Called once per traced entry, in the order entries finish. */
  onFeature?: (event: FeatureEvent) => void
}

/** An entry the scan will trace, in entry order. */
export interface ScanEntry { id: string; name: string; file: string; line: number; route?: string; method?: string; kind?: NextEntryKind }

/** The project before its features: page links are not yet filtered to the features that are shown. */
export interface ScanSkeleton { facts: Omit<ProjectFacts, 'features' | 'symbolHashes'>; entries: ScanEntry[] }

/** One traced entry. `feature` is absent when the entry is not shown as a feature. */
export interface FeatureEvent { at: number; id: string; feature?: Feature }

/** What analyze knows before its feature loop. Infrastructure is added by scanProject. */
interface AnalysisSkeleton { facts: Omit<ProjectFacts, 'features' | 'symbolHashes'>; entries: ScanEntry[]; drizzleDatabase?: InfraItem }

/** Progress hooks for one analysis, on this thread or posted from a worker. */
export interface AnalysisHooks { skeleton?: (skeleton: AnalysisSkeleton) => void; feature?: (event: FeatureEvent) => void }

/** Part of a scan, for features whose index is kept. */
export interface ShardResult {
  drizzleDatabase?: InfraItem
  facts: ProjectFacts
  /** Entries this part analysed, including ones dropped from the features. */
  ran: string[]
  index: number[]
}

export async function scanProject(root: string, onFiles?: (files: ReadonlyMap<string, string>) => void, fixedRoot = false, options: ScanOptions = {}): Promise<ProjectFacts> {
  const diagnostics: ProjectFacts['diagnostics'] = []
  const { files, config, others } = await discover(root, diagnostics, fixedRoot)
  onFiles?.(files)
  // A worker that fails hands the scan back to this thread, which reports only what it hasn't yet.
  // Another shard can finish a feature before the first one reports the skeleton: those wait for it.
  let skeletonSent = false
  const reported = new Set<number>()
  const waiting: FeatureEvent[] = []
  const report = (event: FeatureEvent) => {
    if (reported.has(event.at)) return
    reported.add(event.at)
    options.onFeature?.(event)
  }
  const hooks: AnalysisHooks = options.onSkeleton || options.onFeature ? {
    skeleton: ({ facts, entries, drizzleDatabase }: AnalysisSkeleton) => {
      if (skeletonSent) return
      skeletonSent = true
      options.onSkeleton?.({ facts: { ...structuredClone(facts), ...projectExtras(files, config, others, facts.stack, drizzleDatabase) }, entries })
      waiting.splice(0).forEach(report)
    },
    feature: event => skeletonSent ? report(event) : void waiting.push(event),
  } : {}
  const workers = workerCount(files, options.workers)
  if (workers > 1) {
    try {
      const facts = await inWorkers(files, diagnostics, workers, hooks)
      options.onWorkers?.(workers)
      return withInfrastructure(facts, files, config, others)
    } catch {
      // A worker that fails or can't start leaves the scan to this thread.
    }
  }
  return withInfrastructure(await analyze(files, [...diagnostics], () => true, true, hooks), files, config, others)
}

/** Config files never reach the feature analysis. The readers run in this thread, for the skeleton and after the features. */
function projectExtras(files: ReadonlyMap<string, string>, config: ReadonlyMap<string, string>, others: string[], stack: ProjectFacts['stack'], drizzleDatabase: InfraItem | undefined) {
  return {
    reviewEvidenceVersion: 1 as const,
    infrastructure: readInfrastructure(files, config, stack, drizzleDatabase),
    pipeline: readPipeline(files, config),
    ...(others.length && { unparsedFiles: others }),
  }
}

// Kept as assignments: Pabalu's bundled sample of its own code cites what the reference sweep finds through them.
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

/** A message from a shard worker: progress while it runs, then its result or error. */
export type ShardMessage = { skeleton: AnalysisSkeleton } | { feature: FeatureEvent } | { result: ShardResult } | { error: string }

async function inWorkers(files: Map<string, string>, diagnostics: ProjectFacts['diagnostics'], count: number, hooks: AnalysisHooks): Promise<ShardResult> {
  const shared = [...files]
  const progress = !!(hooks.skeleton || hooks.feature)
  const parts = await Promise.all(Array.from({ length: count }, (_, shard) => new Promise<ShardResult>((resolve, reject) => {
    const worker = new Worker(new URL('./shard.js', import.meta.url), { workerData: { files: shared, diagnostics, shard, count, progress } })
    worker.on('message', (message: ShardMessage) => {
      if ('skeleton' in message) return hooks.skeleton?.(message.skeleton)
      if ('feature' in message) return hooks.feature?.(message.feature)
      void worker.terminate()
      if ('result' in message) resolve(message.result)
      else reject(new Error(message.error || 'Scan worker failed'))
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
export async function analyzeShard(files: Map<string, string>, diagnostics: ProjectFacts['diagnostics'], shard: number, count: number, hooks: AnalysisHooks = {}) {
  // Every shard knows the whole skeleton; the first one reports it.
  return analyze(files, diagnostics, index => index % count === shard, shard === 0, shard === 0 ? hooks : { feature: hooks.feature })
}

/** Drops page links to features that were filtered out, once all features are known. */
function finish({ facts }: ShardResult): ProjectFacts {
  const visible = new Set(facts.features.map(feature => feature.id))
  for (const page of facts.pages) page.featureIds = page.featureIds.filter(id => visible.has(id))
  return facts
}

function shown(feature: Feature) {
  return !feature.kind || feature.opens?.length || feature.reads.length || feature.writes.length || feature.mayRead?.length || feature.unknowns.length || feature.outside?.length
}

async function analyze(files: Map<string, string>, diagnostics: ProjectFacts['diagnostics'], keep: (index: number) => boolean, extras = true, hooks: AnalysisHooks = {}): Promise<ShardResult> {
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
  const firestore = enabled.has('firestore') ? readFirestore(project, files, diagnostics, new Set(models.map(model => model.name))) : undefined
  if (firestore) models.push(...firestore.models)
  const mongo = enabled.has('mongodb') ? readMongo(project, diagnostics, new Set(models.map(model => model.name))) : undefined
  if (mongo) models.push(...mongo.models)
  const sqlDialects = (['mysql', 'sqlite'] as const).filter(id => enabled.has(id))
  const sqlCatalogs: Partial<Record<'mysql' | 'sqlite', SqlCatalog>> = {}
  for (const dialect of sqlDialects) {
    const order = migrationsFor(files, dialect, sqlDialects.length > 1)
    if (!order.length) continue
    const read = readSql(dialect, files, order, diagnostics, new Set(models.map(model => model.name)))
    sqlCatalogs[dialect] = read
    models.push(...read.models)
  }
  const sqlRead = Object.values(sqlCatalogs)
  const typeorm = enabled.has('typeorm') ? readEntities(project, diagnostics, new Set(models.map(model => model.name))) : undefined
  if (typeorm) models.push(...typeorm.models)
  const sequelize = enabled.has('sequelize') ? readSequelize(project, diagnostics, new Set(models.map(model => model.name))) : undefined
  if (sequelize) models.push(...sequelize.models)
  const queryLibraries = new Set((['knex', 'kysely'] as const).filter(id => enabled.has(id)))
  const querybuilder = queryLibraries.size ? readQuerySchema(project, diagnostics, new Set(models.map(model => model.name)), queryLibraries, sqlRead) : undefined
  if (querybuilder) models.push(...querybuilder.models)
  const laravel = enabled.has('laravel') ? scanLaravel(files, diagnostics, new Set(models.map(model => model.name))) : undefined
  const declaredRelations = [...prisma.declaredRelations, ...supabase.relations, ...(postgres?.relations ?? []), ...(drizzle?.relations ?? []), ...(firestore?.relations ?? []), ...(mongo?.relations ?? []), ...sqlRead.flatMap(item => item.relations), ...(typeorm?.relations ?? []), ...(sequelize?.relations ?? []), ...(querybuilder?.relations ?? [])]
  const schemaFiles = [...prisma.schemaFiles, ...supabase.schemaFiles, ...(postgres?.schemaFiles ?? []), ...(drizzle?.schemaFiles ?? []), ...(firestore?.schemaFiles ?? []), ...sqlRead.flatMap(item => item.schemaFiles), ...(typeorm?.schemaFiles ?? []), ...(sequelize?.schemaFiles ?? []), ...(querybuilder?.schemaFiles.filter(file => !sqlRead.some(read => read.schemaFiles.includes(file))) ?? [])]
  const schemaHashes = { ...prisma.symbolHashes, ...supabase.symbolHashes, ...postgres?.symbolHashes, ...drizzle?.symbolHashes, ...firestore?.symbolHashes, ...mongo?.symbolHashes, ...Object.assign({}, ...sqlRead.map(item => item.symbolHashes)), ...typeorm?.symbolHashes, ...sequelize?.symbolHashes, ...querybuilder?.symbolHashes }
  const { entries, pages, symbolHashes } = discoverEntries(project)
  const mobile = enabled.has('react-native') || enabled.has('expo')
  if (mobile) {
    const router = stack.some(item => item.id === 'expo') && /"expo-router"/.test(files.get('package.json') ?? '')
    const screens = discoverScreens(project, router, symbolHashes, diagnostics)
    entries.push(...screens.entries)
    pages.push(...screens.pages)
  }
  const fastify: FastifyInstances = { parameters: new Set(), decorators: new Map(), requests: new Map(), replies: new Map() }
  entries.push(...discoverServerRoutes(project, enabled, symbolHashes, fastify))
  const flutter = enabled.has('flutter') ? await readFlutter(files, diagnostics) : undefined
  if (flutter) {
    models.push(...flutter.models.filter(model => !models.some(item => item.name === model.name)))
    pages.push(...flutter.pages)
    Object.assign(symbolHashes, flutter.symbolHashes)
  }
  const swift = enabled.has('swift') ? await readSwift(files, diagnostics) : undefined
  if (swift) {
    models.push(...swift.models.filter(model => !models.some(item => item.name === model.name)))
    pages.push(...swift.pages)
    Object.assign(symbolHashes, swift.symbolHashes)
  }
  const analysis = context(project, prisma.models, generated, supabase, enabled.has('supabase'), postgres)
  analysis.drizzle = drizzle
  analysis.prismaActions = prisma.referentialActions
  if (firestore) analysis.firestore = { paths: firestore.paths }
  if (mongo) analysis.mongodb = mongo.context
  if (sqlDialects.length) analysis.sql = sqlCatalogs
  if (typeorm) analysis.typeorm = typeorm
  if (sequelize) analysis.sequelize = sequelize
  if (querybuilder) analysis.querybuilder = querybuilder
  if (enabled.has('fastify')) analysis.fastify = fastify
  analysis.mobile = mobile
  const sweep = createSweep(project, generated, !!mongo, sqlDialects.length > 0, !!typeorm, sequelize, !!querybuilder, enabled.has('koa'))
  const sourceHashes = new Map<string, string>()
  const fingerprint = (file: string) => {
    if (!sourceHashes.has(file)) sourceHashes.set(file, createHash('sha256').update(files.get(file) ?? '').digest('hex'))
    return sourceHashes.get(file)
  }
  const foreignUse = foreignData(generated, enabled.has('firestore'), !!mongo, sqlDialects.length > 0, !!typeorm, mobile, !!sequelize, !!querybuilder)
  // Nothing below depends on the features, so it runs before them and the skeleton is complete.
  detectUnsupported(project.getSourceFiles(), diagnostics, !!mongo, !!typeorm, !!sequelize, !!querybuilder, enabled)
  const drizzleDatabase: InfraItem | undefined = drizzle?.dialect && drizzle.dialectEvidence ? {
    id:'drizzle:' + drizzle.dialect, label:({postgresql:'PostgreSQL',sqlite:'SQLite',mysql:'MySQL',turso:'Turso'})[drizzle.dialect] + ' via Drizzle',
    evidence:[drizzle.dialectEvidence],
  } : undefined
  hooks.skeleton?.({
    facts: {
      models: [...models, ...(laravel?.models ?? [])], declaredRelations, possibleRelations, pages: flutter || swift ? pages.map(page => flutter?.pages.includes(page) || swift?.pages.includes(page) ? { ...page, featureIds: [] } : page) : pages,
      schemaFiles: [...schemaFiles, ...(laravel?.schemaFiles ?? [])], ...(stack.length && { stack }), diagnostics,
    },
    entries: entries.map(({ id, name, file, line, route, method, kind }) => ({ id, name, file, line, ...(route !== undefined && { route }), ...(method !== undefined && { method }), ...(kind && { kind }) })),
    ...(drizzleDatabase && { drizzleDatabase }),
  })
  const ran: string[] = []
  const index: number[] = []
  const features = entries.flatMap((entry, at) => keep(at) ? [{ entry, at }] : []).map(({ entry, at }) => {
    ran.push(entry.id)
    index.push(at)
    const screen = entry.kind === 'screen-load' || entry.kind === 'screen-action'
    const walker = new Walker(analysis, screen ? undefined : entry.kind)
    const foreign = foreignUse()
    try {
      walker.walk(entry)
    } catch {
      walker.report(entry.site, 'scan.limit', 'Unable to complete precise analysis. Additional effects may be reachable.')
    }
    try {
      sweep.scan(entry,{covered:walker.covered,unreachable:walker.unreachable,externalCalls:walker.externalCalls,queryResults:walker.queryResults,escapedAssignments:walker.escapedAssignments, renderRoots:walker.renderRoots}, (node,cause,reason,dataReach) => dataReach ? walker.reportData(node,cause,reason) : walker.report(node,cause,reason),
        node => {
          walker.dependencySources.add(node.getSourceFile())
          foreign.inspect(node, walker.rawSqlCovered.has(node))
        })
    } catch {
      walker.report(entry.site, 'scan.limit', 'Unable to complete the reference sweep. Additional effects may be reachable.')
    }
    for (const node of entry.unresolved ?? []) walker.report(node, 'nav.dynamic', 'Opens a screen whose name Pabalu can\'t work out')
    const outside: NonNullable<ProjectFacts['features'][number]['outside']> = []
    for (const found of foreign.found()) {
      if (found.outside) outside.push({ ...location(found.node), reason: found.reason, cause: found.cause })
      else {
        const { file, line } = location(found.node)
        // The walk may already have reported this very call.
        const previous = walker.flow.unknowns.find(item => item.file === file && item.line === line)
        if (previous) {
          if (previous.reason === found.reason) previous.dataReach = true
        }
        else walker.reportData(found.node, found.cause, found.reason)
      }
    }
    if (!entry.kind && !models.length && !supabase.schemaFiles.length && !postgres?.schemaFiles.length && !firestore && !mongo && !sqlDialects.length && !typeorm && !sequelize && !querybuilder) walker.report(entry.site, 'schema.none', noSchemaReason)
    const { reads, writes, nodes, edges, unknowns, exits, frameTable } = walker.flow
    const mayRead = [...walker.flow.mayRead].sort()
    const { id, name, file, line, triggers, route, method } = entry
    const dependencies = new Set([file, ...entry.roots.map(root => location(root).file),
      ...[...walker.dependencySources].map(source => location(source).file)])
    symbolHashes[id] = createHash('sha256').update(JSON.stringify([symbolHashes[id],
      ...(walker.builtQueries.length || [...writes.values()].some(write => write.attempt) ? [supabase.symbolHashes] : []),
      ...(walker.usedTypeorm ? [typeorm?.schemaFiles.map(path => [path, fingerprint(path)])] : []),
      ...(walker.usedSequelize ? [sequelize?.schemaFiles.map(path => [path, fingerprint(path)])] : []),
      ...(walker.usedQueryBuilder ? [querybuilder?.schemaFiles.map(path => [path, fingerprint(path)])] : []),
      ...(walker.usedSql ? [sqlRead.flatMap(item => item.schemaFiles).map(path => [path, fingerprint(path)])] : []),
      ...(walker.usedPostgres ? [postgres?.schemaFiles.map(path => [path, fingerprint(path)])] : []),
      ...(walker.usedFirestore ? [firestore?.schemaFiles.map(path => [path, fingerprint(path)])] : []),
      ...(walker.usedMongo ? [mongo?.schemaSources.map(path => [path, fingerprint(path)])] : []),
      [...dependencies].filter(path => files.has(path)).sort().map(path => [path, fingerprint(path)])])).digest('hex')
    const entryNode = nodes.find(node => node.kind === 'entry')
    if (entryNode) {
      const connected = new Set(edges.map(edge => edge.to))
      for (const node of nodes) if (node.kind === 'unknown' && !connected.has(node.id)) edges.push({from:entryNode.id,to:node.id,label:'may reach'})
    }
    const feature: Feature = { id, name, file, line, triggers, route, method, ...(entry.kind && { kind: entry.kind }), exits: [...exits], reads:[...reads], writes:[...writes.values()], ...(frameTable.length && { frameTable }), nodes, edges, unknowns, ...(outside.length && { outside }), ...(entry.opens && { opens: entry.opens }), ...(mayRead.length && { mayRead }) }
    hooks.feature?.({ at, id, ...(shown(feature) && { feature }) })
    return feature
  })
  const visible = features.flatMap((feature, i) => shown(feature) ? [{ feature, at: index[i] }] : [])
  return {
    ran, index: visible.map(item => item.at),
    ...(drizzleDatabase && { drizzleDatabase }),
    facts: {
      features: [...visible.map(item => item.feature), ...(extras ? laravel?.features ?? [] : []), ...(extras ? flutter?.features ?? [] : []), ...(extras ? swift?.features ?? [] : [])], models: [...models, ...(laravel?.models ?? [])],
      declaredRelations, possibleRelations, pages, schemaFiles: [...schemaFiles, ...(laravel?.schemaFiles ?? [])],
      ...(stack.length && { stack }), symbolHashes: { ...schemaHashes, ...symbolHashes, ...laravel?.symbolHashes }, diagnostics,
    },
  }
}

function detectUnsupported(sources: import('ts-morph').SourceFile[], diagnostics: ProjectFacts['diagnostics'], mongodb = false, typeorm = false, sequelize = false, querybuilder = false, enabled: ReadonlySet<string> = new Set()) {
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
      // Mongoose is read when MongoDB is detected.
      const unknownOrm = /^(?:typeorm$|sequelize$|@mikro-orm\/|mongoose$|knex$)/.test(module) && !(mongodb && module === 'mongoose') && !(typeorm && module === 'typeorm') && !(sequelize && module === 'sequelize') && !(querybuilder && module === 'knex') &&
        /^(?:drizzle|DataSource|Sequelize|MikroORM|connect|createConnection|createPool|default|knex)$/.test(name)
      const framework = /^(?:express|fastify|koa|@nestjs\/core|@sveltejs\/kit|nuxt|hono)$/.test(module) && !(module === 'express' && enabled.has('express')) && !(module === '@nestjs/core' && enabled.has('nestjs')) && !(module === 'fastify' && enabled.has('fastify')) && !(module === 'koa' && enabled.has('koa')) &&
        /^(?:default|fastify|Hono|NestFactory|create|defineNuxtConfig)$/.test(name)
      if (!(unknownOrm || framework) || reported.has(module)) return
      reported.add(module)
      diagnostics.push({ ...location(node), message:'Unsupported ' + (unknownOrm ? 'ORM' : 'framework') + ' used through ' + module })
    })
  }
}
