import type { CauseCode } from '../../shared/causes.js'
import { createHash } from 'node:crypto'
import type { Diagnostic, Feature, FlowNode, Location, Model, Write } from '../../shared/index.js'
import { classBody, identifier, inert, literal, method, moduleInfo, resolveClass, split, text, tokenize, type PhpFile, type Token } from './php.js'
import { migrationFile, readMigrations } from './schema.js'

export const routeFile = /^routes\/(?:api|web)\.php$/i
export const laravelSource = /^(?:routes\/(?:api|web)|app\/(?:Http\/Controllers|Models)\/.+|database\/migrations\/[^/]+)\.php$/i
const routeFacade = 'Illuminate\\Support\\Facades\\Route'
const databaseFacade = 'Illuminate\\Support\\Facades\\DB'
const eloquentModel = 'Illuminate\\Database\\Eloquent\\Model'
const verbs = new Set(['get', 'post', 'put', 'patch', 'delete', 'options'])
const reads = new Set(['all', 'get', 'first', 'firstOrFail', 'find', 'findOrFail', 'count', 'exists', 'pluck', 'value', 'paginate'])
const filters = new Set(['where', 'whereNull', 'whereNotNull', 'whereIn', 'orderBy', 'limit', 'select'])
const writes = new Map([['insert', 'create'], ['create', 'create'], ['update', 'update'], ['delete', 'delete'], ['upsert', 'upsert']])
const queryOp = (op: string) => reads.has(op) ? 'select' : writes.get(op)

