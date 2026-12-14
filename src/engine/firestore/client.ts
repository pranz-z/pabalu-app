import { Node } from 'ts-morph'
import { unwrap } from '../project/syntax.js'
import { importedFactory } from '../project/supabase.js'
import { appModules, moduleSite, requireSite } from './modules.js'
import { webModules } from './collections.js'

const handleModules = new Set([...webModules, 'firebase-admin/firestore'])
const classModules = new Set(['@google-cloud/firestore', 'firebase-admin/firestore'])

/** Calls and constructors that give the Firestore database handle. */
export function firestoreFactory(module?: string, name?: string, construct = false): boolean {
  if (!module || !name) return false
  if (construct) return classModules.has(module) && name === 'Firestore'
  if (module === '@react-native-firebase/firestore' && name === 'default') return true
  return (handleModules.has(module) && (name === 'getFirestore' || name === 'initializeFirestore')) || (module === 'firebase-admin' && name === 'firestore')
}

// Values that only build data, references or queries. None of them reads or writes on its own.
const builders = /^(?:serverTimestamp|increment|arrayUnion|arrayRemove|deleteField|Timestamp|FieldValue|FieldPath|GeoPoint|documentId|where|orderBy|limit|limitToLast|startAt|startAfter|endAt|endBefore|and|or|query|collection|doc|collectionGroup|getFirestore|initializeFirestore|Firestore|Filter|AggregateField|count|sum|average)$/
// Calls the walker reads as Firestore effects, so they aren't unknown packages either.
const runners = /^(?:getDoc|getDocs|getDocFromServer|getDocsFromServer|getDocFromCache|getDocsFromCache|getCountFromServer|getAggregateFromServer|getCount|getAggregate|onSnapshot|addDoc|setDoc|updateDoc|deleteDoc|runTransaction|writeBatch)$/
const appSetup = /^(?:initializeApp|getApps|getApp|cert|applicationDefault)$/
const adminRoot = /^(?:initializeApp|apps|app|credential|firestore)$/

/** Firestore names that can't read or write data by themselves, or whose reads and writes the walker records, and Firebase app setup. */
export function firestoreDataFree(module: string, name?: string, site?: Node): boolean {
  if (module === '@react-native-firebase/firestore' && name === 'default') return true
  if (webModules.has(module)) return !!name && (builders.test(name) || runners.test(name))
  if (classModules.has(module)) return !!name && builders.test(name)
  if (appModules.has(module)) return !!name && appSetup.test(name)
  if (module !== 'firebase-admin') return false
  if (name && name !== 'default' && name !== '*') return adminRoot.test(name)
  // `admin.initializeApp(...)` through the default import: judge by the member it reads.
  const parent = site?.getParent()
  return !!parent && Node.isPropertyAccessExpression(parent) && parent.getExpression() === site && adminRoot.test(parent.getName())
}

/** A call that makes the Firestore handle, through imports and re-exports. */
export function firestoreFactoryCall(node: Node): boolean {
  if (!Node.isCallExpression(node) && !Node.isNewExpression(node)) return false
  const construct = Node.isNewExpression(node)
  const callee = unwrap(node.getExpression())
  if (importedFactory(callee, (module, name) => firestoreFactory(module, name, construct))) return true
  const required = requireSite(callee)
  if (required && firestoreFactory(required.module, required.name, construct)) return true
  if (construct || !Node.isPropertyAccessExpression(callee) || callee.getName() !== 'firestore') return false
  const base = moduleSite(unwrap(callee.getExpression()))
  return base?.module === 'firebase-admin' && (base.name === 'default' || base.name === '*')
}
