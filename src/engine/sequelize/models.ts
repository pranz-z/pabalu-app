import { createHash } from 'node:crypto'
import { Node, SyntaxKind, type ClassDeclaration, type Project, type SourceFile } from 'ts-morph'
import type { Diagnostic, Field, Model, Relation } from '../../shared/index.js'
import { location } from '../project/compiler.js'
import { importSite, references, staticKey, unwrap } from '../project/syntax.js'
import { requireSite } from '../firestore/modules.js'
import { tableName, type NameOptions } from './names.js'

export type AssociationKind = 'belongsTo' | 'hasMany' | 'hasOne' | 'belongsToMany'

export interface SequelizeLink {
  from: string
  to: string
  kind: AssociationKind
  /** The alias include and accessor methods use. */
  as?: string
  /** A `through` model of a `belongsToMany`. */
  through?: string
  /** A `through` given as a string that names no model: a junction table Pabalu has no model for. */
  throughTable?: string
  onDelete?: string
}

export interface SequelizeCatalog {
  models: Model[]
  relations: Relation[]
  schemaFiles: string[]
  symbolHashes: Record<string, string>
  /** `define` calls and model classes, to the model name. */
  defines: Map<Node, string>
  classes: Map<Node, string>
  links: SequelizeLink[]
  /** Models with hooks, which may run more effects on a write. Every model, when the hooks are on the Sequelize instance. */
  hooks: Set<string>
  allHooks: boolean
  /** Models whose default scope may add an `include`. */
  scoped: Set<string>
}

const modules = new Set(['sequelize', 'sequelize-typescript', '@sequelize/core'])
const associations = new Set<AssociationKind>(['belongsTo', 'hasMany', 'hasOne', 'belongsToMany'])
const hookName = /^(?:addHook|hook|(?:before|after)[A-Z]\w*)$/
const typescriptAssociations: Record<string, AssociationKind> = { BelongsTo: 'belongsTo', HasMany: 'hasMany', HasOne: 'hasOne', BelongsToMany: 'belongsToMany' }

/** A name imported (or required) from a Sequelize package. */
export function sequelizeImport(node: Node): { module: string; name: string } | undefined {
  const site = importSite(node) ?? requireSite(node)
  return site && modules.has(site.module) ? site : undefined
}

function text(node: Node | undefined): string | undefined {
  const value = node && unwrap(node)
  return value && (Node.isStringLiteral(value) || Node.isNoSubstitutionTemplateLiteral(value)) ? value.getLiteralText() : undefined
}

function flag(node: Node | undefined): boolean | undefined {
  const value = node && unwrap(node)
  if (!value) return
  if (value.getKind() === SyntaxKind.TrueKeyword) return true
  if (value.getKind() === SyntaxKind.FalseKeyword) return false
}

/** A property of an object literal; `readable` is false when a spread or computed key could hide it. */
function property(object: Node | undefined, name: string): { value?: Node; readable: boolean } {
  if (!object || !Node.isObjectLiteralExpression(object)) return { readable: false }
  let readable = true
  for (const item of object.getProperties()) {
    if (Node.isPropertyAssignment(item)) {
      const key = staticKey(item.getNameNode())
      if (key === name) return { value: item.getInitializer(), readable: true }
      if (key === undefined) readable = false
    } else if (Node.isShorthandPropertyAssignment(item)) {
      if (item.getName() === name) return { value: item.getNameNode(), readable: true }
    } else if (Node.isSpreadAssignment(item)) readable = false
    else if (Node.isMethodDeclaration(item) && staticKey(item.getNameNode()) === name) return { value: item, readable: true }
  }
  return { readable }
}

const option = (object: Node | undefined, name: string) => property(object, name).value

/** `new Sequelize(...)`, from any of the Sequelize packages. */
export function isSequelizeConstruct(node: Node): boolean {
  if (!Node.isNewExpression(node)) return false
  const site = sequelizeImport(node.getExpression())
  return site?.name === 'Sequelize' || ((site?.name === 'default' || site?.name === '*') && site.module === 'sequelize')
}

