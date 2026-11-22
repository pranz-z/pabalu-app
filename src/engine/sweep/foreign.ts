import { Node, type SourceFile } from 'ts-morph'
import { importSite } from '../project/syntax.js'

// The engine reads Prisma and nothing else. These are data layers it must never report as "no database effects".
const dataPackages = new RegExp('^(?:' + [
  '@supabase/', '@neondatabase/', '@vercel/postgres', '@vercel/kv', '@vercel/edge-config', 'drizzle-orm', 'kysely', 'knex$', 'typeorm', 'sequelize', '@mikro-orm/',
  'objection$', 'slonik', 'massive$', 'pg$', 'pg-pool$', 'pg-promise$', 'postgres$', 'postgres/', '@electric-sql/pglite', 'mysql$', 'mysql2', 'mariadb$', 'mssql$', 'oracledb$',
  'sqlite$', 'sqlite3$', 'better-sqlite3', '(?:node:|bun:)sqlite$', '@libsql/', '@planetscale/database', '@tidbcloud/serverless', '@duckdb/', 'duckdb',
  'mongodb$', 'mongoose$', 'redis$', '@redis/', 'ioredis$', '@upstash/redis', '@upstash/vector', 'firebase/(?:firestore|database|data-connect)', 'firebase-admin',
  '@firebase/(?:firestore|database)', '@google-cloud/(?:firestore|bigquery|spanner|datastore)', '@aws-sdk/(?:client-dynamodb|lib-dynamodb|client-rds-data)', '@azure/cosmos',
  'convex', '@convex-dev/', '@instantdb/', 'pocketbase$', 'appwrite$', 'node-appwrite$', '@sanity/client', '@pinecone-database/', '@elastic/elasticsearch',
  '@clickhouse/client', 'neo4j-driver', 'cassandra-driver', 'surrealdb', 'edgedb$', 'gel$', '@xata.io/', '@payloadcms/db-', '@zenstackhq/',
].join('|') + ')')

// Case-sensitive, so a sentence like "Select a date from the list" isn't taken for SQL.
const sql = /^\s*(?:(?:select|SELECT)\s+[\w*"'([][\s\S]*?\s(?:from|FROM)\s|(?:insert|INSERT)\s+(?:into|INTO)\s|(?:update|UPDATE)\s+["\w.]+\s+(?:set|SET)\s|(?:delete|DELETE)\s+(?:from|FROM)\s|(?:merge|MERGE)\s+(?:into|INTO)\s)/

export const noSchemaReason = "No Prisma schema was found, so database effects can't be checked. Pabalu reads Prisma only"

/** Looking up a symbol is slow, and only a name this file imports from a data package can be a use of one. */
function dataImports(source: SourceFile) {
  const names = new Set<string>()
  for (const declaration of source.getImportDeclarations()) {
    if (declaration.isTypeOnly() || !dataPackages.test(declaration.getModuleSpecifierValue())) continue
    const named = [declaration.getDefaultImport(), declaration.getNamespaceImport(),
      ...declaration.getNamedImports().filter(item => !item.isTypeOnly()).map(item => item.getAliasNode() ?? item.getNameNode())]
    for (const name of named) if (name) names.add(name.getText())
  }
  return names
}

function packageUse(node: Node, importedNames: (source: SourceFile) => ReadonlySet<string>): string | undefined {
  if (Node.isIdentifier(node)) return importedNames(node.getSourceFile()).has(node.getText()) ? importSite(node)?.module : undefined
  if (!Node.isCallExpression(node)) return
  const target = node.getExpression().getText()
  const first = node.getArguments()[0]
  if ((target === 'import' || target === 'require') && first && Node.isStringLiteral(first)) return first.getLiteralText()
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
 * Collects data access outside Prisma from every node the safety sweep could reach. It makes no decision
 * about whether a call is harmless: touching a data package is enough for an unknown.
 * Create it once per scan: features share helpers, so each node is only judged once.
 */
export function foreignData() {
  const files = new Map<SourceFile, ReadonlySet<string>>()
  const judged = new Map<Node, { key: string; reason: string } | null>()
  function importedNames(source: SourceFile) {
    let names = files.get(source)
    if (!names) files.set(source, names = dataImports(source))
    return names
  }
  function judge(node: Node) {
    const module = packageUse(node, importedNames)
    if (module && dataPackages.test(module)) return { key: module, reason: `Uses ${module}, which Pabalu can't read. It may read or write data` }
    if (rawSql(node)) return { key: 'sql', reason: "Runs SQL directly, which Pabalu can't read. It may read or write data" }
    return null
  }
  return () => {
    const found = new Map<string, { node: Node; reason: string }>()
    return {
      inspect(node: Node) {
        if (!Node.isIdentifier(node) && !Node.isCallExpression(node) && !Node.isTaggedTemplateExpression(node)) return
        let verdict = judged.get(node)
        if (verdict === undefined) judged.set(node, verdict = judge(node))
        if (verdict && !found.has(verdict.key)) found.set(verdict.key, { node, reason: verdict.reason })
      },
      found: () => found.values(),
    }
  }
}