export function scanLaravel(files: ReadonlyMap<string, string>, diagnostics: Diagnostic[], taken: Set<string>) {
  const sources: PhpFile[] = []
  let unreadableMigration = false
  for (const [file, source] of files) {
    if (!laravelSource.test(file)) continue
    const tokens = tokenize(source)
    if (typeof tokens === 'number') {
      diagnostics.push({ file, line:tokens, message:'Unresolved PHP syntax in Laravel source' })
      unreadableMigration ||= migrationFile.test(file)
    } else sources.push(moduleInfo(file, tokens))
  }
  const migrations = sources.filter(item => migrationFile.test(item.path))
  const { models, incomplete } = readMigrations(migrations, diagnostics)
  const schemaFiles = [...files.keys()].filter(file => migrationFile.test(file))
  const byClass = new Map<string, { file: PhpFile; members: Token[]; parent?: string } | null>()
  for (const file of sources) {
    if (!file.path.startsWith('app/')) continue
    const body = classBody(file)
    if (!body?.name || !file.namespace) continue
    const key = file.namespace + '\\' + body.name
    byClass.set(key, byClass.has(key) ? null : { ...body, file })
  }
  const eloquent = new Map<string, string>()
  for (const [name, declaration] of byClass) {
    if (!name.startsWith('App\\Models\\') || !declaration || resolveClass(declaration.file, declaration.parent) !== eloquentModel) continue
    const properties = split(declaration.members, ';').filter(item => item.length)
    if (!properties.every(item => item.length === 4 && item[0].text === 'protected' && item[2].text === '=' &&
      /^\$(?:table|fillable|guarded|hidden|visible)$/.test(item[1].text) && inert(item.slice(3)))) continue
    const declarations = properties.filter(item => item[1].text === '$table')
    const table = declarations.length === 1 ? declarations[0][3].literal : undefined
    if (table) eloquent.set(name, table)
  }

  const labels = new Map<string, string>()
  const symbolHashes: Record<string, string> = Object.create(null)
  const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
  const schemaDigest = digest(schemaFiles.map(file => [file, files.get(file)]))
  const modelDigest = digest(sources.filter(file => /^app\/Models\//.test(file.path)).map(file => files.get(file.path)))
  for (const [name, model] of models) {
    let label = name
    while (taken.has(label)) label = 'laravel.' + label
    labels.set(name, label)
    model.name = label
    symbolHashes[model.file + '#' + label] = digest([model, schemaDigest])
  }

  const features: Feature[] = []
  for (const file of sources.filter(item => routeFile.test(item.path))) {
    for (const tokens of split(file.body, ';').filter(item => item.length)) {
      const at = { file:file.path, line:tokens[0].line }
      const route = readRoute(file, tokens)
      if (!route) {
        diagnostics.push({ ...at, message:'Unresolved Laravel route registration' })
        continue
      }
      const { path, verb, controller, handler } = route
      const id = file.path + '#' + verb + ' ' + path + '@' + at.line
      const feature: Feature = { id, name:handler ?? verb, ...at, route:path, method:verb,
        triggers:[], reads:[], writes:[], nodes:[], edges:[], unknowns:[] }
      features.push(feature)
      const writesByOp = new Map<string, Write>()
      let predecessor: string | undefined
      function add(kind: FlowNode['kind'], description: string, site: Location, detail?: Pick<FlowNode, 'model' | 'op'>) {
        const id = String(feature.nodes.length)
        feature.nodes.push({ id, kind, text:description, ...site, ...detail })
        if (predecessor !== undefined) feature.edges.push({ from:predecessor, to:id })
        predecessor = id
      }
      function unknown(site: Location, cause: CauseCode, reason: string, dataReach?: true) {
        feature.unknowns.push({ ...site, reason, ...(dataReach && {dataReach}), cause })
        add('unknown', reason, site)
      }
      add('entry', verb + ' ' + path, at)
      const origin = controller && byClass.get(controller)
      const body = origin && handler && method(origin.members, handler)
      symbolHashes[id] = digest([files.get(file.path), origin && files.get(origin.file.path), schemaDigest,
        modelDigest])
      if (!origin || !body) {
        unknown(at, 'laravel.controller', 'Pabalu could not resolve the Laravel controller method')
        continue
      }
      if (route.hasMiddleware) unknown(at, 'laravel.framework', 'Laravel route middleware may add backend effects')
      if (method(origin.members, '__construct')) {
        unknown({ file:origin.file.path, line:body.line }, 'laravel.framework', 'Laravel controller construction may add backend effects')
      }
      if (body.params.some(token => {
        const name = resolveClass(origin.file, token.text)
        return name !== undefined && (byClass.has(name) || name.startsWith('App\\Models\\'))
      })) unknown({ file:origin.file.path, line:body.line }, 'laravel.framework', 'Laravel model binding or dependency injection may add backend effects')
      for (const statement of split(body.body, ';').filter(item => item.length)) {
        const site = { file:origin.file.path, line:statement[0].line }
        const returns = statement[0].text === 'return'
        const expression = returns ? statement.slice(1) :
          /^\$\w+$/.test(statement[0].text) && statement[1]?.text === '=' ? statement.slice(2) : statement
        const query = readQuery(origin.file, expression, eloquent)
        if (!query) {
          if (!inert(expression)) unknown(site, 'laravel.controller', 'Pabalu could not resolve this Laravel controller statement')
        } else {
          const model = labels.get(query.table)
          if (!model || incomplete || unreadableMigration) {
            unknown(site, 'laravel.table', 'Pabalu could not verify this Laravel table in the migration catalog', true)
          } else if (query.op === 'select') {
            if (!feature.reads.includes(model)) feature.reads.push(model)
            add('read', model + '.select', site, { model, op:query.op })
          } else {
            writesByOp.set(model + ':' + query.op, { model, op:query.op, conditional:true })
            add('write', model + '.' + query.op, site, { model, op:query.op })
          }
        }
        if (returns || ['throw', 'exit', 'die', 'goto'].includes(statement[0].text)) break
      }
      feature.writes = [...writesByOp.values()]
      if (predecessor !== undefined) feature.exits = [predecessor]
    }
  }
  return { features, models:[...models.values()] as Model[], schemaFiles, symbolHashes }
}

function readRoute(file: PhpFile, tokens: Token[]) {
  const [facade, access, method, args, ...tail] = tokens
  if (resolveClass(file, facade.text) !== routeFacade || access?.text !== '::' ||
      !verbs.has(method?.text) || args?.text !== '(') return
  const [uri, target, ...rest] = split(args.group!, ',')
  const path = uri && literal(uri)
  if (path === undefined || rest.length || /[\r\n]/.test(path)) return
  const targetArgs = target?.length === 1 && target[0].text === '[' ? split(target[0].group!, ',') : []
  const [classRef, action, ...extra] = targetArgs
  const controller = classRef?.length === 3 && text(classRef.slice(1)) === ':: class' ? resolveClass(file, classRef[0].text) : undefined
  const handler = action && literal(action)
  let hasMiddleware = false
  for (let index = 0; index < tail.length; index += 3) {
    const [arrow, key, args] = tail.slice(index, index + 3)
    if (arrow?.text !== '->' || !['name', 'middleware'].includes(key?.text) || args?.text !== '(' || !inert(args.group!)) return
    hasMiddleware ||= key.text === 'middleware'
  }
  return { path:'/' + path.replace(/^\/+/, ''), verb:method.text.toUpperCase(),
    ...(controller && identifier(handler) && !extra.length && { controller, handler }), hasMiddleware }
}

function readQuery(file: PhpFile, tokens: Token[], modelTables: Map<string, string>) {
  const [receiver, access, method, args] = tokens
  if (!receiver || access?.text !== '::' || !identifier(method?.text) || args?.text !== '(') return
  const binding = resolveClass(file, receiver.text)
  const builder = binding === databaseFacade
  const table = builder ? method.text === 'table' && literal(args.group!) : binding && modelTables.get(binding)
  if (!table || (!builder && !inert(args.group!))) return
  const starter = builder || (method.text === 'query' && !args.group!.length)
  let operation = method.text
  for (let index = 4; index < tokens.length; index += 3) {
    const [arrow, next, input] = tokens.slice(index, index + 3)
    if (arrow?.text !== '->' || !identifier(next?.text) || input?.text !== '(' || !inert(input.group!)) return
    if ((index !== 4 || !starter) && !filters.has(operation)) return
    operation = next.text
  }
  if (builder && ['all', 'create', 'findOrFail'].includes(operation)) return
  if (!builder && operation === 'all' && tokens.length !== 4) return
  const op = queryOp(operation)
  if (op) return { table, op }
}
