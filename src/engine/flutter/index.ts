import { createHash } from 'node:crypto'
import type { CauseCode } from '../../shared/causes.js'
import type { Diagnostic, Feature, FlowNode, Link, Model, Page, Write } from '../../shared/index.js'
import { classNamed, functionNamed, lineage, parseProject, usesPackage, variableNamed, type Cls, type DartFile, type Fn, type Param, type Project } from './model.js'
import { dartParser, named, type DartNode } from './parse.js'
import { chainOf, chainsIn, chainsInList, firstError, lineOf, stringOf, type Arg, type Chain } from './syntax.js'

/** How many project widgets one screen is followed into, and how deep a call is followed. */
const treeLimit = 80
const depthLimit = 8

const routeClasses = new Set(['MaterialPageRoute', 'CupertinoPageRoute', 'PageRouteBuilder', 'MaterialWithModalsPageRoute', 'CupertinoWithModalsPageRoute'])
const navigatorPush = /^(?:push|pushReplacement|pushAndRemoveUntil|restorablePush\w*)$/
const navigatorNamed = /^(?:pushNamed|pushReplacementNamed|pushNamedAndRemoveUntil|popAndPushNamed|restorablePushNamed\w*)$/
const goMoves = new Set(['go', 'push', 'pushReplacement', 'replace', 'goNamed', 'pushNamed', 'pushReplacementNamed', 'replaceNamed'])
const autoMoves = new Set(['push', 'replace', 'navigate', 'pushAndPopUntil', 'popAndPush', 'replaceAll', 'pushNamed', 'replaceNamed', 'navigateNamed', 'pushPath', 'replacePath', 'navigatePath', 'pushRoute', 'replaceRoute', 'navigateTo'])
const verbs = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'request', 'download', 'fetch', 'read', 'readBytes', 'send', 'getUri', 'postUri', 'putUri', 'patchUri', 'deleteUri', 'headUri', 'requestUri'])
const filters = new Set(['where', 'orderBy', 'limit', 'limitToLast', 'startAt', 'startAfter', 'endAt', 'endBefore', 'withConverter'])
const stateBase = /^(?:Bloc|Cubit|ChangeNotifier|ValueNotifier|StateNotifier|Notifier|AsyncNotifier|GetxController|Store|ViewModel|BaseViewModel)$/
const widgetBase = /Widget$/
const tapName = /^(?:on[A-Z]\w*|confirmDismiss)$/
/** A project widget can name its tap handler anything: `press`, `submitCallback`. */
const callbackName = /^(?:press|tap|click|action|callback|handler|submit|\w+(?:Callback|Pressed|Press|Tapped|Tap|Handler))$/
const generated = /\.(?:g|freezed|gr|config|mocks)\.dart$/
const phone = (name: string) => `Keeps data on this phone (${name}), which Pabalu doesn't follow`
const server = (name: string) => `Uses ${name} to call another server, which Pabalu doesn't follow`

type Val =
  | { t: 'fs' } | { t: 'ref'; path?: string[]; doc: boolean } | { t: 'opaque'; name: string } | { t: 'sb' } | { t: 'from'; table: string; wrote?: boolean }
  | { t: 'prefs' } | { t: 'dio' } | { t: 'http' } | { t: 'nav'; bound?: boolean } | { t: 'go' } | { t: 'auto' } | { t: 'context' }
  | { t: 'state' } | { t: 'obj'; cls: Cls } | { t: 'future' }

type Effect =
  | { kind: 'read'; model: string; op: string; store?: 'firestore'; attempt?: true; conditional: boolean; file: string; line: number }
  | { kind: 'write'; model: string; op: string; store?: 'firestore'; attempt?: true; conditional: boolean; file: string; line: number }
  | { kind: 'outside'; reason: string; file: string; line: number }
  | { kind: 'unknown'; cause: CauseCode; reason: string; dataReach?: true; file: string; line: number }
  | { kind: 'opens'; to: string; file: string; line: number }

/** Where a chain sits, for looking names up. */
interface Scope { cls?: Cls; source: DartFile; nodes: readonly DartNode[]; params: Param[] }
interface Run { out: Effect[]; seen: Set<DartNode>; depth: number }

export interface FlutterRead { models: Model[]; pages: Page[]; features: Feature[]; symbolHashes: Record<string, string> }
export const flutterSource = /^lib\/.+\.dart$/

function fields(pair: DartNode) {
  const key: DartNode[] = []
  const value: DartNode[] = []
  pair.children.forEach((child, index) => {
    if (!child?.isNamed) return
    const field = pair.fieldNameForChild(index)
    if (field === 'key') key.push(child)
    else if (field === 'value') value.push(child)
  })
  return { key, value }
}

const argOf = (chain: Chain, name: string): Arg | undefined => {
  for (const step of chain.steps) if (step.kind === 'call') { const found = step.args.find(item => item.name === name); if (found) return found }
}
const callOf = (chain: Chain) => chain.steps.find(step => step.kind === 'call')
const closureBody = (node: DartNode | undefined): DartNode[] => {
  if (!node || node.type !== 'function_expression') return []
  return named(node.childForFieldName('body')) ?? []
}

export async function readFlutter(files: ReadonlyMap<string, string>, diagnostics: Diagnostic[]): Promise<FlutterRead> {
  const parser = await dartParser()
  const trees: { delete(): void }[] = []
  try {
    const sources: { path: string; root: DartNode; text: string }[] = []
    for (const [path, text] of files) {
      if (!flutterSource.test(path) || generated.test(path)) continue
      const tree = parser.parse(text)
      if (!tree) continue
      trees.push(tree)
      sources.push({ path, root: tree.rootNode, text })
      const broken = firstError(tree.rootNode)
      if (broken) diagnostics.push({ file: path, line: lineOf(broken), message: "Dart code Pabalu can't read here, so what it does isn't shown" })
    }
    return read(parseProject(sources, /^name:\s*([\w.-]+)/m.exec(files.get('pubspec.yaml') ?? '')?.[1]), diagnostics)
  } finally {
    for (const tree of trees) tree.delete()
  }
}

