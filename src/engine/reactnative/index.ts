import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { Node, SyntaxKind, type CallExpression, type Project, type SourceFile } from 'ts-morph'
import type { Diagnostic, Link, Page } from '../../shared/index.js'
import type { Entry } from '../entries/index.js'
import { location } from '../project/compiler.js'
import { definition, functionNode, importSite, staticString, unwrap, type FunctionNode } from '../project/syntax.js'

/** How many components and hooks one screen is followed into. */
const treeLimit = 80
const navigators = /^create\w*Navigator$/
const moves = new Set(['push', 'replace', 'navigate', 'dismissTo', 'popTo', 'jumpTo'])
const effects = new Set(['useEffect', 'useLayoutEffect', 'useFocusEffect'])
const route = /^(?:src\/)?app\/(.+)\.(?:[cm]?[jt]s|[jt]sx)$/

type Jsx = import('ts-morph').JsxOpeningElement | import('ts-morph').JsxSelfClosingElement

interface Screen { names: string[]; component: FunctionNode; extra: FunctionNode[] }

function elements(node: Node): Jsx[] {
  const found: Jsx[] = []
  node.forEachDescendant(child => {
    if (Node.isJsxOpeningElement(child) || Node.isJsxSelfClosingElement(child)) found.push(child)
  })
  return found
}

function attribute(element: Jsx, name: string): Node | undefined {
  const found = element.getAttribute(name)
  if (!found || !Node.isJsxAttribute(found)) return
  const value = found.getInitializer()
  return value && Node.isJsxExpression(value) ? value.getExpression() : value
}

/** The function a name or expression stands for, through imports, `useCallback`, `memo` and default exports. */
function functionOf(node: Node | undefined, depth = 0): FunctionNode | undefined {
  if (!node || depth > 8) return
  node = unwrap(node)
  const own = functionNode(node)
  if (own) return own
  if (Node.isVariableDeclaration(node)) return functionOf(node.getInitializer(), depth + 1)
  if (Node.isExportAssignment(node)) return functionOf(node.getExpression(), depth + 1)
  if (Node.isCallExpression(node)) {
    const callee = node.getExpression().getText()
    return /^(?:React\.)?(?:useCallback|memo|forwardRef)$|^observer$|^registerRootComponent$/.test(callee) ? functionOf(node.getArguments()[0], depth + 1) : undefined
  }
  if (Node.isIdentifier(node) || Node.isPropertyAccessExpression(node)) return functionOf(definition(node), depth + 1)
}

function componentName(fn: FunctionNode) {
  const parent = fn.getParent()
  const own = 'getName' in fn ? fn.getName() : undefined
  return own ?? (Node.isVariableDeclaration(parent) ? parent.getName() : fn.getSourceFile().getBaseNameWithoutExtension())
}

function inScreenElement(node: Node) {
  return !!node.getFirstAncestor(item => (Node.isJsxElement(item) && /\.Screen$/.test(item.getOpeningElement().getTagNameNode().getText())) ||
    (Node.isJsxSelfClosingElement(item) && /\.Screen$/.test(item.getTagNameNode().getText())))
}

/** The component and the project components and hooks it uses. */
function tree(roots: FunctionNode[], stop: ReadonlySet<Node>) {
  const seen = new Set<FunctionNode>()
  const pending = [...roots]
  while (pending.length && seen.size < treeLimit) {
    const fn = pending.shift()!
    if (seen.has(fn)) continue
    seen.add(fn)
    const add = (found: FunctionNode | undefined) => { if (found && !stop.has(found) && !found.getSourceFile().isDeclarationFile()) pending.push(found) }
    for (const element of elements(fn)) {
      const tag = element.getTagNameNode()
      if (/^[A-Z]/.test(tag.getText()) && !inScreenElement(element)) add(functionOf(tag))
    }
    for (const call of fn.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const callee = call.getExpression()
      if (Node.isIdentifier(callee) && /^use[A-Z]/.test(callee.getText())) add(functionOf(callee))
    }
  }
  return [...seen]
}

