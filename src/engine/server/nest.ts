import { Node, SyntaxKind, type ClassDeclaration, type Decorator, type Project } from 'ts-morph'
import { importSite, staticString, unwrap } from '../project/syntax.js'
import type { Entry } from '../entries/index.js'
import { joinPath, routeEntry, type RouteNote } from './routes.js'
import { unreadPart } from './express.js'

const verbs: Record<string, string> = { Get: 'GET', Post: 'POST', Put: 'PUT', Patch: 'PATCH', Delete: 'DELETE', All: 'ALL', Options: 'OPTIONS', Head: 'HEAD' }
const enhancers = new Set(['UseGuards', 'UseInterceptors', 'UsePipes', 'UseFilters'])
const globalEnhancers = new Set(['useGlobalGuards', 'useGlobalInterceptors', 'useGlobalPipes', 'useGlobalFilters'])
const appTokens = new Set(['APP_GUARD', 'APP_INTERCEPTOR', 'APP_PIPE', 'APP_FILTER'])

function fromCommon(decorator: Decorator) {
  const callee = decorator.getCallExpression()?.getExpression() ?? decorator.getNameNode()
  return importSite(callee)?.module === '@nestjs/common'
}

/** A value Nest's own package gives (`ValidationPipe`, `ParseIntPipe`): it runs no project code. */
function commonValue(node: Node): boolean {
  const value = unwrap(node)
  if (Node.isNewExpression(value) || Node.isCallExpression(value)) return commonValue(value.getExpression())
  if (Node.isIdentifier(value) || Node.isPropertyAccessExpression(value)) return importSite(value)?.module === '@nestjs/common'
  return Node.isStringLiteral(value) || Node.isNumericLiteral(value)
}

/** The path a decorator names: nothing is '', a literal is itself, anything else can't be read. */
function decoratorPath(decorator: Decorator): string | undefined {
  const [argument] = decorator.getArguments()
  if (!argument) return ''
  const literal = staticString(argument)
  if (literal !== undefined) return literal
  const value = unwrap(argument)
  if (Node.isObjectLiteralExpression(value)) {
    const path = value.getProperty('path')
    if (!path) return ''
    if (Node.isPropertyAssignment(path)) return staticString(path.getInitializerOrThrow())
  }
}

export function discoverNest(project: Project, symbolHashes: Record<string, string>): Entry[] {
  const sources = project.getSourceFiles().filter(source => !source.isDeclarationFile())
  const everywhere: RouteNote[] = []
  let globalPrefix = ''
  for (const source of sources) {
    for (const call of source.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const callee = call.getExpression()
      if (!Node.isPropertyAccessExpression(callee)) continue
      const name = callee.getName()
      if (name === 'setGlobalPrefix') {
        const [argument] = call.getArguments()
        const literal = argument && staticString(argument)
        if (literal === undefined) { globalPrefix = unreadPart; everywhere.push({ node: call, cause: 'nest.route', reason: 'Global prefix Pabalu can\'t read' }) }
        else globalPrefix = literal
      }
      if (globalEnhancers.has(name) && !call.getArguments().every(commonValue)) {
        everywhere.push({ node: call, cause: 'nest.framework', reason: 'A global ' + name.slice(9, -1).toLowerCase() + ' from your project may run before this handler' })
      }
      // Module middleware: `consumer.apply(...).forRoutes(...)` inside `configure`.
      if (name === 'apply' && call.getFirstAncestorByKind(SyntaxKind.MethodDeclaration)?.getName() === 'configure' && !call.getArguments().every(commonValue)) {
        everywhere.push({ node: call, cause: 'nest.framework', reason: 'Module middleware from your project may run before this handler' })
      }
    }
    for (const property of source.getDescendantsOfKind(SyntaxKind.PropertyAssignment)) {
      if (property.getName() !== 'provide') continue
      const token = property.getInitializer()
      if (!token || !appTokens.has(token.getText()) || importSite(token)?.module !== '@nestjs/core') continue
      everywhere.push({ node: property.getParent(), cause: 'nest.framework', reason: 'A global ' + token.getText().slice(4).toLowerCase() + ' from your project may run before this handler' })
    }
  }

  const entries: Entry[] = []
  const ids = new Set<string>()
  for (const source of sources) {
    for (const cls of source.getDescendantsOfKind(SyntaxKind.ClassDeclaration)) {
      const marker = cls.getDecorators().find(item => item.getName() === 'Controller' && fromCommon(item))
      if (!marker) continue
      entries.push(...controllerRoutes(cls, marker, globalPrefix, everywhere, ids, symbolHashes))
    }
  }
  return entries
}

function enhancerNotes(decorators: Decorator[]): RouteNote[] {
  return decorators.filter(item => enhancers.has(item.getName()) && fromCommon(item) && !item.getArguments().every(commonValue))
    .map(item => ({ node: item, cause: 'nest.framework' as const, reason: '@' + item.getName() + ' runs project code before this handler' }))
}

function controllerRoutes(cls: ClassDeclaration, marker: Decorator, globalPrefix: string, everywhere: RouteNote[], ids: Set<string>, symbolHashes: Record<string, string>) {
  const entries: Entry[] = []
  const prefix = decoratorPath(marker)
  const classNotes: RouteNote[] = [...(prefix === undefined ? [{ node: marker, cause: 'nest.route' as const, reason: 'Controller path Pabalu can\'t read' }] : []), ...enhancerNotes(cls.getDecorators())]
  for (const method of cls.getMethods()) {
    if (method.isStatic()) continue
    for (const decorator of method.getDecorators()) {
      const verb = verbs[decorator.getName()]
      if (!verb || !fromCommon(decorator)) continue
      const path = decoratorPath(decorator)
      const notes = [...everywhere, ...classNotes, ...enhancerNotes(method.getDecorators())]
      if (path === undefined) notes.push({ node: decorator, cause: 'nest.route', reason: 'Route path Pabalu can\'t read' })
      for (const parameter of method.getParameters()) {
        for (const item of parameter.getDecorators()) {
          if (!fromCommon(item) || item.getArguments().every(commonValue)) continue
          notes.push({ node: item, cause: 'nest.framework', reason: 'A pipe from your project runs on this parameter' })
        }
      }
      entries.push(routeEntry({
        site: method, method: verb, route: joinPath(globalPrefix, prefix ?? unreadPart, path ?? unreadPart), name: method.getName(),
        roots: [method], notes, framework: 'nest', controller: cls, methodNode: method,
      }, ids, symbolHashes))
    }
  }
  return entries
}
