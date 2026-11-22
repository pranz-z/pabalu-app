import { Node, SyntaxKind } from 'ts-morph'
import type { CallFrame, QueryDetail } from '../../shared/index.js'
import { location } from '../project/compiler.js'
import { functionNode, importSite, references, unwrap } from '../project/syntax.js'
import { alternatives, shape, type Frame, type Value } from './values.js'

const comparisons = new Map([
  ['===', 'is'], ['!==', 'is not'],
  ['>=', 'is at least'], ['>', 'is greater than'], ['<=', 'is at most'], ['<', 'is less than'],
])

function label(name: string) {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replaceAll('_', ' ').toLowerCase()
}

function subject(node: Node): string | undefined {
  if (Node.isIdentifier(node)) return label(node.getText())
  if (Node.isPropertyAccessExpression(node)) {
    const path = dottedName(node)
    return path === 'session.user.id' ? "the signed-in user's id" : path
  }
}

function dottedName(node: Node): string | undefined {
  if (Node.isIdentifier(node)) return node.getText()
  if (Node.isPropertyAccessExpression(node)) {
    const parent = dottedName(node.getExpression())
    if (parent) return parent + '.' + node.getName()
  }
}

export function conditionText(input: Node): string {
  let node = unwrap(input)
  let count = 0
  while (Node.isPrefixUnaryExpression(node) && node.getOperatorToken() === SyntaxKind.ExclamationToken) {
    count++
    node = unwrap(node.getOperand())
  }
  if (count < 2) return input.getText()
  return count % 2 === 0 ? node.getText() : '!(' + node.getText() + ')'
}

function operand(node: Node): string | undefined {
  if (Node.isStringLiteral(node)) return /^[a-z0-9_/-]+$/i.test(node.getLiteralText()) ? node.getLiteralText() : JSON.stringify(node.getLiteralText())
  if (Node.isNumericLiteral(node) || ['null', 'true', 'false', 'undefined'].includes(node.getText())) return node.getText()
  return subject(node)
}

