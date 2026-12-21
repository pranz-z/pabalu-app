import { Node, SyntaxKind, type Project } from 'ts-morph'
import type { StackDetection } from '../../shared/index.js'
import { postgresMigration, supabaseSql } from '../supabase/files.js'
import { location } from './compiler.js'
import { supabaseModule } from './supabase.js'
import { swiftApp, swiftIgnored } from '../swift/index.js'
import { firebasePaths } from '../firestore/rules.js'
import { queryModule } from '../querybuilder/modules.js'

type Id = StackDetection['id']
type Evidence = StackDetection['evidence'][number]

export function postgresFactory(module?: string, name?: string, construct?: boolean) {
  if (module !== 'pg' && module !== '@neondatabase/serverless') return
  if ((name === 'Pool' || name === 'Client') && construct !== false) return name
  if (module === '@neondatabase/serverless' && name === 'neon' && construct !== true) return 'neon'
}

/** Firestore's own modules. `firebase` alone is not Firestore: many apps use it only for Auth or Hosting. */
export function firestoreModule(name: string) {
  return name === 'firebase/firestore' || name === 'firebase/firestore/lite' || name === 'firebase-admin/firestore' || name === '@google-cloud/firestore' || name === '@react-native-firebase/firestore'
}

/** The two packages that exist only to talk to MongoDB. */
export function mongoModule(name: string): 'mongoose' | 'mongodb' | undefined {
  return name === 'mongoose' || name === 'mongodb' ? name : undefined
}

export type SqlStyle = 'callback' | 'promise' | 'sync'

/** TypeORM: `new DataSource()` and the older connection functions. */
export function typeormFactory(module?: string, name?: string, construct?: boolean): 'source' | 'connection' | undefined {
  if (module !== 'typeorm') return
  if (name === 'DataSource' && construct !== false) return 'source'
  if ((name === 'createConnection' || name === 'createConnections') && construct !== true) return 'connection'
  if ((name === 'getConnection' || name === 'getManager') && construct !== true) return 'source'
}

/** Find operators and other data-free helpers from `typeorm`. */
export function typeormHelper(name?: string) {
  return !!name && /^(?:In|Like|ILike|Not|IsNull|Between|LessThan|MoreThan|LessThanOrEqual|MoreThanOrEqual|Equal|Any|And|Or|ArrayContains|ArrayContainedBy|ArrayOverlap|JsonContains|Raw)$/.test(name) && name !== 'Raw'
}

/** Decorators, find operators, types and the factories of `typeorm`: none of them reads or writes data by itself. */
export function typeormDataFree(name?: string) {
  return name === undefined || name === 'default' || name === '*' || !!typeormFactory('typeorm', name) || typeormHelper(name) ||
    /^(?:Entity|Column|PrimaryGeneratedColumn|PrimaryColumn|CreateDateColumn|UpdateDateColumn|DeleteDateColumn|VersionColumn|ObjectIdColumn|Generated|OneToMany|ManyToOne|OneToOne|ManyToMany|JoinColumn|JoinTable|Index|Unique|Check|Exclusion|RelationId|Tree|TreeChildren|TreeParent|Repository|EntityManager|EntitySchema|FindOptionsWhere|FindOptionsOrder|FindManyOptions|FindOneOptions|DeepPartial|ObjectLiteral|Relation|DataSourceOptions)$/.test(name)
}

/** The packages that talk plain SQL to MySQL or SQLite. */
export function sqlModule(name: string): 'mysql' | 'sqlite' | undefined {
  if (name === 'mysql2' || name === 'mysql2/promise' || name === '@planetscale/database') return 'mysql'
  if (name === 'better-sqlite3' || name === 'sqlite3' || name === 'sqlite' || name === '@libsql/client' || name.startsWith('@libsql/client/')) return 'sqlite'
}

