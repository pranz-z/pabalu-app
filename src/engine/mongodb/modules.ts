import { Node } from 'ts-morph'
import { mongoModule } from '../project/stack.js'
import { importSite, strip } from '../project/syntax.js'
import { requireSite } from '../firestore/modules.js'

/** An import of `mongoose` or `mongodb`, or a `require` of one. */
export function mongoSite(node: Node): { module: 'mongoose' | 'mongodb'; name: string } | undefined {
  const site = importSite(node) ?? requireSite(node)
  const module = site && mongoModule(site.module)
  return module && site ? { module, name: site.name } : undefined
}

/** The `mongoose` package itself: its default or namespace import, or a whole-module `require`. */
export function mongooseRoot(node: Node): boolean {
  const site = mongoSite(strip(node))
  return site?.module === 'mongoose' && (site.name === 'default' || site.name === '*')
}

/** A Mongoose connection: `mongoose.connection`, or the named `connection` import. */
export function mongooseConnection(node: Node): boolean {
  const value = strip(node)
  if (Node.isPropertyAccessExpression(value) && value.getName() === 'connection') return mongooseRoot(value.getExpression())
  const site = mongoSite(value)
  return site?.module === 'mongoose' && site.name === 'connection'
}

/** A name exported by `mongoose`, reached directly (`Schema`) or through the package (`mongoose.Schema`). */
export function mongooseName(node: Node, name: string): boolean {
  const value = strip(node)
  if (Node.isPropertyAccessExpression(value) && value.getName() === name && mongooseRoot(value.getExpression())) return true
  const site = mongoSite(value)
  return site?.module === 'mongoose' && site.name === name
}

const mongooseSetup = /^(?:Schema|SchemaTypes|Types|model|models|connect|connection|set|disconnect|isValidObjectId|isObjectIdOrHexString|startSession|Error)$/
const driverSetup = /^(?:MongoClient|ObjectId|Decimal128|Long|Binary|UUID|Timestamp|Int32|Double|ServerApiVersion)$/

/**
 * Names from `mongoose` and `mongodb` that only build values or set up the connection, or that the MongoDB reader follows
 * (models, connections, clients). Through the package (`mongoose.connect`), judged by the member read.
 */
export function mongoDataFree(module: string, name?: string, site?: Node): boolean {
  const known = module === 'mongoose' ? mongooseSetup : module === 'mongodb' ? driverSetup : undefined
  if (!known) return false
  if (name && name !== 'default' && name !== '*') return known.test(name)
  const parent = site?.getParent()
  // `const mongoose = require('mongoose')` binds the package like an import; each use of the name is judged where it is used.
  if (parent && Node.isVariableDeclaration(parent) && parent.getInitializer() === site && Node.isIdentifier(parent.getNameNode())) return true
  return !!parent && Node.isPropertyAccessExpression(parent) && parent.getExpression() === site && known.test(parent.getName())
}
