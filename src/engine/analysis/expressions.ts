import { Node, SyntaxKind, ts, type Node as AstNode } from 'ts-morph'
import { accessedKey, functionNode, isWriteOperator, staticKey, unwrap } from '../project/syntax.js'
import { assign, identifier } from './bindings.js'
import type { Walker } from './walker.js'
import { empty, external, opaque, primitive, properties, settle, shape, truth, unknown, type Frame, type Value } from './values.js'

export function evaluate(walk: Walker, input: AstNode, frame: Frame, observe = false): Frame[] {
  if (frame.kind !== 'next') return [frame]
  return walk.visit(input, frame, () => expression(walk, input, frame, observe))
}

function expression(walk: Walker, input: AstNode, frame: Frame, observe: boolean): Frame[] {
  const node = unwrap(input)
  if (Node.isAsExpression(input) || Node.isTypeAssertion(input)) {
    return walk.eval(input.getExpression(), frame, observe).map(path => path.kind === 'next' && opaque(path.value)
      ? settle(path, { kind:'typed', node:input }) : path)
  }
  if (node !== input) return walk.eval(node, frame, observe)
  if (Node.isIdentifier(node)) return identifier(walk, node, frame)
  if (Node.isThisExpression(node)) return [settle(frame, frame.receiver ?? unknown)]
  if (Node.isTrueLiteral(node) || Node.isFalseLiteral(node)) return [settle(frame, primitive(Node.isTrueLiteral(node)))]
  if (Node.isNullLiteral(node)) return [settle(frame, primitive(null))]
  if (Node.isStringLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node) || Node.isNumericLiteral(node)) return [settle(frame, primitive(node.getLiteralValue()))]
  if (Node.isRegularExpressionLiteral(node) || Node.isBigIntLiteral(node)) return [settle(frame, external)]
  const fn = functionNode(node)
  if (fn) return [settle(frame, { kind:'fn', node:fn, closure:new Map(frame.env), receiver:Node.isArrowFunction(fn) ? frame.receiver : undefined })]
  if (Node.isClassExpression(node)) return [settle(frame, {kind:'class',node})]
  if (Node.isAwaitExpression(node)) return walk.eval(node.getExpression(), frame, true).map(path => walk.observe(path))
  if (Node.isConditionalExpression(node)) {
    return walk.eval(node.getCondition(), frame).flatMap(path => path.kind !== 'next' ? [path] :
      walk.branch(node.getCondition(), path, truth(path.value), yes => {
        walk.markDead(node.getWhenFalse())
        return walk.eval(node.getWhenTrue(), yes, observe)
      }, no => {
        walk.markDead(node.getWhenTrue())
        return walk.eval(node.getWhenFalse(), no, observe)
      }))
  }
  if (Node.isPropertyAccessExpression(node) || Node.isElementAccessExpression(node)) {
    const arg = Node.isElementAccessExpression(node) ? node.getArgumentExpression() : undefined
    return walk.eval(node.getExpression(), frame).flatMap(path => {
      if (path.kind !== 'next') return [path]
      const receiver = path.value
      if (node.hasQuestionDotToken() && receiver.kind === 'primitive' && receiver.value == null) {
        if (arg) walk.markDead(arg)
        return [settle(path, empty)]
      }
      const keys = arg ? walk.eval(arg, path) : [settle(path, empty)]
      return keys.flatMap(key => {
        if (key.kind !== 'next') return [key]
        const name = accessedKey(node) ?? (key.value.kind === 'primitive' && key.value.value != null ? String(key.value.value) : undefined)
        if (ts.isOptionalChain(node.compilerNode) && (receiver.kind === 'client' || receiver.kind === 'delegate')) {
          walk.report(node, 'Optional Prisma access may reach a database effect', key)
          return [settle(key, unknown)]
        }
        if (node.hasQuestionDotToken() && opaque(receiver)) {
          return walk.branch(node, key, undefined, yes => walk.member(receiver,name,node,yes), no => [settle(no, empty)])
        }
        return walk.member(receiver, name, node, key)
      })
    })
  }
  if (Node.isCallExpression(node) || Node.isNewExpression(node) || Node.isTaggedTemplateExpression(node)) {
    const tag = Node.isTaggedTemplateExpression(node)
    const target = tag ? node.getTag() : node.getExpression()
    if (target.getKind() === SyntaxKind.ImportKeyword) {
      walk.report(node, 'Dynamic import may reach module initialization or exported effects', frame)
      return [settle(frame, {kind:'promise',value:external})]
    }
    const args = tag ? [node.getTemplate()] : node.getArguments()
    return walk.eval(target, frame).flatMap(path => {
      if (path.kind !== 'next') return [path]
      const callee = path.value
      if (Node.isCallExpression(node) && ts.isOptionalChain(node.compilerNode) && callee.kind === 'primitive' && callee.value == null) {
        for (const arg of args) walk.markDead(arg)
        return [settle(path, empty)]
      }
      const run = (start: Frame) => walk.list(args,start).flatMap(item => {
        if (item.frame.kind !== 'next') return [item.frame]
        if (item.open) walk.report(node,'Unresolved spread arguments may reach additional effects',item.frame)
        return walk.invoke(callee, item.values, node, item.frame, observe, undefined, Node.isNewExpression(node))
      })
      if (Node.isCallExpression(node) && node.hasQuestionDotToken() && opaque(callee)) {
        return walk.branch(node,path,undefined,run,no => [settle(no,empty)])
      }
      return run(path)
    })
  }
  if (Node.isBinaryExpression(node)) return binary(walk, node, frame, observe)
  if (Node.isObjectLiteralExpression(node)) return object(walk, node, frame)
  if (Node.isArrayLiteralExpression(node)) return walk.list(node.getElements(), frame).map(item => item.frame.kind === 'next'
    ? settle(item.frame,{kind:'array',entries:item.values,open:item.open}) : item.frame)
  if (Node.isOmittedExpression(node)) return [settle(frame, empty)]
  if (Node.isTemplateExpression(node)) {
    return walk.list(node.getTemplateSpans().map(span => span.getExpression()), frame).map(item =>
      item.frame.kind === 'next' ? settle(item.frame,external) : item.frame)
  }
  if (Node.isPrefixUnaryExpression(node) || Node.isPostfixUnaryExpression(node)) {
    return walk.eval(node.getOperand(),frame).flatMap(path => {
      if (path.kind !== 'next') return [path]
      const value = path.value
      const op = node.getOperatorToken()
      if (op === SyntaxKind.ExclamationToken) {
        const condition = truth(value)
        return [settle(path, condition === undefined ? unknown : primitive(!condition))]
      }
      if (op === SyntaxKind.PlusPlusToken || op === SyntaxKind.MinusMinusToken) {
        const changed = value.kind === 'primitive' ? primitive(Number(value.value) + (op === SyntaxKind.PlusPlusToken ? 1 : -1)) : unknown
        return assign(walk,node.getOperand(),changed,path).map(end => Node.isPostfixUnaryExpression(node) && end.kind === 'next' ? settle(end,value) : end)
      }
      return [settle(path,value.kind === 'primitive' ? primitive(op === SyntaxKind.MinusToken ? -Number(value.value) : Number(value.value)) : unknown)]
    })
  }
  if (Node.isDeleteExpression(node)) return assign(walk,node.getExpression(),empty,frame).map(path => path.kind === 'next' ? settle(path,primitive(true)) : path)
  if (Node.isTypeOfExpression(node) || Node.isVoidExpression(node)) return walk.eval(node.getExpression(),frame).map(path =>
    path.kind === 'next' ? settle(path, Node.isVoidExpression(node) ? empty : path.value.kind === 'primitive' ? primitive(typeof path.value.value) : unknown) : path)
  if (Node.isJsxElement(node) || Node.isJsxSelfClosingElement(node) || Node.isJsxFragment(node)) {
    let paths = [frame]
    node.forEachDescendant((child,traversal) => {
      if (!Node.isJsxExpression(child)) return
      traversal.skip()
      const expr = child.getExpression()
      if (expr) paths = paths.flatMap(path => walk.eval(expr,path))
    })
    return paths.map(path => path.kind === 'next' ? settle(path,external) : path)
  }
  walk.report(node,'Unsupported expression may reach a Prisma effect',frame)
  return [settle(frame,unknown)]
}

