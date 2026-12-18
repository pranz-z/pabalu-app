import { named, type SwiftNode } from './parse.js'

/** One argument of a call: its label when it has one, and its expression. */
export interface Arg { name?: string; node: SwiftNode }
/** A closure handed to a call after the parentheses, with the label of a second or later one (`label:`). */
export interface Closure { name?: string; node: SwiftNode }
/** A `.name`, or a call with its arguments and trailing closures. */
export interface Step { kind: 'member' | 'call'; name: string; args: Arg[]; closures: Closure[]; node: SwiftNode }
/**
 * `a.b(c) { d }.e` is a head (`a`) and the steps after it. Swift's tree nests these, so a chain is the flat reading
 * of the nest, from the inside out.
 */
export interface Chain { head: SwiftNode; name: string; steps: Step[]; node: SwiftNode }

export const lineOf = (node: SwiftNode) => node.startPosition.row + 1

const transparent = new Set(['try_expression', 'await_expression', 'postfix_expression', 'parenthesized_expression'])

/** Skips `try`, `await`, `!` and parentheses. */
export function unwrap(node: SwiftNode | null | undefined): SwiftNode | undefined {
  let at = node ?? undefined
  while (at && transparent.has(at.type)) {
    const next: SwiftNode | undefined = at.childForFieldName('expr') ?? at.childForFieldName('target') ?? named(at)[0]
    if (!next || next === at) break
    at = next
  }
  return at
}

function callStep(suffix: SwiftNode | undefined, node: SwiftNode): Step {
  const args: Arg[] = []
  const closures: Closure[] = []
  let label: string | undefined
  for (const item of named(suffix)) {
    if (item.type === 'value_arguments') {
      for (const arg of named(item)) {
        if (arg.type !== 'value_argument') continue
        const value = arg.childForFieldName('value')
        const name = arg.childForFieldName('name')?.text
        if (value) args.push({ ...(name && { name }), node: value })
      }
    } else if (item.type === 'lambda_literal') {
      closures.push({ ...(label && { name: label }), node: item })
      label = undefined
    } else if (item.type === 'simple_identifier') label = item.text
  }
  return { kind: 'call', name: '', args, closures, node }
}

const identifierOf = (node: SwiftNode | null | undefined) => node?.type === 'simple_identifier' ? node.text : node?.type === 'self_expression' ? 'self' : node?.type === 'super_expression' ? 'super' : ''

/** The chain an expression is, through `try`, `await` and `!`. A bare name is a chain with no steps. */
export function chainOf(node: SwiftNode | null | undefined): Chain | undefined {
  const top = unwrap(node)
  if (!top) return
  const steps: Step[] = []
  const walk = (current: SwiftNode | null | undefined): SwiftNode | undefined => {
    const at = unwrap(current)
    if (!at) return
    if (at.type === 'call_expression') {
      const head = walk(named(at)[0])
      steps.push(callStep(named(at).find(item => item.type === 'call_suffix'), at))
      return head
    }
    if (at.type === 'navigation_expression') {
      const head = walk(at.childForFieldName('target'))
      const suffix = at.childForFieldName('suffix')
      const name = suffix?.childForFieldName('suffix')?.text ?? suffix?.text.replace(/^[?!.]+/, '') ?? ''
      steps.push({ kind: 'member', name, args: [], closures: [], node: suffix ?? at })
      return head
    }
    return at
  }
  const head = walk(top)
  return head ? { head, name: identifierOf(head), steps, node: top } : undefined
}

export interface Assignment { node: SwiftNode; target: Chain | undefined; value: SwiftNode | undefined; operator: string }
export interface Visitor {
  /** Return `'skip'` to not look inside this chain's arguments. */
  chain?(chain: Chain): void | 'skip'
  assign?(assignment: Assignment): void
}

const chainTypes = new Set(['call_expression', 'navigation_expression'])

/** Every chain among these nodes and below them, outermost first, and every assignment. */
export function visit(nodes: readonly SwiftNode[], visitor: Visitor) {
  const go = (node: SwiftNode) => {
    const top = unwrap(node)
    if (top && chainTypes.has(top.type)) {
      const chain = chainOf(top)
      if (chain) {
        if (visitor.chain?.(chain) === 'skip') return
        if (!['simple_identifier', 'self_expression'].includes(chain.head.type)) go(chain.head)
        for (const step of chain.steps) {
          for (const arg of step.args) go(arg.node)
          for (const closure of step.closures) go(closure.node)
        }
        return
      }
    }
    if (node.type === 'assignment') {
      const target = node.childForFieldName('target')
      visitor.assign?.({ node, target: chainOf(named(target)[0]), value: node.childForFieldName('result') ?? undefined, operator: node.children.find(child => child && !child.isNamed && /^[-+*/]?=$/.test(child.text))?.text ?? '=' })
    }
    for (const child of named(node)) go(child)
  }
  for (const node of nodes) go(node)
}

/** A closure's statements. */
export function closureBody(node: SwiftNode | undefined): SwiftNode[] {
  if (!node || node.type !== 'lambda_literal') return []
  return named(named(node).find(item => item.type === 'statements'))
}

/** Where a closure's parameters are named: `{ item in ... }`. */
export function closureParams(node: SwiftNode | undefined): string[] {
  if (!node || node.type !== 'lambda_literal') return []
  return node.descendantsOfType('lambda_parameter').flatMap(item => { const name = item?.childForFieldName('name')?.text; return name ? [name] : [] })
}

/** A syntax error inside a node, with the node it is in. */
export function firstError(node: SwiftNode): SwiftNode | undefined {
  if (!node.hasError) return
  if (node.type === 'ERROR' || node.isMissing) return node
  for (const child of node.children) {
    const found = child && firstError(child)
    if (found) return found
  }
  return node
}

/** The plain text of a string literal, with `\0` where something is filled in. Undefined when it is not a string literal. */
export function plainString(node: SwiftNode | null | undefined, fill: (expr: SwiftNode) => string | undefined = () => undefined): string | undefined {
  const at = unwrap(node)
  if (!at || (at.type !== 'line_string_literal' && at.type !== 'multi_line_string_literal')) return
  let text = ''
  for (const part of named(at)) {
    if (part.type === 'line_str_text' || part.type === 'multi_line_str_text') text += part.text
    else if (part.type === 'str_escaped_char') text += ({ '\\n': '\n', '\\t': '\t', '\\"': '"', '\\\\': '\\', "\\'": "'" } as Record<string, string>)[part.text] ?? '\0'
    else if (part.type === 'interpolated_expression') text += fill(part.childForFieldName('value') ?? named(part)[0]!) ?? '\0'
  }
  return text
}
