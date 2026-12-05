import type { InfraEvidence, InfraItem, InfraService, InfraVariable, Infrastructure, StackDetection } from '../../shared/index.js'
import { knownServices } from './services.js'

const hostingFiles: [RegExp, string, string][] = [
  [/^wrangler\.(?:jsonc?|toml)$/i, 'cloudflare', 'Cloudflare'], [/^vercel\.json$/i, 'vercel', 'Vercel'], [/^netlify\.toml$/i, 'netlify', 'Netlify'],
  [/^fly\.toml$/i, 'fly', 'Fly.io'], [/^render\.yaml$/i, 'render', 'Render'], [/^railway\.(?:json|toml)$/i, 'railway', 'Railway'],
  [/^(?:dockerfile|docker-compose\.ya?ml|compose\.ya?ml)$/i, 'container', 'Container'],
]
const adapters = ['@cloudflare/next-on-pages', '@opennextjs/cloudflare']
const prismaProviders: Record<string, string> = { postgresql: 'PostgreSQL', mysql: 'MySQL', sqlite: 'SQLite', sqlserver: 'SQL Server', mongodb: 'MongoDB', cockroachdb: 'CockroachDB' }
const exampleFile = /^\.env\.(?:example|sample|template|dist)$/i
const sourceFile = /\.(?:[cm]?[jt]s|[jt]sx)$/i
const databaseNames = /^(?:DATABASE_URL|DIRECT_URL|DIRECT_DATABASE_URL|POSTGRES_.*)$/
const name = '([A-Z][A-Z0-9_]*)'
const readers = [new RegExp('process\\.env\\.' + name, 'g'), new RegExp('process\\.env\\[[\'"]' + name + '[\'"]\\]', 'g'), new RegExp('import\\.meta\\.env\\.' + name, 'g'), new RegExp('\\benv\\([\'"]' + name + '[\'"]\\)', 'g')]

/** The variables that belong to one box of the diagram: a service, the database, or the app itself. */
export function variablesFor(infra: Infrastructure, id: string) {
  const [kind, name] = id.split(/:(.*)/s)
  if (kind === 'service') return infra.variables.filter(variable => variable.service === name)
  if (kind === 'database') return infra.variables.filter(variable => variable.service === 'database')
  if (id === 'app') return infra.variables.filter(variable => !variable.service)
  return []
}

const base = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const lineOf = (text: string, needle: string) => {
  const index = text.split('\n').findIndex(line => line.includes(needle))
  return index < 0 ? 1 : index + 1
}

