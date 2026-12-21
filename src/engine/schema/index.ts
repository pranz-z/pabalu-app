import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import type { getSchema as ParseSchema, Value, KeyValue, PrismaParser as Parser, VisitorClassFactory as VisitorFactory } from '@mrleebo/prisma-ast'
// The pinned ESM bundle has the same API as the package declarations.
// @ts-expect-error The bundle subpath has no separate declaration file.
import { getSchema as parseEsm, PrismaParser, VisitorClassFactory } from '@mrleebo/prisma-ast/dist/prisma-ast.esm.js'
import type { Diagnostic, Model, Relation } from '../../shared/index.js'
import { configuredSchema, prismaConfigFile } from './config.js'

/** What deleting a row of `to` does to rows of `from` that point at it, by Prisma's rules. */
export interface ReferentialAction { from: string; to: string; onDelete: string }

const parse: typeof ParseSchema = parseEsm
const parser: Parser = new PrismaParser({ nodeLocationTracking: 'full' })
const makeVisitor: typeof VisitorFactory = VisitorClassFactory
const visitor = new (makeVisitor(parser))()

function hideBlockComments(source: string) {
  return source.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(
    /"(?:\\[\s\S]|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g,
    (token, offset: number, text: string) => {
      if (!token.startsWith('/*')) return token
      if (!token.endsWith('*/')) throw new Error('Unclosed block comment at line ' + text.slice(0, offset).split('\n').length)
      return token.replace(/[^\n]/g, ' ')
    },
  )
}

function format(value: Value | KeyValue): string {
  if (value === null || typeof value !== 'object') return String(value)
  if (Array.isArray(value)) return '[' + value.map(format).join(', ') + ']'
  switch (value.type) {
    case 'function': return value.name + '(' + (value.params ?? []).map(format).join(', ') + ')'
    case 'array': return format(value.args)
    case 'keyValue': return value.key + ': ' + format(value.value)
    case 'object': return '{ ' + value.properties.map(format).join(', ') + ' }'
  }
}

function schemaMatches(files: Map<string, string>, configured: string, base = '') {
  const path = posix.normalize(posix.join(base, configured.replaceAll('\\', '/'))).replace(/\/$/, '')
  if (path === '.' || (!/^(?:\/|\.\.(?:\/|$)|[a-z]:)/i.test(path))) {
    return [...files.keys()].filter(file => file.endsWith('.prisma') && (path === '.' || file === path || file.startsWith(path + '/')))
  }
  return []
}

function schemaPaths(files: Map<string, string>, diagnostics: Diagnostic[]) {
  // The project's own folder, and the folder of each workspace package of a monorepo (their manifests are in `files`).
  const folders = ['', ...[...files.keys()].filter(file => file.endsWith('/package.json')).map(file => file.slice(0, -'package.json'.length))]
  // `prisma.config.ts` (Prisma 7 and later) names the schema file or folder, relative to the config file.
  const fromConfig: string[] = []
  let configured = 0
  for (const folder of folders) {
    const config = prismaConfigFile(files, folder)
    const setting = config && configuredSchema(files.get(config)!, config)
    if (!config || setting === undefined) continue
    configured++
    const matches = schemaMatches(files, setting, folder)
    if (matches.length) fromConfig.push(...matches)
    else diagnostics.push({ file: config, line: 1, message: 'Configured Prisma schema has no readable project schema files' })
  }
  if (configured) return fromConfig
  let packaged: unknown
  try {
    packaged = JSON.parse(files.get('package.json')?.replace(/^\uFEFF/, '') ?? '{}')?.prisma?.schema
  } catch {
    diagnostics.push({ file: 'package.json', line: 1, message: 'Invalid package.json' })
  }
  if (typeof packaged === 'string') {
    const matches = schemaMatches(files, packaged)
    if (matches.length) return matches
    diagnostics.push({ file: 'package.json', line: 1, message: 'Configured Prisma schema has no readable project schema files' })
    return []
  }
  return [...files.keys()].filter(file => folders.some(folder => file === folder + 'schema.prisma' || file === folder + 'prisma/schema.prisma' || (file.startsWith(folder + 'prisma/schema/') && file.endsWith('.prisma'))))
}

