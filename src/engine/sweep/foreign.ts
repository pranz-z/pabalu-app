import type { Cause } from '../../shared/causes.js'
import { Node, SyntaxKind, type Project, type SourceFile } from 'ts-morph'
import { modulePaths } from '../project/compiler.js'
import { prismaModule } from '../project/prisma.js'
import { postgresFactory, sqlFactory, sqlModule, typeormDataFree } from '../project/stack.js'
import { sequelizeDataFree, sequelizeDriver } from '../sequelize/models.js'
import { readableDrizzle } from '../drizzle/client.js'
import { firestoreDataFree } from '../firestore/client.js'
import { requiredNames } from '../firestore/modules.js'
import { mongoDataFree } from '../mongodb/modules.js'
import { queryDataFree } from '../querybuilder/modules.js'
import { readableExport } from '../project/supabase.js'
import { accessedKey, references } from '../project/syntax.js'

/*
 * The engine reads Prisma and Supabase's client, so any other package is unknown unless it is listed here.
 * Only list a package that can't read or write an app's data by itself. Callbacks handed to one are
 * already covered by the safety sweep. A missing entry costs an extra unknown. A wrong entry costs a false fact.
 */
const dataFree = new RegExp('^(?:' + [
  'next', 'next/(?:cache|headers|navigation|server|link|image|dynamic|script|form|error|og)(?:\\.js)?', 'next/font/(?:google|local)',
  'next-auth', 'next-auth/(?:react|jwt|providers/[\\w-]+)',
  'react', 'react/jsx-runtime', 'react-dom', 'server-only', 'client-only', 'lucide-react', 'clsx', 'classnames', 'tailwind-merge', 'class-variance-authority',
  'zod', 'zod/(?:v3|v4|v4-mini|mini)', 'valibot', 'yup',
  'bcrypt', 'bcryptjs', 'argon2', '@node-rs/(?:argon2|bcrypt)', 'jose', 'jsonwebtoken', 'otplib', 'qrcode', 'nanoid', 'uuid', '@paralleldrive/cuid2',
  'date-fns', 'date-fns-tz', 'dayjs', 'luxon', 'decimal\\.js', 'slugify', 'superjson', 'ms',
  '(?:node:)?(?:assert|async_hooks|buffer|crypto|events|os|path|path/posix|perf_hooks|querystring|stream|string_decoder|timers|timers/promises|url|util|zlib)',
  '@prisma/adapter-[\\w-]+',
  // Server plumbing: requests, responses, validation and headers. None of these opens a database connection.
  'express', 'fastify', 'fastify-plugin', '(?:@fastify/|fastify-)autoload', '@fastify/(?:cors|helmet|sensible|rate-limit|compress|formbody|static|swagger|swagger-ui|multipart|cookie|etag|under-pressure)', 'koa', '@koa/router', 'koa-router', '@koa/cors', 'koa-bodyparser', 'koa-body', 'koa-logger', 'koa-static', 'koa-compress', 'koa-helmet', 'koa-mount', 'koa-json', '@trpc/server', '@trpc/client', '@trpc/react-query', '@trpc/next', '@trpc/tanstack-react-query', '@nestjs/common', '@nestjs/config', '@nestjs/jwt', '@nestjs/swagger', 'http-status', 'http-status-codes', 'cors', 'helmet', 'compression', 'morgan', 'cookie-parser', 'body-parser',
  'joi', 'class-validator', 'class-transformer',
].join('|') + ')$')

/** A package that can't read or write an app's data by itself. */
export function dataFreeModule(specifier: string) {
  return dataFree.test(specifier)
}

// These stay external steps, but a feature that reaches one must say so.
const fileModule = /^(?:node:)?fs(?:\/promises)?$/
const opaqueGlobals = new Set(['Bun', 'Deno', 'XMLHttpRequest', 'WebSocket', 'eval'])
const loaders = new Set(['getBuiltinModule', 'binding'])
// An environment value is a string, unless the platform put a database or queue binding there.
const stringMembers = new Set(Object.getOwnPropertyNames(String.prototype))
const asset = /\.(?:json|css|scss|sass|less|svg|png|jpe?g|gif|webp|avif|ico|woff2?)$/i

// Case-sensitive, so a sentence like "Select a date from the list" isn't taken for SQL.
const sql = /^\s*(?:(?:select|SELECT)\s+[\w*"'([][\s\S]*?\s(?:from|FROM)\s|(?:insert|INSERT)\s+(?:into|INTO)\s|(?:update|UPDATE)\s+["\w.]+\s+(?:set|SET)\s|(?:delete|DELETE)\s+(?:from|FROM)\s|(?:merge|MERGE)\s+(?:into|INTO)\s)/

