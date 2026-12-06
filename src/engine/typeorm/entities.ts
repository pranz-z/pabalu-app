import { createHash } from 'node:crypto'
import { Node, type ClassDeclaration, type Project } from 'ts-morph'
import type { Diagnostic, Field, Model, Relation } from '../../shared/index.js'
import { location } from '../project/compiler.js'
import { importSite, staticKey, unwrap } from '../project/syntax.js'

export interface EntityLink {
  from: string
  field: string
  to: string
  kind: 'many-to-one' | 'one-to-many' | 'one-to-one' | 'many-to-many'
  /** The side that holds the foreign key. */
  owner: boolean
  onDelete?: string
  /** `cascade` is set on the relation, so saving or removing may reach the other model. */
  cascade: boolean
  /** `eager: true` loads it with every find. */
  eager: boolean
}

export interface EntityCatalog {
  models: Model[]
  relations: Relation[]
  schemaFiles: string[]
  symbolHashes: Record<string, string>
  /** Entity class declaration to its model name. */
  entities: Map<Node, string>
  links: EntityLink[]
}

const columnDecorators = new Set(['Column', 'PrimaryGeneratedColumn', 'PrimaryColumn', 'CreateDateColumn', 'UpdateDateColumn', 'DeleteDateColumn', 'VersionColumn', 'ObjectIdColumn', 'Generated'])
const keyDecorators = new Set(['PrimaryGeneratedColumn', 'PrimaryColumn', 'ObjectIdColumn'])
const relationDecorators: Record<string, EntityLink['kind']> = { ManyToOne: 'many-to-one', OneToMany: 'one-to-many', OneToOne: 'one-to-one', ManyToMany: 'many-to-many' }

/** A decorator imported from `typeorm`, by name. */
function typeormName(decorator: Node): string | undefined {
  if (!Node.isDecorator(decorator)) return
  const call = decorator.getCallExpression()
  const target = call ? call.getExpression() : decorator.getExpression()
  const site = importSite(target)
  return site?.module === 'typeorm' ? site.name : undefined
}

function stringOf(node: Node | undefined): string | undefined {
  const value = node && unwrap(node)
  return value && (Node.isStringLiteral(value) || Node.isNoSubstitutionTemplateLiteral(value)) ? value.getLiteralText() : undefined
}

function optionsOf(decorator: Node) {
  const call = Node.isDecorator(decorator) ? decorator.getCallExpression() : undefined
  return call?.getArguments().map(arg => unwrap(arg)).find(arg => Node.isObjectLiteralExpression(arg))
}

function option(object: Node | undefined, name: string): Node | undefined {
  if (!object || !Node.isObjectLiteralExpression(object)) return
  for (const property of object.getProperties()) {
    if (Node.isPropertyAssignment(property) && staticKey(property.getNameNode()) === name) return property.getInitializer()
    if (Node.isShorthandPropertyAssignment(property) && property.getName() === name) return property.getNameNode()
  }
}

/** `() => Target` or `(type) => Target`. */
function targetClass(decorator: Node): ClassDeclaration | undefined {
  const call = Node.isDecorator(decorator) ? decorator.getCallExpression() : undefined
  const arrow = call?.getArguments()[0]
  if (!arrow || !(Node.isArrowFunction(arrow) || Node.isFunctionExpression(arrow))) return
  let body = arrow.getBody()
  if (Node.isBlock(body)) {
    const only = body.getStatements()
    if (only.length !== 1 || !Node.isReturnStatement(only[0])) return
    body = only[0].getExpression() as Node
  }
  const name = body && unwrap(body)
  if (!name || !Node.isIdentifier(name)) return
  return name.getSymbol()?.getDeclarations().find(Node.isClassDeclaration) ?? name.getSymbol()?.getAliasedSymbol()?.getDeclarations().find(Node.isClassDeclaration)
}