/** The calls that make a client, with the way each package answers. `opens: 'promise'` is for factories that give a promise of the client. */
export function sqlFactory(module?: string, name?: string, construct?: boolean): { dialect: 'mysql' | 'sqlite'; style: SqlStyle; opens?: 'promise' } | 'verbose' | undefined {
  if (!module) return
  if (module === 'mysql2' && (name === 'createConnection' || name === 'createPool') && construct !== true) return { dialect: 'mysql', style: 'callback' }
  if (module === 'mysql2/promise' && name === 'createPool' && construct !== true) return { dialect: 'mysql', style: 'promise' }
  if (module === 'mysql2/promise' && name === 'createConnection' && construct !== true) return { dialect: 'mysql', style: 'promise', opens: 'promise' }
  if (module === '@planetscale/database' && ((name === 'connect' && construct !== true) || (name === 'Client' && construct !== false))) return { dialect: 'mysql', style: 'promise' }
  if (module === 'better-sqlite3' && (name === 'default' || name === 'Database') && construct !== false) return { dialect: 'sqlite', style: 'sync' }
  if (module === 'sqlite3' && name === 'Database' && construct !== false) return { dialect: 'sqlite', style: 'callback' }
  if (module === 'sqlite3' && name === 'verbose') return 'verbose'
  if (module === 'sqlite' && name === 'open') return { dialect: 'sqlite', style: 'promise', opens: 'promise' }
  if ((module === '@libsql/client' || module.startsWith('@libsql/client/')) && name === 'createClient' && construct !== true) return { dialect: 'sqlite', style: 'promise' }
}

export function drizzleModule(name: string) {
  return name === 'drizzle-orm' || name.startsWith('drizzle-orm/')
}

function packageStack(name: string): Id | undefined {
  if (drizzleModule(name)) return 'drizzle'
  if (firestoreModule(name)) return 'firestore'
  if (mongoModule(name)) return 'mongodb'
  if (sqlModule(name)) return sqlModule(name)
  if (name === 'typeorm') return 'typeorm'
  if (name === 'sequelize' || name === 'sequelize-typescript' || name === '@sequelize/core') return 'sequelize'
  if (queryModule(name)) return queryModule(name)
  if (name === 'next' || name.startsWith('next/')) return 'nextjs'
  if (name === 'prisma' || name === '@prisma/client' || name.startsWith('@prisma/client/')) return 'prisma'
  if (supabaseModule(name)) return 'supabase'
  if (name === 'pg') return 'pg'
  if (name === '@neondatabase/serverless') return 'neon'
  if (name === 'express') return 'express'
  if (name === 'fastify') return 'fastify'
  if (name === '@trpc/server') return 'trpc'
  if (name === 'koa' || name === '@koa/router' || name === 'koa-router') return 'koa'
  if (name === '@nestjs/core') return 'nestjs'
}