/** The value an identifier stands for, through `const`, imports and `export default`. */
function origin(node: Node, depth = 0): Node | undefined {
  const value = unwrap(node)
  if (depth > 10) return
  if (!Node.isIdentifier(value)) return value
  let symbol = value.getSymbol()
  if (symbol?.isAlias()) symbol = symbol.getAliasedSymbol()
  const declaration = symbol?.getDeclarations()[0]
  if (!declaration) return
  if (Node.isVariableDeclaration(declaration)) {
    const init = declaration.getInitializer()
    if (!init) return declaration
    const required = unwrap(init)
    if (Node.isCallExpression(required) && required.getExpression().getText() === 'require') return requiredValue(required, depth)
    return origin(init, depth + 1)
  }
  if (Node.isExportAssignment(declaration)) return origin(declaration.getExpression(), depth + 1)
  return declaration
}

/** What `require('./x')` gives: `module.exports = value` or `export default value` in that file. */
function requiredValue(call: import('ts-morph').CallExpression, depth: number): Node | undefined {
  const target = text(call.getArguments()[0])
  if (!target || !target.startsWith('.')) return
  const source = call.getSourceFile()
  const base = source.getDirectoryPath() + '/' + target
  const project = source.getProject()
  const file = ['', '.ts', '.js', '.tsx', '.jsx', '.cjs', '.mjs', '/index.ts', '/index.js'].map(ext => project.getSourceFile(base + ext)).find(item => !!item)
  if (!file) return
  for (const statement of file.getStatements()) {
    if (Node.isExportAssignment(statement)) return origin(statement.getExpression(), depth + 1)
    if (Node.isExpressionStatement(statement)) {
      const expression = statement.getExpression()
      if (Node.isBinaryExpression(expression) && expression.getOperatorToken().getKind() === SyntaxKind.EqualsToken && expression.getLeft().getText() === 'module.exports') return origin(expression.getRight(), depth + 1)
    }
  }
}

/** A Sequelize instance: a `new Sequelize(...)` the code reaches statically, or a function parameter named like one. */
function isInstance(node: Node): boolean {
  const value = origin(node)
  if (!value) return false
  if (isSequelizeConstruct(value)) return true
  return Node.isParameterDeclaration(value) && /sequelize/i.test(value.getName())
}

/** The type of an attribute: `DataTypes.STRING(50)` is `STRING`. */
function typeOf(node: Node | undefined): string | undefined {
  let value = node && unwrap(node)
  if (value && Node.isCallExpression(value)) value = unwrap(value.getExpression())
  if (value && Node.isPropertyAccessExpression(value)) return value.getName()
  if (value && Node.isIdentifier(value)) return value.getText()
}

interface Draft { name: string; raw: string; site: Node; fields: Field[]; shape: unknown[]; options?: Node; table?: string; noTable?: string }

function readAttributes(attributes: Node | undefined, draft: Draft, warn: (node: Node, message: string) => void) {
  if (!attributes) return
  const object = unwrap(attributes)
  if (!Node.isObjectLiteralExpression(object)) { warn(attributes, 'Cannot read the Sequelize attributes of ' + draft.name); return }
  for (const item of object.getProperties()) {
    if (!Node.isPropertyAssignment(item)) { warn(item, 'Cannot read a Sequelize attribute of ' + draft.name); continue }
    const name = staticKey(item.getNameNode())
    const value = unwrap(item.getInitializer()!)
    if (!name) { warn(item, 'Cannot read a Sequelize attribute of ' + draft.name); continue }
    const where = location(item)
    if (Node.isObjectLiteralExpression(value)) {
      const type = typeOf(option(value, 'type')) ?? 'unknown'
      const key = flag(option(value, 'primaryKey')) === true
      const required = key || flag(option(value, 'allowNull')) === false
      const defaultValue = option(value, 'defaultValue')?.getText()
      const mapped = text(option(value, 'field'))
      const foreignKey = !!option(value, 'references')
      draft.fields.push({ ...where, name, type, optional: !required, list: false, ...(key && { key: true }), ...(foreignKey && { foreignKey: true }), ...(defaultValue !== undefined && { default: defaultValue }), ...(mapped && { mappedName: mapped }) })
      draft.shape.push([name, type, required, key, defaultValue, mapped, foreignKey])
    } else {
      const type = typeOf(value) ?? 'unknown'
      draft.fields.push({ ...where, name, type, optional: true, list: false })
      draft.shape.push([name, type])
    }
  }
}

