import { createHash } from 'node:crypto'
import type { CauseCode } from '../../shared/causes.js'
import type { Diagnostic, Feature, FlowNode, Link, Model, Page, Write } from '../../shared/index.js'
import { classNamed, functionNamed, importsModule, lineage, parseProject, readProp, typeName, variableNamed, type Cls, type Fn, type Param, type Project, type Prop, type SwiftFile } from './model.js'
import { named, swiftParser, type SwiftNode } from './parse.js'
import { chainOf, closureBody, closureParams, firstError, lineOf, plainString, unwrap, visit, type Arg, type Chain, type Closure, type Step } from './syntax.js'

/** How many project views one screen is followed into, and how deep a call is followed. */
const treeLimit = 80
const depthLimit = 8

const presenters = new Set(['sheet', 'fullScreenCover', 'popover', 'navigationDestination', 'inspector'])
const tapModifiers = new Set(['onTapGesture', 'onLongPressGesture', 'onSubmit', 'onDelete', 'onMove', 'onChange', 'onReceive', 'onOpenURL', 'onContinueUserActivity'])
const loadModifiers = new Set(['task', 'onAppear', 'refreshable'])
const containers = new Set(['TabView', 'NavigationSplitView'])
const filters = new Set(['whereField', 'whereFilter', 'order', 'limit', 'limitToLast', 'start', 'end', 'start(at:)', 'end(at:)', 'start(afterDocument:)'])
const prefsCalls = new Set(['set', 'object', 'string', 'bool', 'integer', 'double', 'float', 'array', 'dictionary', 'data', 'url', 'stringArray', 'removeObject', 'value', 'register', 'synchronize'])
const writes: Record<string, string> = { insert: 'create', update: 'update', upsert: 'upsert', delete: 'delete' }
const tapName = /^(?:action|callback|handler|on[A-Z]\w*|\w+(?:Action|Callback|Handler|Tapped|Pressed))$/
const skipped = [/(?:^|\/)(?:Pods|Carthage|\.build|DerivedData|SourcePackages|\.swiftpm)\//, /(?:^|\/)[^/]*Tests?\//, /(?:^|\/)[^/]*UITests?\//, /Tests?\.swift$/, /(?:^|\/)Package\.swift$/]
const phone = (name: string) => `Keeps data on this phone (${name}), which Pabalu doesn't follow`
const server = (name: string) => `Uses ${name} to call another server, which Pabalu doesn't follow`

type Val =
  | { t: 'fs' } | { t: 'ref'; path?: string[]; doc: boolean } | { t: 'opaque'; name: string } | { t: 'sb' } | { t: 'from'; table: string; wrote?: boolean }
  | { t: 'prefs' } | { t: 'url' } | { t: 'alamofire' } | { t: 'ctx'; name: string } | { t: 'nav' } | { t: 'state' } | { t: 'obj'; cls: Cls } | { t: 'future' }

type Effect =
  | { kind: 'read'; model: string; op: string; store?: 'firestore'; attempt?: true; conditional: boolean; file: string; line: number }
  | { kind: 'write'; model: string; op: string; store?: 'firestore'; attempt?: true; conditional: boolean; file: string; line: number }
  | { kind: 'outside'; reason: string; file: string; line: number }
  | { kind: 'unknown'; cause: CauseCode; reason: string; dataReach?: true; file: string; line: number }
  | { kind: 'opens'; to: string; file: string; line: number }

/** Where a chain sits, for looking names up. */
interface Scope { cls?: Cls; source: SwiftFile; nodes: readonly SwiftNode[]; params: Param[] }
interface Run { out: Effect[]; seen: Set<string>; depth: number; tree?: Set<Cls> }
/** A place that shows a screen when a state value is set: a sheet, a pushed destination, or a destination for a value type. */
interface Presentation { kind: 'binding' | 'type'; name: string; targets: Cls[]; cases?: Map<string, Cls[]>; owner?: Cls; file: string; line: number; used: boolean }

export interface SwiftRead { models: Model[]; pages: Page[]; features: Feature[]; symbolHashes: Record<string, string> }
export const swiftSource = /\.swift$/i
export const swiftIgnored = (path: string) => skipped.some(item => item.test(path))

const keyOf = (node: SwiftNode, source: SwiftFile) => `${source.path}:${node.startIndex}-${node.endIndex}`
const lastName = (node: SwiftNode) => node.text.replace(/^\$/, '').replace(/[?!]/g, '').split('.').pop() ?? ''

function argOf(step: Step | undefined, name: string): Arg | undefined {
  return step?.args.find(item => item.name === name)
}
const callAfter = (chain: Chain, index: number) => chain.steps[index + 1]?.kind === 'call' ? chain.steps[index + 1] : undefined
/** The statement's expression: `return x` is `x`. */
const exprOfStatement = (node: SwiftNode | undefined): SwiftNode | undefined => node?.type === 'control_transfer_statement' ? node.childForFieldName('result') ?? undefined : node

/**
 * The grammar stops at three things that are common in current Swift: `if let x = try await f() {`, a macro with a type argument,
 * `#Predicate<Item> { ... }`, and an empty tuple passed on, `.loaded(())`. Neither changes what the code touches, so each is blanked out with spaces (same length,
 * so every line number stays) before the file is read.
 */
export function prepareSwift(text: string) {
  return text
    .replace(/\(\(\)\)/g, '( )')
    .replace(/\b(try[?!]?[ \t]+)await\b/g, (_, head: string) => head + '     ')
    .replace(/#(Predicate|Expression)<(?:[^<>\n]|<[^<>\n]*>)*>/g, (all, word: string) => word.padEnd(all.length))
}

/** A file of a SwiftUI app: it imports SwiftUI and defines an App or a View. */
export const swiftApp = (text: string) => /^\s*import\s+SwiftUI\b/m.test(text) ? /^\s*(?:@main\s+)?(?:public\s+|final\s+)*(?:struct|class)\s+\w+\s*:\s*(?:[\w\s,]*\b)?(?:App|View)\b/m.exec(text) ?? undefined : undefined

export async function readSwift(files: ReadonlyMap<string, string>, diagnostics: Diagnostic[]): Promise<SwiftRead> {
  const parser = await swiftParser()
  const trees: { delete(): void }[] = []
  try {
    const sources: { path: string; root: SwiftNode; text: string }[] = []
    for (const [path, text] of files) {
      if (!swiftSource.test(path) || swiftIgnored(path)) continue
      const prepared = prepareSwift(text)
      const tree = parser.parse(prepared)
      if (!tree) continue
      trees.push(tree)
      sources.push({ path, root: tree.rootNode, text: prepared })
      const broken = firstError(tree.rootNode)
      if (broken) diagnostics.push({ file: path, line: lineOf(broken), message: "Swift code Pabalu can't read here, so what it does isn't shown" })
    }
    return read(parseProject(sources), diagnostics)
  } finally {
    for (const tree of trees) tree.delete()
  }
}

function read(project: Project, diagnostics: Diagnostic[]): SwiftRead {
  const symbolHashes: Record<string, string> = {}
  const models = new Map<string, Model>()

  // ----- Names, types and the value a name stands for -----
  const isView = (cls: Cls | undefined) => !!cls && cls.kind !== 'protocol' && lineage(project, cls).some(item => item.supers.includes('View'))
  const viewClass = (name: string | undefined, source: SwiftFile) => {
    if (!name) return
    const found = classNamed(project, name, source)
    if (found) return isView(found) ? found : undefined
    // A model can share a view's name (`CountryDetails`), so when the name is ambiguous the one that is a view is the one meant.
    const views = (project.byName.get(name) ?? []).filter(item => isView(item))
    return views.length === 1 ? views[0] : undefined
  }
  const methodsOf = (cls: Cls | undefined, name: string): Fn[] | undefined => { for (const item of lineage(project, cls)) { const found = item.methods.get(name); if (found) return found } }
  const propOf = (cls: Cls | undefined, name: string): Prop | undefined => { for (const item of lineage(project, cls)) { const found = item.props.get(name); if (found) return found } }

  /** A class's computed properties and stored values as functions, so everything a view does can be read alike. */
  const memberCache = new Map<Cls, Fn[]>()
  const membersOf = (cls: Cls): Fn[] => {
    const known = memberCache.get(cls)
    if (known) return known
    const list: Fn[] = [...cls.methods.values()].flat()
    for (const prop of cls.props.values()) {
      const body = prop.computed ?? (prop.init ? [prop.init] : [])
      if (body.length) list.push({ name: prop.name, ...(prop.computed && { getter: true as const }), cls, file: prop.file, line: prop.line, node: prop.node, body, params: [], source: prop.source })
    }
    memberCache.set(cls, list)
    return list
  }
  const inheritedMembers = (cls: Cls) => lineage(project, cls).filter(item => item.kind !== 'protocol' || item === cls).flatMap(membersOf)

  const localCache = new Map<string, Prop[]>()
  function locals(scope: Scope, name: string, before: number): Prop[] {
    const found: Prop[] = []
    for (const node of scope.nodes) {
      const key = keyOf(node, scope.source)
      let list = localCache.get(key)
      if (!list) {
        list = [node, ...node.descendantsOfType('property_declaration')].flatMap(item => { const prop = item && item.type === 'property_declaration' ? readProp(item, undefined, scope.source) : undefined; return prop ? [prop] : [] })
        localCache.set(key, list)
      }
      for (const prop of list) if (prop.name === name && prop.node.startIndex < before) found.push(prop)
    }
    return found
  }

  const exprOfBody = (body: readonly SwiftNode[]) => exprOfStatement(body.at(-1))

  /** A string held in a constant, a computed property, or an enum case's computed property. `\0` marks a piece that is only known when the app runs. */
  function strOf(node: SwiftNode | null | undefined, scope: Scope, depth = 0): string | undefined {
    const at = unwrap(node)
    if (!at || depth > 6) return
    const literal = plainString(at, expr => strOf(expr, scope, depth + 1))
    if (literal !== undefined) return literal
    if (at.type === 'additive_expression') {
      if (at.children.find(child => child && !child.isNamed)?.text !== '+') return
      const left = strOf(at.childForFieldName('lhs'), scope, depth + 1)
      const right = strOf(at.childForFieldName('rhs'), scope, depth + 1)
      return left === undefined && right === undefined ? undefined : (left ?? '\0') + (right ?? '\0')
    }
    const chain = chainOf(at)
    if (!chain) return
    // The grammar reads `"a" + B.c` as `("a" + B).c`, so the sum is taken apart and put back the way Swift reads it.
    if (chain.head.type === 'additive_expression' && chain.head.children.find(child => child && !child.isNamed)?.text === '+') {
      const right = chain.head.childForFieldName('rhs')
      const left = strOf(chain.head.childForFieldName('lhs'), scope, depth + 1)
      const tail = right ? chainOf(right) : undefined
      const value = tail ? strOfChain({ head: tail.head, name: tail.name, steps: [...tail.steps, ...chain.steps], node: at }, scope, depth + 1) : undefined
      return left === undefined && value === undefined ? undefined : (left ?? '\0') + (value ?? '\0')
    }
    return strOfChain(chain, scope, depth)
  }

  function strOfProp(prop: Prop, depth: number): string | undefined {
    const inner: Scope = { cls: prop.cls, source: prop.source, nodes: [], params: [] }
    if (prop.init) return strOf(prop.init, inner, depth + 1)
    if (prop.computed) return strOfBody(prop.computed, inner, depth + 1)
  }

  function strOfBody(body: readonly SwiftNode[], scope: Scope, depth: number, caseName?: string): string | undefined {
    const sw = body.find(item => item.type === 'switch_statement')
    if (sw && caseName) {
      const entry = sw.descendantsOfType('switch_entry').find(item => item && new RegExp(`\\.${caseName}\\b`).test(named(item).find(child => child.type === 'switch_pattern')?.text ?? ''))
      const inner = named(named(entry).find(child => child.type === 'statements'))
      return strOf(exprOfBody(inner), scope, depth + 1)
    }
    return body.length === 1 || !sw ? strOf(exprOfBody(body), scope, depth + 1) : undefined
  }

  function strOfChain(chain: Chain, scope: Scope, depth: number): string | undefined {
    const { steps, name } = chain
    if (!name) return
    if (!steps.length) {
      const local = locals(scope, name, chain.head.startIndex).at(-1)
      const found = local ?? (scope.params.some(item => item.name === name) ? undefined : propOf(scope.cls, name) ?? variableNamed(project, name, scope.source))
      return found ? strOfProp(found, depth) : undefined
    }
    const holder = name === 'self' ? scope.cls : classNamed(project, name, scope.source)
    if (!holder) return
    if (steps.length === 1 && steps[0].kind === 'member') { const prop = propOf(holder, steps[0].name); return prop ? strOfProp(prop, depth) : undefined }
    const [first, ...rest] = steps
    const last = rest.at(-1)
    if (first.kind !== 'member' || !holder.cases.has(first.name) || last?.kind !== 'member' || rest.some((step, index) => index < rest.length - 1 && step.kind !== 'call')) return
    const prop = propOf(holder, last.name)
    return prop?.computed ? strOfBody(prop.computed, { cls: prop.cls ?? holder, source: prop.source, nodes: [], params: [] }, depth + 1, first.name) : undefined
  }

  const mapType = (type: string | undefined, source: SwiftFile): Val | undefined => {
    switch (type) {
      case 'Firestore': return { t: 'fs' }
      case 'SupabaseClient': return { t: 'sb' }
      case 'UserDefaults': return { t: 'prefs' }
      case 'URLSession': return { t: 'url' }
      case 'ModelContext': return { t: 'ctx', name: 'SwiftData' }
      case 'NSManagedObjectContext': return { t: 'ctx', name: 'Core Data' }
      case 'CollectionReference': case 'Query': return { t: 'ref', doc: false }
      case 'DocumentReference': return { t: 'ref', doc: true }
      case 'NavigationPath': return { t: 'nav' }
      case 'Storage': case 'DatabaseReference': case 'Functions': return importsModule(source, 'FirebaseStorage', 'FirebaseDatabase', 'FirebaseFunctions') ? { t: 'opaque', name: type } : undefined
      case 'Store': case 'StoreOf': case 'ViewStore': case 'ViewStoreOf': return importsModule(source, 'ComposableArchitecture') ? { t: 'state' } : undefined
      default: {
        const cls = type ? classNamed(project, type, source) : undefined
        if (!cls) return
        if (cls.kind === 'protocol') {
          const adopters = (project.conformers.get(cls.name) ?? []).filter(item => item.kind !== 'protocol')
          return adopters.length === 1 ? { t: 'obj', cls: adopters[0] } : adopters.length ? { t: 'state' } : undefined
        }
        return cls.kind === 'extension' ? undefined : { t: 'obj', cls }
      }
    }
  }

  /** What a stored or computed property holds, from its attribute, its declared type, or what it is set to. */
  function valOf(found: Prop | Param, scope: Scope, depth: number, local = false): Val | undefined {
    const prop = 'attrs' in found ? found : undefined
    for (const attr of prop?.attrs ?? []) {
      if (/^@Environment\(\\\.(?:modelContext)\)/.test(attr)) return { t: 'ctx', name: 'SwiftData' }
      if (/^@Environment\(\\\.managedObjectContext\)/.test(attr)) return { t: 'ctx', name: 'Core Data' }
      // An environment key the app declares itself (`extension EnvironmentValues { var injected }`) carries its own objects.
      const key = /^@Environment\(\\\.(\w+)\)/.exec(attr)?.[1]
      if (key && (project.byName.get('EnvironmentValues') ?? []).some(item => item.props.has(key))) return { t: 'state' }
      if (/^@(?:EnvironmentObject|Dependency|Injected|LazyInjected|Inject|InjectedObject|Environment\((?!\\))/.test(attr)) return { t: 'state' }
    }
    const typed = mapType(found.type, scope.source)
    if (typed) return typed
    if (!prop) return
    const expr = prop.computed ? exprOfBody(prop.computed) : prop.init
    if (/^\w*Path$/.test(prop.name) && !expr) return
    const chain = chainOf(expr)
    if (!chain) return
    // A local sees what the code around it sees.
    if (local) return interpret(chain, scope, undefined, depth + 1)
    return interpret(chain, { cls: prop.cls ?? scope.cls, source: prop.source, nodes: prop.computed ?? (prop.init ? [prop.init] : []), params: [] }, undefined, depth + 1)
  }

  function valueOfName(name: string, scope: Scope, before: number, depth: number): Val | undefined {
    if (depth > 6) return
    const local = locals(scope, name, before).at(-1)
    const param = scope.params.find(item => item.name === name)
    const found = local ?? param ?? propOf(scope.cls, name) ?? variableNamed(project, name, scope.source)
    return found ? valOf(found, scope, depth, !!local) : undefined
  }

  // ----- Where screens are: views that something shows -----
  const routesOf = new Map<Cls, Set<string>>()
  const presentations: Presentation[] = []
  const addRoute = (cls: Cls | undefined, route?: string) => {
    if (!cls) return
    const set = routesOf.get(cls) ?? routesOf.set(cls, new Set()).get(cls)!
    if (route) set.add(route)
  }
  const targetOfClass = (cls: Cls) => [...routesOf.get(cls) ?? []].sort()[0] ?? cls.name

  /** A project function or method a call goes to, by name. */
  function helperOf(chain: Chain, scope: Scope): Fn[] | undefined {
    if (!chain.name || chain.steps[0]?.kind !== 'call') {
      if (chain.name === 'self' && chain.steps[0]?.kind === 'member' && chain.steps[1]?.kind === 'call') return methodsOf(scope.cls, chain.steps[0].name)
      return
    }
    return methodsOf(scope.cls, chain.name) ?? (project.functions.get(chain.name) ? [functionNamed(project, chain.name, scope.source)].flatMap(item => item ? [item] : []) : undefined)
  }

  const holderClasses = new Set<Cls>()
  /** The views a piece of code builds at its top level, going through helper methods that return views. */
  function viewsIn(nodes: readonly SwiftNode[], scope: Scope, depth = 0): Cls[] {
    const found: Cls[] = []
    visit(nodes, {
      chain: chain => {
        const view = chain.name && chain.steps[0]?.kind === 'call' ? viewClass(chain.name, scope.source) : undefined
        if (view) { if (!found.includes(view)) found.push(view); return 'skip' }
        if (depth < 3) {
          const fns = helperOf(chain, scope)
          for (const fn of fns ?? []) for (const item of viewsIn(fn.body, { cls: fn.cls, source: fn.source, nodes: fn.body, params: fn.params }, depth + 1)) if (!found.includes(item)) found.push(item)
          // A computed property that holds a view (`appDelegate.rootView`), when up to three properties of that name exist.
          // Any step that is read, not called, can be one (`coordinator.rootView.environmentObject(...)`).
          const wanted = chain.steps.flatMap((step, index) => step.kind === 'member' && chain.steps[index + 1]?.kind !== 'call' ? [step.name] : [])
          if (!chain.steps.length && chain.name) wanted.push(chain.name)
          for (const name of fns ? [] : wanted) {
            const holders = project.all.map(cls => cls.props.get(name)).filter((prop): prop is Prop => !!prop?.computed)
            if (holders.length && holders.length <= 3) for (const holder of holders) for (const item of (holder.cls && holderClasses.add(holder.cls), viewsIn(holder.computed!, { cls: holder.cls, source: holder.source, nodes: holder.computed!, params: [] }, depth + 1))) if (!found.includes(item)) found.push(item)
          }
        }
      },
    })
    return found
  }

  const units: { nodes: readonly SwiftNode[]; scope: Scope }[] = []
  for (const cls of project.all) for (const fn of membersOf(cls)) units.push({ nodes: fn.body, scope: { cls, source: fn.source, nodes: fn.body, params: fn.params } })
  for (const fn of [...project.functions.values()].flat()) units.push({ nodes: fn.body, scope: { source: fn.source, nodes: fn.body, params: fn.params } })
  for (const prop of [...project.variables.values()].flat()) if (prop.init) units.push({ nodes: [prop.init], scope: { source: prop.source, nodes: [prop.init], params: [] } })

  const contentOf = (step: Step): Closure | Arg | undefined => step.closures.find(item => !item.name || item.name === 'content') ?? argOf(step, 'content')
  const scopeOf = (scope: Scope, nodes: SwiftNode[]): Scope => ({ ...scope, nodes: [...scope.nodes, ...nodes] })

  for (const { nodes, scope } of units) {
    visit(nodes, {
      chain: chain => {
        const call = chain.steps[0]?.kind === 'call' ? chain.steps[0] : undefined
        if (call && chain.name === 'WindowGroup') {
          // One root view is the app's "/". A root that picks between several is not any one of them.
          const roots = call.closures.flatMap(closure => viewsIn([closure.node], scope))
          for (const view of roots) addRoute(view, roots.length === 1 ? '/' : undefined)
        } else if (call && containers.has(chain.name)) {
          for (const closure of call.closures) for (const view of viewsIn([closure.node], scope)) addRoute(view)
        } else if (call && chain.name === 'UIHostingController') {
          const root = argOf(call, 'rootView')
          for (const view of root ? viewsIn([root.node], scope) : []) addRoute(view)
        }
        chain.steps.forEach((step, index) => {
          const next = callAfter(chain, index)
          if (step.kind !== 'member' || !next) return
          // A modifier of your own that takes `isPresented:` or `item:` and a content closure shows a screen like `.sheet` does.
          if (!presenters.has(step.name) && !((argOf(next, 'isPresented') || argOf(next, 'item')) && contentOf(next))) return
          const content = contentOf(next)
          const views = content ? viewsIn([content.node], scope) : []
          if (!views.length) return
          const type = step.name === 'navigationDestination' ? argOf(next, 'for') : undefined
          if (type) {
            const cases = new Map<string, Cls[]>()
            for (const entry of content!.node.descendantsOfType('switch_entry')) {
              const label = /\.(\w+)/.exec(named(entry).find(child => child.type === 'switch_pattern')?.text ?? '')?.[1]
              const inner = named(named(entry).find(child => child.type === 'statements'))
              if (label) cases.set(label, viewsIn(inner, scope))
            }
            presentations.push({ kind: 'type', name: type.node.text.replace(/\.self$/, '').split('.').pop() ?? '', targets: views, ...(cases.size && { cases }), ...(scope.cls && { owner: scope.cls }), file: scope.source.path, line: lineOf(step.node), used: false })
          } else {
            const binding = argOf(next, 'isPresented') ?? argOf(next, 'item')
            if (!binding) return
            presentations.push({ kind: 'binding', name: lastName(binding.node), targets: views, ...(scope.cls && { owner: scope.cls }), file: scope.source.path, line: lineOf(step.node), used: false })
          }
          for (const view of views) addRoute(view)
        })
      },
    })
  }
  // A view that picks between screens by an enum it holds (an app coordinator's root, a custom tab bar, a sign-in flow) shows each of them.
  const enumTyped = (name: string | undefined, scope: Scope) => {
    const prop = name ? propOf(scope.cls, name) : undefined
    const type = prop?.type ? classNamed(project, prop.type, scope.source) : undefined
    return type?.kind === 'enum' && type.cases.size >= 2
  }
  const chooserNames = new Set<string>()
  const reach: Cls[] = [...routesOf.keys()]
  for (let at = 0; at < reach.length && reach.length < 600; at++) {
    const cls = reach[at]
    for (const fn of membersOf(cls)) {
      const scope: Scope = { cls, source: fn.source, nodes: fn.body, params: fn.params }
      for (const item of viewsIn(fn.body, scope)) if (!reach.includes(item)) reach.push(item)
      for (const holder of holderClasses) if (!reach.includes(holder)) reach.push(holder)
      // Every `if` and `switch` over one enum property in a method, together: `if screen == .a { A() }` and `if screen == .b { B() }`.
      const byValue = new Map<string, Cls[]>()
      for (const node of fn.body) for (const statement of [...(['switch_statement', 'if_statement'].includes(node.type) ? [node] : []), ...node.descendantsOfType(['switch_statement', 'if_statement'])]) {
        if (!statement) continue
        const head = statement.type === 'switch_statement' ? statement.childForFieldName('expr')?.text : statement.text.slice(0, (statement.children.find(child => child && !child.isNamed && child.text === '{')?.startIndex ?? statement.startIndex + 200) - statement.startIndex)
        const name = head && (/=\s*(?:self\.)?(\w+)\s*$/.exec(head.trim()) ?? /(\w+)\s*(?:==|!=)\s*\.?\w/.exec(head) ?? /(\w+)\s*$/.exec(head.trim()))?.[1]
        if (!name || !enumTyped(name, scope)) continue
        const list = byValue.get(name) ?? []
        // Only views built right there count. A state enum whose cases call helpers (`loadedView()`) is a loading state, not a choice of screens.
        for (const view of viewsIn([statement], scope, 3)) if (!list.includes(view)) list.push(view)
        byValue.set(name, list)
      }
      for (const [name, views] of byValue) if (views.length >= 2) { chooserNames.add(name); for (const view of views) { if (!reach.includes(view)) reach.push(view); addRoute(view) } }
    }
  }
  // A navigation link names its screen where it is written, so it is a screen too.
  const linkTargets = new Map<string, Cls[]>()
  const linkSites = new Map<string, { file: string; line: number }>()
  const linksShown = new Set<string>()
  for (const { nodes, scope } of units) {
    visit(nodes, {
      chain: chain => {
        const call = chain.steps[0]?.kind === 'call' ? chain.steps[0] : undefined
        if (chain.name !== 'NavigationLink' || !call) return
        const targets = linkDestination(call, scope)
        linkTargets.set(keyOf(chain.node, scope.source), targets)
        linkSites.set(keyOf(chain.node, scope.source), { file: scope.source.path, line: lineOf(chain.node) })
        for (const view of targets) addRoute(view)
      },
    })
  }

  function linkDestination(call: Step, scope: Scope): Cls[] {
    const destination = argOf(call, 'destination')
    const closure = call.closures.find(item => item.name === 'destination') ?? (!argOf(call, 'value') && !destination ? call.closures.find(item => !item.name) : undefined)
    const node = destination?.node ?? closure?.node
    return node ? viewsIn([node], scope) : []
  }

  // ----- Moves and effects -----
  /** The screens a value shown with `navigationDestination(for:)` leads to. */
  function byValue(value: SwiftNode | undefined): Cls[] | undefined {
    const chain = chainOf(value)
    const caseName = chain?.steps.find(step => step.kind === 'member')?.name ?? /^\.(\w+)/.exec(value?.text ?? '')?.[1]
    const type = chain?.name && !chain.steps.length ? undefined : chain?.name
    const typed = presentations.filter(item => item.kind === 'type')
    const hits = typed.filter(item => (type ? item.name === (chain?.steps.length ? chain.steps.filter(step => step.kind === 'member').map(step => step.name).at(0) ?? type : type) || item.name === type : !!caseName && item.cases?.has(caseName)))
    // A value Pabalu can't type goes to the one destination the app has for values, when there is only one.
    if (!hits.length && !caseName && typed.length === 1) hits.push(typed[0])
    if (hits.length !== 1) return
    hits[0].used = true
    return (caseName && hits[0].cases?.get(caseName)) || hits[0].targets
  }

  function interpret(chain: Chain, scope: Scope, run: Run | undefined, depth = 0): Val | undefined {
    const { steps } = chain
    const at = (node: SwiftNode) => ({ file: scope.source.path, line: lineOf(node) })
    const push = (effect: Effect) => { run?.out.push(effect) }
    const unknown = (node: SwiftNode, cause: CauseCode, reason: string, dataReach?: true) => push({ kind: 'unknown', cause, reason, ...(dataReach && { dataReach }), ...at(node) })
    const conditional = () => {
      for (let node = chain.head.parent; node && node.type !== 'function_body' && node.type !== 'class_body'; node = node.parent) {
        if (/^(?:if_statement|guard_statement|ternary_expression|switch_statement|for_statement|while_statement|repeat_while_statement|do_statement|catch_block)$/.test(node.type)) return true
      }
      return false
    }
    const store = (kind: 'read' | 'write', model: string, op: string, node: SwiftNode, extra: { store?: 'firestore'; attempt?: true }) => {
      push({ kind, model, op, ...extra, conditional: conditional(), ...at(node) })
      if (run && !models.has(model)) models.set(model, { name: model, kind: 'model', fields: [], ...at(node), ...(extra.store && { store: extra.store }) })
    }
    const imports = (...names: string[]) => importsModule(scope.source, ...names)

    // `show.toggle()` shows whatever screen `show` presents.
    const lastIndex = steps.length - 1
    if (steps.length >= 2 && steps[lastIndex].kind === 'call' && steps[lastIndex - 1].kind === 'member' && steps[lastIndex - 1].name === 'toggle') {
      const before = steps[lastIndex - 2]
      if (run) opens(before?.kind === 'member' ? before.name : chain.name, scope, run, chain.node)
      return
    }

    let val: Val | undefined
    let i = 0
    const first = steps[0]
    const call = (index: number) => steps[index]?.kind === 'call'
    switch (chain.name) {
      case 'Firestore': if (first?.name === 'firestore' && call(1)) { val = { t: 'fs' }; i = 2 } break
      case 'SupabaseClient': if (call(0)) { val = { t: 'sb' }; i = 1 } break
      case 'UserDefaults': if (first?.name === 'standard') { val = { t: 'prefs' }; i = 1 } else if (call(0)) { val = { t: 'prefs' }; i = 1 } break
      case 'URLSession': if (first?.name === 'shared') { val = { t: 'url' }; i = 1 } else if (call(0)) { val = { t: 'url' }; i = 1 } break
      case 'NavigationPath': if (call(0)) { val = { t: 'nav' }; i = 1 } break
      case 'AF': if (imports('Alamofire') && !locals(scope, 'AF', chain.head.startIndex).length) val = { t: 'alamofire' }; break
      case 'self': val = scope.cls ? { t: 'obj', cls: scope.cls } : undefined; break
      default: break
    }
    if (!val && chain.name) {
      const found = chain.name === 'self' ? undefined : valueOfName(chain.name, scope, chain.head.startIndex, depth)
      if (found) val = found
      else if (call(0)) {
        const fns = methodsOf(scope.cls, chain.name) ?? helperOf(chain, scope)
        if (fns) { followAll(fns, first, steps[0].node, run, depth); return }
        const cls = classNamed(project, chain.name, scope.source)
        if (cls && cls.kind !== 'protocol') {
          val = { t: 'obj', cls }; i = 1
          if (!isView(cls)) followAll(methodsOf(cls, 'init') ?? [], first, steps[0].node, run, depth)
        }
      } else if (first?.kind === 'member') {
        const cls = classNamed(project, chain.name, scope.source)
        if (cls) {
          if (call(1)) { const fns = methodsOf(cls, first.name); if (fns) { followAll(fns, steps[1], steps[1].node, run, depth); return } }
          else {
            const prop = propOf(cls, first.name)
            if (prop) { val = valOf(prop, { cls, source: cls.source, nodes: [], params: [] }, depth); i = 1 }
          }
        }
      }
    }
    if (!val) {
      // A receiver Pabalu can't read, calling something that reaches data or moves.
      for (let n = 0; n < steps.length - 1; n++) {
        if (steps[n].kind !== 'member' || steps[n + 1].kind !== 'call') continue
        const method = steps[n].name
        if (imports('FirebaseFirestore', 'Firebase') && /^(?:collection|collectionGroup|getDocuments|getDocument|addDocument|setData|updateData|addSnapshotListener)$/.test(method) && (method.startsWith('collection') || !/^(?:getDocument|setData|updateData)$/.test(method) || steps.slice(0, n).some(step => /^(?:document|collection)$/.test(step.name)) || /ref|doc|query/i.test(chain.name))) { unknown(steps[n].node, 'swift.call', "Reaches Firestore through an object Pabalu can't read", true); return }
        if (imports('Supabase') && /^(?:from|rpc)$/.test(method) && steps.slice(n).some(step => step.kind === 'member' && (step.name in writes || step.name === 'select' || step.name === 'rpc'))) { unknown(steps[n].node, 'swift.call', "Reaches Supabase through an object Pabalu can't read", true); return }
      }
      return
    }

    const property = (name: string, node: SwiftNode) => {
      if (val?.t === 'sb' && /^(?:auth|storage|functions|realtime|rest)$/.test(name)) { unknown(node, 'supabase.query', `Pabalu doesn't follow Supabase ${name}`, true); val = undefined }
      else if (val?.t === 'sb' && name === 'database') val = { t: 'sb' }
      else if (val?.t === 'obj') {
        const prop = propOf(val.cls, name)
        if (prop?.computed && run && prop.computed.length > 1) follow({ name, getter: true, cls: prop.cls, file: prop.file, line: prop.line, node: prop.node, body: prop.computed, params: [], source: prop.source }, node, run, depth)
        val = prop ? valOf(prop, { cls: val.cls, source: prop.source, nodes: [], params: [] }, depth + 1) : undefined
      } else if (val?.t === 'nav' || val?.t === 'state' || val?.t === 'opaque') { /* a member of these is the same thing */ }
      else val = undefined
    }

    for (; i < steps.length && val; i++) {
      const step = steps[i]
      if (step.kind === 'call') continue
      const method = step.name
      const next = steps[i + 1]
      if (!next || next.kind !== 'call') { property(method, step.node); continue }
      const args = next.args
      i++
      switch (val.t) {
        case 'fs': {
          if (method === 'collection' || method === 'collectionGroup' || method === 'document') {
            const text = args[0] && strOf(args[0].node, scope)
            const parts = (text ?? '').split('/')
            if (text === undefined || parts.some((part, n) => n % 2 === 0 && (!part || part.includes('\0')))) { unknown(step.node, 'firestore.target', "Pabalu can't tell which Firestore collection this uses", true); val = undefined; break }
            val = { t: 'ref', path: parts.filter((_, n) => n % 2 === 0), doc: method === 'document' }
          } else if (!/^(?:settings|enableNetwork|disableNetwork|clearPersistence|terminate|waitForPendingWrites)$/.test(method)) { unknown(step.node, 'firestore.call', `Pabalu doesn't follow Firestore ${method}`, true); val = undefined } else val = undefined
          break
        }
        case 'ref': {
          const model = val.path?.join('/') ?? ''
          if (filters.has(method) && !val.doc) break
          if (method === 'document') {
            const text = args[0] && strOf(args[0].node, scope)
            if (text?.includes('/')) { unknown(step.node, 'firestore.target', "Pabalu can't tell which Firestore collection this uses", true); val = undefined } else val = { t: 'ref', ...(val.path && { path: val.path }), doc: true }
            break
          }
          if (method === 'collection' && val.doc) {
            const text = args[0] && strOf(args[0].node, scope)
            if (text === undefined || !text || text.includes('/') || text.includes('\0')) { unknown(step.node, 'firestore.target', "Pabalu can't tell which Firestore collection this uses", true); val = undefined } else val = { t: 'ref', ...(val.path && { path: [...val.path, text] }), doc: false }
            break
          }
          const merge = args.some(item => item.name === 'merge' && item.node.text === 'true') || args.some(item => item.name === 'mergeFields')
          if (!model && /^(?:getDocuments|getDocument|addSnapshotListener|addDocument|setData|updateData|delete)$/.test(method)) unknown(step.node, 'firestore.target', "Pabalu can't tell which Firestore collection this uses", true)
          else if ((method === 'getDocuments' || method === 'getDocument' || method === 'addSnapshotListener') && model) store('read', model, 'select', step.node, { store: 'firestore' })
          else if (method === 'addDocument' && !val.doc) store('write', model, 'create', step.node, { store: 'firestore' })
          else if (method === 'setData' && val.doc) store('write', model, merge ? 'update' : 'upsert', step.node, { store: 'firestore' })
          else if (method === 'updateData' && val.doc) store('write', model, 'update', step.node, { store: 'firestore' })
          else if (method === 'delete' && val.doc) store('write', model, 'delete', step.node, { store: 'firestore' })
          else unknown(step.node, 'firestore.call', `Pabalu doesn't follow Firestore ${method}`, true)
          val = { t: 'future' }
          break
        }
        case 'sb': {
          if (method === 'from') {
            const text = args[0] && strOf(args[0].node, scope)
            if (text === undefined || text.includes('\0')) { unknown(step.node, 'supabase.query', "Pabalu can't tell which Supabase table this uses", true); val = undefined } else val = { t: 'from', table: text }
          } else { unknown(step.node, 'supabase.query', `Pabalu doesn't follow Supabase ${method}`, true); val = undefined }
          break
        }
        case 'from': {
          if (method === 'select' && !val.wrote) store('read', val.table, 'select', step.node, {})
          else if (writes[method] && !val.wrote) { store('write', val.table, writes[method], step.node, { attempt: true }); val = { ...val, wrote: true } }
          break
        }
        case 'prefs': if (prefsCalls.has(method)) push({ kind: 'outside', reason: phone('UserDefaults'), ...at(step.node) }); val = undefined; break
        case 'url': push({ kind: 'outside', reason: server('URLSession'), ...at(step.node) }); val = undefined; break
        case 'alamofire': if (/^(?:request|upload|download|streamRequest|dataRequest)$/.test(method)) push({ kind: 'outside', reason: server('Alamofire'), ...at(step.node) }); val = undefined; break
        case 'ctx': if (/^(?:insert|delete|save|fetch|fetchCount|perform|performAndWait|rollback|object|existingObject|transaction)$/.test(method)) push({ kind: 'outside', reason: phone(val.name), ...at(step.node) }); val = undefined; break
        case 'nav': {
          if (method === 'append' && run) {
            const targets = byValue(args[0]?.node)
            if (targets?.length) for (const target of targets) push({ kind: 'opens', to: targetOfClass(target), ...at(step.node) })
            else unknown(step.node, 'nav.dynamic', "Opens a screen Pabalu can't work out")
          }
          val = undefined
          break
        }
        case 'opaque': unknown(step.node, 'swift.call', `Pabalu doesn't follow ${val.name}`, true); val = undefined; break
        case 'state': unknown(step.node, 'swift.state', "Calls into a state layer (a store, an injected or environment object), which Pabalu doesn't follow", true); val = undefined; break
        case 'obj': {
          const fns = methodsOf(val.cls, method)
          if (fns) followAll(fns, next, step.node, run, depth)
          val = undefined
          break
        }
        default: val = undefined
      }
    }
    return val
  }

  /** Setting a state value that a sheet or destination is bound to shows that screen. */
  function opens(name: string, scope: Scope, run: Run, node: SwiftNode) {
    let hits = presentations.filter(item => item.kind === 'binding' && item.name === name)
    if (!hits.length) return
    if (hits.length > 1 && run.tree) { const inTree = hits.filter(item => item.owner && run.tree!.has(item.owner)); if (inTree.length) hits = inTree }
    if (hits.length > 1) { const same = hits.filter(item => item.file === scope.source.path); if (same.length) hits = same }
    for (const hit of hits) hit.used = true
    if (hits.length > 1) { run.out.push({ kind: 'unknown', cause: 'nav.dynamic', reason: "Opens a screen Pabalu can't work out", file: scope.source.path, line: lineOf(node) }); return }
    for (const target of hits[0].targets) run.out.push({ kind: 'opens', to: targetOfClass(target), file: scope.source.path, line: lineOf(node) })
  }

  const pickFns = (fns: Fn[], step: Step | undefined) => {
    if (fns.length === 1) return fns
    const labels = (step?.args ?? []).map(item => item.name ?? '_')
    const exact = fns.filter(fn => fn.params.length === labels.length && fn.params.every((param, n) => param.label === labels[n]))
    return exact.length ? exact : fns.filter(fn => fn.params.length >= labels.length).slice(0, 1)
  }
  function followAll(fns: Fn[], step: Step | undefined, site: SwiftNode, run: Run | undefined, depth: number) {
    for (const fn of pickFns(fns, step)) follow(fn, site, run, depth)
  }
  function follow(fn: Fn, site: SwiftNode, run: Run | undefined, depth: number) {
    if (!run) return
    if (run.depth >= depthLimit || run.seen.size > 120) { run.out.push({ kind: 'unknown', cause: 'scan.limit', reason: 'Unable to follow this call any further. Additional effects may be reachable.', file: fn.file, line: lineOf(site) }); return }
    const key = keyOf(fn.node, fn.source)
    if (run.seen.has(key)) return
    run.seen.add(key)
    walk(fn.body, { cls: fn.cls, source: fn.source, nodes: fn.body, params: fn.params }, { ...run, depth: run.depth + 1 }, depth)
  }

  function walk(nodes: readonly SwiftNode[], scope: Scope, run: Run, depth = 0) {
    for (const node of nodes) {
      const broken = firstError(node)
      if (broken) run.out.push({ kind: 'unknown', cause: 'code.unsupported', reason: "Swift code Pabalu can't read here", file: scope.source.path, line: lineOf(broken) })
    }
    visit(nodes, {
      chain: chain => { interpret(chain, scope, run, depth) },
      assign: item => {
        if (!item.target || !item.value || /^(?:false|nil)$/.test(item.value.text)) return
        const last = item.target.steps.at(-1)
        // A key path subscript (`state[\.routing.sheet] = true`) sets the property the path ends in.
        const path = /\[\\\.[\w.]*?(\w+)\s*\]\s*$/.exec(item.target.node.text)?.[1]
        const name = path ?? (last?.kind === 'member' ? last.name : item.target.name)
        if (name) opens(name.replace(/^_/, ''), scope, run, item.node)
      },
    })
  }

  // ----- Screens, loads and taps -----
  const pages: Page[] = []
  const features: Feature[] = []
  const made = new Map<string, string>()
  const destinations = new Set<Cls>(routesOf.keys())

  function describe(effects: Effect[], name: string, site: { file: string; line: number }, id: string, kind: 'screen-load' | 'screen-action', label: string | undefined) {
    const feature: Feature = { id, name, kind, file: site.file, line: site.line, triggers: kind === 'screen-action' ? [{ file: site.file, line: site.line, kind: 'event', ...(label && { label }) }] : [], reads: [], writes: [], nodes: [], edges: [], unknowns: [] }
    const seen = new Set<string>()
    const written = new Map<string, Write>()
    const opened: Link[] = []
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
      if (effect.kind === 'opens') opened.push({ to: effect.to, ...at })
      else if (effect.kind === 'read') {
        if (!feature.reads.includes(effect.model)) feature.reads.push(effect.model)
        add('read', effect.model + '.select', at, { model: effect.model, op: 'select', ...(effect.store && { store: effect.store }) })
      } else if (effect.kind === 'write') {
        const writeKey = effect.model + ':' + effect.op
        const known = written.get(writeKey)
        if (known) known.conditional &&= effect.conditional
        else written.set(writeKey, { model: effect.model, op: effect.op, conditional: effect.conditional, ...(effect.attempt && { attempt: true as const }) })
        add('write', effect.model + '.' + effect.op, at, { model: effect.model, op: effect.op, ...(effect.store && { store: effect.store }), ...(effect.attempt && { attempt: true }) })
      } else if (effect.kind === 'outside') {
        feature.outside = [...feature.outside ?? [], { ...at, reason: effect.reason, cause: 'sweep.outside' }]
        add('external', effect.reason, at)
      } else {
        feature.unknowns.push({ ...at, reason: effect.reason, cause: effect.cause, ...(effect.dataReach && { dataReach: true as const }) })
        add('unknown', effect.reason, at)
      }
    }
    feature.writes = [...written.values()]
    if (opened.length) feature.opens = opened
    if (previous !== undefined) feature.exits = [previous]
    return feature
  }

  const shown = (feature: Feature) => feature.opens?.length || feature.reads.length || feature.writes.length || feature.unknowns.length || feature.outside?.length

  /** The words on a button or link: a string argument, or a `Text("...")` inside it. */
  function label(chain: Chain, step: Step | undefined): string | undefined {
    const direct = step?.args.map(item => plainString(item.node)).find(item => item?.trim())
    if (direct) return direct.replace(/\0/g, '…').trim()
    for (const closure of step?.closures ?? []) {
      let found: string | undefined
      visit([closure.node], { chain: inner => { if (!found && (inner.name === 'Text' || inner.name === 'Label')) { const text = plainString(inner.steps[0]?.args[0]?.node); if (text?.trim()) found = text.replace(/\0/g, '…').trim() } } })
      if (found && (closure.name === 'label' || closure.name === undefined || step?.closures.length === 1)) return found
    }
  }

  function record(roots: readonly SwiftNode[], scope: Scope, name: string, site: SwiftNode, source: SwiftFile, kind: 'screen-load' | 'screen-action', text: string | undefined, key: string, tree: Set<Cls>, initial: Effect[] = []) {
    const known = made.get(key)
    if (known) return known
    const id = `${source.path}#${name}@${kind}:${site.startIndex}`
    made.set(key, id)
    const run: Run = { out: [...initial], seen: new Set(), depth: 0, tree }
    walk(roots, scope, run)
    const feature = describe(run.out, name, { file: source.path, line: lineOf(site) }, id, kind, text)
    symbolHashes[id] = createHash('sha256').update(JSON.stringify(roots.map(node => node.text))).digest('hex')
    if (shown(feature)) features.push(feature)
    return id
  }

  /** A handler: a closure, or a method named where it is used. A closure that only calls one method is that method. */
  function handlerOf(node: SwiftNode | undefined, scope: Scope, cls: Cls): { key: string; name: string; nodes: readonly SwiftNode[]; scope: Scope; site: SwiftNode } | undefined {
    if (!node) return
    if (node.type === 'lambda_literal') {
      const body = closureBody(node)
      const params = closureParams(node).map(item => ({ name: item, label: item }))
      const single = body.length === 1 ? chainOf(body[0]) : undefined
      const fns = single && single.steps.length === 1 && single.steps[0].kind === 'call' && single.name ? methodsOf(scope.cls ?? cls, single.name) : undefined
      const fn = fns && fns.length === 1 && !fns[0].params.length ? fns[0] : undefined
      if (fn) return { key: keyOf(fn.node, fn.source), name: fn.name, nodes: fn.body, scope: { cls: fn.cls, source: fn.source, nodes: fn.body, params: fn.params }, site: fn.node }
      return { key: keyOf(node, scope.source), name: '', nodes: body, scope: { ...scope, nodes: [...scope.nodes, ...body], params: [...scope.params, ...params] }, site: node }
    }
    const chain = chainOf(node)
    if (!chain || chain.steps.some(step => step.kind === 'call')) return
    let fns: Fn[] | undefined
    if (!chain.steps.length) fns = methodsOf(scope.cls ?? cls, chain.name) ?? helperOf({ ...chain, steps: [{ kind: 'call', name: '', args: [], closures: [], node }] }, scope)
    else if (chain.name === 'self' && chain.steps.length === 1) fns = methodsOf(scope.cls ?? cls, chain.steps[0].name)
    else if (chain.steps.length === 1 && chain.steps[0].kind === 'member') {
      const val = valueOfName(chain.name, scope, chain.head.startIndex, 0)
      fns = val?.t === 'obj' ? methodsOf(val.cls, chain.steps[0].name) : undefined
    }
    const fn = fns?.[0]
    if (!fn) return
    return { key: keyOf(fn.node, fn.source), name: fn.name, nodes: fn.body, scope: { cls: fn.cls, source: fn.source, nodes: fn.body, params: fn.params }, site: fn.node }
  }

  const naming = (handlerName: string, shown: string | undefined, line: number, fallback: string) => handlerName || (shown ? 'Press ' + shown : `${fallback} on line ${line}`)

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
      for (const method of inheritedMembers(cls)) {
        visit(method.body, { chain: chain => {
          const next = chain.name && chain.steps[0]?.kind === 'call' ? viewClass(chain.name, method.source) : undefined
          if (next && !stop.has(next) && !classes.includes(next)) queue.push(next)
        } })
      }
    }
    const tree = new Set(classes)
    const ids: string[] = []
    const loads: { nodes: readonly SwiftNode[]; scope: Scope }[] = []
    const extra: Effect[] = []
    for (const cls of classes) {
      for (const prop of cls.props.values()) {
        for (const attr of prop.attrs) {
          const reason = /^@Query\b/.test(attr) ? phone('SwiftData') : /^@FetchRequest\b/.test(attr) ? phone('Core Data') : /^@(?:AppStorage|SceneStorage)\b/.test(attr) ? phone('UserDefaults') : undefined
          if (reason) extra.push({ kind: 'outside', reason, file: prop.file, line: prop.line })
        }
        // A view model handed in by whoever builds the screen (`@StateObject var viewModel: HomeViewModel`) is built with the screen, so its init runs with it.
        if (!prop.init && !prop.computed && prop.attrs.some(attr => /^@(?:StateObject|ObservedObject)\b/.test(attr))) {
          const model = classNamed(project, prop.type ?? '', prop.source)
          if (model && model.kind !== 'protocol' && !isView(model)) for (const init of model.methods.get('init') ?? []) loads.push({ nodes: init.body, scope: { cls: model, source: init.source, nodes: init.body, params: init.params } })
        }
        // A screen that shows what a shared store holds (`@EnvironmentObject var data: DataManager`) is said to, when that store reaches data.
        if (prop.attrs.some(attr => /^@EnvironmentObject\b/.test(attr))) {
          const store = classNamed(project, prop.type ?? '', prop.source)
          if (store && /\.from\(|\.rpc\(|\.collection\(|\.collectionGroup\(|URLSession|AF\.request/.test(store.node.text)) extra.push({ kind: 'unknown', cause: 'swift.state', reason: `Shows data held by a shared store (${store.name}), which Pabalu doesn't follow`, dataReach: true, file: prop.file, line: prop.line })
        }
      }
      for (const method of inheritedMembers(cls)) {
        const scope: Scope = { cls: method.cls ?? cls, source: method.source, nodes: method.body, params: method.params }
        if (method.name === 'init' || (!method.getter && method.cls && method.cls.props.get(method.name)?.init === method.body[0])) loads.push({ nodes: method.body, scope })
        visit(method.body, { chain: chain => {
          const head = chain.steps[0]
          // A link opens a screen when tapped.
          if (chain.name === 'NavigationLink' && head?.kind === 'call') {
            const link = keyOf(chain.node, method.source)
            linksShown.add(link)
            const targets = linkTargets.get(link) ?? []
            const byLink = argOf(head, 'value')
            const resolved = targets.length ? targets : byLink ? byValue(byLink.node) ?? [] : []
            const shownLabel = label(chain, head)
            const effects: Effect[] = resolved.length
              ? resolved.map(target => ({ kind: 'opens' as const, to: targetOfClass(target), file: method.source.path, line: lineOf(chain.node) }))
              : [{ kind: 'unknown', cause: 'nav.dynamic', reason: "Opens a screen Pabalu can't work out", file: method.source.path, line: lineOf(chain.node) }]
            ids.push(record([], scope, shownLabel ? 'Open ' + shownLabel : resolved[0] ? 'Open ' + resolved[0].name : `Open a screen on line ${lineOf(chain.node)}`, chain.node, method.source, 'screen-action', shownLabel, link, tree, effects))
          }
          const handlers: { arg: SwiftNode | undefined; kind: string; shownLabel: string | undefined; title?: string }[] = []
          if (chain.name === 'Button' && head?.kind === 'call') {
            const action = argOf(head, 'action')?.node ?? head.closures.find(item => !item.name)?.node
            handlers.push({ arg: action, kind: 'Press', shownLabel: label(chain, head) })
          } else if (head?.kind === 'call' && chain.name && viewClass(chain.name, method.source)) {
            for (const arg of head.args) if (arg.name && tapName.test(arg.name)) handlers.push({ arg: arg.node, kind: arg.name, shownLabel: undefined })
            // A closure handed to one of your own views is how it reports back (`AddView() { item in save(item) }`).
            for (const closure of head.closures) if ((closure.name && tapName.test(closure.name)) || (!closure.name && closureParams(closure.node).length)) handlers.push({ arg: closure.node, kind: closure.name ?? chain.name, shownLabel: undefined, title: `${chain.name} reports back` })
          }
          chain.steps.forEach((step, index) => {
            const next = callAfter(chain, index)
            if (step.kind !== 'member' || !next) return
            if (tapModifiers.has(step.name)) handlers.push({ arg: argOf(next, 'perform')?.node ?? argOf(next, 'action')?.node ?? next.closures.find(item => !item.name)?.node ?? next.args.find(item => !item.name)?.node, kind: step.name, shownLabel: undefined, ...(step.name === 'onChange' && { title: `When ${argOf(next, 'of')?.node.text ?? 'a value'} changes` }) })
            else if (loadModifiers.has(step.name)) {
              const body = next.closures.find(item => !item.name)
              if (body) loads.push({ nodes: closureBody(body.node), scope: { ...scope, nodes: [...scope.nodes, ...closureBody(body.node)] } })
              else { const direct = argOf(next, 'action')?.node ?? next.args.find(item => !item.name)?.node; const handler = handlerOf(direct, scope, cls); if (handler) loads.push({ nodes: handler.nodes, scope: handler.scope }) }
            }
          })
          for (const item of handlers) {
            const handler = handlerOf(item.arg, scope, cls)
            if (!handler) continue
            ids.push(record(handler.nodes, handler.scope, (item.title && !handler.name ? item.title : naming(handler.name, item.shownLabel, lineOf(handler.site), item.kind)), handler.site, handler.scope.source, 'screen-action', item.shownLabel, handler.key, tree))
          }
        } })
      }
    }
    if (loads.length || extra.length) {
      const key = keyOf(screen.node, screen.source)
      const id = `${screen.file}#${name} loads@screen-load:${screen.node.startIndex}`
      if (!made.has(key)) {
        made.set(key, id)
        const run: Run = { out: [...extra], seen: new Set(), depth: 0, tree }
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

  // A screen shown by a value nothing ever sets is said, never dropped.
  for (const item of presentations) {
    if (item.used || !item.targets.length) continue
    diagnostics.push({ file: item.file, line: item.line, message: "Shows a screen here, but Pabalu didn't find the tap that opens it, so the move isn't drawn" })
  }
  for (const [key, site] of linkSites) {
    if (!linksShown.has(key)) diagnostics.push({ ...site, message: "Opens a screen here, but no screen shows this view, so the move isn't drawn" })
  }
  // UIKit screens are not read in this version.
  for (const cls of project.all) {
    if (cls.kind !== 'class' || !lineage(project, cls).some(item => item.supers.some(sup => /^(?:UI|NS)\w*ViewController$/.test(sup)))) continue
    diagnostics.push({ file: cls.file, line: cls.line, message: "A UIKit screen, which Pabalu doesn't read in this version, so what it opens isn't shown" })
  }

  // A move written where no screen reaches it (a deep link handler, an app-level listener) is said, never dropped.
  const covered = new Map<string, number[]>()
  for (const feature of features) for (const item of [...feature.opens ?? [], ...feature.unknowns]) covered.set(item.file, [...covered.get(item.file) ?? [], item.line])
  const bindingNames = new Set(presentations.filter(item => item.kind === 'binding').map(item => item.name))
  const flag = (file: string, node: SwiftNode, message = "Moves to another screen here, but no screen's load or tap reaches it, so the move isn't drawn") => {
    const line = lineOf(node)
    if ((covered.get(file) ?? []).some(other => Math.abs(other - line) <= 3)) return
    if (diagnostics.some(item => item.file === file && item.line === line)) return
    diagnostics.push({ file, line, message })
  }
  if (presentations.length || chooserNames.size) for (const file of project.files) {
    visit([file.root], {
      chain: chain => {
        const last = chain.steps.length - 1
        if (last >= 1 && chain.steps[last].kind === 'call' && chain.steps[last - 1].kind === 'member' && chain.steps[last - 1].name === 'toggle') {
          const before = chain.steps[last - 2]
          if (bindingNames.has(before?.kind === 'member' ? before.name : chain.name)) flag(file.path, chain.node)
        }
      },
      assign: item => {
        if (!item.target || !item.value || /^(?:false|nil)$/.test(item.value.text)) return
        const path = /\[\\\.[\w.]*?(\w+)\s*\]\s*$/.exec(item.target.node.text)?.[1]
        const tail = item.target.steps.at(-1)
        const name = (path ?? (tail?.kind === 'member' ? tail.name : item.target.name))?.replace(/^_/, '')
        if (name && bindingNames.has(name)) flag(file.path, item.node)
        // A value that picks which screen shows (`phase = .main`) changes the screen when it is set, and that is not drawn as a move.
        else if (name && chooserNames.has(name)) flag(file.path, item.node, "Changes which screen is shown here by setting a value, which Pabalu doesn't draw as a move")
      },
    })
  }

  return { models: [...models.values()], pages: pages.sort((a, b) => a.route.localeCompare(b.route, 'en') || a.file.localeCompare(b.file)), features, symbolHashes }
}