const knexMigration = /\.schema\s*\.\s*(?:createTable|createTableIfNotExists|alterTable|table)\s*\(\s*['"`][^'"`]+['"`]\s*,\s*(?:async\s+)?(?:function\b|\(?\s*\w*\s*\)?\s*=>)/

export function detectStack(files: ReadonlyMap<string, string>, project: Project): StackDetection[] {
  const found = new Map<Id, Evidence[]>()
  function add(id: Id | undefined, evidence: Evidence) {
    if (!id) return
    const list = found.get(id) ?? []
    // Keep a bounded sample of each kind in scan results.
    if (list.filter(item => item.kind === evidence.kind).length >= 4) return
    if (!list.some(item => item.file === evidence.file && item.line === evidence.line && item.kind === evidence.kind && item.detail === evidence.detail)) {
      list.push(evidence)
      found.set(id, list)
    }
  }

  const dependencies = new Set<string>()
  try {
    const manifest = JSON.parse(files.get('package.json') ?? '{}')
    for (const section of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      for (const name of Object.keys(manifest?.[section] ?? {})) {
        dependencies.add(name)
        add(name === 'drizzle-kit' ? 'drizzle' : packageStack(name), { file: 'package.json', line: 1, kind: 'dependency', detail: name })
      }
    }
  } catch {
    // A broken manifest leaves the source and schema evidence available.
  }
  // The packages of a monorepo that the scan reaches declare their own dependencies.
  for (const [file, text] of files) {
    if (!file.endsWith('/package.json')) continue
    try {
      const manifest = JSON.parse(text)
      for (const section of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
        for (const name of Object.keys(manifest?.[section] ?? {})) add(name === 'drizzle-kit' ? 'drizzle' : packageStack(name), { file, line: 1, kind: 'dependency', detail: name })
      }
    } catch {
      // A broken manifest leaves the source evidence available.
    }
  }
  try {
    const composer = JSON.parse(files.get('composer.json') ?? '{}')
    if (Object.hasOwn(composer?.require ?? {}, 'laravel/framework')) {
      add('laravel', { file:'composer.json', line:1, kind:'dependency', detail:'laravel/framework' })
    }
  } catch {
    // Invalid Composer files provide no dependency evidence.
  }
  // A Flutter app declares the Flutter SDK in its pubspec.
  const pubspec = files.get('pubspec.yaml')
  const sdk = pubspec && /^\s{2}flutter:\s*\r?\n\s{4}sdk:\s*flutter\b/m.exec(pubspec)
  if (pubspec && sdk) add('flutter', { file: 'pubspec.yaml', line: pubspec.slice(0, sdk.index).split('\n').length, kind: 'dependency', detail: 'flutter' })
  // A Swift app is a SwiftUI app: a file that imports SwiftUI and defines an App or a View.
  for (const [path, text] of files) {
    if (!/\.swift$/i.test(path) || swiftIgnored(path)) continue
    const hit = swiftApp(text)
    if (hit) { add('swift', { file: path, line: text.slice(0, hit.index).split('\n').length + (hit[0].startsWith('\n') ? 1 : 0), kind: 'import', detail: 'SwiftUI' }); break }
  }
  // A web app can carry React Native packages, so only a project without Next.js counts.
  if (!found.has('nextjs')) {
    for (const [id, name] of [['react-native', 'react-native'], ['expo', 'expo']] as const) {
      if (dependencies.has(name)) add(id, { file: 'package.json', line: 1, kind: 'dependency', detail: name })
    }
  }
  for (const source of project.getSourceFiles()) {
    for (const item of [...source.getImportDeclarations(), ...source.getExportDeclarations()]) {
      const module = item.getModuleSpecifierValue()
      if (module && !item.isTypeOnly()) add(packageStack(module), { ...location(item), kind: 'import', detail: module })
    }
    // `admin.firestore()` on the `firebase-admin` default or namespace import is Firestore; the package alone is not.
    const admin = new Set(source.getImportDeclarations().filter(item => item.getModuleSpecifierValue() === 'firebase-admin' && !item.isTypeOnly())
      .flatMap(item => [item.getDefaultImport()?.getText(), item.getNamespaceImport()?.getText()]).filter((name): name is string => !!name))
    if (admin.size) for (const access of source.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
      const call = access.getParent()
      if (access.getName() === 'firestore' && admin.has(access.getExpression().getText()) && Node.isCallExpression(call) && call.getExpression() === access) {
        add('firestore', { ...location(call), kind: 'import', detail: 'firebase-admin' })
      }
    }
  }
  const firestoreFiles = firebasePaths(files)
  for (const file of files.keys()) {
    const at = { file, line: 1, detail: file }
    if (/^drizzle\.config\.(?:ts|js|mjs|cjs)$/.test(file)) add('drizzle', { ...at, kind: 'config' })
    if (/^next\.config\.[cm]?[jt]s$/i.test(file)) add('nextjs', { ...at, kind: 'config' })
    if (file.endsWith('.prisma')) add('prisma', { ...at, kind: 'schema' })
    // The rules and index files the Firestore reader reads: at the root, or where `firebase.json` says.
    if (file === firestoreFiles.rules) add('firestore', { ...at, kind: 'schema' })
    if (file === firestoreFiles.indexes) add('firestore', { ...at, kind: 'config' })
    if (supabaseSql(file)) add('supabase', { ...at, kind: 'schema' })
    // A Knex migration (`exports.up = knex => knex.schema.createTable('t', t => …)`) is Knex even when only a wrapper package is listed.
    if (/(?:^|\/)migrations\/[^/]+\.[cm]?[jt]s$/.test(file)) {
      const text = files.get(file) ?? ''
      const hit = knexMigration.exec(text)
      if (hit && /\b(?:exports\.up|export\s+(?:async\s+)?function\s+up|up\s*[:=])/.test(text)) add('knex', { file, line: text.slice(0, hit.index).split('\n').length, kind: 'schema', detail: file })
    }
    if (postgresMigration.test(file)) {
      for (const id of ['pg', 'neon'] as const) if (found.has(id)) add(id, { ...at, kind: 'schema' })
    }
  }
  // Drizzle reads MySQL and SQLite itself, so its project keeps that reader.
  if (found.has('drizzle')) { found.delete('mysql'); found.delete('sqlite') }
  return (['nextjs', 'prisma', 'supabase', 'pg', 'neon', 'drizzle', 'firestore', 'mongodb', 'typeorm', 'sequelize', 'knex', 'kysely', 'mysql', 'sqlite', 'laravel', 'express', 'fastify', 'koa', 'trpc', 'nestjs', 'react-native', 'expo', 'flutter', 'swift'] as const).flatMap(id => {
    const evidence = found.get(id)
    return evidence ? [{ id, evidence }] : []
  })
}