export function condition(input: Node, negate = false, depth = 0): string | undefined {
  if (depth > 12) return
  const node = unwrap(input)
  if (Node.isPrefixUnaryExpression(node) && node.getOperatorToken() === SyntaxKind.ExclamationToken) {
    return condition(node.getOperand(), !negate, depth + 1)
  }
  if (Node.isBinaryExpression(node)) {
    const operator = node.getOperatorToken().getText()
    if (operator === '&&' || operator === '||') {
      const terms: Node[] = []
      const collect = (part: Node, level: number) => {
        if (level < 20 && Node.isBinaryExpression(part) && part.getOperatorToken().getText() === operator) {
          collect(unwrap(part.getLeft()), level + 1)
          collect(unwrap(part.getRight()), level + 1)
        } else terms.push(part)
      }
      collect(node, 0)
      const conjunction = (operator === '&&') !== negate ? 'and' : 'or'
      const phrases = terms.slice(0, 3).map(term => {
        const phrase = condition(term, negate, depth + 1)
        return phrase && Node.isBinaryExpression(term) && ['&&', '||'].includes(term.getOperatorToken().getText()) ? '(' + phrase + ')' : phrase
      })
      if (phrases.some(phrase => !phrase)) return
      return phrases.join(' ' + conjunction + ' ') + (terms.length > 3 ? ' ' + conjunction + ' ' + (terms.length - 3) + ' more' : '')
    }
    const left = unwrap(node.getLeft()), rightNode = unwrap(node.getRight()), right = operand(rightNode)
    if (['==', '!='].includes(operator) && Node.isNullLiteral(rightNode)) {
      const name = subject(left)
      if (name) return name + ((operator === '==') !== negate ? ' is missing' : ' is present')
    }
    const relation = comparisons.get(negate ? ({ '===': '!==', '!==': '===', '>=': '<', '>': '<=', '<=': '>', '<': '>=' } as Record<string, string>)[operator] : operator)
    if (!relation || !right || (negate && !['===', '!=='].includes(operator))) return
    if (Node.isTypeOfExpression(left)) {
      const name = subject(left.getExpression())
      if (name) return 'the type of ' + name + ' ' + relation + ' ' + right
    }
    const name = subject(left)
    if (name) return operator === '<=' && Node.isNumericLiteral(rightNode)
      ? name + ' is ' + right + ' or less' : name + ' ' + relation + ' ' + right
    return
  }
  if (Node.isCallExpression(node)) {
    const target = node.getExpression()
    const args = node.getArguments()
    if (Node.isPropertyAccessExpression(target) && target.getName() === 'includes' && args.length === 1) {
      const name = subject(target.getExpression())
      const item = Node.isStringLiteral(args[0]) && args[0].getLiteralText() === '@' ? 'an @ sign' : operand(args[0])
      if (name && item) return (negate && target.hasQuestionDotToken() ? name + ' is missing or ' : '') +
        name + (negate ? ' does not include ' : ' includes ') + item
    }
    if (Node.isIdentifier(target) && args.every(arg => !Node.isSpreadElement(arg))) {
      const type = node.getType()
      const local = references(target).some(binding => {
        if (functionNode(binding)?.getBody()) return true
        const initializer = Node.isVariableDeclaration(binding) && binding.getInitializer()
        return initializer && functionNode(unwrap(initializer))?.getBody()
      })
      const subjects = args.map(arg => dottedName(unwrap(arg)) ?? operand(unwrap(arg)))
      if (local && (type.isBoolean() || type.isBooleanLiteral()) && subjects.every(Boolean)) {
        return label(target.getText()) + (negate ? ' fails' : ' passes') + (subjects.length ? ' for ' + subjects.join(', ') : '')
      }
    }
    return
  }
  const name = subject(node)
  if (name && Node.isIdentifier(node)) {
    const type = node.getType()
    if (type.isBoolean() || type.isBooleanLiteral()) return name + (negate ? ' is false' : ' is true')
    if (type.isNumber() || type.isNumberLiteral()) return name + (negate ? ' is zero or NaN' : ' is a nonzero number')
  }
  if (name) return name + (dottedName(node)?.endsWith('.length') ? (negate ? ' is zero or missing' : ' is nonzero')
    : negate ? ' is missing' : ' is present')
}

export function callFrame(site: Node, definition: Node, name: string, parent: Frame, boundary?: CallFrame['boundary']): CallFrame {
  const siteKey = site.getSourceFile().getFilePath() + ':' + site.getStart()
  const definitionKey = site === definition ? '' : '>' + definition.getSourceFile().getFilePath() + ':' + definition.getStart()
  const context = parent.displayFrames?.at(-1)?.key
  return { ...location(definition), name, key: (context ? context + '/' : '') + siteKey + definitionKey, boundary }
}

export function withDisplayFrame<T>(frame: Frame, display: CallFrame | undefined, run: (frames: Frame['displayFrames']) => T) {
  return run(display ? [...(frame.displayFrames ?? []), display] : frame.displayFrames)
}

export function describe<T>(read: () => T): T | undefined {
  try { return read() } catch { return undefined }
}