export const noSchemaReason = "No database schema was found, so database effects can't be checked. Pabalu reads Prisma schemas, Supabase SQL and numbered PostgreSQL migrations"

interface Verdict { key: string; reason: string; cause: Cause; outside?: boolean }
const opaque = (name: string): Verdict => ({ key: name, cause: `sweep.package:${name}`, reason: `Uses ${name}, which Pabalu can't see inside. It may read or write data` })

interface Binding { specifier: string; name: string; target?: SourceFile }

/** Packages that draw screens and move between them. None of them reads or writes app data. */
const phoneScreen = /^(?:react-native|expo-router|@react-navigation\/[\w-]+|react-native-safe-area-context|react-native-screens|react-native-gesture-handler|react-native-reanimated|@expo\/vector-icons|expo-(?:status-bar|font|splash-screen|haptics|linking|image|blur|linear-gradient|constants))$/
const phoneStorage: Record<string, string> = { '@react-native-async-storage/async-storage': 'AsyncStorage', 'expo-secure-store': 'SecureStore' }

function projectSource(target: SourceFile | undefined) {
  // A declaration file only describes code that lives somewhere else.
  return target && !target.isDeclarationFile() ? target : undefined
}

function fileBindings(source: SourceFile) {
  const bindings = new Map<string, Binding>()
  for (const declaration of source.getImportDeclarations()) {
    if (declaration.isTypeOnly()) continue
    const specifier = declaration.getModuleSpecifierValue()
    const target = projectSource(declaration.getModuleSpecifierSourceFile())
    const standard = declaration.getDefaultImport(), namespace = declaration.getNamespaceImport()
    if (standard) bindings.set(standard.getText(), { specifier, target, name: 'default' })
    if (namespace) bindings.set(namespace.getText(), { specifier, target, name: '*' })
    for (const item of declaration.getNamedImports()) {
      if (!item.isTypeOnly()) bindings.set((item.getAliasNode() ?? item.getNameNode()).getText(), { specifier, target, name: item.getName() })
    }
  }
  return bindings
}

function declaredHere(source: SourceFile, name: string) {
  return [source.getVariableDeclaration(name), source.getFunction(name), source.getClass(name), source.getEnum(name)]
    .some(item => item?.isExported())
}

function inType(node: Node) {
  return !!node.getFirstAncestor(item => Node.isTypeReference(item) || Node.isTypeQuery(item) || Node.isImportTypeNode(item)
    || Node.isInterfaceDeclaration(item) || Node.isTypeAliasDeclaration(item))
}

function unwrap(node: Node): Node {
  return Node.isParenthesizedExpression(node) || Node.isAsExpression(node) || Node.isNonNullExpression(node) || Node.isSatisfiesExpression(node)
    ? unwrap(node.getExpression()) : node
}

function isEnv(node: Node) {
  return unwrap(node).getText() === 'process.env'
}

/** A method other than a string's, called on an environment value directly or through a variable. */
function envBinding(target: Node): boolean {
  if (!Node.isPropertyAccessExpression(target) && !Node.isElementAccessExpression(target)) return false
  if (stringMembers.has(accessedKey(target) ?? '')) return false
  let value = unwrap(target.getExpression())
  if (Node.isIdentifier(value)) {
    const declared = references(value).find(Node.isVariableDeclaration)?.getInitializer()
    if (declared) value = unwrap(declared)
  }
  return (Node.isPropertyAccessExpression(value) || Node.isElementAccessExpression(value)) && isEnv(value.getExpression())
}

/** Values the project only declares, so something Pabalu can't see provides them. */
function ambientNames(project: Project) {
  const names = new Map<string, Set<Node>>()
  for (const source of project.getSourceFiles()) {
    if (!source.isDeclarationFile() && !/\bdeclare\b/.test(source.getFullText())) continue
    for (const item of [...source.getDescendantsOfKind(SyntaxKind.VariableDeclaration), ...source.getDescendantsOfKind(SyntaxKind.FunctionDeclaration)]) {
      const statement = Node.isVariableDeclaration(item) ? item.getVariableStatement() : item
      const ambient = source.isDeclarationFile() || statement?.hasDeclareKeyword()
        || !!item.getFirstAncestor(parent => Node.isModuleDeclaration(parent) && parent.hasDeclareKeyword())
      const name = item.getName()
      // A cache slot for the Prisma client is followed as a client.
      if (!ambient || !name || /PrismaClient/.test(item.getText())) continue
      names.set(name, (names.get(name) ?? new Set<Node>()).add(item))
    }
  }
  return names
}

