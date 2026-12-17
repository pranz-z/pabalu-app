import { named, type SwiftNode } from './parse.js'
import { lineOf } from './syntax.js'

export interface Param { name: string; label: string; type?: string }
export interface SwiftFile { path: string; root: SwiftNode; text: string; imports: string[] }
export interface Prop {
  name: string; type?: string; attrs: string[]; init?: SwiftNode; computed?: SwiftNode[]
  cls?: Cls; file: string; line: number; node: SwiftNode; source: SwiftFile
}
/** A function, method, initializer or computed property. `body` holds the statements that make up what it does. */
export interface Fn { name: string; getter?: true; cls?: Cls; file: string; line: number; node: SwiftNode; body: SwiftNode[]; params: Param[]; source: SwiftFile }
export interface Cls {
  name: string; kind: 'struct' | 'class' | 'enum' | 'actor' | 'protocol' | 'extension'; file: string; line: number; node: SwiftNode; source: SwiftFile
  supers: string[]; attrs: string[]; methods: Map<string, Fn[]>; props: Map<string, Prop>; cases: Set<string>
}
export interface Project {
  files: SwiftFile[]; all: Cls[]; byName: Map<string, Cls[]>; functions: Map<string, Fn[]>; variables: Map<string, Prop[]>
  /** Classes that adopt each protocol. */
  conformers: Map<string, Cls[]>
}

/** The first type name inside a type: `[Item]?` is `Item`, `some View` is `View`. */
export function typeName(node: SwiftNode | null | undefined): string | undefined {
  if (!node) return
  if (node.type === 'type_identifier') return node.text
  const found = node.type === 'user_type' ? named(node).find(child => child.type === 'type_identifier') : node.descendantsOfType('type_identifier')[0]
  return found?.text
}

const statementsOf = (node: SwiftNode | null | undefined): SwiftNode[] => {
  if (!node) return []
  const inner = node.type === 'statements' ? node : named(node).find(item => item.type === 'statements')
  return named(inner)
}

function attrsOf(node: SwiftNode): string[] {
  const modifiers = named(node).find(item => item.type === 'modifiers')
  return named(modifiers).filter(item => item.type === 'attribute').map(item => item.text)
}

function paramsOf(node: SwiftNode): Param[] {
  return named(node).filter(item => item.type === 'parameter').flatMap((item): Param[] => {
    let external: string | undefined
    let internal: string | undefined
    let type: string | undefined
    item.children.forEach((child, index) => {
      if (!child?.isNamed) return
      const field = item.fieldNameForChild(index)
      if (field === 'external_name') external = child.text
      else if (field === 'name' && child.type === 'simple_identifier' && internal === undefined) internal = child.text
      else if (field === 'name') type = typeName(child)
    })
    const name = internal ?? external
    return name ? [{ name, label: external ?? name, ...(type && { type }) }] : []
  })
}

function readFn(node: SwiftNode, cls: Cls | undefined, source: SwiftFile): Fn | undefined {
  const name = node.type === 'init_declaration' ? 'init' : node.childForFieldName('name')?.text
  if (!name) return
  const body = node.childForFieldName('body')
  if (!body) return
  return { name, ...(cls && { cls }), file: source.path, line: lineOf(node), node: body, body: statementsOf(body), params: paramsOf(node), source }
}

export function readProp(node: SwiftNode, cls: Cls | undefined, source: SwiftFile): Prop | undefined {
  const pattern = node.childForFieldName('name')
  const name = pattern?.childForFieldName('bound_identifier')?.text ?? (pattern?.type === 'pattern' && !pattern.text.includes(',') && !pattern.text.includes('(') ? pattern.text : undefined)
  if (!name) return
  const type = typeName(named(node).find(item => item.type === 'type_annotation')?.childForFieldName('name') ?? undefined)
  const computed = node.childForFieldName('computed_value')
  const init = node.childForFieldName('value') ?? undefined
  return { name, ...(type && { type }), attrs: attrsOf(node), ...(init && { init }), ...(computed && { computed: statementsOf(computed) }), ...(cls && { cls }), file: source.path, line: lineOf(node), node, source }
}

const kindOf = (node: SwiftNode): Cls['kind'] => {
  for (const child of node.children) {
    if (child && !child.isNamed && /^(?:struct|class|enum|actor|extension)$/.test(child.text)) return child.text as Cls['kind']
  }
  return node.type === 'protocol_declaration' ? 'protocol' : 'class'
}

