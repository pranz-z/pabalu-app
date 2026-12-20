import { required } from './require.js'
import { Node, SyntaxKind, ts, type Node as AstNode } from 'ts-morph'
import { accessedKey, functionNode, isWriteOperator, staticKey, unwrap } from '../project/syntax.js'
import { joinValues } from './join.js'
import { assign, functionValue, identifier } from './bindings.js'
import { buildJsx, jsxText } from './render.js'
import { hasBuiltinErrorBase } from './invocations.js'
import type { Walker } from './walker.js'
import { alternatives, data, empty, external, nullish, opaque, primitive, promise, properties, settle, shape, truth, unknown, type Frame, type Value } from './values.js'

export function evaluate(walk: Walker, input: AstNode, frame: Frame, observe = false): Frame[] {
  if (frame.kind !== 'next') return [frame]
  return walk.visit(input, frame, () => expression(walk, input, frame, observe))
}

function expression(walk: Walker, input: AstNode, frame: Frame, observe: boolean): Frame[] {
  const node = unwrap(input)
  if (Node.isAsExpression(input) || Node.isTypeAssertion(input)) {
    return walk.eval(input.getExpression(), frame, observe).map(path =>
      path.kind === 'next' && opaque(path.value) && !(path.value.kind === 'external' && path.value.risk)
        ? settle(path, { kind:'typed', node:input }) : path)
  }
  if (node !== input) return walk.eval(node, frame, observe)
  if (Node.isIdentifier(node)) return identifier(walk, node, frame)
  if (node.getKind() === SyntaxKind.SuperKeyword) {
    const owner = node.getFirstAncestor(ancestor => Node.isClassDeclaration(ancestor) || Node.isClassExpression(ancestor))
    const parent = node.getParent()
    if (owner && (Node.isClassDeclaration(owner) || Node.isClassExpression(owner)) && hasBuiltinErrorBase(owner) &&
        Node.isCallExpression(parent) && parent.getExpression() === node) {
      return [settle(frame,{kind:'builtin',name:'Error.super'})]
    }
  }
  if (Node.isThisExpression(node)) return [settle(frame, frame.receiver ?? unknown)]
  if (Node.isTrueLiteral(node) || Node.isFalseLiteral(node)) return [settle(frame, primitive(Node.isTrueLiteral(node)))]
  if (Node.isNullLiteral(node)) return [settle(frame, primitive(null))]
  if (Node.isStringLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node)) {
    const parent = node.getParent()
    const text = node.getLiteralValue()
    const origin = /^\s*(?:select|insert|update|delete|with|merge|call)\b/i.test(text) &&
      (Node.isCallExpression(parent) || Node.isNewExpression(parent)) && parent.getArguments()[0] === node ? parent : undefined
    return [settle(frame, primitive(text, origin))]
  }
  if (Node.isNumericLiteral(node)) return [settle(frame, primitive(node.getLiteralValue()))]
  if (Node.isRegularExpressionLiteral(node)) return [settle(frame, {kind:'data',family:'regexp'})]
  if (Node.isBigIntLiteral(node)) return [settle(frame, data)]
  const fn = functionNode(node)
  if (fn) return [settle(frame, functionValue(fn,frame))]
  if (Node.isClassExpression(node)) return [settle(frame, {kind:'class',node})]
  if (Node.isAwaitExpression(node)) return walk.eval(node.getExpression(), frame, true).flatMap(path => walk.observe(path,node))
  if (Node.isConditionalExpression(node)) {
    return walk.eval(node.getCondition(), frame).flatMap(path => path.kind !== 'next' ? [path] :
      walk.branch(node.getCondition(), path, truth(path.value), yes => {
        walk.markDead(node.getWhenFalse())
        return walk.eval(node.getWhenTrue(), yes, observe)
      }, no => {
        walk.markDead(node.getWhenTrue())
        return walk.eval(node.getWhenFalse(), no, observe)
      }, 'value'))
  }
  if (Node.isPropertyAccessExpression(node) || Node.isElementAccessExpression(node)) {
    const argument = Node.isElementAccessExpression(node) ? node.getArgumentExpression() : undefined
    const optional = ts.isOptionalChain(node.compilerNode)
    const key = accessedKey(node)
    return walk.eval(node.getExpression(),frame).flatMap(path => {
      if (path.kind !== 'next') return [path]
      return walk.dispatch(node,path.value,path,(receiver,start) => {
        if (optional && nullish(receiver) === true) {
          if (argument) walk.markDead(argument)
          return [settle(start,empty)]
        }
        const access = (candidate: Frame) => {
          if (!argument) return walk.member(receiver,key,node,candidate)
          return walk.eval(argument,candidate).flatMap(input => {
            if (input.kind !== 'next') return [input]
            return walk.dispatch(node,input.value,input,(value,end) => {
              const name = key ?? (value.kind === 'primitive' && value.value != null ? String(value.value) : undefined)
              return walk.member(receiver,name,node,end)
            })
          })
        }
        return node.hasQuestionDotToken() && nullish(receiver) === undefined
          ? walk.branch(node,start,undefined,access,no => [settle(no,empty)], 'optional') : access(start)
      })
    })
  }
  if (Node.isCallExpression(node) || Node.isNewExpression(node) || Node.isTaggedTemplateExpression(node)) {
    const tag = Node.isTaggedTemplateExpression(node)
    const target = tag ? node.getTag() : node.getExpression()
    if (target.getKind() === SyntaxKind.ImportKeyword) {
      walk.report(node, 'code.unsupported', 'Dynamic import may reach module initialization or exported effects', frame)
      return [settle(frame, promise(frame,external))]
    }
    const args = tag ? [node.getTemplate()] : node.getArguments()
    if (walk.context.mobile && Node.isCallExpression(node) && args[0] && /^(?:React\.)?useCallback$/.test(target.getText())) return walk.eval(args[0], frame)
    const module = Node.isCallExpression(node) && target.getText() === 'require' ? required(walk, node, frame) : undefined
    if (module) return module
    return walk.eval(target, frame).flatMap(path => {
      if (path.kind !== 'next') return [path]
      const optional = Node.isCallExpression(node) && ts.isOptionalChain(node.compilerNode)
      const run = (callee: Value, start: Frame) => walk.list(args,start).flatMap(item => {
        if (item.frame.kind !== 'next') return [item.frame]
        if (item.open) walk.report(node, 'value.hidden', 'Unresolved spread arguments may reach additional effects',item.frame)
        return walk.invoke(callee, item.values, node, item.frame, observe, undefined, Node.isNewExpression(node))
      })
      if (!optional) return run(path.value, path)
      return walk.dispatch(node, path.value, path, (callee, candidate) => {
        if (nullish(callee) === true) {
          for (const arg of args) walk.markDead(arg)
          return [settle(candidate, empty)]
        }
        return node.hasQuestionDotToken() && nullish(callee) === undefined
          ? walk.branch(node,candidate,undefined,yes => run(callee,yes),no => [settle(no,empty)], 'optional')
          : run(callee,candidate)
      })
    })
  }
  if (Node.isBinaryExpression(node)) return binary(walk, node, frame, observe)
  if (Node.isObjectLiteralExpression(node)) return object(walk, node, frame)
  if (Node.isArrayLiteralExpression(node)) return walk.list(node.getElements(), frame).map(item => item.frame.kind === 'next'
    ? settle(item.frame,{kind:'array',entries:item.values,open:item.open}) : item.frame)
  if (walk.pageRender && Node.isJsxText(node)) return [settle(frame, primitive(jsxText(node.getText())))]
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
  if (Node.isDeleteExpression(node)) return assign(walk,node.getExpression(),empty,frame,true).map(path => path.kind === 'next' ? settle(path,primitive(true)) : path)
  if (Node.isTypeOfExpression(node) || Node.isVoidExpression(node)) return walk.eval(node.getExpression(),frame).map(path =>
    path.kind === 'next' ? settle(path, Node.isVoidExpression(node) ? empty : path.value.kind === 'primitive' ? primitive(typeof path.value.value) : unknown) : path)
  if (Node.isJsxElement(node) || Node.isJsxSelfClosingElement(node) || Node.isJsxFragment(node)) {
    if (walk.pageRender) return buildJsx(walk, node, frame)
    let paths = [frame]
    node.forEachDescendant((child,traversal) => {
      if (!Node.isJsxExpression(child)) return
      traversal.skip()
      const expr = child.getExpression()
      if (expr) paths = walk.merge(expr,paths.flatMap(path => walk.eval(expr,path)))
    })
    return paths.map(path => path.kind === 'next' ? settle(path,external) : path)
  }
  walk.report(node, 'code.unsupported', 'Unsupported expression may reach a Prisma effect',frame)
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
      const test = coalesce.has(op) ? present : truth
      const condition = initial.kind === 'cache' ? false : test(initial)
      const next = (p: Frame) => walk.eval(right,p,observe).flatMap(result =>
        result.kind === 'next' && isWriteOperator(op) ? assign(walk,left,result.value,result) : [result])
      const skip = (p: Frame) => {
        walk.markDead(right)
        const items = alternatives(initial).filter(value => test(value) !== and.has(op))
        return [settle(p,items.length ? joinValues(items) : initial)]
      }
      return walk.branch(left,path,condition,and.has(op) ? next : skip,and.has(op) ? skip : next, coalesce.has(op) ? 'nullish' : 'value')
    }
    return walk.eval(right,path,observe).flatMap(result => {
      if (result.kind !== 'next' || op === SyntaxKind.CommaToken) return [result]
      const value = operation(op,initial,result.value)
      return isWriteOperator(op) ? assign(walk,left,value,result) : [settle(result,value)]
    })
  })
}