/** Global `define` options of the Sequelize instances: undefined when one of them can't be read. */
function globalOptions(sources: SourceFile[]): NameOptions | undefined {
  let found: NameOptions | undefined
  let first = true
  for (const source of sources) {
    for (const node of source.getDescendantsOfKind(SyntaxKind.NewExpression)) {
      if (!isSequelizeConstruct(node)) continue
      const args = node.getArguments().map(arg => unwrap(arg))
      const options = args.filter(arg => !Node.isStringLiteral(arg) && !Node.isNoSubstitutionTemplateLiteral(arg) && !Node.isTemplateExpression(arg) && !(Node.isPropertyAccessExpression(arg) && /^process\.env\./.test(arg.getText())) && !Node.isNonNullExpression(arg))
      let current: NameOptions = {}
      for (const arg of options) {
        if (!Node.isObjectLiteralExpression(arg)) return
        const define = property(arg, 'define')
        if (!define.readable) return
        if (!define.value) continue
        const inner = unwrap(define.value)
        if (!Node.isObjectLiteralExpression(inner)) return
        for (const key of ['freezeTableName', 'underscored'] as const) {
          const entry = property(inner, key)
          if (!entry.readable) return
          if (!entry.value) continue
          const value = flag(entry.value)
          if (value === undefined) return
          current = { ...current, [key]: value }
        }
        if (property(inner, 'hooks').value) current = { ...current, hooks: true } as NameOptions
      }
      if (!first && JSON.stringify(found) !== JSON.stringify(current)) return
      found = current
      first = false
    }
  }
  return found ?? {}
}