function rawSql(node: Node): boolean {
  let text: string | undefined
  if (Node.isTaggedTemplateExpression(node)) {
    if (/\$(?:queryRaw|executeRaw)/.test(node.getTag().getText())) return false // Prisma's own, already an unknown
    text = node.getTemplate().getText().slice(1)
  } else if (Node.isCallExpression(node)) {
    if (/\$(?:queryRaw|executeRaw)|Error$/.test(node.getExpression().getText())) return false
    const first = node.getArguments()[0]
    if (first && (Node.isStringLiteral(first) || Node.isNoSubstitutionTemplateLiteral(first) || Node.isTemplateExpression(first))) text = first.getText().slice(1)
  }
  return text !== undefined && sql.test(text)
}

/**
 * Judges every node the safety sweep could reach, independently of the precise walk.
 * Create it once per scan: features share helpers, so each node is only judged once.
 */
export function foreignData(generated: ReadonlySet<string>, firestore = false, mongodb = false, sql = false, typeorm = false, mobile = false, sequelize = false, querybuilder = false) {
  const files = new Map<SourceFile, ReadonlyMap<string, Binding>>()
  const judged = new Map<Node, Verdict[]>()

  let ambient: ReadonlyMap<string, ReadonlySet<Node>> | undefined

  function bindingsIn(source: SourceFile) {
    let bindings = files.get(source)
    if (!bindings) files.set(source, bindings = fileBindings(source))
    return bindings
  }

  function packageVerdict(site: Node, specifier: string, name?: string): Verdict[] {
    if (readableDrizzle(specifier,name)) return []
    // Firebase app setup is only data-free in a Firestore app. Elsewhere it stays as it was.
    if (firestore && firestoreDataFree(specifier, name, site)) return []
    // `const { getFirestore } = require(...)`: judged by the names it takes.
    const taken = firestore && name === undefined ? requiredNames(site) : undefined
    if (taken?.length && taken.every(item => firestoreDataFree(specifier, item))) return []
    // Likewise MongoDB setup, models and handles in a MongoDB app: the reader follows them.
    if (mongodb && mongoDataFree(specifier, name, site)) return []
    const required = mongodb && name === undefined ? requiredNames(site) : undefined
    if (required?.length && required.every(item => mongoDataFree(specifier, item))) return []
    if (dataFree.test(specifier) || readableExport(specifier, name) || postgresFactory(specifier, name) || (typeorm && specifier === 'typeorm' && typeormDataFree(name)) || (typeorm && specifier === '@nestjs/typeorm' && name === 'InjectRepository') || (sequelize && (sequelizeDataFree(specifier, name) || sequelizeDriver(site))) || (querybuilder && queryDataFree(specifier, name)) || (sql && sqlModule(specifier) && (name === undefined || name === 'default' || name === '*' || !!sqlFactory(specifier, name))) || prismaModule(site, specifier, generated) || asset.test(specifier)) return []
    if (fileModule.test(specifier)) return [{ key: 'files', cause: 'sweep.outside', outside: true, reason: "Uses the file system, which Pabalu doesn't follow" }]
    if (mobile && phoneScreen.test(specifier)) return []
    const kept = mobile && phoneStorage[specifier]
    if (kept) return [{ key: 'phone:' + specifier, cause: 'sweep.outside', outside: true, reason: `Keeps data on this phone (${kept}), which Pabalu doesn't follow` }]
    if (mobile && specifier === 'axios') return [{ key: 'axios', cause: 'sweep.outside', outside: true, reason: "Uses axios to call another server, which Pabalu doesn't follow" }]
    return [opaque(specifier)]
  }

  /** Follows re-exports to the packages an imported name can come from. */
  function origins({ specifier, name, target }: Binding, site: Node, seen: Set<string>): Verdict[] {
    if (!target) return packageVerdict(site, specifier, name)
    const key = target.getFilePath() + '#' + name
    if (seen.has(key)) return []
    seen.add(key)
    const found: Verdict[] = []
    const follow = (next: Binding | undefined, at: Node) => { if (next) found.push(...origins(next, at, seen)) }
    const own = bindingsIn(target)
    for (const declaration of target.getExportDeclarations()) {
      if (declaration.isTypeOnly()) continue
      const from = declaration.getModuleSpecifierValue()
      const next = projectSource(declaration.getModuleSpecifierSourceFile())
      const namespace = declaration.getNamespaceExport()
      if (namespace) {
        if (from && (name === '*' || namespace.getName() === name)) follow({ specifier: from, target: next, name: '*' }, declaration)
      } else if (declaration.isNamespaceExport()) {
        if (from && name !== 'default' && (name === '*' || !declaredHere(target, name))) follow({ specifier: from, target: next, name }, declaration)
      } else {
        for (const item of declaration.getNamedExports()) {
          if (item.isTypeOnly() || (name !== '*' && (item.getAliasNode()?.getText() ?? item.getName()) !== name)) continue
          follow(from ? { specifier: from, target: next, name: item.getName() } : own.get(item.getName()), declaration)
        }
      }
    }
    if (name === 'default' || name === '*') {
      for (const assignment of target.getExportAssignments()) follow(own.get(assignment.getExpression().getText()), assignment)
    }
    return found
  }

  function identifierVerdicts(node: Node): Verdict[] {
    const text = node.getText(), parent = node.getParent()
    const binding = bindingsIn(node.getSourceFile()).get(text)
    const global = text === 'fetch' || opaqueGlobals.has(text)
    ambient ??= ambientNames(node.getProject())
    const declared = ambient.get(text)
    if ((!binding && !global && !declared && !loaders.has(text)) || inType(node)) return []
    const member = Node.isPropertyAccessExpression(parent) && parent.getNameNode() === node
    if (member && loaders.has(text) && parent.getExpression().getText() === 'process') return [opaque('process.' + text)]
    if (declared && !member && !binding) {
      // Its own declaration isn't a use.
      if ((Node.isVariableDeclaration(parent) || Node.isFunctionDeclaration(parent)) && parent.getNameNode() === node) return []
      const declarations = node.getSymbol()?.getDeclarations() ?? []
      if (declarations.length && declarations.every(item => declared.has(item))) return [opaque(text)]
    }
    if (binding && !member) {
      const symbol = Node.isShorthandPropertyAssignment(parent) ? parent.getValueSymbol() : node.getSymbol()
      // A local name can shadow an import. An unresolved one counts as the import.
      const declarations = symbol?.getDeclarations() ?? []
      const imported = !declarations.length
        || declarations.some(item => Node.isImportSpecifier(item) || Node.isImportClause(item) || Node.isNamespaceImport(item))
      if (imported) {
        const namespace = binding.name === '*' || (binding.specifier === 'pg' && binding.name === 'default')
        const key = namespace && (Node.isPropertyAccessExpression(parent) || Node.isElementAccessExpression(parent)) &&
          parent.getExpression() === node ? accessedKey(parent) : undefined
        return origins(key ? { ...binding, name: key } : binding, node, new Set())
      }
    }
    if (!global || (member && text !== 'fetch')) return []
    if (references(node).some(item => !item.getSourceFile().isDeclarationFile())) return []
    return text === 'fetch'
      ? [{ key: 'fetch', cause: 'sweep.outside', outside: true, reason: "Uses fetch, which Pabalu doesn't follow" }]
      : [opaque(text)]
  }

  function callVerdicts(node: Node): Verdict[] {
    if (!Node.isCallExpression(node) && !Node.isNewExpression(node)) return []
    const callee = node.getExpression()
    const target = callee.getText()
    if (target === 'Function' && references(callee).every(item => item.getSourceFile().isDeclarationFile())) return [opaque('new Function')]
    if (Node.isNewExpression(node)) return []
    if (envBinding(callee)) return [opaque('an environment binding')]
    if (target !== 'import' && target !== 'require') return []
    // An app can have its own function called require.
    if (target === 'require' && references(callee).some(item => !item.getSourceFile().isDeclarationFile())) return []
    const first = node.getArguments()[0]
    if (!first || !(Node.isStringLiteral(first) || Node.isNoSubstitutionTemplateLiteral(first))) {
      return [{ key: 'dynamic import', cause: 'code.unsupported', reason: "Loads code by a name Pabalu can't resolve. It may read or write data" }]
    }
    const specifier = first.getLiteralText()
    const project = node.getProject()
    for (const path of modulePaths(node, specifier)) {
      for (const suffix of ['', '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '/index.ts', '/index.tsx', '/index.js']) {
        const source = projectSource(project.getSourceFile((suffix ? path.replace(/\.[cm]?js$/, '') : path) + suffix))
        if (source) return origins({ specifier, target: source, name: '*' }, node, new Set())
      }
    }
    return packageVerdict(node, specifier)
  }

  function judge(node: Node): Verdict[] {
    if (Node.isIdentifier(node)) return identifierVerdicts(node)
    const found = callVerdicts(node)
    return rawSql(node) ? [...found, { key: 'sql', cause: 'sweep.raw-sql', reason: "Runs SQL directly, which Pabalu can't read. It may read or write data" }] : found
  }

  return () => {
    const found = new Map<string, { node: Node; reason: string; cause: Cause; outside: boolean }>()
    return {
      inspect(node: Node, sqlHandled = false) {
        if (!Node.isIdentifier(node) && !Node.isCallExpression(node) && !Node.isNewExpression(node)
          && !Node.isTaggedTemplateExpression(node)) return
        let verdicts = judged.get(node)
        if (!verdicts) judged.set(node, verdicts = judge(node))
        for (const { key, reason, cause, outside = false } of verdicts) if ((!sqlHandled || key !== 'sql') && !found.has(key)) found.set(key, { node, reason, cause, outside })
      },
      found: () => found.values(),
    }
  }
}
