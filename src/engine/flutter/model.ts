import { named, type DartNode } from './parse.js'
import { lineOf, stringOf } from './syntax.js'

export interface Import { module: string; alias?: string; exported?: boolean }
export interface Field { name: string; type?: string; init: DartNode[]; cls?: Cls; file: string; line: number }
export interface Param { name: string; type?: string }
/** A function, method, getter or closure. `body` holds the nodes that make up what it does. */
export interface Fn { getter?: true; name: string; cls?: Cls; file: string; line: number; node: DartNode; body: DartNode[]; params: Param[]; source: DartFile }
export interface Cls {
  name: string; file: string; line: number; node: DartNode; source: DartFile
  superName?: string; widgetOf?: string; annotations: { name: string; args: DartNode | null }[]
  methods: Map<string, Fn>; fields: Map<string, Field>
}
export interface DartFile { path: string; root: DartNode; text: string; imports: Import[] }
export interface Project {
  files: DartFile[]; all: Cls[]; byName: Map<string, Cls[]>; functions: Map<string, Fn[]>; variables: Map<string, Field[]>
  /** The State class of each StatefulWidget. */
  states: Map<Cls, Cls>
  /** The package name from pubspec.yaml, so `package:name/x.dart` finds `lib/x.dart`. */
  packageName?: string
  visible: Map<string, Set<string>>
}

const typeName = (node: DartNode | undefined) => node && /^(?:type_identifier|identifier)$/.test(node.type) ? node.text : undefined

function importsOf(root: DartNode): Import[] {
  const found: Import[] = []
  for (const item of named(root)) {
    if (item.type !== 'import_or_export') continue
    const exported = item.descendantsOfType('library_export').length > 0
    const uri = item.descendantsOfType('string_literal')[0]
    const module = uri && stringOf([uri])
    if (!module) continue
    const spec = item.descendantsOfType('import_specification')[0]
    const alias = spec && named(spec).find(child => child.type === 'identifier')?.text
    found.push({ module, ...(alias && { alias }), ...(exported && { exported }) })
  }
  return found
}

function paramsOf(list: DartNode | null | undefined): Param[] {
  if (!list) return []
  return list.descendantsOfType(['formal_parameter', 'super_formal_parameter', 'constructor_param']).flatMap((item): Param[] => {
    if (!item || item.type !== 'formal_parameter') return []
    const type = named(item).find(child => child.type === 'type_identifier')?.text
    const name = item.childForFieldName('name')?.text ?? named(item).filter(child => child.type === 'identifier').at(-1)?.text
    return name ? [{ name, ...(type && { type }) }] : []
  })
}

export function parseProject(sources: { path: string; root: DartNode; text: string }[], packageName?: string): Project {
  const project: Project = { files: [], all: [], byName: new Map(), functions: new Map(), variables: new Map(), states: new Map(), visible: new Map(), ...(packageName && { packageName }) }
  const keep = <T,>(map: Map<string, T[]>, name: string, value: T) => map.set(name, [...map.get(name) ?? [], value])
  for (const { path, root, text } of sources) {
    const source: DartFile = { path, root, text, imports: importsOf(root) }
    project.files.push(source)
    let pendingType: string | undefined
    const kids = named(root)
    for (let i = 0; i < kids.length; i++) {
      const item = kids[i]
      if (item.type === 'type_identifier') pendingType = item.text
      else if (item.type === 'class_definition') {
        const cls = readClass(item, source)
        if (cls) { project.all.push(cls); keep(project.byName, cls.name, cls) }
      } else if (item.type === 'function_signature') {
        const name = item.childForFieldName('name')?.text
        const body = kids[i + 1]
        if (name && body?.type === 'function_body') keep(project.functions, name, { name, file: path, line: lineOf(item), node: body, body: named(body), params: paramsOf(named(item).find(c => c.type === 'formal_parameter_list')), source })
      } else if (item.type === 'static_final_declaration_list') {
        for (const field of fieldsIn(item, pendingType, undefined, source)) keep(project.variables, field.name, field)
        pendingType = undefined
      } else if (item.type === 'initialized_identifier_list') {
        for (const field of fieldsIn(item, pendingType, undefined, source)) keep(project.variables, field.name, field)
        pendingType = undefined
      }
    }
  }
  for (const cls of project.all) {
    if ((cls.superName === 'State' || cls.superName === 'ConsumerState') && cls.widgetOf) {
      const widget = classNamed(project, cls.widgetOf, cls.source)
      if (widget) project.states.set(widget, cls)
    }
  }
  return project
}

function fieldsIn(list: DartNode, type: string | undefined, cls: Cls | undefined, source: DartFile): Field[] {
  return named(list).flatMap((item): Field[] => {
    const [name, ...init] = named(item)
    if (!name || name.type !== 'identifier') return []
    return [{ name: name.text, ...(type && { type }), init, ...(cls && { cls }), file: source.path, line: lineOf(item) }]
  })
}