/** Reads Sequelize models (`define`, `Model.init`, `sequelize-typescript` classes) and their associations. */
export function readModels(project: Project, diagnostics: Diagnostic[], reserved = new Set<string>()): SequelizeCatalog {
  const catalog: SequelizeCatalog = { models: [], relations: [], schemaFiles: [], symbolHashes: Object.create(null), defines: new Map(), classes: new Map(), links: [], hooks: new Set(), allHooks: false, scoped: new Set() }
  const warn = (node: Node, message: string) => diagnostics.push({ ...location(node), message })
  const sources = project.getSourceFiles().filter(source => !source.isDeclarationFile() && /\bsequelize\b|sequelize-typescript|@sequelize\/core/i.test(source.getFullText()))
  const globals = globalOptions(sources)
  if (globals && (globals as { hooks?: boolean }).hooks) catalog.allHooks = true
  const drafts: Draft[] = []
  const typed: { cls: ClassDeclaration; classes: ClassDeclaration[]; name: string }[] = []
  const names = new Set<string>()
  const claim = (raw: string, node: Node) => {
    const name = reserved.has(raw) ? 'sequelize.' + raw : raw
    if (names.has(name) || reserved.has(name)) { warn(node, 'Ambiguous Sequelize model name ' + raw); return }
    names.add(name)
    return name
  }

  for (const source of sources) {
    // `sequelize.define('Name', { ... }, { ... })`
    for (const call of source.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const callee = unwrap(call.getExpression())
      if (!Node.isPropertyAccessExpression(callee) || callee.getName() !== 'define') continue
      const [first, attributes, options] = call.getArguments()
      const raw = text(first)
      if (raw === undefined || !isInstance(callee.getExpression())) continue
      const name = claim(raw, call)
      if (!name) continue
      const draft: Draft = { name, raw, site: call, fields: [], shape: [], options: options && unwrap(options) }
      readAttributes(attributes, draft, warn)
      drafts.push(draft)
      catalog.defines.set(call, name)
    }
    for (const cls of source.getClasses()) {
      const name = cls.getName()
      const { parent, classes } = lineage(cls)
      if (!name || !parent || parent.name !== 'Model') continue
      const table = cls.getDecorators().find(item => typescriptName(item) === 'Table')
      if (parent.module === 'sequelize-typescript') {
        if (!table) continue
        readTypescriptClass(cls, classes, table, drafts, catalog, claim, typed)
        continue
      }
      if (classes.length > 1) continue
      // `class X extends Model {}` and `X.init({ ... }, { sequelize, ... })` in the same file.
      const init = source.getDescendantsOfKind(SyntaxKind.CallExpression).find(call => {
        const callee = unwrap(call.getExpression())
        return Node.isPropertyAccessExpression(callee) && callee.getName() === 'init' && origin(callee.getExpression()) === cls
      })
      if (!init) continue
      const [attributes, options] = init.getArguments()
      const modelName = text(option(options && unwrap(options), 'modelName')) ?? name
      const claimed = claim(modelName, cls)
      if (!claimed) continue
      const draft: Draft = { name: claimed, raw: modelName, site: cls, fields: [], shape: [], options: options && unwrap(options) }
      readAttributes(attributes, draft, warn)
      drafts.push(draft)
      catalog.classes.set(cls, claimed)
    }
  }

  // Table names, scopes and hooks from the model options.
  for (const draft of drafts) {
    if (draft.table !== undefined || draft.noTable) continue
    const options = draft.options
    if (options && !Node.isObjectLiteralExpression(options)) { draft.noTable = 'options'; continue }
    const explicit = option(options, 'tableName')
    if (explicit && text(explicit) === undefined) { draft.noTable = 'tableName'; continue }
    if (option(options, 'name')) { draft.noTable = 'name'; continue }
    const own: NameOptions = {}
    for (const key of ['freezeTableName', 'underscored'] as const) {
      const value = option(options, key)
      if (value) own[key] = flag(value)
    }
    if (Object.values(own).some(value => value === undefined) || (options && !property(options, 'tableName').readable) || (!globals && text(explicit) === undefined)) { draft.noTable = 'options'; continue }
    draft.table = tableName(draft.raw, { ...globals, ...own, ...(text(explicit) !== undefined && { tableName: text(explicit) }) })
    if (draft.table === undefined) draft.noTable = 'plural'
  }
  for (const draft of drafts) {
    const options = draft.options
    if (options && Node.isObjectLiteralExpression(options)) {
      if (option(options, 'hooks')) catalog.hooks.add(draft.name)
      const scope = option(options, 'defaultScope')
      if (scope && (!Node.isObjectLiteralExpression(unwrap(scope)) || scope.getDescendants().some(node => Node.isPropertyAssignment(node) && staticKey(node.getNameNode()) === 'include'))) catalog.scoped.add(draft.name)
    }
  }

  const modelOf = (node: Node | undefined) => node && resolveModel(catalog, node)
  // Associations, hooks and scopes added by calls on a model, in any file: one that only imports the models
  // (`models/index.js`) need not mention Sequelize at all.
  const callers = project.getSourceFiles().filter(source => !source.isDeclarationFile() && /\.(?:belongsTo|hasMany|hasOne|belongsToMany|addHook|hook|before[A-Z]|after[A-Z]|addScope)\b/.test(source.getFullText()))
  for (const source of callers) {
    for (const call of source.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const callee = unwrap(call.getExpression())
      if (!Node.isPropertyAccessExpression(callee)) continue
      const method = callee.getName()
      if (!associations.has(method as AssociationKind) && !hookName.test(method) && method !== 'addScope') continue
      const from = modelOf(callee.getExpression())
      if (hookName.test(method)) {
        if (from) catalog.hooks.add(from)
        else if (isInstance(callee.getExpression())) catalog.allHooks = true
        continue
      }
      if (method === 'addScope') {
        if (from && text(call.getArguments()[0]) === 'defaultScope') catalog.scoped.add(from)
        continue
      }
      const [targetNode, optionsNode] = call.getArguments()
      const to = modelOf(targetNode)
      if (!from && !to) continue
      if (!from || !to) { warn(call, 'Cannot resolve the Sequelize association ' + callee.getText()); continue }
      const options = optionsNode && unwrap(optionsNode)
      if (options && !Node.isObjectLiteralExpression(options)) { warn(call, 'Cannot read the Sequelize association options of ' + callee.getText()); continue }
      addLink(catalog, { from, to, kind: method as AssociationKind, options, site: call, warn })
    }
  }

  readTypescriptLinks(catalog, typed, warn)
  for (const draft of drafts) {
    const model: Model = { ...location(draft.site), name: draft.name, ...(draft.table !== undefined && { mappedName: draft.table }), kind: 'model', fields: draft.fields }
    if (draft.noTable === 'plural') warn(draft.site, 'Pabalu does not compute the default table name of Sequelize model ' + draft.name)
    else if (draft.noTable) warn(draft.site, 'Cannot read the table name of Sequelize model ' + draft.name)
    catalog.models.push(model)
    if (!catalog.schemaFiles.includes(model.file)) catalog.schemaFiles.push(model.file)
    const links = catalog.links.filter(link => link.from === draft.name).map(link => [link.kind, link.to, link.as, link.through, link.throughTable, link.onDelete])
    catalog.symbolHashes[model.file + '#' + draft.name] = createHash('sha256').update(JSON.stringify([draft.table, draft.shape, links])).digest('hex')
  }
  catalog.relations = relationsOf(catalog)
  return catalog
}

