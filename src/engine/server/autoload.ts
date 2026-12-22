import { Node, type SourceFile } from 'ts-morph'
import { constInitializer, definition, staticString, unwrap } from '../project/syntax.js'
import { objectOf, originOf } from './resolve.js'

interface Note { node: Node; reason: string }
interface Settings {
  dir: string
  /** What `options.prefix` adds in front; null when Pabalu can't read it. */
  prefix: string | null
  folders: boolean
  params: boolean
  autoHooks: boolean
  cascade: boolean
  notes: Note[]
}
export interface Plan { files: { source: SourceFile; prefix: string | null; hooks: SourceFile[]; notes: Note[] }[] }

const read = new Set(['dir', 'options', 'dirNameRoutePrefix', 'routeParams', 'autoHooks', 'cascadeHooks', 'forceESM'])
const script = /\.[cm]?[jt]s$/
const index = /^index\.[cm]?[jt]s$/
const hookFile = /^[_.]?auto_?hooks\.[cm]?[jt]s$/i

/**
 * The options of `register(autoload, { dir, … })`, or undefined when the folder isn't one Pabalu can place.
 * `plain` says the options the enclosing plugin was given hold no prefix, so passing them on adds none.
 */
export function autoloadOptions(options: Node | undefined, plain: boolean): Settings | undefined {
  const object = options && objectOf(options)
  if (!object) return
  const settings: Settings = { dir: '', prefix: '', folders: true, params: false, autoHooks: false, cascade: false, notes: [] }
  for (const property of object.getProperties()) {
    const name = Node.isPropertyAssignment(property) || Node.isShorthandPropertyAssignment(property) || Node.isMethodDeclaration(property) ? property.getName() : undefined
    if (!name || !read.has(name)) {
      settings.notes.push({ node: property, reason: 'An autoload option Pabalu doesn\'t apply may change which plugins load, or how' })
      continue
    }
    const value = Node.isPropertyAssignment(property) ? unwrap(property.getInitializerOrThrow()) : Node.isShorthandPropertyAssignment(property) ? property.getNameNode() : property
    if (name === 'dir') {
      const dir = folder(value)
      if (!dir) return
      settings.dir = dir
    } else if (name === 'options') settings.prefix = passedPrefix(value, plain)
    else if (name !== 'forceESM') {
      const on = value.getText() === 'true'
      if (!on && value.getText() !== 'false') { settings.notes.push({ node: property, reason: 'An autoload option Pabalu can\'t read' }); continue }
      if (name === 'dirNameRoutePrefix') settings.folders = on
      else if (name === 'routeParams') settings.params = on
      else if (name === 'autoHooks') settings.autoHooks = on
      else settings.cascade = on
    }
  }
  return settings.dir ? settings : undefined
}

/** The prefix in `options: { prefix }`, `{ ...opts }` or `Object.assign({}, opts)`. */
function passedPrefix(node: Node, plain: boolean): string | null {
  const value = unwrap(node)
  if (Node.isIdentifier(value) && Node.isParameterDeclaration(definition(value))) return plain ? '' : null
  if (Node.isCallExpression(value) && value.getExpression().getText() === 'Object.assign') {
    return value.getArguments().reduce<string | null>((prefix, item) => {
      const next = passedPrefix(item, plain)
      return prefix === null || next === null ? null : next || prefix
    }, '')
  }
  const object = objectOf(value)
  if (!object) return null
  let prefix: string | null = ''
  for (const property of object.getProperties()) {
    if (Node.isSpreadAssignment(property)) {
      const passed = passedPrefix(property.getExpression(), plain)
      if (passed === null) return null
      prefix = passed || prefix
    } else if (Node.isPropertyAssignment(property) && property.getName() === 'prefix') {
      prefix = staticString(property.getInitializerOrThrow()) ?? null
      if (prefix === null) return null
    } else if (property.getName() === 'prefix') return null
  }
  return prefix
}

/** `path.join(__dirname, 'routes')` and its relatives, as a project path. */
function folder(node: Node, depth = 0): string | undefined {
  if (depth > 5) return
  const value = unwrap(node)
  const own = value.getSourceFile().getDirectoryPath()
  if (['import.meta.dirname', '__dirname'].includes(value.getText())) {
    // ES modules often declare `const __dirname = dirname(fileURLToPath(import.meta.url))`.
    const declared = Node.isIdentifier(value) ? constInitializer(value) : undefined
    return declared ? folder(declared, depth + 1) : own
  }
  if (Node.isIdentifier(value)) {
    const declared = constInitializer(value)
    return declared && folder(declared, depth + 1)
  }
  if (!Node.isCallExpression(value)) return
  const [first, ...rest] = value.getArguments()
  const module = originOf(value.getExpression())
  if (!first || !module || !['path', 'node:path'].includes(module.module)) return
  if (module.name === 'dirname') return /^(?:url\.)?fileURLToPath\(import\.meta\.url\)$/.test(unwrap(first).getText()) ? own : undefined
  if (module.name !== 'join' && module.name !== 'resolve') return
  let path = folder(first, depth + 1)
  for (const part of rest) {
    const text = staticString(part)
    if (path === undefined || text === undefined || (module.name === 'resolve' && text.startsWith('/'))) return
    for (const step of text.split(/[\\/]/)) {
      if (step === '..') path = path!.slice(0, path!.lastIndexOf('/'))
      else if (step && step !== '.') path += '/' + step
    }
  }
  return path
}

/**
 * The files `@fastify/autoload` registers: every script under `dir`, except the siblings of an `index` file,
 * prefixed by the folders above it. An `autohooks` file runs before the plugins of its folder (and, when
 * hooks cascade, of the folders below).
 */
export function autoloadPlan(settings: Settings, sources: SourceFile[]): Plan {
  const root = settings.dir + '/'
  const inside = sources.filter(source => source.getFilePath().startsWith(root) && script.test(source.getFilePath()))
  const name = (source: SourceFile) => source.getBaseName()
  const at = (path: string) => inside.filter(source => source.getDirectoryPath() === path)
  const files = inside.flatMap((source): Plan['files'] => {
    const directory: string = source.getDirectoryPath()
    const siblings = at(directory)
    if (settings.autoHooks && hookFile.test(name(source))) return []
    if (!index.test(name(source)) && siblings.some(sibling => index.test(name(sibling)))) return []
    const steps = directory.slice(root.length - 1).split('/').filter(Boolean)
    const hooks: SourceFile[] = []
    if (settings.autoHooks) {
      for (let depth = settings.cascade ? 0 : steps.length; depth <= steps.length; depth++) {
        hooks.push(...at([settings.dir, ...steps.slice(0, depth)].join('/')).filter(file => hookFile.test(name(file))))
      }
    }
    const notes = [...settings.notes]
    const override = ['autoPrefix', 'prefixOverride', 'autoConfig'].map(key => source.getVariableDeclaration(key)).find(Boolean)
    if (override) notes.push({ node: override, reason: 'This plugin sets its own autoload prefix or options, which Pabalu doesn\'t apply' })
    if (settings.prefix === null) notes.push({ node: source, reason: 'Autoloaded with options that may add a prefix Pabalu can\'t read' })
    const folders = settings.folders ? steps.map(step => settings.params ? step.replace(/__/g, ':').replace(/^_/, ':') : step) : []
    return [{ source, prefix: [settings.prefix ?? '', ...folders].join('/'), hooks, notes }]
  })
  return { files }
}
