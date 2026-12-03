import { Node } from 'ts-morph'
import { firestoreModule } from '../project/stack.js'
import { importSite, references, unwrap } from '../project/syntax.js'

export const appModules = new Set(['firebase/app', 'firebase-admin/app'])

/** The package a `require('<package>')` call loads, unless the app has its own `require`. */
function requireCall(node: Node): string | undefined {
  const call = unwrap(node)
  if (!Node.isCallExpression(call)) return
  const callee = call.getExpression()
  if (!Node.isIdentifier(callee) || callee.getText() !== 'require') return
  if (references(callee).some(item => !item.getSourceFile().isDeclarationFile())) return
  const [argument] = call.getArguments()
  return argument && (Node.isStringLiteral(argument) || Node.isNoSubstitutionTemplateLiteral(argument)) ? argument.getLiteralText() : undefined
}

/** What a name loaded with `require` stands for: `const { getFirestore } = require('firebase-admin/firestore')`, or a whole module. */
export function requireSite(node: Node): { module: string; name: string } | undefined {
  if (Node.isPropertyAccessExpression(node)) {
    const base = requireSite(unwrap(node.getExpression()))
    return base?.name === '*' ? { ...base, name: node.getName() } : undefined
  }
  if (!Node.isIdentifier(node)) return
  for (const declaration of node.getSymbol()?.getDeclarations() ?? []) {
    const pattern = declaration.getParent(), variable = pattern?.getParent()
    if (Node.isBindingElement(declaration) && Node.isObjectBindingPattern(pattern) && Node.isVariableDeclaration(variable)) {
      const init = variable.getInitializer(), module = init && requireCall(init)
      if (module) return { module, name: declaration.getPropertyNameNode()?.getText() ?? declaration.getName() }
    }
    if (Node.isVariableDeclaration(declaration) && Node.isIdentifier(declaration.getNameNode())) {
      const init = declaration.getInitializer(), module = init && requireCall(init)
      if (module) return { module, name: '*' }
    }
  }
}

/** Firestore and Firebase packages, the only ones whose `require` the Firestore reader follows. */
export const firebasePackage = (module: string) => firestoreModule(module) || module === 'firebase-admin' || appModules.has(module)

/** An import, or a `require` of a Firebase package. */
export function moduleSite(node: Node): { module: string; name: string } | undefined {
  const imported = importSite(node)
  if (imported) return imported
  const required = requireSite(node)
  return required && firebasePackage(required.module) ? required : undefined
}

/** The names a `const { a, b } = require(...)` call takes from its package. */
export function requiredNames(call: Node): string[] | undefined {
  const variable = call.getParent()
  if (!Node.isVariableDeclaration(variable)) return
  const pattern = variable.getNameNode()
  if (!Node.isObjectBindingPattern(pattern)) return
  return pattern.getElements().map(element => element.getPropertyNameNode()?.getText() ?? element.getName())
}