interface Pending { from: string; to: string; kind: AssociationKind; options?: Node; site: Node; warn: (node: Node, message: string) => void; alias?: string; foreignKey?: string; otherKey?: string; through?: Node }

const relationKeys = new WeakMap<SequelizeLink, { foreignKey?: string; otherKey?: string }>()

function addLink(catalog: SequelizeCatalog, pending: Pending) {
  const { from, to, kind, options, site, warn } = pending
  const alias = option(options, 'as')
  const as = pending.alias ?? (text(alias) ?? text(option(alias && unwrap(alias), 'plural')))
  if (alias && as === undefined) { warn(site, 'Cannot read the Sequelize association alias of ' + from); return }
  const keyOf = (node: Node | undefined) => text(node) ?? text(option(node && unwrap(node), 'name'))
  const foreignKey = pending.foreignKey ?? keyOf(option(options, 'foreignKey'))
  const otherKey = pending.otherKey ?? keyOf(option(options, 'otherKey'))
  const onDelete = text(option(options, 'onDelete'))
  const link: SequelizeLink = { from, to, kind, ...(as !== undefined && { as }), ...(onDelete && { onDelete }) }
  if (kind === 'belongsToMany') {
    let through = pending.through ?? option(options, 'through')
    const inner = through && unwrap(through)
    if (inner && Node.isObjectLiteralExpression(inner)) through = option(inner, 'model')
    const name = through && text(through)
    const model = through && name === undefined ? resolveModel(catalog, through) : name !== undefined ? catalog.models.find(item => item.name === name)?.name ?? draftName(catalog, name) : undefined
    if (model) link.through = model
    else if (name !== undefined) link.throughTable = name
    else { warn(site, 'Cannot resolve the Sequelize through model of ' + from + '.belongsToMany'); return }
  }
  relationKeys.set(link, { foreignKey, otherKey })
  catalog.links.push(link)
}

/** A model named by a string, among the models found so far. */
function draftName(catalog: SequelizeCatalog, name: string): string | undefined {
  return [...catalog.defines.values(), ...catalog.classes.values()].find(item => item === name)
}

function relationsOf(catalog: SequelizeCatalog): Relation[] {
  const found: (Relation & { defaulted: boolean })[] = []
  const add = (relation: Relation, defaulted: boolean) => {
    if (found.some(item => item.from === relation.from && item.to === relation.to && item.field === relation.field)) return
    found.push({ ...relation, defaulted })
  }
  const site = (name: string) => catalog.models.find(model => model.name === name)!
  for (const link of catalog.links) {
    const keys = relationKeys.get(link) ?? {}
    const at = (name: string) => ({ file: site(name).file, line: site(name).line })
    if (link.kind === 'belongsTo') add({ ...at(link.from), from: link.from, field: keys.foreignKey ?? link.as ?? link.to, to: link.to }, !keys.foreignKey)
    else if (link.kind === 'hasMany' || link.kind === 'hasOne') add({ ...at(link.to), from: link.to, field: keys.foreignKey ?? link.from, to: link.from }, !keys.foreignKey)
    else if (link.through) {
      add({ ...at(link.through), from: link.through, field: keys.foreignKey ?? link.from, to: link.from }, !keys.foreignKey)
      add({ ...at(link.through), from: link.through, field: keys.otherKey ?? link.to, to: link.to }, !keys.otherKey)
    }
  }
  // A side whose key Pabalu named by default is dropped when another side of the same pair names it, or came first.
  return found.filter((item, index) => !item.defaulted || !found.some((other, at) => other !== item && other.from === item.from && other.to === item.to && (!other.defaulted || at < index)))
    .map(({ defaulted: _, ...relation }) => relation)
}