function read(project: Project, diagnostics: Diagnostic[]): FlutterRead {
  const symbolHashes: Record<string, string> = {}
  const models = new Map<string, Model>()

  // ----- Names, classes and the value a name stands for -----
  const isWidget = (cls: Cls | undefined) => !!cls && lineage(project, cls).some(item => item.superName && widgetBase.test(item.superName) && !classNamed(project, item.superName, item.source))
  const isState = (cls: Cls) => lineage(project, cls).some(item => item.superName && stateBase.test(item.superName))
  const widgetClass = (name: string | undefined, source: DartFile) => { const found = name ? classNamed(project, name, source) : undefined; return isWidget(found) ? found : undefined }
  const methodOf = (cls: Cls | undefined, name: string): Fn | undefined => { for (const item of lineage(project, cls)) { const found = item.methods.get(name); if (found) return found } }
  const fieldOf = (cls: Cls | undefined, name: string) => { for (const item of lineage(project, cls)) { const found = item.fields.get(name); if (found) return found } }

  function constString(nodes: DartNode[], scope: Scope, depth = 0): string | undefined {
    const plain = stringOf(nodes)
    if (plain !== undefined || depth > 4) return plain
    const chain = chainOf(nodes)
    if (!chain || !chain.name) return
    const members = chain.steps.filter(step => step.kind === 'member')
    if (chain.steps.some(step => step.kind !== 'member')) return
    const holder = members.length === 1 ? classNamed(project, chain.name, scope.source) : members.length === 0 ? scope.cls : undefined
    const field = holder ? fieldOf(holder, members.length === 1 ? members[0].name : chain.name) : members.length === 0 ? variableNamed(project, chain.name, scope.source) : undefined
    return field?.init.length ? constString(field.init, { ...scope, cls: field.cls ?? scope.cls }, depth + 1) : undefined
  }

  const mapType = (type: string | undefined, source: DartFile): Val | undefined => {
    switch (type) {
      case 'FirebaseFirestore': return { t: 'fs' }
      case 'SupabaseClient': return { t: 'sb' }
      case 'SharedPreferences': case 'SharedPreferencesAsync': case 'SharedPreferencesWithCache': return { t: 'prefs' }
      case 'Dio': return { t: 'dio' }
      case 'GoRouter': return { t: 'go' }
      case 'BuildContext': return { t: 'context' }
      case 'CollectionReference': case 'Query': return { t: 'ref', doc: false }
      case 'DocumentReference': return { t: 'ref', doc: true }
      case 'FirebaseStorage': case 'FirebaseDatabase': case 'FirebaseFunctions': return { t: 'opaque', name: type }
      case 'StackRouter': case 'RootStackRouter': case 'TabsRouter': case 'RoutingController': return { t: 'auto' }
      default: {
        const cls = type ? classNamed(project, type, source) : undefined
        if (cls && lineage(project, cls).some(item => item.superName === 'RootStackRouter' || item.superName === 'StackRouter')) return { t: 'auto' }
        if (cls) return { t: 'obj', cls }
        return type && /(?:Bloc|Cubit)$/.test(type) ? { t: 'state' } : undefined
      }
    }
  }

  function localDefinitions(scope: Scope, name: string, before: number) {
    const found: { type?: string; init: DartNode[] }[] = []
    for (const node of scope.nodes) {
      for (const item of [node, ...node.descendantsOfType('initialized_variable_definition')]) {
        if (!item) continue
        if (item.type !== 'initialized_variable_definition' || item.startIndex >= before || item.childForFieldName('name')?.text !== name) continue
        const init: DartNode[] = []
        item.children.forEach((child, index) => { if (child?.isNamed && item.fieldNameForChild(index) === 'value') init.push(child) })
        found.push({ type: named(item).find(child => child.type === 'type_identifier')?.text, init })
      }
    }
    return found
  }

  /** What a getter gives back, when every return agrees. */
  function returned(fn: Fn, depth: number): Val | undefined {
    if (depth > 6) return
    const scope: Scope = { cls: fn.cls, source: fn.source, nodes: fn.body, params: fn.params }
    const chains = fn.body[0]?.type === 'block'
      ? fn.body[0].descendantsOfType('return_statement').flatMap(item => { const chain = item && chainOf(named(item)); return chain ? [chain] : [] })
      : [chainOf(fn.body)].flatMap(chain => chain ? [chain] : [])
    const values = chains.map(chain => interpret(chain, scope, undefined, depth + 1))
    const [first] = values
    return first && values.every(item => item?.t === first.t && (item.t !== 'obj' || (first.t === 'obj' && item.cls === first.cls))) ? first : undefined
  }

  function valueOfName(name: string, scope: Scope, before: number, depth: number): Val | undefined {
    if (depth > 6) return
    const local = localDefinitions(scope, name, before).at(-1)
    const param = scope.params.find(item => item.name === name)
    const field = local || param ? undefined : fieldOf(scope.cls, name) ?? variableNamed(project, name, scope.source)
    const found = local ?? param ?? field
    if (!found) {
      const getter = methodOf(scope.cls, name)
      if (getter && !getter.params.length) return returned(getter, depth)
      return /^_?(?:context|ctx)$/.test(name) ? { t: 'context' } : undefined
    }
    const typed = mapType(found.type, scope.source)
    if (typed) return typed
    const init = 'init' in found ? found.init : []
    const chain = chainOf(init)
    if (!chain) return
    const home = field && project.files.find(item => item.path === field.file)
    const inner: Scope = field ? { ...scope, cls: field.cls ?? scope.cls, nodes: [...init], source: home ?? scope.source } : scope
    return interpret(chain, inner, undefined, depth + 1)
  }

  // ----- Where screens are: registrations of routes -----
  const routesOf = new Map<Cls, Set<string>>()
  const namedRoutes = new Map<string, Cls>()
  const goNames = new Map<string, string>()
  const goPaths = new Set<string>()
  const autoNames = new Map<string, Cls | null>()
  const addRoute = (cls: Cls | undefined, route?: string) => {
    if (!cls) return
    const set = routesOf.get(cls) ?? routesOf.set(cls, new Set()).get(cls)!
    if (route) set.add(route)
  }
  const targetOfClass = (cls: Cls) => [...routesOf.get(cls) ?? []].sort()[0] ?? cls.name

  /** The first project widget a piece of code builds. */
  function widgetIn(nodes: readonly DartNode[], source: DartFile): Cls | undefined {
    let found: Cls | undefined
    chainsInList(nodes, chain => { if (!found && chain.name) found = widgetClass(chain.name, source) })
    return found
  }

  const units: { nodes: readonly DartNode[]; scope: Scope }[] = []
  for (const cls of project.all) {
    for (const method of cls.methods.values()) units.push({ nodes: method.body, scope: { cls, source: method.source, nodes: method.body, params: method.params } })
    for (const field of cls.fields.values()) units.push({ nodes: field.init, scope: { cls, source: cls.source, nodes: field.init, params: [] } })
  }
  for (const fn of [...project.functions.values()].flat()) units.push({ nodes: fn.body, scope: { source: fn.source, nodes: fn.body, params: fn.params } })
  for (const field of [...project.variables.values()].flat()) {
    const source = project.files.find(item => item.path === field.file)!
    units.push({ nodes: field.init, scope: { source, nodes: field.init, params: [] } })
  }

  interface Registered { file: string; chain: Chain; scope: Scope; start: number; range?: [number, number]; path?: string; name?: string; cls?: Cls; page?: string; initial?: boolean }
  const goRoutes: Registered[] = []
  const autoRoutes: Registered[] = []

  for (const cls of project.all) {
    if (!cls.annotations.some(item => item.name === 'RoutePage')) continue
    addRoute(cls)
    const custom = cls.annotations.find(item => item.name === 'RoutePage')?.args?.text.match(/name:\s*['"](\w+)['"]/)?.[1]
    const base = cls.name.replace(/(?:Page|Screen|View)$/, '')
    for (const name of new Set(custom ? [custom] : [cls.name + 'Route', base + 'Route'])) {
      autoNames.set(name, autoNames.has(name) ? null : cls)
    }
  }

  /** A map or list written in place, or held by a variable, field or getter. */
  function literalOf(nodes: readonly DartNode[], scope: Scope, depth = 0): DartNode[] {
    if (nodes.some(item => item.type === 'set_or_map_literal' || item.type === 'list_literal')) return [...nodes]
    const chain = chainOf([...nodes])
    if (!chain?.name || chain.steps.length || depth > 3) return []
    const field = fieldOf(scope.cls, chain.name) ?? variableNamed(project, chain.name, scope.source)
    if (field?.init.length) return literalOf(field.init, { ...scope, cls: field.cls ?? scope.cls }, depth + 1)
    const getter = methodOf(scope.cls, chain.name)
    return getter ? literalOf(getter.body, { ...scope, cls: getter.cls ?? scope.cls }, depth + 1) : []
  }

  const rangeOf = (arg: Arg | undefined): [number, number] | undefined => arg?.nodes.length ? [arg.nodes[0].startIndex, arg.nodes.at(-1)!.endIndex] : undefined
  for (const { nodes, scope } of units) {
    chainsInList(nodes, chain => {
      const call = callOf(chain)
      if (!call) return
      const where = { file: scope.source.path, chain, scope, start: chain.head.startIndex }
      if (chain.name === 'MaterialApp' || chain.name === 'CupertinoApp') {
        const home = argOf(chain, 'home')
        if (home) addRoute(widgetIn(home.nodes, scope.source), '/')
        const routes = argOf(chain, 'routes')
        for (const map of literalOf(routes?.nodes ?? [], scope)) for (const pair of named(map)) {
          const { key, value } = fields(pair)
          const route = constString(key, scope)
          const target = widgetIn(value, scope.source)
          if (route !== undefined && target) {
            namedRoutes.set(route, target)
            addRoute(target, route)
          } else if (value.length) diagnostics.push({ file: scope.source.path, line: lineOf(pair), message: "A named route is registered in a way Pabalu can't read, so it isn't shown" })
        }
        const generate = argOf(chain, 'onGenerateRoute')
        for (const node of generate?.nodes ?? []) for (const item of node.descendantsOfType('switch_statement_case')) {
          const label = named(item).find(child => child.type === 'constant_pattern')
          const route = label && constString(named(label), scope)
          const target = widgetIn(named(item).filter(child => child !== label), scope.source)
          if (route !== undefined && target) { namedRoutes.set(route, target); addRoute(target, route) }
        }
      } else if (routeClasses.has(chain.name)) {
        addRoute(widgetIn(closureBody((argOf(chain, 'builder') ?? argOf(chain, 'pageBuilder'))?.nodes[0]), scope.source))
      } else if (chain.name === 'GoRoute') {
        const builder = argOf(chain, 'builder') ?? argOf(chain, 'pageBuilder')
        goRoutes.push({ ...where, range: rangeOf(argOf(chain, 'routes')), path: undefined, cls: widgetIn(closureBody(builder?.nodes[0]).length ? closureBody(builder!.nodes[0]) : builder?.nodes ?? [], scope.source) })
      } else if (chain.name === 'AutoRoute') {
        const page = argOf(chain, 'page')
        const route = page && chainOf(page.nodes)?.name
        const initial = argOf(chain, 'initial')?.nodes[0]?.text === 'true'
        autoRoutes.push({ ...where, range: rangeOf(argOf(chain, 'children')), page: route, initial })
      }
    })
  }

  function composed(items: Registered[], literal: (item: Registered) => string | undefined) {
    const parentOf = (item: Registered) => items.filter(other => other !== item && other.file === item.file && other.range && other.range[0] <= item.start && item.start < other.range[1])
      .sort((a, b) => (a.range![1] - a.range![0]) - (b.range![1] - b.range![0]))[0]
    const memo = new Map<Registered, string | undefined>()
    const full = (item: Registered): string | undefined => {
      if (memo.has(item)) return memo.get(item)
      const own = literal(item)
      let result: string | undefined
      if (own?.startsWith('/')) result = own
      else if (own !== undefined) {
        const parent = parentOf(item)
        const base = parent ? full(parent) : '/'
        // An empty path (an initial child) is the parent's own address.
        result = base === undefined ? undefined : own === '' ? base : (base.endsWith('/') ? base : base + '/') + own
      }
      memo.set(item, result)
      return result
    }
    return full
  }

  const goFull = composed(goRoutes, item => { const arg = argOf(item.chain, 'path'); return arg && constString(arg.nodes, item.scope) })
  for (const item of goRoutes) {
    const path = goFull(item)
    if (path === undefined) { diagnostics.push({ file: item.file, line: lineOf(item.chain.head), message: "A route is registered in a way Pabalu can't read, so it isn't shown" }); continue }
    const name = argOf(item.chain, 'name')
    const label = name && constString(name.nodes, item.scope)
    if (label !== undefined) goNames.set(label, path)
    if (item.cls) { goPaths.add(path); addRoute(item.cls, path) }
  }
  const autoFull = composed(autoRoutes, item => {
    const arg = argOf(item.chain, 'path')
    return (arg && constString(arg.nodes, item.scope)) ?? (item.initial ? '' : undefined)
  })
  for (const item of autoRoutes) {
    const cls = item.page ? autoNames.get(item.page) : undefined
    if (cls) addRoute(cls, autoFull(item))
    else diagnostics.push({ file: item.file, line: lineOf(item.chain.head), message: "A route is registered in a way Pabalu can't read, so it isn't shown" })
  }

  // ----- Moves and effects -----
  const matchPath = (text: string): string | undefined => {
    const wanted = text.split(/[?#]/)[0].split('/').filter(Boolean)
    const hits = [...goPaths, ...[...routesOf.values()].flatMap(set => [...set])].filter((path, i, all) => all.indexOf(path) === i).filter(path => {
      const parts = path.split('/').filter(Boolean)
      return parts.length === wanted.length && parts.every((part, i) => part.startsWith(':') ? wanted[i].length > 0 : part === wanted[i])
    })
    const exact = hits.filter(path => !path.includes(':'))
    const pick = exact.length ? exact : hits
    return pick.length === 1 ? pick[0] : undefined
  }

  function interpret(chain: Chain, scope: Scope, run: Run | undefined, depth = 0): Val | undefined {
    const { steps } = chain
    const at = (node: DartNode) => ({ file: scope.source.path, line: lineOf(node) })
    const push = (effect: Effect) => { run?.out.push(effect) }
    const unknown = (node: DartNode, cause: CauseCode, reason: string, dataReach?: true) => push({ kind: 'unknown', cause, reason, ...(dataReach && { dataReach }), ...at(node) })
    const conditional = () => {
      for (let node = chain.head.parent; node && node.type !== 'function_body' && node.type !== 'class_body'; node = node.parent) {
        if (/^(?:if_statement|conditional_expression|if_null_expression|switch_statement|switch_expression|for_statement|while_statement|do_statement|try_statement|catch_clause)$/.test(node.type)) return true
      }
      return false
    }
    const store = (kind: 'read' | 'write', model: string, op: string, node: DartNode, extra: { store?: 'firestore'; attempt?: true }) => {
      push({ kind, model, op, ...extra, conditional: conditional(), ...at(node) })
      if (run && !models.has(model)) models.set(model, { name: model, kind: 'model', fields: [], ...at(node), ...(extra.store && { store: extra.store }) })
    }
    const imports = (name: string) => usesPackage(scope.source, name)

    // The value the head stands for, and how many steps it used.
    let val: Val | undefined
    let i = 0
    const first = steps[0]
    const second = steps[1]
    const call = (index: number) => steps[index]?.kind === 'call'
    switch (chain.name) {
      case 'FirebaseFirestore': if (first?.name === 'instance' || first?.name === 'instanceFor') { val = { t: 'fs' }; i = first.name === 'instance' ? 1 : 2 } break
      case 'Supabase': if (first?.name === 'instance' && second?.name === 'client') { val = { t: 'sb' }; i = 2 } break
      case 'SharedPreferences': if (first?.name === 'getInstance' && call(1)) { val = { t: 'prefs' }; i = 2 } else if (call(0)) { val = { t: 'prefs' }; i = 1 } break
      case 'SharedPreferencesAsync': case 'SharedPreferencesWithCache': if (call(0) || first?.name === 'create') { val = { t: 'prefs' }; i = call(0) ? 1 : 2 } break
      case 'Dio': if (call(0)) { val = { t: 'dio' }; i = 1 } break
      case 'GoRouter': if (first?.name === 'of' || first?.name === 'maybeOf') { val = { t: 'go' }; i = 2 } else if (call(0)) { val = { t: 'go' }; i = 1 } break
      case 'AutoRouter': if (first?.name === 'of' || first?.name === 'maybeOf') { val = { t: 'auto' }; i = 2 } break
      case 'Navigator': val = { t: 'nav' }; break
      case 'FirebaseStorage': case 'FirebaseDatabase': case 'FirebaseFunctions': if (first?.name === 'instance' || first?.name === 'instanceFor') { val = { t: 'opaque', name: chain.name }; i = 1 } break
      case 'Provider': case 'BlocProvider': case 'RepositoryProvider': case 'ChangeNotifierProvider': case 'Get': case 'GetIt': case 'getIt': case 'sl': case 'locator':
        if (!classNamed(project, chain.name, scope.source) && chain.steps.length) { val = { t: 'state' }; i = first?.name === 'of' && call(1) ? 2 : 0 } break
      case 'ref': if (!localDefinitions(scope, 'ref', chain.head.startIndex).length) { val = { t: 'state' }; i = /^(?:read|watch|listen)$/.test(first?.name ?? '') && call(1) ? 2 : 0 } break
      case 'this': val = scope.cls ? { t: 'obj', cls: scope.cls } : undefined; break
      case 'widget': {
        const owner = scope.cls && widgetClass(scope.cls.widgetOf, scope.cls.source)
        val = owner ? { t: 'obj', cls: owner } : undefined
        break
      }
      default: break
    }
    if (!val && chain.name) {
      const alias = scope.source.imports.find(item => item.module === 'package:http/http.dart')?.alias
      if (alias && chain.name === alias) { val = { t: 'http' }; i = first?.name === 'Client' && call(1) ? 2 : 0 } else {
        const named = valueOfName(chain.name, scope, chain.head.startIndex, depth)
        if (named) val = named
        else if (call(0)) {
          const fn = methodOf(scope.cls, chain.name) ?? functionNamed(project, chain.name, scope.source)
          if (fn) { follow(fn, steps[0].node, run, depth); return }
          const cls = classNamed(project, chain.name, scope.source)
          if (cls) { val = { t: 'obj', cls }; i = 1 }
        } else if (first?.kind === 'member') {
          const cls = classNamed(project, chain.name, scope.source)
          const fn = cls && call(1) ? methodOf(cls, first.name) : undefined
          if (fn?.node && cls && steps[1]) { follow(fn, steps[1].node, run, depth); return }
        }
      }
    }
    if (!val) {
      // A receiver Pabalu can't read, calling something that moves or reaches data.
      for (let n = 0; n < steps.length - 2; n++) {
        if (imports('cloud_firestore') && steps[n].name === 'reference' && steps[n + 1].kind === 'member' && /^(?:set|update|delete)$/.test(steps[n + 1].name) && steps[n + 2].kind === 'call') { unknown(steps[n].node, 'flutter.call', "Writes to Firestore through an object Pabalu can't read", true); return }
      }
      for (let n = 0; n < steps.length - 1; n++) {
        if (steps[n].kind !== 'member' || steps[n + 1].kind !== 'call') continue
        const method = steps[n].name
        const routerish = /context|ctx|router/i.test(chain.name) || steps.slice(0, n).some(step => /router/i.test(step.name))
        if ((imports('go_router') || imports('auto_route')) && (goMoves.has(method) || autoMoves.has(method)) && routerish) { unknown(steps[n].node, 'flutter.call', "Moves to a screen through an object Pabalu can't read"); return }
        if (imports('cloud_firestore') && /^(?:collection|collectionGroup)$/.test(method)) { unknown(steps[n].node, 'flutter.call', "Reaches Firestore through an object Pabalu can't read", true); return }
        if ((imports('supabase_flutter') || imports('supabase')) && /^(?:from|rpc)$/.test(method)) { unknown(steps[n].node, 'flutter.call', "Reaches Supabase through an object Pabalu can't read", true); return }
      }
      return
    }

    const route = (arg: Arg | undefined, node: DartNode): void => {
      const chainArg = arg && chainOf(arg.nodes)
      if (chainArg && routeClasses.has(chainArg.name)) {
        const builder = argOf(chainArg, 'builder') ?? argOf(chainArg, 'pageBuilder')
        const target = widgetIn(closureBody(builder?.nodes[0]), scope.source)
        if (target) return push({ kind: 'opens', to: targetOfClass(target), ...at(node) })
      }
      unknown(node, 'nav.dynamic', "Opens a screen Pabalu can't work out")
    }
    const named = (arg: Arg | undefined, node: DartNode) => {
      const text = arg && constString(arg.nodes, scope)
      if (text !== undefined && namedRoutes.has(text)) return push({ kind: 'opens', to: text, ...at(node) })
      unknown(node, 'nav.dynamic', "Opens a screen whose name Pabalu can't work out")
    }
    const goMove = (method: string, arg: Arg | undefined, node: DartNode) => {
      if (!goMoves.has(method)) return
      const text = arg && constString(arg.nodes, scope)
      const target = text === undefined ? undefined : /Named$/.test(method) ? goNames.get(text) : matchPath(text)
      if (target !== undefined && [...routesOf.values()].some(set => set.has(target))) push({ kind: 'opens', to: target, ...at(node) })
      else unknown(node, 'nav.dynamic', "Opens a screen whose address Pabalu can't work out")
    }
    const autoTarget = (nodes: DartNode[], node: DartNode) => {
      const items: Chain[] = []
      chainsInList(nodes, item => { if (/Route$/.test(item.name) && !items.some(other => other.nodes.includes(item.head))) items.push(item) })
      const listed = nodes.some(item => item.type === 'list_literal')
      const direct = chainOf(nodes)
      const found = (listed ? items : direct && /Route$/.test(direct.name) ? [direct] : []).filter(item => autoNames.get(item.name) !== undefined)
      if (!found.length || found.some(item => !autoNames.get(item.name))) return unknown(node, 'nav.dynamic', "Opens a screen Pabalu can't work out")
      for (const item of found) push({ kind: 'opens', to: targetOfClass(autoNames.get(item.name)!), ...at(node) })
    }

    const property = (name: string, node: DartNode) => {
      if (val?.t === 'sb' && /^(?:auth|storage|functions|realtime|rest)$/.test(name)) { unknown(node, 'supabase.query', `Pabalu doesn't follow Supabase ${name}`, true); val = undefined }
      else if (val?.t === 'context' && /^(?:router|tabsRouter|stackRouter)$/.test(name) && imports('auto_route')) val = { t: 'auto' }
      else if (val?.t === 'obj') {
        const getter = methodOf(val.cls, name)
        if (getter?.getter && getter.body.some(item => item.type === 'block') && !val.cls.fields.has(name)) {
          // A getter that does work (a database read held in a getter) runs where it is used.
          const result = valueOfName(name, { cls: val.cls, source: val.cls.source, nodes: [], params: [] }, 0, depth + 1)
          if (!result) { follow(getter, node, run, depth); val = { t: 'future' }; return }
          val = result
        } else val = valueOfName(name, { cls: val.cls, source: val.cls.source, nodes: [], params: [] }, 0, depth + 1)
      }
    }

    for (; i < steps.length && val; i++) {
      const step = steps[i]
      if (step.kind === 'other') continue
      if (step.kind === 'call') continue
      const method = step.name
      const next = steps[i + 1]
      if (!next || next.kind !== 'call') { property(method, step.node); continue }
      const args = next.args
      i++
      switch (val.t) {
        case 'fs': {
          if (method === 'collection' || method === 'collectionGroup' || method === 'doc') {
            const text = args[0] && constString(args[0].nodes, scope)
            if (text === undefined || text.includes('\0')) { unknown(step.node, 'firestore.target', "Pabalu can't tell which Firestore collection this uses", true); val = undefined; break }
            const parts = text.split('/').filter(Boolean)
            val = method === 'doc' ? { t: 'ref', path: parts.filter((_, n) => n % 2 === 0), doc: parts.length % 2 === 0 } : { t: 'ref', path: parts.filter((_, n) => n % 2 === 0), doc: false }
          } else { unknown(step.node, 'firestore.call', `Pabalu doesn't follow Firestore ${method}`, true); val = undefined }
          break
        }
        case 'ref': {
          const model: string = val.path?.join('/') ?? ''
          const merge = /merge\s*:\s*true|SetOptions\(\s*merge/.test(args.map(item => item.nodes.map(n => n.text).join('')).join(','))
          if (filters.has(method) && !val.doc) break
          if (method === 'doc' && !val.doc) { val = { t: 'ref', ...(val.path && { path: val.path }), doc: true }; if (args[0] && (constString(args[0].nodes, scope) ?? '').includes('/')) { unknown(step.node, 'firestore.target', "Pabalu can't tell which Firestore collection this uses", true); val = undefined } break }
          if (method === 'collection' && val.doc) {
            const text = args[0] && constString(args[0].nodes, scope)
            if (text === undefined || text.includes('/') || text.includes('\0')) { unknown(step.node, 'firestore.target', "Pabalu can't tell which Firestore collection this uses", true); val = undefined } else val = { t: 'ref', ...(val.path && { path: [...val.path, text] }), doc: false }
            break
          }
          if (!model && ['get', 'snapshots', 'add', 'set', 'update', 'delete'].includes(method)) unknown(step.node, 'firestore.target', "Pabalu can't tell which Firestore collection this uses", true)
          else if ((method === 'get' || method === 'snapshots') && model) store('read', model, 'select', step.node, { store: 'firestore' })
          else if (method === 'add' && !val.doc) store('write', model, 'create', step.node, { store: 'firestore' })
          else if (method === 'set' && val.doc) store('write', model, merge ? 'update' : 'upsert', step.node, { store: 'firestore' })
          else if (method === 'update' && val.doc) store('write', model, 'update', step.node, { store: 'firestore' })
          else if (method === 'delete' && val.doc) store('write', model, 'delete', step.node, { store: 'firestore' })
          else unknown(step.node, 'firestore.call', `Pabalu doesn't follow Firestore ${method}`, true)
          val = method === 'add' && !val.doc && model ? { t: 'ref', ...(val.path && { path: val.path }), doc: true } : { t: 'future' }
          break
        }
        case 'sb': {
          if (method === 'from' || method === 'schema') {
            const text = args[0] && constString(args[0].nodes, scope)
            if (method === 'schema') break
            if (text === undefined || text.includes('\0')) { unknown(step.node, 'supabase.query', "Pabalu can't tell which Supabase table this uses", true); val = undefined } else val = { t: 'from', table: text }
          } else { unknown(step.node, 'supabase.query', `Pabalu doesn't follow Supabase ${method}`, true); val = undefined }
          break
        }
        case 'from': {
          const writes: Record<string, string> = { insert: 'create', update: 'update', upsert: 'upsert', delete: 'delete' }
          if (method === 'select' && !val.wrote) store('read', val.table, 'select', step.node, {})
          else if (method === 'stream') store('read', val.table, 'select', step.node, {})
          else if (writes[method] && !val.wrote) { store('write', val.table, writes[method], step.node, { attempt: true }); val = { ...val, wrote: true } }
          break
        }
        case 'prefs': push({ kind: 'outside', reason: phone('SharedPreferences'), ...at(step.node) }); val = undefined; break
        case 'dio': if (verbs.has(method)) push({ kind: 'outside', reason: server('Dio'), ...at(step.node) }); val = undefined; break
        case 'http': if (verbs.has(method)) push({ kind: 'outside', reason: server('http'), ...at(step.node) }); val = undefined; break
        case 'nav': {
          if (method === 'of' || method === 'maybeOf') { val = { t: 'nav', bound: true }; break }
          const shift = val.bound ? 0 : 1
          if (navigatorPush.test(method)) route(args[shift], step.node)
          else if (navigatorNamed.test(method)) named(args[shift], step.node)
          val = undefined
          break
        }
        case 'go': goMove(method, args[0], step.node); val = undefined; break
        case 'auto': {
          if (autoMoves.has(method)) {
            if (/(?:Named|Path)$/.test(method)) {
              const text = args[0] && constString(args[0].nodes, scope)
              const target = text === undefined ? undefined : matchPath(text)
              if (target !== undefined) push({ kind: 'opens', to: target, ...at(step.node) })
              else unknown(step.node, 'nav.dynamic', "Opens a screen whose address Pabalu can't work out")
            } else autoTarget(args[0]?.nodes ?? [], step.node)
          }
          val = undefined
          break
        }
        case 'context': {
          if (method === 'read' || method === 'watch' || method === 'select') val = { t: 'state' }
          else if (imports('go_router') && goMoves.has(method)) { goMove(method, args[0], step.node); val = undefined }
          else if (imports('auto_route') && /^(?:pushRoute|replaceRoute|navigateTo|pushRoutes|replaceRoutes)$/.test(method)) { autoTarget(args[0]?.nodes ?? [], step.node); val = undefined }
          else val = undefined
          break
        }
        case 'opaque': unknown(step.node, 'flutter.call', `Pabalu doesn't follow ${val.name}`, true); val = undefined; break
        case 'state': unknown(step.node, 'flutter.state', "Calls into a state layer (bloc, provider or riverpod), which Pabalu doesn't follow", true); val = undefined; break
        case 'obj': {
          const fn = methodOf(val.cls, method)
          if (isState(val.cls)) unknown(step.node, 'flutter.state', "Calls into a state layer (bloc, provider or riverpod), which Pabalu doesn't follow", true)
          else if (fn) follow(fn, step.node, run, depth)
          val = undefined
          break
        }
        default: val = undefined
      }
    }
    return val
  }

  function follow(fn: Fn, site: DartNode, run: Run | undefined, depth: number) {
    if (!run) return
    if (run.depth >= depthLimit || run.seen.size > 120) { run.out.push({ kind: 'unknown', cause: 'scan.limit', reason: 'Unable to follow this call any further. Additional effects may be reachable.', file: fn.file, line: lineOf(site) }); return }
    if (run.seen.has(fn.node)) return
    run.seen.add(fn.node)
    walk(fn.body, { cls: fn.cls, source: fn.source, nodes: fn.body, params: fn.params }, { ...run, depth: run.depth + 1 }, depth)
  }

  function walk(nodes: readonly DartNode[], scope: Scope, run: Run, depth = 0) {
    for (const node of nodes) {
      const broken = firstError(node)
      if (broken) run.out.push({ kind: 'unknown', cause: 'code.unsupported', reason: "Dart code Pabalu can't read here", file: scope.source.path, line: lineOf(broken) })
    }
    chainsInList(nodes, chain => { interpret(chain, scope, run, depth) })
  }

  // ----- Screens, loads and taps -----
  const pages: Page[] = []
  const features: Feature[] = []
  const made = new Map<DartNode, string>()
  const destinations = new Set<Cls>(routesOf.keys())

  function describe(effects: Effect[], name: string, site: { file: string; line: number }, id: string, kind: 'screen-load' | 'screen-action', label: string | undefined) {
    const feature: Feature = { id, name, kind, file: site.file, line: site.line, triggers: kind === 'screen-action' ? [{ file: site.file, line: site.line, kind: 'event', ...(label && { label }) }] : [], reads: [], writes: [], nodes: [], edges: [], unknowns: [] }
    const seen = new Set<string>()
    const writes = new Map<string, Write>()
    const opens: Link[] = []
    let previous: string | undefined
    const add = (nodeKind: FlowNode['kind'], text: string, at: { file: string; line: number }, extra: Partial<FlowNode> = {}) => {
      const nodeId = String(feature.nodes.length)
      feature.nodes.push({ id: nodeId, kind: nodeKind, text, ...at, ...extra })
      if (previous !== undefined) feature.edges.push({ from: previous, to: nodeId })
      previous = nodeId
    }
    add('entry', name, site)
    for (const effect of effects) {
      const key = JSON.stringify(effect)
      if (seen.has(key)) continue
      seen.add(key)
      const at = { file: effect.file, line: effect.line }
      if (effect.kind === 'opens') opens.push({ to: effect.to, ...at })
      else if (effect.kind === 'read') {
        if (!feature.reads.includes(effect.model)) feature.reads.push(effect.model)
        add('read', effect.model + '.select', at, { model: effect.model, op: 'select', ...(effect.store && { store: effect.store }) })
      } else if (effect.kind === 'write') {
        const writeKey = effect.model + ':' + effect.op
        const known = writes.get(writeKey)
        if (known) known.conditional &&= effect.conditional
        else writes.set(writeKey, { model: effect.model, op: effect.op, conditional: effect.conditional, ...(effect.attempt && { attempt: true as const }) })
        add('write', effect.model + '.' + effect.op, at, { model: effect.model, op: effect.op, ...(effect.store && { store: effect.store }), ...(effect.attempt && { attempt: true }) })
      } else if (effect.kind === 'outside') {
        feature.outside = [...feature.outside ?? [], { ...at, reason: effect.reason, cause: 'sweep.outside' }]
        add('external', effect.reason, at)
      } else {
        feature.unknowns.push({ ...at, reason: effect.reason, cause: effect.cause, ...(effect.dataReach && { dataReach: true as const }) })
        add('unknown', effect.reason, at)
      }
    }
    feature.writes = [...writes.values()]
    if (opens.length) feature.opens = opens
    if (previous !== undefined) feature.exits = [previous]
    return feature
  }

  const shown = (feature: Feature) => feature.opens?.length || feature.reads.length || feature.writes.length || feature.unknowns.length || feature.outside?.length

  function label(chain: Chain): string | undefined {
    for (const name of ['child', 'label', 'title', 'text']) {
      const arg = argOf(chain, name)
      const inner = arg && chainOf(arg.nodes)
      if (inner?.name === 'Text') {
        const text = callOf(inner)?.args[0] && stringOf(callOf(inner)!.args[0].nodes)
        if (text?.trim()) return text.replace(/\0/g, '…').trim()
      }
    }
  }

  function record(roots: DartNode[], scope: Scope, name: string, site: DartNode, line: number, source: DartFile, kind: 'screen-load' | 'screen-action', text: string | undefined, key: DartNode) {
    const known = made.get(key)
    if (known) return known
    const id = `${source.path}#${name}@${kind}:${site.startIndex}`
    made.set(key, id)
    const run: Run = { out: [], seen: new Set(), depth: 0 }
    walk(roots, scope, run)
    const feature = describe(run.out, name, { file: source.path, line }, id, kind, text)
    symbolHashes[id] = createHash('sha256').update(JSON.stringify(roots.map(node => node.text))).digest('hex')
    if (shown(feature)) features.push(feature)
    return id
  }

  /** What a class does when built: its methods, plus fields set to a value (a list of pages held in a field is part of the screen). */
  const inheritedMethods = (cls: Cls): Fn[] => lineage(project, cls).flatMap(item => [
    ...item.methods.values(),
    ...[...item.fields.values()].filter(field => field.init.length).map((field): Fn => ({ name: field.name, cls: item, file: field.file, line: field.line, node: field.init[0], body: field.init, params: [], source: item.source })),
  ])

  for (const screen of [...routesOf.keys()].sort((a, b) => a.name.localeCompare(b.name) || a.file.localeCompare(b.file))) {
    const name = screen.name
    const classes: Cls[] = []
    const queue = [screen]
    const stop = new Set(destinations)
    stop.delete(screen)
    while (queue.length && classes.length < treeLimit) {
      const cls = queue.shift()!
      if (classes.includes(cls)) continue
      classes.push(cls)
      const state = project.states.get(cls)
      if (state) queue.push(state)
      for (const method of inheritedMethods(cls)) {
        chainsInList(method.body, chain => {
          const next = chain.name ? widgetClass(chain.name, method.source) : undefined
          if (next && !stop.has(next) && !classes.includes(next)) queue.push(next)
        })
      }
    }
    const ids: string[] = []
    const loads: { nodes: DartNode[]; scope: Scope }[] = []
    for (const cls of classes) {
      for (const method of inheritedMethods(cls)) {
        const scope: Scope = { cls: method.cls ?? cls, source: method.source, nodes: method.body, params: method.params }
        if (method.name === 'initState' || method.name === 'didChangeDependencies') loads.push({ nodes: method.body, scope })
        // Statements written straight in build() run on every build, so they load data the screen shows.
        if (method.name === 'build' && method.body.length === 1 && method.body[0].type === 'block') {
          const direct = named(method.body[0]).filter(item => item.type === 'expression_statement')
          if (direct.length) loads.push({ nodes: direct, scope })
        }
        chainsInList(method.body, chain => {
          const projectCall = !!chain.name && !!classNamed(project, chain.name, method.source)
          for (const step of chain.steps) {
            if (step.kind !== 'call' && !(step.kind === 'member' && step.args.length)) continue
            for (const arg of step.args) {
              if (arg.name === 'stream' || arg.name === 'future') loads.push({ nodes: arg.nodes, scope })
              if (!arg.name || !(tapName.test(arg.name) || (projectCall && callbackName.test(arg.name))) || /^(?:onGenerateRoute|onUnknownRoute|onGenerateInitialRoutes)$/.test(arg.name)) continue
              // `cond ? onA : onB` hands over either function, so each branch is a tap of its own.
              const branches = arg.nodes.length === 1 && arg.nodes[0].type === 'conditional_expression'
                ? [arg.nodes[0].childForFieldName('consequence'), arg.nodes[0].childForFieldName('alternative')].filter((item): item is DartNode => !!item).map(item => ({ ...arg, nodes: [item] }))
                : [arg]
              for (const branch of branches) {
                const handler = handlerOf(branch, scope, cls)
                if (!handler) continue
                const shownLabel = label(chain)
                ids.push(record(handler.nodes, handler.scope, handler.name || (shownLabel ? 'Press ' + shownLabel : `${arg.name} on line ${handler.line}`), handler.site, handler.line, handler.scope.source, 'screen-action', shownLabel, handler.key))
              }
            }
          }
        })
      }
    }
    if (loads.length) {
      const key = screen.node
      const id = `${screen.file}#${name} loads@screen-load:${screen.node.startIndex}`
      if (!made.has(key)) {
        made.set(key, id)
        const run: Run = { out: [], seen: new Set(), depth: 0 }
        for (const item of loads) walk(item.nodes, item.scope, run)
        const feature = describe(run.out, name + ' loads', { file: screen.file, line: screen.line }, id, 'screen-load', undefined)
        symbolHashes[id] = createHash('sha256').update(JSON.stringify(loads.map(item => item.nodes.map(node => node.text)))).digest('hex')
        if (shown(feature)) features.push(feature)
      }
      ids.unshift(id)
    }
    const visible = new Set(features.map(feature => feature.id))
    pages.push({
      file: screen.file, line: screen.line, route: [...routesOf.get(screen)!].sort().join(', ') || name,
      featureIds: [...new Set(ids)].filter(id => visible.has(id)),
    })
  }

  /** A handler: a closure, or a method named where it is used. A closure that only calls one method is that method. */
  function handlerOf(arg: Arg, scope: Scope, cls: Cls): { key: DartNode; name: string; nodes: DartNode[]; scope: Scope; site: DartNode; line: number } | undefined {
    const [node] = arg.nodes
    if (!node) return
    if (node.type === 'function_expression') {
      const body = closureBody(node)
      const params = node.childForFieldName('parameters')?.descendantsOfType('formal_parameter').map(item => ({ name: named(item).filter(child => child.type === 'identifier').at(-1)?.text ?? '', type: named(item).find(child => child.type === 'type_identifier')?.text })) ?? []
      const inner = body.length === 1 && body[0].type === 'block' ? named(body[0]) : body
      const single = inner.length === 1 && inner[0].type === 'expression_statement'
      const chain = single ? chainOf([...named(inner[0])]) : !body.some(item => item.type === 'block') ? chainOf([...body]) : undefined
      const call = chain && chain.steps.length === 1 && chain.steps[0].kind === 'call' ? methodOf(scope.cls ?? cls, chain.name) ?? functionNamed(project, chain.name, scope.source) : undefined
      if (call) return { key: call.node, name: call.name, nodes: call.body, scope: { cls: call.cls, source: call.source, nodes: call.body, params: call.params }, site: call.node, line: call.line }
      return { key: node, name: '', nodes: body, scope: { ...scope, nodes: [...scope.nodes, ...body], params: [...scope.params, ...params] }, site: node, line: lineOf(node) }
    }
    const chain = chainOf(arg.nodes)
    if (!chain) return
    let fn: Fn | undefined
    if (arg.nodes.length === 1 && node.type === 'identifier') fn = methodOf(scope.cls ?? cls, node.text) ?? functionNamed(project, node.text, scope.source)
    else if (chain.steps.length === 1 && chain.steps[0].kind === 'member' && (chain.name === 'this' || chain.name === 'widget')) fn = methodOf(chain.name === 'widget' ? (scope.cls && widgetClass(scope.cls.widgetOf, scope.cls.source)) : scope.cls ?? cls, chain.steps[0].name)
    if (!fn) return
    return { key: fn.node, name: fn.name, nodes: fn.body, scope: { cls: fn.cls, source: fn.source, nodes: fn.body, params: fn.params }, site: fn.node, line: fn.line }
  }

  // A move written where no screen reaches it (an app-level listener, a route guard) is said, never dropped.
  const covered = new Map<string, number[]>()
  for (const feature of features) for (const item of [...feature.opens ?? [], ...feature.unknowns]) covered.set(item.file, [...covered.get(item.file) ?? [], item.line])
  const navigatorMoves = new Set(['push', 'pushNamed', 'pushReplacement', 'pushReplacementNamed', 'pushAndRemoveUntil', 'pushNamedAndRemoveUntil', 'popAndPushNamed'])
  const guardMoves = new Set(['redirectUntil', 'redirect'])
  for (const file of project.files) {
    if (!/package:(?:go_router|auto_route)\/|package:flutter\/(?:material|cupertino|widgets)\.dart/.test(file.imports.map(item => item.module).join('\n'))) continue
    chainsIn(file.root, chain => {
      for (let n = 0; n < chain.steps.length - 1; n++) {
        const step = chain.steps[n]
        if (step.kind !== 'member' || chain.steps[n + 1].kind !== 'call' || !chain.steps[n + 1].args.length) continue
        const viaRouter = /context|ctx|router|navigator|resolver/i.test(chain.name) || chain.name === 'Navigator' || chain.name === 'GoRouter' || chain.steps.slice(0, n).some(item => /router|navigator/i.test(item.name))
        const moves = (chain.name === 'Navigator' ? navigatorMoves : new Set([...goMoves, ...autoMoves, ...guardMoves]))
        if (!viaRouter || !moves.has(step.name)) continue
        const line = lineOf(step.node)
        if ((covered.get(file.path) ?? []).some(other => Math.abs(other - line) <= 3)) continue
        diagnostics.push({ file: file.path, line, message: "Moves to another screen here, but no screen's load or tap reaches it, so the move isn't drawn" })
      }
    })
  }

  return { models: [...models.values()], pages: pages.sort((a, b) => a.route.localeCompare(b.route, 'en')), features, symbolHashes }
}