/** Expo Router: every file under `app/` is a screen, except layouts and API routes. */
function fileScreens(project: Project) {
  const screens: Screen[] = []
  const layouts: { directory: string; component: FunctionNode }[] = []
  for (const source of project.getSourceFiles()) {
    const { file } = location(source)
    const matched = route.exec(file)
    if (source.isDeclarationFile() || !matched || /\+api$/.test(matched[1]) || /\.(?:test|spec)$/.test(matched[1])) continue
    const component = functionOf(source.getDefaultExportSymbol()?.getDeclarations()[0])
    if (!component) continue
    const parts = matched[1].split('/')
    const last = parts.at(-1)!
    if (last === '_layout') layouts.push({ directory: posix.dirname(file), component })
    else if (!parts.some(part => part.startsWith('_'))) {
      const shown = parts.filter((part, i) => !/^\(.*\)$/.test(part) && !(part === 'index' && i === parts.length - 1))
      screens.push({ names: ['/' + shown.join('/')], component, extra: [] })
    }
  }
  return { screens, layouts }
}

interface Registered { name: string; navigator: Node; component: FunctionNode; extra: FunctionNode[]; path?: string }

/** The function that makes navigators, when a call is one of React Navigation's. */
function navigatorCall(node: Node | undefined): CallExpression | undefined {
  if (!node || !Node.isCallExpression(node)) return
  const factory = importSite(node.getExpression())
  return factory?.module.startsWith('@react-navigation/') && navigators.test(factory.name) ? node : undefined
}