function present(value: Value) {
  const absent = nullish(value)
  return absent === undefined ? undefined : !absent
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
    paths = walk.merge(prop, paths.flatMap(path => {
      if (path.kind !== 'next') return [path]
      return walk.dispatch(prop, path.value, path, (receiver, path) => {
        if (receiver.kind !== 'object') return [path]
        if (Node.isSpreadAssignment(prop)) {
          return walk.eval(prop.getExpression(),path).flatMap(result => {
            if (result.kind !== 'next') return [result]
            const sources = alternatives(result.value).map(source => {
              const fields = shape(source,result)
              return fields ?? (source.kind === 'primitive' && typeof source.value !== 'string' ? new Map<string,Value>() : undefined)
            })
            const inherited = properties(receiver,result)
            const fields = new Set([...inherited.keys(), ...sources.flatMap(source => [...(source?.keys() ?? [])])])
            const combined = new Map<string,Value>()
            for (const field of fields) {
              const candidates = sources.map(source => source ? source.get(field) ?? inherited.get(field) ?? empty : unknown)
              combined.set(field,joinValues(candidates,() => walk.report(prop, 'value.hidden', 'Spread values may hide additional effects',result)))
            }
            return [settle(result,{ ...receiver, open:receiver.open || sources.includes(undefined), props:combined })]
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
      })
    }))
  }
  return paths
}