/** Turns the config files and sources into what they say about hosting, database, services and variable names. Values are never read. */
export function readInfrastructure(sources: ReadonlyMap<string, string>, config: ReadonlyMap<string, string>, stack: StackDetection[] = [], drizzle?: InfraItem): Infrastructure {
  const merge = <T extends InfraItem>(map: Map<string, T>, item: T) => {
    const known = map.get(item.id)
    if (known) known.evidence.push(...item.evidence)
    else map.set(item.id, item)
  }
  let dependencies: string[] = [], allDependencies: string[] = []
  const manifest = sources.get('package.json') ?? ''
  try {
    const json = JSON.parse(manifest) as Record<string, Record<string, string> | undefined>
    dependencies = [...Object.keys(json.dependencies ?? {}), ...Object.keys(json.optionalDependencies ?? {})]
    allDependencies = [...dependencies, ...Object.keys(json.devDependencies ?? {})]
  } catch { /* no readable package.json */ }
  const at = (file: string, line: number): InfraEvidence[] => [{ file, line }]

  const hosting = new Map<string, InfraItem>()
  for (const file of [...config.keys()].sort()) {
    const match = hostingFiles.find(([pattern]) => pattern.test(base(file)))
    if (match) merge(hosting, { id: match[1], label: match[2], evidence: at(file, 1) })
  }
  for (const dependency of allDependencies.filter(item => adapters.includes(item))) {
    merge(hosting, { id: 'cloudflare', label: 'Cloudflare', evidence: at('package.json', lineOf(manifest, JSON.stringify(dependency))) })
  }

  const database = new Map<string, InfraItem>()
  if (drizzle) merge(database,drizzle)
  for (const [file, text] of [...sources].sort(([a], [b]) => a.localeCompare(b))) {
    if (!file.endsWith('.prisma')) continue
    const provider = /datasource\s+\w+\s*\{[^}]*?provider\s*=\s*"(\w+)"/s.exec(text)?.[1]
    if (provider && prismaProviders[provider]) {
      const line = lineOf(text, 'provider')
      merge(database, { id: 'prisma:' + provider, label: prismaProviders[provider] + ' via Prisma', evidence: at(file, line) })
    }
  }
  const migration = [...sources.keys()].sort().find(file => file.startsWith('supabase/migrations/'))
  if (config.has('supabase/config.toml')) merge(database, { id: 'supabase', label: 'Supabase', evidence: at('supabase/config.toml', 1) })
  else if (migration) merge(database, { id: 'supabase', label: 'Supabase', evidence: at(migration, 1) })
  for (const item of stack) {
    const evidence = item.evidence.slice(0, 1).map(({ file, line }) => ({ file, line }))
    if (item.id === 'pg') merge(database, { id: 'pg', label: 'PostgreSQL', evidence })
    if (item.id === 'neon') merge(database, { id: 'neon', label: 'Neon', evidence })
    if (item.id === 'firestore') merge(database, { id: 'firestore', label: 'Cloud Firestore', evidence })
    if (item.id === 'mongodb') merge(database, { id: 'mongodb', label: 'MongoDB', evidence })
    if (item.id === 'mysql') merge(database, { id: 'mysql', label: 'MySQL', evidence })
    if (item.id === 'sqlite') merge(database, { id: 'sqlite', label: 'SQLite', evidence })
    if (item.id === 'supabase' && !database.has('supabase')) merge(database, { id: 'supabase', label: 'Supabase', evidence })
  }

  const services = new Map<string, InfraService>()
  for (const dependency of dependencies) {
    const known = knownServices.find(item => item.packages?.includes(dependency) || (item.prefix && dependency.startsWith(item.prefix)))
    if (!known) continue
    const found = services.get(known.id) ?? services.set(known.id, { id: known.id, label: known.label, kind: known.kind, packages: [], evidence: [] }).get(known.id)!
    found.packages.push(dependency)
    found.evidence.push({ file: 'package.json', line: lineOf(manifest, JSON.stringify(dependency)) })
  }

  let middleware: Infrastructure['middleware']
  const middlewareFile = [...sources.keys()].sort().find(file => /^(?:src\/)?middleware\.(?:[cm]?[jt]s|[jt]sx)$/.test(file))
  if (middlewareFile) {
    const text = sources.get(middlewareFile)!
    const declared = /export\s+const\s+config\s*=\s*\{[^}]*?matcher\s*:\s*(\[[^\]]*\]|'[^']*'|"[^"]*")/s.exec(text)?.[1]
    const literals = declared ? [...declared.matchAll(/'([^']*)'|"([^"]*)"/g)].map(match => match[1] ?? match[2]) : []
    const onlyLiterals = !!declared && declared.replace(/'[^']*'|"[^"]*"/g, '').replace(/[\s,\[\]]/g, '') === ''
    const line = /export\s+const\s+config/.test(text) ? lineOf(text, 'export const config') : 1
    middleware = { file: middlewareFile, line, matcher: onlyLiterals ? literals : undefined }
  }

  const variables = new Map<string, InfraVariable>()
  const see = (variable: string, how: 'listed' | 'read', file: string) => {
    if (variable === 'NODE_ENV') return
    const found = variables.get(variable) ?? variables.set(variable, { name: variable, listed: false, read: false, files: [], public: /^(?:NEXT_PUBLIC_|VITE_)/.test(variable) }).get(variable)!
    found[how] = true
    if (!found.files.includes(file) && found.files.length < 5) found.files.push(file)
  }
  for (const [file, text] of [...config].sort(([a], [b]) => a.localeCompare(b))) {
    if (!exampleFile.test(base(file))) continue
    for (const line of text.split(/\r?\n/)) {
      const match = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/.exec(line)
      if (match) see(match[1], 'listed', file)
    }
  }
  for (const [file, text] of [...sources].sort(([a], [b]) => a.localeCompare(b))) {
    if (!sourceFile.test(file) && !file.endsWith('.prisma')) continue
    if (!text.includes('env')) continue
    for (const reader of readers) {
      reader.lastIndex = 0
      for (const match of text.matchAll(reader)) see(match[1], 'read', file)
    }
  }
  const hasDatabase = database.size > 0
  for (const variable of variables.values()) {
    if (hasDatabase && databaseNames.test(variable.name)) { variable.service = 'database'; continue }
    const key = knownServices.find(item => services.has(item.id) && (variable.name === item.key || variable.name.startsWith(item.key + '_')))
    if (key) variable.service = key.id
  }

  const byId = <T extends { id: string }>(map: Map<string, T>) => [...map.values()].sort((a, b) => a.id.localeCompare(b.id))
  return {
    hosting: byId(hosting), ...(middleware && { middleware }), database: byId(database), services: byId(services),
    variables: [...variables.values()].sort((a, b) => a.name.localeCompare(b.name)),
  }
}