/** Reads `@Entity()` classes into models. Only decorators imported from `typeorm` count. */
export function readEntities(project: Project, diagnostics: Diagnostic[], reserved = new Set<string>()): EntityCatalog {
  const catalog: EntityCatalog = { models: [], relations: [], schemaFiles: [], symbolHashes: Object.create(null), entities: new Map(), links: [] }
  const classes: { cls: ClassDeclaration; name: string }[] = []
  const warn = (node: Node, message: string) => diagnostics.push({ ...location(node), message })
  for (const source of project.getSourceFiles()) {
    if (!source.getImportDeclarations().some(item => item.getModuleSpecifierValue() === 'typeorm')) continue
    for (const cls of source.getClasses()) {
      const entity = cls.getDecorators().find(item => typeormName(item) === 'Entity')
      const className = cls.getName()
      if (!entity || !className) continue
      const name = reserved.has(className) ? 'typeorm.' + className : className
      if (catalog.models.some(model => model.name === name) || reserved.has(name)) { warn(cls, 'Ambiguous TypeORM entity name ' + className); continue }
      classes.push({ cls, name })
      catalog.entities.set(cls, name)
    }
  }
  const nameOf = (cls: ClassDeclaration | undefined) => cls && catalog.entities.get(cls)
  for (const { cls, name } of classes) {
    const entity = cls.getDecorators().find(item => typeormName(item) === 'Entity')!
    const call = entity.getCallExpression()
    const first = call?.getArguments()[0]
    const table = stringOf(first) ?? stringOf(option(first && unwrap(first), 'name'))
    const fields: Field[] = []
    const shape: unknown[] = []
    for (const property of cls.getProperties()) {
      const decorators = property.getDecorators().map(item => ({ item, name: typeormName(item) })).filter((item): item is { item: typeof item.item; name: string } => !!item.name)
      if (!decorators.length) continue
      const where = location(property)
      const column = decorators.find(item => columnDecorators.has(item.name))
      const relation = decorators.find(item => item.name in relationDecorators)
      const join = decorators.some(item => item.name === 'JoinColumn' || item.name === 'JoinTable')
      if (column && relation) { warn(property, 'TypeORM property has both a column and a relation decorator'); continue }
      if (column) {
        const options = optionsOf(column.item)
        const call = column.item.getCallExpression()
        const firstArg = call?.getArguments()[0]
        const typeName = stringOf(firstArg) ?? stringOf(option(options, 'type')) ?? property.getTypeNode()?.getText() ?? 'unknown'
        const nullable = option(options, 'nullable')?.getText() === 'true'
        const key = keyDecorators.has(column.name) || option(options, 'primary')?.getText() === 'true'
        const defaultValue = option(options, 'default')?.getText()
        const mapped = stringOf(option(options, 'name'))
        fields.push({
          ...where, name: property.getName(), type: typeName, optional: nullable || property.hasQuestionToken(), list: false,
          ...(key && { key: true }), ...(defaultValue !== undefined && { default: defaultValue }), ...(mapped && { mappedName: mapped }),
        })
        shape.push([property.getName(), typeName, nullable, key, defaultValue])
      } else if (relation) {
        const kind = relationDecorators[relation.name]
        const target = targetClass(relation.item)
        const to = nameOf(target)
        if (!to) { warn(property, 'Cannot resolve the TypeORM relation target for ' + name + '.' + property.getName()); continue }
        const options = relation.item.getCallExpression()?.getArguments().map(arg => unwrap(arg)).filter(Node.isObjectLiteralExpression).at(-1)
        const owner = kind === 'many-to-one' || (kind === 'one-to-one' && join) || (kind === 'many-to-many' && join)
        const onDelete = stringOf(option(options, 'onDelete'))
        const cascadeOption = option(options, 'cascade')
        const link: EntityLink = { from: name, field: property.getName(), to, kind, owner, ...(onDelete && { onDelete }), cascade: !!cascadeOption && cascadeOption.getText() !== 'false', eager: option(options, 'eager')?.getText() === 'true' }
        catalog.links.push(link)
        const list = kind === 'one-to-many' || kind === 'many-to-many'
        fields.push({ ...where, name: property.getName(), type: to, optional: !owner || option(options, 'nullable')?.getText() === 'true', list, ...(owner && { foreignKey: true }) })
        if (owner) catalog.relations.push({ ...where, from: name, field: property.getName(), to })
        shape.push([property.getName(), kind, to, owner, onDelete, link.cascade])
      }
    }
    const model: Model = { ...location(cls), name, ...(table && { mappedName: table }), kind: 'model', fields }
    catalog.models.push(model)
    if (!catalog.schemaFiles.includes(model.file)) catalog.schemaFiles.push(model.file)
    catalog.symbolHashes[model.file + '#' + name] = createHash('sha256').update(JSON.stringify([table, shape])).digest('hex')
  }
  return catalog
}

/** Deletes cascade to every model whose foreign key to this one says `onDelete: 'CASCADE'`, and on from there. */
export function cascades(links: readonly EntityLink[], model: string): string[] {
  const found: string[] = []
  const queue = [model]
  const seen = new Set(queue)
  while (queue.length) {
    const current = queue.shift()!
    for (const link of links) {
      // The foreign key lives on the owner; an inverse side's `onDelete` isn't a thing.
      if (link.owner && link.to === current && link.onDelete?.toUpperCase() === 'CASCADE' && !seen.has(link.from)) {
        seen.add(link.from)
        found.push(link.from)
        queue.push(link.from)
      }
    }
  }
  return found
}