/** The object form: `createNativeStackNavigator({ screens: { Home, Profile: { screen: Profile } } })`. */
function objectScreens(source: SourceFile, diagnostics: Diagnostic[]) {
  return source.getDescendantsOfKind(SyntaxKind.CallExpression).flatMap(call => {
    const config = navigatorCall(call)?.getArguments()[0]
    const navigator = call.getParentIfKind(SyntaxKind.VariableDeclaration)
    const screens = config && paramsOf(config, 'screens')
    if (!navigator || !screens || !Node.isObjectLiteralExpression(screens)) return []
    return screens.getProperties().flatMap((property): Registered[] => {
      const name = Node.isPropertyAssignment(property) || Node.isShorthandPropertyAssignment(property) ? property.getName().replace(/^['"]|['"]$/g, '') : undefined
      const value = Node.isPropertyAssignment(property) ? property.getInitializer() : undefined
      const linking = value && paramsOf(value, 'linking')
      const path = linking && staticString(paramsOf(linking, 'path') ?? linking)
      const shorthand = Node.isShorthandPropertyAssignment(property) ? property.getValueSymbol()?.getDeclarations()[0] : undefined
      // A nested navigator is named by its variable and drawn by no function.
      const component = functionOf(shorthand ?? (value && (paramsOf(value, 'screen') ?? value)))
      if (name && component) return [{ name, navigator, component, extra: [], path }]
      diagnostics.push({ ...location(property), message: 'A screen is registered in a way Pabalu can\'t read, so it isn\'t shown' })
      return []
    })
  })
}

/** Literal `config: { screens: { Name: 'path' } }` of a linking object. */
function linkingPaths(project: Project) {
  const paths: { name: string; path: string }[] = []
  for (const source of project.getSourceFiles()) {
    if (source.isDeclarationFile() || !/prefixes/.test(source.getFullText())) continue
    for (const object of source.getDescendantsOfKind(SyntaxKind.ObjectLiteralExpression)) {
      if (!object.getProperty('prefixes')) continue
      const config = paramsOf(object, 'config')
      const pending = config ? [paramsOf(config, 'screens')] : []
      while (pending.length) {
        const screens = pending.pop()
        if (!screens || !Node.isObjectLiteralExpression(screens)) continue
        for (const property of screens.getProperties()) {
          if (!Node.isPropertyAssignment(property)) continue
          const value = property.getInitializerOrThrow()
          pending.push(paramsOf(value, 'screens'))
          const path = staticString(paramsOf(value, 'path') ?? value)
          if (path !== undefined) paths.push({ name: property.getName().replace(/^['"]|['"]$/g, ''), path })
        }
      }
    }
  }
  return paths
}

/** React Navigation: the `<X.Screen>` elements of navigators made with `create*Navigator()`. */
function declaredScreens(project: Project, diagnostics: Diagnostic[]) {
  const registered: Registered[] = []
  for (const source of project.getSourceFiles()) {
    if (source.isDeclarationFile()) continue
    registered.push(...objectScreens(source, diagnostics))
    for (const element of elements(source)) {
      const tag = element.getTagNameNode()
      if (!Node.isPropertyAccessExpression(tag) || tag.getName() !== 'Screen') continue
      const maker = definition(tag.getExpression())
      if (!navigatorCall(maker && Node.isVariableDeclaration(maker) ? maker.getInitializer() : undefined)) continue
      const value = attribute(element, 'name')
      const name = value && staticString(value)
      const parent = element.getParent()
      const child = Node.isJsxElement(parent) ? elements(parent).find(item => item !== element && /^[A-Z]/.test(item.getTagNameNode().getText())) : undefined
      const component = functionOf(attribute(element, 'component')) ?? functionOf(child?.getTagNameNode())
      if (!name || !component) {
        diagnostics.push({ ...location(element), message: 'A screen is registered in a way Pabalu can\'t read, so it isn\'t shown' })
        continue
      }
      const options = element.getAttribute('options')
      const extra = options ? elements(options).flatMap(item => functionOf(item.getTagNameNode()) ?? []) : []
      registered.push({ name, navigator: maker!, component, extra })
    }
  }
  const owns = (fn: FunctionNode, navigator: Node) => elements(fn).some(item => {
    const tag = item.getTagNameNode()
    return Node.isPropertyAccessExpression(tag) && definition(tag.getExpression()) === navigator
  })
  /** The navigator a screen's component draws, when the screen is a container of other screens. */
  const nested = (item: Registered) => registered.find(other => other.navigator !== item.navigator && owns(item.component, other.navigator))?.navigator
  const leaves = registered.filter(item => !nested(item))
  // Going to a container opens its first screen.
  const containers = new Map<string, Set<string>>()
  for (const item of registered) {
    let navigator = nested(item), first: Registered | undefined
    for (let depth = 0; navigator && depth < 5; depth++) {
      first = registered.find(other => other.navigator === navigator)
      navigator = first && nested(first)
    }
    if (first) containers.set(item.name, (containers.get(item.name) ?? new Set()).add(first.name))
  }
  return { leaves, containers }
}

/** The part of the app around every screen: the component that holds the navigation container. */
function appRoots(project: Project) {
  return project.getSourceFiles().flatMap(source => {
    if (source.isDeclarationFile() || !source.getImportDeclarations().some(item => item.getModuleSpecifierValue() === '@react-navigation/native')) return []
    if (!elements(source).some(item => item.getTagNameNode().getText() === 'NavigationContainer')) return []
    const exported = functionOf(source.getDefaultExportSymbol()?.getDeclarations()[0])
    const holder = elements(source).find(item => item.getTagNameNode().getText() === 'NavigationContainer')
      ?.getFirstAncestor(item => !!functionNode(item))
    return exported ? [exported] : holder ? [functionNode(holder)!] : []
  })
}

interface Target { to?: string; node: Node }

/** Turns a navigation argument into one screen, or into nothing when the code doesn't fix it. */
type Resolve = (argument: Node) => string | undefined

function paramsOf(argument: Node, key: string): Node | undefined {
  const value = unwrap(argument)
  if (!Node.isObjectLiteralExpression(value)) return
  const property = value.getProperty(key)
  return property && Node.isPropertyAssignment(property) ? property.getInitializer() : undefined
}

function expoResolver(routes: string[]): Resolve {
  return argument => {
    const target = paramsOf(argument, 'pathname') ?? unwrap(argument)
    let path = staticString(target)
    if (path === undefined && Node.isTemplateExpression(target)) {
      // A value inside one path segment matches a dynamic route segment.
      path = target.getHead().getLiteralText() + target.getTemplateSpans().map(span => '\u0000' + span.getLiteral().getLiteralText()).join('')
    }
    if (path === undefined || !path.startsWith('/')) return
    const clean = path.split(/[?#]/)[0].split('/').filter(part => part && !/^\(.*\)$/.test(part))
    if (clean.at(-1) === 'index') clean.pop()
    const written = '/' + clean.join('/')
    if (routes.includes(written)) return written
    const matches = routes.filter(item => {
      const parts = item.split('/').filter(Boolean)
      if (parts.length !== clean.length && !parts.some(part => part.startsWith('[...'))) return false
      return parts.every((part, i) => part.startsWith('[') ? clean[i] !== undefined : part === clean[i])
    })
    return matches.length === 1 ? matches[0] : undefined
  }
}

function nameResolver(leaves: Registered[], containers: Map<string, Set<string>>): Resolve {
  const names = leaves.map(item => item.name)
  const one = (name: string): string | undefined => {
    const within = containers.get(name)
    if (within) return within.size === 1 && !names.includes(name) ? [...within][0] : undefined
    return names.filter(item => item === name).length >= 1 && new Set(leaves.filter(item => item.name === name).map(item => item.component)).size === 1 ? name : undefined
  }
  return argument => {
    const named = paramsOf(argument, 'name') ?? unwrap(argument)
    const name = staticString(named)
    if (name === undefined) return
    const call = argument.getParentIfKind(SyntaxKind.CallExpression)
    const params = call?.getArguments()[1]
    const inner = params && paramsOf(params, 'screen')
    if (inner) {
      const screen = staticString(inner)
      return screen === undefined ? undefined : one(screen)
    }
    return one(name)
  }
}

/** True for `router`, `useRouter()`, `useNavigation()` and a `navigation` prop. */
function navigatorObject(node: Node): boolean {
  node = unwrap(node)
  if (Node.isPropertyAccessExpression(node)) return node.getName() === 'navigation'
  if (!Node.isIdentifier(node)) return false
  const imported = importSite(node)
  if (imported) return imported.module === 'expo-router' && imported.name === 'router'
  const declared = definition(node)
  if (declared && Node.isVariableDeclaration(declared) && fromNavigationHook(declared)) return true
  // A `navigation` prop, or one taken from it such as `rootNavigation = navigation.getParent()`.
  return /^navigation$|[a-z]Navigation$/.test(node.getText()) && !!declared &&
    (Node.isVariableDeclaration(declared) || Node.isParameterDeclaration(declared) || Node.isBindingElement(declared))
}

function fromNavigationHook(declared: Node) {
  const init = Node.isVariableDeclaration(declared) ? declared.getInitializer() : undefined
  return !!init && Node.isCallExpression(init) && /^use(?:Router|Navigation)$/.test(init.getExpression().getText())
}

/** Whether a call moves to another screen. `false` marks a `navigate` on something Pabalu can't identify. */
function moving(callee: Node): boolean | undefined {
  if (Node.isPropertyAccessExpression(callee) && moves.has(callee.getName())) {
    const receiver = unwrap(callee.getExpression())
    if (navigatorObject(receiver)) return true
    const imported = Node.isIdentifier(receiver) ? importSite(receiver) : undefined
    // `dispatch(CommonActions.navigate(…))`: the action names the screen.
    if (imported?.module.startsWith('@react-navigation/') && /^(?:Common|Stack|Tab)Actions$/.test(imported.name)) return true
    return callee.getName() === 'navigate' ? false : undefined
  }
  if (Node.isIdentifier(callee) && moves.has(callee.getText())) {
    const declared = definition(callee)
    const owner = declared && Node.isBindingElement(declared) ? declared.getFirstAncestorByKind(SyntaxKind.VariableDeclaration) : undefined
    if (owner && fromNavigationHook(owner)) return true
  }
}

/** Every place a function, or a project function it calls, moves to another screen. */
function movesFrom(root: Node, resolve: Resolve, seen = new Set<Node>()): Target[] {
  if (seen.has(root) || seen.size > 40) return []
  seen.add(root)
  const calls = root.getDescendantsOfKind(SyntaxKind.CallExpression)
  if (Node.isCallExpression(root)) calls.unshift(root)
  return calls.flatMap(call => {
    const callee = call.getExpression()
    const move = moving(callee)
    if (move !== undefined) {
      const argument = call.getArguments()[0]
      return [{ node: call, to: move && argument ? resolve(argument) : undefined }]
    }
    if (!Node.isIdentifier(callee) || /^use[A-Z]/.test(callee.getText())) return []
    const fn = functionOf(callee)
    return fn && !fn.getSourceFile().isDeclarationFile() ? movesFrom(fn, resolve, seen) : []
  })
}

interface Handler { root: Node; name: string; site: Node; label?: string; same?: Node }

function label(element: Jsx): string | undefined {
  const title = attribute(element, 'title')
  const fixed = title && staticString(title)
  if (fixed) return fixed
  const parent = element.getParent()
  if (!Node.isJsxElement(parent)) return
  const text = parent.getDescendantsOfKind(SyntaxKind.JsxText).map(item => item.getText()).join(' ').replace(/\s+/g, ' ').trim()
  return text.slice(0, 60) || undefined
}

/** A handler that only calls one of the component's own functions takes its name. */
function calledFunction(fn: FunctionNode) {
  const body = fn.getBody()
  if (!body) return
  const only = Node.isBlock(body) ? body.getStatements().length === 1 ? body.getStatements()[0] : undefined : body
  const expression = only && Node.isExpressionStatement(only) ? only.getExpression() : only
  if (!expression || !Node.isCallExpression(expression)) return
  const callee = expression.getExpression()
  const called = Node.isIdentifier(callee) && !importSite(callee) ? functionOf(callee) : undefined
  if (called) return { name: callee.getText(), fn: called }
}

function handlerOf(element: Jsx, event: string, expression: Node): Handler | undefined {
  const value = unwrap(expression)
  const text = label(element)
  const verb = event === 'onPress' ? 'Press' : event.slice(2)
  const described = text ? verb + ' ' + text : event + ' on line ' + element.getStartLineNumber()
  const inline = functionNode(value)
  if (inline) {
    const called = calledFunction(inline)
    return { root: inline, name: called?.name ?? described, site: element, label: text, same: called?.fn }
  }
  if (Node.isCallExpression(value)) {
    const fn = functionOf(value.getExpression())
    return fn && { root: fn, name: value.getExpression().getText(), site: element, label: text }
  }
  if (!Node.isIdentifier(value) && !Node.isPropertyAccessExpression(value)) return
  const name = value.getText()
  const fn = functionOf(value)
  if (fn) return { root: fn, name, site: element, label: text }
  const declared = definition(value)
  // A prop passed through is captured where the parent passes it.
  if (!declared || Node.isParameterDeclaration(declared)) return
  if (Node.isBindingElement(declared)) {
    if (declared.getFirstAncestorByKind(SyntaxKind.Parameter)) return
    const owner = declared.getFirstAncestorByKind(SyntaxKind.VariableDeclaration)
    const call = owner?.getInitializer()
    if (!call || !Node.isCallExpression(call)) return
    const source = call.getExpression().getText()
    if (/^use(?:State|Reducer)$/.test(source)) return
    const hook = functionOf(call.getExpression())
    const returned = hook?.getDescendants().find(item => (Node.isVariableDeclaration(item) || Node.isFunctionDeclaration(item)) && item.getName() === name)
    // `return { refetch: fetchQuestion }` hands the function out under another name.
    const key = declared.getPropertyNameNode()?.getText() ?? declared.getName()
    const given = hook?.getDescendantsOfKind(SyntaxKind.PropertyAssignment).find(item => item.getName() === key &&
      !!item.getParent().getParentIfKind(SyntaxKind.ReturnStatement))
    const found = functionOf(given?.getInitializer()) ?? functionOf(returned)
    if (found) return { root: found, name, site: element, label: text, same: found }
  }
  // Something provides it that Pabalu can't see, so it is kept and reported as unresolved.
  return { root: value, name, site: element, label: text }
}

export function discoverScreens(project: Project, expoRouter: boolean, symbolHashes: Record<string, string>, diagnostics: Diagnostic[]) {
  const files = expoRouter ? fileScreens(project) : { screens: [], layouts: [] }
  const declared = declaredScreens(project, diagnostics)
  const byComponent = new Map<FunctionNode, Screen>()
  for (const screen of files.screens) byComponent.set(screen.component, screen)
  for (const { name, component, extra } of declared.leaves) {
    const screen = byComponent.get(component) ?? byComponent.set(component, { names: [], component, extra: [] }).get(component)!
    if (!screen.names.includes(name)) screen.names.push(name)
    screen.extra.push(...extra)
  }
  const linked = linkingPaths(project)
  const deepLinks = (screens: Screen[]) => [...new Set([
    ...declared.leaves.filter(item => item.path !== undefined && screens.some(screen => screen.component === item.component)).map(item => item.path!),
    ...linked.filter(item => screens.some(screen => screen.names.includes(item.name))).map(item => item.path),
  ])].map(path => '/' + path.replace(/^\//, '')).sort()
  // Screens in one file share a page, because a page is a file.
  const byFile = new Map<string, Screen[]>()
  for (const screen of byComponent.values()) {
    const { file } = location(screen.component)
    byFile.set(file, [...byFile.get(file) ?? [], screen])
  }

  const resolveName = nameResolver(declared.leaves, declared.containers)
  const resolvePath = expoResolver(files.screens.flatMap(screen => screen.names))
  const resolve: Resolve = argument => files.screens.length ? resolvePath(argument) ?? (declared.leaves.length ? resolveName(argument) : undefined) : resolveName(argument)

  const entries: Entry[] = []
  const made = new Map<Node, Entry>()
  function entry(source: SourceFile, name: string, site: Node, roots: Node[], kind: 'screen-load' | 'screen-action', trigger?: string, same?: Node) {
    const key = same ?? roots[0]
    const known = made.get(key)
    if (known) return known.id
    const { file } = location(source)
    const line = site.getStartLineNumber()
    const id = file + '#' + name + '@' + kind + ':' + site.getStart()
    const found = roots.flatMap(root => movesFrom(root, resolve))
    const opens: Link[] = found.flatMap(item => item.to === undefined ? [] : [{ to: item.to, ...location(item.node) }])
    const value: Entry = { id, name, file, line, site, roots, source, kind,
      triggers: kind === 'screen-action' ? [{ file, line, kind: 'event', ...(trigger && { label: trigger }) }] : [],
      ...(opens.length && { opens }), unresolved: found.filter(item => item.to === undefined).map(item => item.node) }
    symbolHashes[id] = createHash('sha256').update(JSON.stringify(roots.map(root => root.getText()))).digest('hex')
    made.set(key, value)
    entries.push(value)
    return id
  }

  /** The buttons of an `Alert.alert` dialog are presses too. */
  function buttons(source: SourceFile, call: CallExpression) {
    const list = call.getArguments()[2]
    if (!list || !Node.isArrayLiteralExpression(list)) return []
    return list.getElements().flatMap(item => {
      const value = paramsOf(item, 'onPress')
      const fn = value && functionOf(value)
      if (!fn) return []
      const text = paramsOf(item, 'text')
      const shown = text && staticString(text)
      const called = Node.isIdentifier(value) ? { name: value.getText(), fn } : calledFunction(fn)
      return [entry(source, called?.name ?? (shown ? 'Press ' + shown : 'dialog button on line ' + item.getStartLineNumber()), item, [fn], 'screen-action', shown, called?.fn)]
    })
  }

  /** The features of one component tree, and the screens its links point to. */
  function read(roots: FunctionNode[], stop: ReadonlySet<Node>, loadName: string) {
    // A screen's load is cited at its own component, even when the effect sits in one it uses.
    const ids: string[] = []
    const links: Link[] = []
    const loads: Node[] = []
    for (const fn of tree(roots, stop)) {
      const source = fn.getSourceFile()
      for (const call of fn.getDescendantsOfKind(SyntaxKind.CallExpression)) {
        const callee = call.getExpression().getText().replace(/^React\./, '')
        if (callee === 'Alert.alert') ids.push(...buttons(source, call))
        if (effects.has(callee)) {
          const found = functionOf(call.getArguments()[0])
          if (found) loads.push(found)
        } else if (/^use(?:Query|InfiniteQuery|Mutation)$/.test(callee)) {
          for (const key of ['queryFn', 'mutationFn']) {
            const value = call.getArguments()[0] && paramsOf(call.getArguments()[0], key)
            const found = value && (functionOf(value) ?? value)
            if (!found) continue
            if (key === 'queryFn') loads.push(found)
            else ids.push(entry(source, 'mutation on line ' + call.getStartLineNumber(), call, [found], 'screen-action'))
          }
        }
      }
      for (const element of elements(fn)) {
        const tag = element.getTagNameNode().getText()
        if (tag === 'Link' || tag === 'Redirect') {
          const imported = importSite(element.getTagNameNode())
          const href = attribute(element, 'href') ?? attribute(element, 'to')
          if (imported?.module === 'expo-router' && href) {
            const to = resolve(href)
            if (to) links.push({ to, ...location(element) })
            else if (!/^(?:https?|mailto|tel):/.test(staticString(href) ?? '')) {
              diagnostics.push({ ...location(element), message: 'A link goes to a screen Pabalu can\'t work out' })
            }
          }
        }
        for (const item of element.getAttributes()) {
          if (!Node.isJsxAttribute(item) || !/^on[A-Z]/.test(item.getNameNode().getText())) continue
          const event = item.getNameNode().getText()
          const expression = attribute(element, event)
          const handler = expression && handlerOf(element, event, expression)
          if (handler) ids.push(entry(source, handler.name, handler.site, [handler.root], 'screen-action', handler.label, handler.same))
        }
      }
    }
    if (loads.length) ids.unshift(entry(roots[0].getSourceFile(), loadName, roots[0], loads, 'screen-load'))
    return { ids: [...new Set(ids)], links }
  }

  const screenComponents = new Set<Node>([...byComponent.keys()])
  const shared = read(appRoots(project), screenComponents, 'app loads')
  const layouts = files.layouts.map(layout => ({ directory: layout.directory, ...read([layout.component], screenComponents, 'layout loads') }))

  const pages: Page[] = [...byFile].map(([file, screens]) => {
    const featureIds: string[] = [...shared.ids]
    const links: Link[] = [...shared.links]
    for (const screen of screens) {
      const found = read([screen.component, ...screen.extra], new Set(), componentName(screen.component) + ' loads')
      featureIds.push(...found.ids)
      links.push(...found.links)
    }
    for (const layout of layouts) {
      if (file.startsWith(layout.directory + '/')) {
        featureIds.push(...layout.ids)
        links.push(...layout.links)
      }
    }
    return { file, line: screens[0].component.getStartLineNumber(), route: screens.flatMap(screen => screen.names).sort().join(', '),
      featureIds: [...new Set(featureIds)], ...(links.length && { opens: links }), ...(deepLinks(screens).length && { deepLinks: deepLinks(screens) }) }
  }).sort((a, b) => a.route.localeCompare(b.route, 'en'))

  return { entries, pages }
}