const and = new Set([SyntaxKind.AmpersandAmpersandToken,SyntaxKind.AmpersandAmpersandEqualsToken])
const or = new Set([SyntaxKind.BarBarToken,SyntaxKind.BarBarEqualsToken])
const coalesce = new Set([SyntaxKind.QuestionQuestionToken,SyntaxKind.QuestionQuestionEqualsToken])

function binary(walk: Walker, node: import('ts-morph').BinaryExpression, frame: Frame, observe: boolean): Frame[] {
  const left = node.getLeft(), right = node.getRight(), op = node.getOperatorToken().getKind()
  if (op === SyntaxKind.EqualsToken) return walk.eval(right,frame,observe).flatMap(path =>
    path.kind === 'next' ? assign(walk,left,path.value,path) : [path])
  return walk.eval(left,frame).flatMap(path => {
    if (path.kind !== 'next') return [path]
    const initial = path.value
    if (and.has(op) || or.has(op) || coalesce.has(op)) {
      let condition: boolean | undefined
      if (coalesce.has(op)) condition = initial.kind === 'primitive' ? initial.value != null : initial.kind === 'cache' ? false : opaque(initial) ? undefined : true
      else condition = initial.kind === 'cache' ? false : truth(initial)
      const next = (p: Frame) => walk.eval(right,p,observe).flatMap(result =>
        result.kind === 'next' && isWriteOperator(op) ? assign(walk,left,result.value,result) : [result])
      const skip = (p: Frame) => {
        walk.markDead(right)
        return [settle(p,initial)]
      }
      return walk.branch(left,path,condition,and.has(op) ? next : skip,and.has(op) ? skip : next)
    }
    return walk.eval(right,path,observe).flatMap(result => {
      if (result.kind !== 'next' || op === SyntaxKind.CommaToken) return [result]
      const value = operation(op,initial,result.value)
      return isWriteOperator(op) ? assign(walk,left,value,result) : [settle(result,value)]
    })
  })
}

