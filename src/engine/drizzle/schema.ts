import { createHash } from 'node:crypto'
import { Node, type Project, type CallExpression } from 'ts-morph'
import type { Diagnostic, Field, Model, Relation } from '../../shared/index.js'
import { location } from '../project/compiler.js'
import { importSite, references, staticKey, unwrap } from '../project/syntax.js'
import { constant, core, drizzleConfig, literal, option } from './config.js'

function callback(node?: Node) {
  if (!node || !(Node.isArrowFunction(node) || Node.isFunctionExpression(node))) return
  const body = node.getBody()
  if (!Node.isBlock(body)) return unwrap(body)
  const statements = body.getStatements()
  if (statements.length === 1 && Node.isReturnStatement(statements[0])) return statements[0].getExpression()
}

export function tableKey(decl: Node) {
  if (Node.isVariableDeclaration(decl)) return location(decl).file + '#' + decl.getName()
}

export function readDrizzleSchema(project: Project, _files: ReadonlyMap<string,string>, diagnostics: Diagnostic[], reserved = new Set<string>()) {
  const config = drizzleConfig(project, diagnostics)
  const models: Model[] = [], relations: Relation[] = [], possibleLinks: Relation[] = []
  const tables = new Map<string,string>(), relationMap = new Map<string,Map<string,string>>()
  const byDecl = new Map<Node,Model>(), bindings = new Map<Model,CallExpression>()
  const schemaFiles = new Set<string>(), symbolHashes: Record<string,string> = Object.create(null)
  const warn = (node: Node, message: string) => diagnostics.push({ ...location(node), message })
  const sources = project.getSourceFiles()
  for (const source of sources) {
    if (config.matches ? !config.matches(location(source).file) : !source.getImportDeclarations().some(i => core.test(i.getModuleSpecifierValue()))) continue
    for (const [name, declarations] of source.getExportedDeclarations()) {
      const decl = declarations[0]
      if (declarations.length !== 1 || !Node.isVariableDeclaration(decl) || byDecl.has(decl)) continue
      const init = decl.getInitializer()
      if (!init || !Node.isCallExpression(init)) continue
      const target = init.getExpression(), imported = importSite(target)
      let prefix = ''
      if (!(imported && core.test(imported.module) && imported.name === core.exec(imported.module)![1] + 'Table')) {
        if (!Node.isPropertyAccessExpression(target) || target.getName() !== 'table') continue
        const schema = constant(target.getExpression())
        if (!schema || !Node.isCallExpression(schema)) continue
        const fn = importSite(schema.getExpression())
        if (fn?.module !== 'drizzle-orm/pg-core' || fn.name !== 'pgSchema') continue
        const namespace = literal(schema.getArguments()[0])
        if (!namespace) { warn(schema,'Cannot resolve the Drizzle schema name'); continue }
        prefix = namespace + '.'
      }
      const sql = literal(init.getArguments()[0])
      if (!sql) { warn(init,'Cannot resolve the Drizzle table name'); continue }
      const modelName = reserved.has(name) ? 'drizzle.' + name : name
      if (models.some(m => m.name === modelName) || reserved.has(modelName)) { warn(init,'Ambiguous Drizzle model name ' + name); continue }
      const model: Model = { ...location(decl), name:modelName, mappedName:prefix + sql, kind:'model', fields:[] }
      schemaFiles.add(model.file)
      models.push(model)
      byDecl.set(decl,model)
      bindings.set(model,init)
      tables.set(tableKey(decl)!,model.name)
      symbolHashes[model.file + '#' + model.name] = createHash('sha256').update(init.getText()).digest('hex')
    }
  }
  const table = (node?: Node) => node && references(unwrap(node)).map(d => byDecl.get(d)).find(Boolean)
  function link(model: Model, field: Field | undefined, dest: Model | undefined, destField: string | undefined, site: Node) {
    if (!field || !dest || !dest.fields.some(f => f.name === destField)) { warn(site,'Cannot resolve the Drizzle foreign key'); return }
    field.foreignKey = true
    if (!relations.some(r => r.from === model.name && r.field === field.name && r.to === dest.name)) relations.push({file:field.file,line:field.line,from:model.name,field:field.name,to:dest.name})
  }
  const pending: (() => void)[] = []
  for (const [model,init] of bindings) {
    const [,columns,extra] = init.getArguments()
    const param = columns && Node.isArrowFunction(columns) ? columns.getParameters()[0] : undefined
    function fields(object: Node | undefined, seen = new Set<Node>()) {
      const node = constant(object)
      if (!node || !Node.isObjectLiteralExpression(node) || seen.has(node) || seen.size >= 24) { warn(object ?? init,'Cannot resolve the Drizzle columns'); return }
      const nested = new Set(seen).add(node)
      for (const prop of node.getProperties()) {
        if (Node.isSpreadAssignment(prop)) { fields(prop.getExpression(),nested); continue }
        if (!Node.isPropertyAssignment(prop)) { warn(prop,'Cannot resolve the Drizzle column'); continue }
        const name = staticKey(prop.getNameNode())
        let expr = prop.getInitializer()
        const mods = new Map<string,CallExpression>()
        let type: string | undefined, mapped: string | undefined
        while (expr && Node.isCallExpression(expr)) {
          const fn = expr.getExpression(), imported = importSite(fn)
          if (imported && core.test(imported.module)) type = imported.name
          else if (param && Node.isPropertyAccessExpression(fn) && references(fn.getExpression()).includes(param)) type = fn.getName()
          if (type) { mapped = literal(expr.getArguments()[0]); break }
          if (!Node.isPropertyAccessExpression(fn)) break
          mods.set(fn.getName(),expr)
          expr = fn.getExpression()
        }
        if (!name || !type) { warn(prop,'Cannot resolve the Drizzle column builder'); continue }
        const key = mods.has('primaryKey'), def = [...mods].find(([n]) => /^\$?default/.test(n))
        const field: Field = { ...location(prop),name,type,optional:!key && !mods.has('notNull'),list:mods.has('array'),
          ...(key && {key:true}), ...(mapped && mapped !== name && {mappedName:mapped}), ...(def && {default:def[1].getArguments()[0]?.getText() ?? def[0] + '()'}) }
        model.fields.push(field)
        const ref = mods.get('references')
        if (ref) pending.push(() => {
          const col = callback(ref.getArguments()[0])
          const target = col && Node.isPropertyAccessExpression(col) ? col : undefined
          link(model,field,table(target?.getExpression()),target?.getName(),ref)
        })
      }
    }
    fields(callback(columns) ?? columns)
    if (extra && Node.isArrowFunction(extra)) for (const call of extra.getDescendants().filter(Node.isCallExpression)) {
      const fn = importSite(call.getExpression())
      if (fn && core.test(fn.module) && fn.name === 'foreignKey') pending.push(() => {
        const a = option(call.getArguments()[0],'columns'), b = option(call.getArguments()[0],'foreignColumns')
        if (!a || !b || !Node.isArrayLiteralExpression(a) || !Node.isArrayLiteralExpression(b) || a.getElements().length !== b.getElements().length) { warn(call,'Cannot resolve the Drizzle foreign key'); return }
        for (const [i,col] of a.getElements().entries()) {
          const target = b.getElements()[i]
          const field = Node.isPropertyAccessExpression(col) && references(col.getExpression()).includes(extra.getParameters()[0]) ? model.fields.find(f => f.name === col.getName()) : undefined
          link(model,field,Node.isPropertyAccessExpression(target) ? table(target.getExpression()) : undefined,Node.isPropertyAccessExpression(target) ? target.getName() : undefined,call)
        }
      })
    }
  }
  for (const resolve of pending) resolve()
  for (const source of sources) for (const decl of source.getVariableDeclarations()) {
    const call = decl.getInitializer()
    if (!call || !Node.isCallExpression(call)) continue
    const fn = importSite(call.getExpression())
    if (fn?.module !== 'drizzle-orm' || fn.name !== 'relations') continue
    const [base, body] = call.getArguments(), model = table(base), obj = callback(body)
    if (!model) continue
    if (!obj || !Node.isObjectLiteralExpression(obj) || !Node.isArrowFunction(body)) { warn(call,'Cannot resolve the Drizzle relations'); continue }
    const names = relationMap.get(model.name) ?? new Map<string,string>()
    relationMap.set(model.name,names)
    for (const p of obj.getProperties()) {
      const v = Node.isPropertyAssignment(p) && p.getInitializer(), key = Node.isPropertyAssignment(p) && staticKey(p.getNameNode())
      if (!key || !v || !Node.isCallExpression(v)) { warn(p,'Cannot resolve the Drizzle relation'); continue }
      const binding = references(v.getExpression()).find(Node.isBindingElement)
      const method = binding && (binding.getPropertyNameNode() ?? binding.getNameNode()).getText()
      const dest = table(v.getArguments()[0])
      if (!binding || binding.getParent().getParent() !== body.getParameters()[0] || !dest || (method !== 'one' && method !== 'many')) { warn(p,'Cannot resolve the Drizzle relation'); continue }
      names.set(key,dest.name)
      const opts = v.getArguments()[1], lhs = option(opts,'fields'), rhs = option(opts,'references')
      if (method !== 'one' || (!lhs && !rhs)) continue
      if (!lhs || !rhs || !Node.isArrayLiteralExpression(lhs) || !Node.isArrayLiteralExpression(rhs) || lhs.getElements().length !== rhs.getElements().length) { warn(v,'Cannot resolve the Drizzle relation fields'); continue }
      for (const [i,col] of lhs.getElements().entries()) {
        const target = rhs.getElements()[i]
        const field = Node.isPropertyAccessExpression(col) && table(col.getExpression()) === model ? model.fields.find(f => f.name === col.getName()) : undefined
        link(model,field,dest,Node.isPropertyAccessExpression(target) && table(target.getExpression()) === dest ? target.getName() : undefined,v)
      }
    }
  }
  for (const model of models) for (const field of model.fields) {
    if (field.foreignKey || field.list || !/(?:Id|_id)$/.test(field.name)) continue
    const stem = field.name.replace(/(?:Id|_id)$/,'').toLowerCase()
    const candidates = models.filter(m => [stem,stem+'s',...(/^(author|owner|creator|reporter|assignee)$/.test(stem) ? ['user','users'] : [])].includes(m.name.toLowerCase()))
    if (candidates.length === 1) possibleLinks.push({file:field.file,line:field.line,from:model.name,field:field.name,to:candidates[0].name})
  }
  return {models,relations,possibleLinks,tables,relationMap,dialect:config.dialect, dialectEvidence:config.evidence, schemaFiles:[...schemaFiles],symbolHashes}
}