/** The model a node statically stands for: a model class, a `define` call, `sequelize.models.X`, through `const` and imports. */
export function resolveModel(catalog: Pick<SequelizeCatalog, 'defines' | 'classes'>, node: Node): string | undefined {
  const value = origin(node)
  if (!value) return
  if (catalog.classes.has(value)) return catalog.classes.get(value)
  if (catalog.defines.has(value)) return catalog.defines.get(value)
  if (Node.isPropertyAccessExpression(value)) {
    const base = unwrap(value.getExpression())
    if (Node.isPropertyAccessExpression(base) && base.getName() === 'models' && isInstance(base.getExpression())) {
      const name = value.getName()
      return [...catalog.defines.values(), ...catalog.classes.values()].find(item => item === name)
    }
  }
}

function typescriptName(decorator: Node): string | undefined {
  if (!Node.isDecorator(decorator)) return
  const call = decorator.getCallExpression()
  const target = call ? call.getExpression() : decorator.getExpression()
  const site = importSite(target)
  return site?.module === 'sequelize-typescript' ? site.name : undefined
}

/** `() => Target`: the class it returns. */
function arrowTarget(node: Node | undefined): ClassDeclaration | undefined {
  const arrow = node && unwrap(node)
  if (!arrow || !(Node.isArrowFunction(arrow) || Node.isFunctionExpression(arrow))) return
  const body = arrow.getBody()
  const value = Node.isBlock(body) ? undefined : unwrap(body)
  const found = value && origin(value)
  return found && Node.isClassDeclaration(found) ? found : undefined
}

/** A class and the project classes it extends, nearest first, with the Sequelize class at the end of the line. */
function lineage(cls: ClassDeclaration) {
  const classes = [cls]
  for (;;) {
    const base = classes[classes.length - 1].getExtends()?.getExpression()
    const parent = base && sequelizeImport(base)
    if (parent || !base) return { parent, classes }
    const next = references(unwrap(base)).find(Node.isClassDeclaration)
    if (!next || classes.includes(next)) return { classes }
    classes.push(next)
  }
}

function readTypescriptClass(cls: ClassDeclaration, classes: ClassDeclaration[], table: import('ts-morph').Decorator, drafts: Draft[], catalog: SequelizeCatalog, claim: (raw: string, node: Node) => string | undefined,
  typed: { cls: ClassDeclaration; classes: ClassDeclaration[]; name: string }[]) {
  const options = table.getCallExpression()?.getArguments()[0]
  const object = options && unwrap(options)
  const raw = text(option(object, 'modelName')) ?? cls.getName()!
  const name = claim(raw, cls)
  if (!name) return
  const draft: Draft = { name, raw, site: cls, fields: [], shape: [], options: object }
  for (const prop of properties(classes)) {
    const decorators = prop.getDecorators().map(item => ({ item, name: typescriptName(item) })).filter(item => !!item.name)
    const column = decorators.find(item => item.name === 'Column')
    if (!column) continue
    const arg = column.item.getCallExpression()?.getArguments()[0]
    const inner = arg && unwrap(arg)
    const settings = inner && Node.isObjectLiteralExpression(inner) ? inner : undefined
    const type = (settings ? typeOf(option(settings, 'type')) : typeOf(inner)) ?? prop.getTypeNode()?.getText() ?? 'unknown'
    const key = decorators.some(item => item.name === 'PrimaryKey') || flag(option(settings, 'primaryKey')) === true
    const allowNull = decorators.find(item => item.name === 'AllowNull')?.item.getCallExpression()?.getArguments()[0]
    const required = key || flag(option(settings, 'allowNull')) === false || (allowNull !== undefined && flag(allowNull) === false)
    const foreignKey = decorators.some(item => item.name === 'ForeignKey')
    const defaultValue = (decorators.find(item => item.name === 'Default')?.item.getCallExpression()?.getArguments()[0] ?? option(settings, 'defaultValue'))?.getText()
    const mapped = text(option(settings, 'field'))
    draft.fields.push({ ...location(prop), name: prop.getName(), type, optional: !required, list: false, ...(key && { key: true }), ...(foreignKey && { foreignKey: true }), ...(defaultValue !== undefined && { default: defaultValue }), ...(mapped && { mappedName: mapped }) })
    draft.shape.push([prop.getName(), type, required, key, defaultValue, mapped, foreignKey])
  }
  drafts.push(draft)
  catalog.classes.set(cls, name)
  typed.push({ cls, classes, name })
  // `@AfterCreate static log() { … }` runs with the model's writes; `@DefaultScope` may add an include to every read.
  if (classes.some(item => item.getStaticMethods().some(method => method.getDecorators().some(decorator => /^(?:Before|After)[A-Z]/.test(typescriptName(decorator) ?? ''))))) catalog.hooks.add(name)
  if (classes.some(item => item.getDecorators().some(decorator => typescriptName(decorator) === 'DefaultScope' && /\binclude\b/.test(decorator.getText())))) catalog.scoped.add(name)
}

