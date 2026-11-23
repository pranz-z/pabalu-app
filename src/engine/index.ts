import { createHash } from 'node:crypto'
import { Node } from 'ts-morph'
import type { ProjectFacts } from '../shared/index.js'
import { Walker, context } from './analysis/walker.js'
import { scanLaravel } from './laravel/index.js'
import { discoverEntries } from './entries/index.js'
import { compiler, location } from './project/compiler.js'
import { discover } from './project/files.js'
import { accessedKey, importSite } from './project/syntax.js'
import { readSchema } from './schema/index.js'
import { readSupabase } from './supabase/catalog.js'
import { detectStack } from './project/stack.js'
import { createSweep } from './sweep/index.js'
import { foreignData, noSchemaReason } from './sweep/foreign.js'

export async function scanProject(root: string, onFiles?: (files: ReadonlyMap<string, string>) => void, fixedRoot = false): Promise<ProjectFacts> {
  const diagnostics: ProjectFacts['diagnostics'] = []
  const { files } = await discover(root, diagnostics, fixedRoot)
  onFiles?.(files)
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
  const laravel = enabled.has('laravel') ? scanLaravel(files, diagnostics, new Set(models.map(model => model.name))) : undefined
  const declaredRelations = [...prisma.declaredRelations, ...supabase.relations, ...(postgres?.relations ?? [])]
  const schemaFiles = [...prisma.schemaFiles, ...supabase.schemaFiles, ...(postgres?.schemaFiles ?? [])]
  const schemaHashes = { ...prisma.symbolHashes, ...supabase.symbolHashes, ...postgres?.symbolHashes }
  const { entries, pages, symbolHashes } = discoverEntries(project)
  const analysis = context(project, prisma.models, generated, supabase, enabled.has('supabase'), postgres)
  const sweep = createSweep(project, generated)
  const sourceHashes = new Map<string, string>()
  const fingerprint = (file: string) => {
    if (!sourceHashes.has(file)) sourceHashes.set(file, createHash('sha256').update(files.get(file) ?? '').digest('hex'))
    return sourceHashes.get(file)
  }
  const foreignUse = foreignData(generated)
  const features = entries.map(entry => {
    const walker = new Walker(analysis, entry.kind)
    const foreign = foreignUse()
    try {
      walker.walk(entry)
    } catch {
      walker.report(entry.site,'Unable to complete precise analysis. Additional effects may be reachable.')
    }
    try {
      sweep.scan(entry,{covered:walker.covered,unreachable:walker.unreachable,externalCalls:walker.externalCalls,queryResults:walker.queryResults,escapedAssignments:walker.escapedAssignments, renderRoots:walker.renderRoots}, (node,reason) => walker.report(node,reason),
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
        if (!walker.flow.unknowns.some(item => item.file === file && item.line === line)) walker.report(found.node, found.reason)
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
  }).filter(feature => !feature.kind || feature.reads.length || feature.writes.length ||
    feature.mayRead?.length || feature.unknowns.length || feature.outside?.length)
  const visible = new Set(features.map(feature => feature.id))
  for (const page of pages) page.featureIds = page.featureIds.filter(id => visible.has(id))
  detectUnsupported(project.getSourceFiles(), diagnostics)
  return {
    features: [...features, ...(laravel?.features ?? [])], models: [...models, ...(laravel?.models ?? [])],
    declaredRelations, possibleRelations, pages, schemaFiles: [...schemaFiles, ...(laravel?.schemaFiles ?? [])],
    ...(stack.length && { stack }), symbolHashes: { ...schemaHashes, ...symbolHashes, ...laravel?.symbolHashes }, diagnostics,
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
      const unknownOrm = /^(?:drizzle-orm(?:\/|$)|typeorm$|sequelize$|@mikro-orm\/|mongoose$|knex$)/.test(module) &&
        /^(?:drizzle|DataSource|Sequelize|MikroORM|connect|createConnection|createPool|default|knex)$/.test(name)
      const framework = /^(?:express|fastify|koa|@nestjs\/core|@sveltejs\/kit|nuxt|hono)$/.test(module) &&
        /^(?:default|fastify|Hono|NestFactory|create|defineNuxtConfig)$/.test(name)
      if (!(unknownOrm || framework) || reported.has(module)) return
      reported.add(module)
      diagnostics.push({ ...location(node), message:'Unsupported ' + (unknownOrm ? 'ORM' : 'framework') + ' used through ' + module })
    })
  }
}