function readClass(node: DartNode, source: DartFile): Cls | undefined {
  const name = node.childForFieldName('name')?.text
  const body = node.childForFieldName('body')
  if (!name || !body) return
  const sup = node.childForFieldName('superclass')
  const superName = typeName(named(sup).find(child => child.type === 'type_identifier'))
  const widgetOf = typeName(named(sup?.descendantsOfType('type_arguments')[0]).find(child => child.type === 'type_identifier'))
  const cls: Cls = {
    name, file: source.path, line: lineOf(node), node, source, ...(superName && { superName }), ...(widgetOf && { widgetOf }),
    annotations: named(node).filter(child => child.type === 'annotation').map(child => ({ name: child.childForFieldName('name')?.text ?? '', args: named(child).find(c => c.type === 'arguments') ?? null })),
    methods: new Map(), fields: new Map(),
  }
  const kids = named(body)
  for (let i = 0; i < kids.length; i++) {
    const item = kids[i]
    if (item.type === 'declaration') {
      const type = named(item).find(child => child.type === 'type_identifier')?.text
      for (const list of named(item).filter(child => child.type === 'initialized_identifier_list' || child.type === 'static_final_declaration_list')) {
        for (const field of fieldsIn(list, type, cls, source)) cls.fields.set(field.name, field)
      }
    } else if (item.type === 'method_signature') {
      const signature = named(item).find(child => /signature$/.test(child.type))
      const method = signature?.childForFieldName('name')?.text
      const bodyNode = kids[i + 1]
      if (method && bodyNode?.type === 'function_body') {
        cls.methods.set(method, { ...(signature?.type === 'getter_signature' && { getter: true as const }), name: method, cls, file: source.path, line: lineOf(item), node: bodyNode, body: named(bodyNode), params: paramsOf(named(signature!).find(c => c.type === 'formal_parameter_list')), source })
      }
    }
  }
  return cls
}

/** The class and the project classes it extends, nearest first. */
export function lineage(project: Project, cls: Cls | undefined): Cls[] {
  const found: Cls[] = []
  for (let at = cls; at && !found.includes(at); at = at.superName ? classNamed(project, at.superName, at.source) : undefined) found.push(at)
  return found
}

/** The name of the first class above this one that the project doesn't define. */
export function baseName(project: Project, cls: Cls): string | undefined {
  const last = lineage(project, cls).at(-1)
  return last?.superName
}

export function usesPackage(source: DartFile, name: string) {
  return source.imports.some(item => item.module.startsWith('package:' + name + '/'))
}

const normal = (path: string) => {
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  return parts.join('/')
}

function pathOf(project: Project, from: DartFile, item: Import): string | undefined {
  if (item.module.startsWith('package:')) {
    const [, owner, rest] = /^package:([^/]+)\/(.+)$/.exec(item.module) ?? []
    return owner && owner === project.packageName && rest ? 'lib/' + rest : undefined
  }
  if (/^dart:/.test(item.module)) return
  return normal(from.path.split('/').slice(0, -1).join('/') + '/' + item.module)
}

/** The files whose names are in scope in a file: itself, what it imports, and what those export. */
function visibleFiles(project: Project, from: DartFile): Set<string> {
  const known = project.visible.get(from.path)
  if (known) return known
  const found = new Set([from.path])
  const byPath = new Map(project.files.map(file => [file.path, file]))
  const add = (file: DartFile, direct: boolean) => {
    for (const item of file.imports) {
      if (!direct && !item.exported) continue
      const path = pathOf(project, file, item)
      const target = path && byPath.get(path)
      if (target && !found.has(target.path)) { found.add(target.path); add(target, false) }
    }
  }
  add(from, true)
  project.visible.set(from.path, found)
  return found
}

function nearest<T extends { file: string }>(project: Project, list: T[] | undefined, from: DartFile): T | undefined {
  if (!list?.length) return
  if (list.length === 1) return list[0]
  const own = list.filter(item => item.file === from.path)
  if (own.length === 1) return own[0]
  const seen = visibleFiles(project, from)
  const hits = list.filter(item => seen.has(item.file))
  return hits.length === 1 ? hits[0] : undefined
}

/** The class a name means in a file. Two classes with one name, such as `Body`, are told apart by what the file imports. */
export const classNamed = (project: Project, name: string, from: DartFile) => nearest(project, project.byName.get(name), from)
export const functionNamed = (project: Project, name: string, from: DartFile) => nearest(project, project.functions.get(name), from)
export const variableNamed = (project: Project, name: string, from: DartFile) => nearest(project, project.variables.get(name), from)