export function queryDetail(op: string, args: Value[], frame: Frame): QueryDetail | undefined {
  const options = args[0] && shape(args[0], frame)
  if (!options) return
  const where = options.get('where')
  const data = options.get('data')
  const filters = where && shape(where, frame)
  const matchFields = filters ? [...filters.keys()].filter(key => !['AND', 'OR', 'NOT'].includes(key)) : []
  const complexMatch = !!where && (!filters || matchFields.length < filters.size || [...filters.values()].some(value =>
    !!shape(value, frame) || alternatives(value).some(item => item.kind === 'primitive' && item.value === undefined)))
  const matchValues = Object.fromEntries(matchFields.flatMap(name => {
    const value = filters?.get(name)
    return value?.kind === 'primitive' && value.value !== undefined ? [[name, value.value]] : []
  }))
  const fields = (value: Value | undefined): NonNullable<QueryDetail['fields']> => {
    const rows = value?.kind === 'array' && !value.open ? value.entries : value ? [value] : []
    const row = rows.length === 1 ? shape(rows[0], frame) : undefined
    if (!row) return []
    return [...row].map(([name, item]) => {
      const change = shape(item, frame)
      const increment = change?.get('increment') ?? change?.get('decrement')
      const set = change?.get('set')
      const literal = set ?? item
      return {
        name,
        ...(alternatives(item).some(item => item.kind === 'primitive' && item.value === undefined) && { optional: true }),
        ...(literal.kind === 'primitive' && literal.value !== undefined && { value: literal.value }),
        ...(increment?.kind === 'primitive' && typeof increment.value === 'number' && change?.size === 1
          && { increment: change.has('decrement') ? -increment.value : increment.value }),
      }
    })
  }
  return { matchFields, ...(complexMatch && { complexMatch }), ...(Object.keys(matchValues).length && { matchValues }), fields: fields(data), ...(op === 'upsert' && {
    createFields: fields(options.get('create')), updateFields: fields(options.get('update')),
  }) }
}


export function externalDetail(site: Node, target: Value, args: Value[], risk: boolean) {
  if (target.kind !== 'external' && target.kind !== 'builtin' && target.kind !== 'method') return
  const callee = (Node.isCallExpression(site) || Node.isNewExpression(site)) ? unwrap(site.getExpression()) : undefined
  const base = callee && Node.isPropertyAccessExpression(callee) ? callee.getExpression() : undefined
  const root = target.kind === 'method' ? target.receiver : target
  const name = target.name ?? (callee ? callee.getText() : '')
  const literal = args[0]?.kind === 'primitive' && typeof args[0].value === 'string' ? args[0].value : undefined
  let module = root.kind === 'external' ? root.module : root.kind === 'builtin' ? root.name : undefined
  if (base && ['set', 'delete', 'get', 'getAll', 'has'].includes(name)) {
    let source = unwrap(base)
    if (Node.isIdentifier(source)) {
      const bindings = references(source)
      const binding = bindings.length === 1 ? bindings[0] : undefined
      const init = binding && Node.isVariableDeclaration(binding) && binding.getInitializer()
      if (init) source = unwrap(init)
    }
    if (Node.isAwaitExpression(source)) source = unwrap(source.getExpression())
    if (Node.isCallExpression(source)) {
      const imported = importSite(source.getExpression())
      if (imported?.module === 'next/headers' && imported.name === 'cookies') module = 'cookies'
    }
  }
  const primitiveMethod = target.kind === 'method' && (root.kind === 'primitive' ||
    (root.kind === 'data' && root.family !== undefined) || !!base?.getType().isString())
  const plumbing = !risk && (
    (target.kind === 'builtin' && /^(?:String|Number|Boolean|Date|parseInt|parseFloat|Error|TypeError|RangeError|RegExp)$/.test(name)) ||
    module === 'JSON' ||
    (module === 'Buffer' && /^byteLength$/.test(name)) ||
    (module === 'Date' && /^now$/.test(name)) ||
    (module === 'node:path' || module === 'path') && /^(?:join|resolve|basename|dirname|extname|normalize)$/.test(name) ||
    module === 'next-auth/providers/credentials' ||
    (module === 'process' && name === 'cwd') ||
    ((primitiveMethod || (root.kind === 'data' && name === 'trim')) && /^(?:trim(?:Start|End)?|to(?:Upper|Lower)Case|slice|substring|split|replace(?:All)?|includes|startsWith|endsWith|match|test|getTime)$/.test(name)) ||
    (name === 'get' && module !== 'cookies' && base?.getType().getSymbol()?.getName() === 'FormData')
  )
  return { name, module, literal, plumbing }
}