export function readSchema(files: Map<string, string>, diagnostics: Diagnostic[]) {
  const models: Model[] = []
  const generated = new Set<string>()
  const owningFields = new Map<Model, Set<string>>()
  const relationNames = new Map<Model, Map<string, string | undefined>>()
  const onDeletes = new Map<Model, Map<string, string>>()
  let userModels = 0
  const foreignKeys = new Map<Model, Set<string>>()
  const symbolHashes: Record<string, string> = Object.create(null)
  const schemaFiles = schemaPaths(files, diagnostics)
  for (const file of schemaFiles) {
    try {
      const raw = files.get(file)!.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
      const source = hideBlockComments(raw)
      for (const block of parse(source, { parser, visitor }).list) {
        if (block.type === 'generator') {
          const assignments = block.assignments.filter(item => item.type === 'assignment')
          const provider = assignments.find(item => item.key === 'provider')?.value
          const output = assignments.find(item => item.key === 'output')?.value
          if (typeof provider === 'string' && /prisma-client/.test(provider) && typeof output === 'string') {
            const path = posix.join('/project', posix.dirname(file), unquote(output).replaceAll('\\', '/'))
            if (path.startsWith('/project/')) generated.add(path)
          }
        }
        if (block.type !== 'model' && block.type !== 'view' && block.type !== 'type') continue
        const offset = block.location?.startOffset
        if (offset !== undefined) {
          const content = blockText(source, raw, offset)
          if (content !== undefined) symbolHashes[file + '#' + block.name] = createHash('sha256').update(content).digest('hex')
        }
        const model: Model = { file, line: block.location?.startLine ?? 1, name: block.name, kind: block.type, fields: [] }
        const usedScalars = new Set<string>()
        foreignKeys.set(model, usedScalars)
        const owners = new Set<string>()
        owningFields.set(model, owners)
        const names = new Map<string, string | undefined>()
        relationNames.set(model, names)
        const actions = new Map<string, string>()
        onDeletes.set(model, actions)
        if (model.kind === 'model' && model.name === 'User') userModels++
        const mapping = block.properties.find(item => item.type === 'attribute' && item.name === 'map')
        if (mapping?.type === 'attribute' && mapping.args[0]) model.mappedName = unquote(format(mapping.args[0].value))
        for (const property of block.properties) {
          if (property.type !== 'field') continue
          const relationArgs = property.attributes?.find(attr => attr.name === 'relation')?.args ?? []
          // The name is the first unnamed argument or `name:`; it pairs the two sides of a relation.
          const named = relationArgs.map(argument => argument.value).map(value => typeof value === 'string' ? value
            : value && typeof value === 'object' && !Array.isArray(value) && value.type === 'keyValue' && value.key === 'name' ? format(value.value) : undefined)
            .find(value => value !== undefined)
          names.set(property.name, named === undefined ? undefined : unquote(named))
          for (const argument of relationArgs) {
            const item = argument.value
            if (item && typeof item === 'object' && !Array.isArray(item) && item.type === 'keyValue' && item.key === 'onDelete') actions.set(property.name, format(item.value))
            if (!item || typeof item !== 'object' || Array.isArray(item) || item.type !== 'keyValue' || item.key !== 'fields') continue
            owners.add(property.name)
            const value = item.value
            const names = Array.isArray(value) ? value : value && typeof value === 'object' && value.type === 'array' ? value.args : []
            for (const name of names) if (typeof name === 'string') usedScalars.add(name)
          }
          const defaultArg = property.attributes?.find(attr => attr.name === 'default')?.args?.[0]
          const mapArg = property.attributes?.find(attr => attr.name === 'map')?.args?.[0]
          model.fields.push({
            name: property.name, type: format(property.fieldType), optional: !!property.optional, list: !!property.array,
            structureHash: createHash('sha256').update(JSON.stringify(property.attributes?.map(attr =>
              [attr.name, attr.args?.map(arg => format(arg.value))]) ?? [])).digest('hex'),
            file, line: property.location?.startLine ?? model.line,
            ...(property.attributes?.some(attr => attr.name === 'id' || attr.name === 'unique') && { key: true }),
            ...(defaultArg && { default: format(defaultArg.value) }),
            ...(mapArg && { mappedName: unquote(format(mapArg.value)) }),
          })
        }
        for (const field of model.fields) if (usedScalars.has(field.name)) field.foreignKey = true
        for (const attribute of block.properties) {
          if (attribute.type !== 'attribute' || !['id', 'unique'].includes(attribute.name)) continue
          const value = attribute.args[0]?.value
          const items = Array.isArray(value) ? value : value && typeof value === 'object' && value.type === 'array' ? value.args : []
          for (const field of model.fields) if (items.some(item => typeof item === 'string' ? item === field.name
            : item && typeof item === 'object' && !Array.isArray(item) && item.type === 'function' && item.name === field.name)) field.key = true
        }
        if (models.some(existing => existing.name === model.name)) diagnostics.push({ file, line: model.line, message: 'Duplicate Prisma type ' + model.name })
        else models.push(model)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to parse Prisma schema'
      const position = /\b(?:line|at)\s+(\d+)(?=\b)/i.exec(message)
      const token = (error as { token?: { startLine?: number } })?.token
      const line = Number.isFinite(token?.startLine) ? token!.startLine! : Number(position?.[1] ?? files.get(file)!.split('\n').length)
      const detail = message.match(/but found:\s*(.+)/i)?.[1]
      diagnostics.push({ file, line, message: detail ? 'Unexpected token in Prisma schema ' + detail :
        message.replace(/\s+/g, ' ').slice(0, 260).trim() })
    }
  }

  const tables = new Map(models.filter(model => model.kind !== 'type').map(model => [model.name.toLowerCase(), model]))
  const user = userModels === 1 ? models.find(model => model.kind === 'model' && model.name === 'User') : undefined
  const actorColumns = /^(?:author|owner|creator|reporter|assignee|created_?by|updated_?by)$/i
  const declaredRelations: Relation[] = []
  const possibleRelations: Relation[] = []
  const referentialActions: ReferentialAction[] = []
  for (const model of tables.values()) {
    for (const field of model.fields) {
      const target = tables.get(field.type.toLowerCase())
      if (target) {
        if (owningFields.get(model)?.has(field.name)) {
          declaredRelations.push({ file: field.file, line: field.line, from: model.name, field: field.name, to: target.name })
          // Prisma's default is SetNull for an optional relation and Restrict for a required one.
          referentialActions.push({ from: model.name, to: target.name, onDelete: onDeletes.get(model)?.get(field.name) ?? (field.optional ? 'SetNull' : 'Restrict') })
        } else if (field.list && implicitSide(model, field.name, target)) {
          declaredRelations.push({ file: field.file, line: field.line, from: model.name, field: field.name, to: target.name })
        }
      } else if (!field.list && field.name !== 'id') {
        const name = field.name.replace(/(?:Id|_id)$/, '').toLowerCase()
        const possible = (name !== field.name.toLowerCase() ? tables.get(name) : undefined) ?? (actorColumns.test(name) ? user : undefined)
        if (possible && !foreignKeys.get(model)?.has(field.name)) {
          possibleRelations.push({ file: field.file, line: field.line, from: model.name, field: field.name, to: possible.name })
        }
      }
    }
  }
  return { models, generated, declaredRelations, possibleRelations, referentialActions, schemaFiles, symbolHashes }

  // An implicit many-to-many has a list field on both sides and no `fields:` on either. Its join table
  // `_AToB` is shown as one relation, from A: the model whose name sorts first, or for a self-relation the field.
  function implicitSide(model: Model, field: string, target: Model) {
    const name = relationNames.get(model)?.get(field)
    const partners = target.fields.filter(other => other.list && other.type === model.name && relationNames.get(target)?.get(other.name) === name &&
      !owningFields.get(target)?.has(other.name) && !(target === model && other.name === field))
    if (partners.length !== 1) return false
    return model === target ? field < partners[0].name : model.name < target.name
  }
}

function blockText(source: string, raw: string, start: number) {
  // Strings and comments can contain braces that do not delimit the declaration.
  const tokens = /"(?:\\[\s\S]|[^"\\])*"|\/\/[^\n]*|[{}]/g
  tokens.lastIndex = start
  let depth = 0
  for (let match = tokens.exec(source); match; match = tokens.exec(source)) {
    if (match[0] === '{') depth++
    if (match[0] === '}' && --depth === 0) return raw.slice(start,tokens.lastIndex)
  }
}

function unquote(value: string) {
  return value.replace(/^"|"$/g, '')
}