function operation(op: SyntaxKind, left: Value, right: Value): Value {
  if (left.kind !== 'primitive' || right.kind !== 'primitive') return unknown
  const a = left.value, b = right.value
  switch (op) {
    case SyntaxKind.EqualsEqualsEqualsToken: return primitive(a === b)
    case SyntaxKind.ExclamationEqualsEqualsToken: return primitive(a !== b)
    case SyntaxKind.PlusEqualsToken:
    case SyntaxKind.PlusToken: return primitive(typeof a === 'string' || typeof b === 'string' ? String(a) + String(b) : Number(a) + Number(b))
    case SyntaxKind.MinusEqualsToken:
    case SyntaxKind.MinusToken: return primitive(Number(a) - Number(b))
    case SyntaxKind.LessThanToken: return primitive(typeof a === 'string' && typeof b === 'string' ? a < b : Number(a) < Number(b))
    case SyntaxKind.LessThanEqualsToken: return primitive(typeof a === 'string' && typeof b === 'string' ? a <= b : Number(a) <= Number(b))
    case SyntaxKind.GreaterThanToken: return primitive(typeof a === 'string' && typeof b === 'string' ? a > b : Number(a) > Number(b))
    case SyntaxKind.GreaterThanEqualsToken: return primitive(typeof a === 'string' && typeof b === 'string' ? a >= b : Number(a) >= Number(b))
    default: return unknown
  }
}

function object(walk: Walker, node: import('ts-morph').ObjectLiteralExpression, frame: Frame): Frame[] {
  let paths = [settle(frame,{kind:'object',props:new Map(),setters:new Map()})]
  for (const prop of node.getProperties()) {
    paths = walk.limit(prop, paths.flatMap(path => {
      if (path.kind !== 'next' || path.value.kind !== 'object') return [path]
      const receiver = path.value
      if (Node.isSpreadAssignment(prop)) {
        return walk.eval(prop.getExpression(),path).map(result => {
          if (result.kind !== 'next') return result
          const fields = shape(result.value,result)
          const closed = fields || (result.value.kind === 'primitive' && typeof result.value.value !== 'string')
          const inherited = closed ? properties(receiver,result) : new Map([...properties(receiver,result)].map(([key]) => [key,unknown]))
          return settle(result,{ ...receiver, open:receiver.open || !closed, props:new Map([...inherited,...(fields ?? [])]) })
        })
      }
      const nameNode = prop.getNameNode()
      const input = Node.isComputedPropertyName(nameNode) ? walk.eval(nameNode.getExpression(),path) : [settle(path,empty)]
      return input.flatMap(key => {
        if (key.kind !== 'next') return [key]
        const name = staticKey(nameNode) ?? (key.value.kind === 'primitive' && key.value.value != null ? String(key.value.value) : undefined)
        const init = Node.isPropertyAssignment(prop) ? prop.getInitializer() : Node.isShorthandPropertyAssignment(prop) ? prop.getNameNode() : prop
        const values = init ? walk.eval(init,key) : [settle(key,empty)]
        return values.map(value => {
          if (value.kind !== 'next') return value
          if (name === undefined) return settle(value,{...receiver,open:true})
          if (Node.isSetAccessorDeclaration(prop)) return settle(value,{...receiver,setters:new Map(receiver.setters).set(name,value.value)})
          return settle(value,{...receiver,props:new Map(properties(receiver,value)).set(name,value.value)})
        })
      })
    }))
  }
  return paths
}