function readClass(node: SwiftNode, source: SwiftFile, out: Cls[]): void {
  const nameNode = node.childForFieldName('name')
  const name = typeName(nameNode)
  if (!name) return
  const cls: Cls = {
    name, kind: node.type === 'protocol_declaration' ? 'protocol' : kindOf(node), file: source.path, line: lineOf(node), node, source,
    supers: named(node).filter(item => item.type === 'inheritance_specifier').flatMap(item => { const type = typeName(item.childForFieldName('inherits_from') ?? named(item)[0]); return type ? [type] : [] }),
    attrs: attrsOf(node), methods: new Map(), props: new Map(), cases: new Set(),
  }
  out.push(cls)
  const body = node.childForFieldName('body')
  for (const item of named(body)) {
    if (item.type === 'property_declaration') {
      const prop = readProp(item, cls, source)
      if (prop && !cls.props.has(prop.name)) cls.props.set(prop.name, prop)
    } else if (item.type === 'function_declaration' || item.type === 'init_declaration') {
      const fn = readFn(item, cls, source)
      if (fn) cls.methods.set(fn.name, [...cls.methods.get(fn.name) ?? [], fn])
    } else if (item.type === 'enum_entry') {
      for (const entry of named(item).filter(child => child.type === 'simple_identifier')) cls.cases.add(entry.text)
    } else if (item.type === 'class_declaration' || item.type === 'protocol_declaration') readClass(item, source, out)
  }
}

export function parseProject(sources: { path: string; root: SwiftNode; text: string }[]): Project {
  const project: Project = { files: [], all: [], byName: new Map(), functions: new Map(), variables: new Map(), conformers: new Map() }
  const keep = <T,>(map: Map<string, T[]>, key: string, value: T) => map.set(key, [...map.get(key) ?? [], value])
  const loose: Cls[] = []
  for (const { path, root, text } of sources) {
    const source: SwiftFile = { path, root, text, imports: named(root).filter(item => item.type === 'import_declaration').map(item => item.text.replace(/^import\s+/, '').trim()) }
    project.files.push(source)
    for (const item of named(root)) {
      if (item.type === 'class_declaration' || item.type === 'protocol_declaration') readClass(item, source, loose)
      else if (item.type === 'function_declaration') {
        const fn = readFn(item, undefined, source)
        if (fn) keep(project.functions, fn.name, fn)
      } else if (item.type === 'property_declaration') {
        const prop = readProp(item, undefined, source)
        if (prop) keep(project.variables, prop.name, prop)
      }
    }
  }
  // An extension adds to the type it extends, wherever it is written.
  const main = new Map<string, Cls[]>()
  for (const cls of loose) if (cls.kind !== 'extension') keep(main, cls.name, cls)
  for (const cls of loose) {
    if (cls.kind !== 'extension') { project.all.push(cls); keep(project.byName, cls.name, cls); continue }
    const targets = main.get(cls.name)
    const target = targets?.length === 1 ? targets[0] : targets?.find(item => item.file === cls.file)
    if (!target) { project.all.push(cls); keep(project.byName, cls.name, cls); continue }
    // What an extension's methods read is the type's own properties, so they belong to the type.
    for (const [name, list] of cls.methods) target.methods.set(name, [...target.methods.get(name) ?? [], ...list.map(fn => ({ ...fn, cls: target }))])
    for (const [name, prop] of cls.props) if (!target.props.has(name)) target.props.set(name, { ...prop, cls: target })
    for (const name of cls.cases) target.cases.add(name)
    for (const name of cls.supers) if (!target.supers.includes(name)) target.supers.push(name)
  }
  for (const cls of project.all) for (const name of cls.supers) keep(project.conformers, name, cls)
  return project
}

/** The class and the project types it extends or adopts, nearest first. */
export function lineage(project: Project, cls: Cls | undefined): Cls[] {
  const found: Cls[] = []
  const queue = cls ? [cls] : []
  while (queue.length && found.length < 12) {
    const at = queue.shift()!
    if (found.includes(at)) continue
    found.push(at)
    for (const name of at.supers) { const next = classNamed(project, name, at.source); if (next) queue.push(next) }
  }
  return found
}

function nearest<T extends { file: string }>(list: T[] | undefined, from: SwiftFile): T | undefined {
  if (!list?.length) return
  if (list.length === 1) return list[0]
  const own = list.filter(item => item.file === from.path)
  return own.length === 1 ? own[0] : undefined
}

/** The type a name means in a file. Two types with one name are told apart by the file they are used in. */
export const classNamed = (project: Project, name: string, from: SwiftFile) => nearest(project.byName.get(name), from)
export const functionNamed = (project: Project, name: string, from: SwiftFile) => nearest(project.functions.get(name), from)
export const variableNamed = (project: Project, name: string, from: SwiftFile) => nearest(project.variables.get(name), from)

export const importsModule = (source: SwiftFile, ...names: string[]) => source.imports.some(item => names.includes(item.split('.')[0]))