/** The properties of a class and what it extends; a property declared again hides the inherited one. */
function properties(classes: ClassDeclaration[]) {
  const own = new Map(classes.toReversed().flatMap(item => item.getProperties().map(prop => [prop.getName(), prop] as const)))
  return [...own.values()]
}

/** `@BelongsTo(() => X)`, `@HasMany(() => X, options)`, `@BelongsToMany(() => X, () => Through)`: the alias is the property name. */
function readTypescriptLinks(catalog: SequelizeCatalog, typed: { classes: ClassDeclaration[]; name: string }[], warn: (node: Node, message: string) => void) {
  for (const { classes, name } of typed) {
    for (const prop of properties(classes)) {
      for (const decorator of prop.getDecorators()) {
        const kind = typescriptAssociations[typescriptName(decorator) ?? '']
        if (!kind) continue
        const args = decorator.getCallExpression()?.getArguments() ?? []
        const target = arrowTarget(args[0])
        const to = target && catalog.classes.get(target)
        if (!to) { warn(prop, 'Cannot resolve the Sequelize association target of ' + name + '.' + prop.getName()); continue }
        const rest = args.slice(kind === 'belongsToMany' ? 2 : 1).map(arg => unwrap(arg))
        const options = rest.find(arg => Node.isObjectLiteralExpression(arg))
        const keys = rest.filter(arg => text(arg) !== undefined).map(arg => text(arg)!)
        let through: Node | undefined
        if (kind === 'belongsToMany') {
          const throughClass = arrowTarget(args[1]) ?? arrowTarget(option(options, 'through'))
          through = throughClass ? throughClass.getNameNode() : option(options, 'through')
        }
        addLink(catalog, { from: name, to, kind, options, site: prop, warn, alias: prop.getName(), foreignKey: keys[0], otherKey: keys[1], through })
      }
    }
  }
}

/** Imported from a Sequelize package: decorators, data types and operators read or write nothing by themselves. */
export function sequelizeDataFree(specifier: string, _name?: string) {
  return specifier === 'sequelize' || specifier === 'sequelize-typescript' || specifier === '@sequelize/core'
}

/** A database driver handed to Sequelize as `dialectModule`: Sequelize talks to the database through it, and the reader follows Sequelize. */
export function sequelizeDriver(site: Node): boolean {
  const assignment = site.getParent()
  if (!assignment || !Node.isPropertyAssignment(assignment) || staticKey(assignment.getNameNode()) !== 'dialectModule' || unwrap(assignment.getInitializer()!) !== site) return false
  const options = assignment.getParent()
  const call = options?.getParent()
  return !!call && Node.isNewExpression(call) && isSequelizeConstruct(call)
}

/** `A.hasMany(B)`, `A.init(...)` and the like on a model: they set the model up and read or write nothing. */
export function sequelizeSetup(catalog: Pick<SequelizeCatalog, 'defines' | 'classes'>, node: Node): boolean {
  if (!Node.isCallExpression(node)) return false
  const callee = unwrap(node.getExpression())
  if (!Node.isPropertyAccessExpression(callee)) return false
  const name = callee.getName()
  return (associations.has(name as AssociationKind) || name === 'init' || name === 'removeAttribute') && resolveModel(catalog, callee.getExpression()) !== undefined
}
