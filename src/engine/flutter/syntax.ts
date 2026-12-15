import { named, type DartNode } from './parse.js'

/** One argument of a call: its label when named, and the sibling nodes that make up its expression. */
export interface Arg { name?: string; nodes: DartNode[] }
/** A `.name` (member), a call, or something else such as `!` or an index. */
export interface Step { kind: 'member' | 'call' | 'other'; name: string; args: Arg[]; typeArgs?: string; node: DartNode }
/**
 * Tree-sitter Dart gives `a.b(c).d` as flat siblings: a head, then selectors.
 * A chain is that run, so a call can be read from its head and its steps.
 */
export interface Chain { head: DartNode; name: string; steps: Step[]; nodes: DartNode[] }

const wrappers = new Set(['unary_expression', 'await_expression', 'parenthesized_expression', 'expression_statement', 'return_statement'])
const selectorLike = new Set(['selector', 'cascade_section'])

export const lineOf = (node: DartNode) => node.startPosition.row + 1

function argsOf(node: DartNode | null | undefined): Arg[] {
  if (!node) return []
  return named(node).flatMap((item): Arg[] => {
    if (item.type === 'argument') return [{ nodes: named(item) }]
    if (item.type === 'named_argument') {
      const [label, ...rest] = named(item)
      return [{ name: label?.text.replace(/:$/, ''), nodes: rest }]
    }
    return []
  })
}

function stepsOf(selector: DartNode): Step[] {
  const first = named(selector)[0]
  if (selector.type === 'cascade_section') {
    const name = named(selector).find(item => item.type === 'cascade_selector')?.text ?? ''
    const call = named(selector).find(item => item.type === 'argument_part')
    return [{ kind: 'member', name, args: [], node: selector }, ...(call ? [{ kind: 'call' as const, name: '', args: argsOf(named(call).find(item => item.type === 'arguments')), node: call }] : [])]
  }
  if (!first) return [{ kind: 'other', name: selector.text, args: [], node: selector }]
  if (first.type.endsWith('assignable_selector')) return [{ kind: 'member', name: named(first).at(-1)?.text ?? '', args: [], node: selector }]
  if (first.type === 'argument_part') {
    const typeArgs = named(first).find(item => item.type === 'type_arguments')?.text
    return [{ kind: 'call', name: '', args: argsOf(named(first).find(item => item.type === 'arguments')), ...(typeArgs && { typeArgs }), node: first }]
  }
  return [{ kind: 'other', name: selector.text, args: [], node: selector }]
}

function make(group: DartNode[]): Chain {
  const [head, ...rest] = group
  const steps: Step[] = []
  let name = ''
  if (head.type === 'const_object_expression' || head.type === 'new_expression') {
    const parts = named(head).filter(item => item.type === 'type_identifier' || item.type === 'identifier')
    name = parts[0]?.text ?? ''
    for (const part of parts.slice(1)) steps.push({ kind: 'member', name: part.text, args: [], node: part })
    steps.push({ kind: 'call', name: '', args: argsOf(named(head).find(item => item.type === 'arguments')), node: head })
  } else if (head.type === 'identifier' || head.type === 'type_identifier' || head.type === 'this' || head.type === 'super') name = head.text
  for (const item of rest) steps.push(...stepsOf(item))
  return { head, name, steps, nodes: group }
}

/** The chain an expression is, through awaits and parentheses. */
export function chainOf(nodes: DartNode[]): Chain | undefined {
  if (!nodes.length) return
  if (nodes.length === 1 && wrappers.has(nodes[0].type)) return chainOf(named(nodes[0]))
  const [head, ...rest] = nodes
  if (head.type === 'selector' || rest.some(item => !selectorLike.has(item.type))) return
  return make(nodes)
}

/** Every chain among sibling nodes and below them, outermost first. A chain's arguments hold chains of their own. */
export function chainsInList(kids: readonly DartNode[], each: (chain: Chain) => void) {
  const visit = (nodes: readonly DartNode[]) => {
    for (let i = 0; i < nodes.length;) {
      let j = i + 1
      while (j < nodes.length && selectorLike.has(nodes[j].type)) j++
      const special = nodes[i].type === 'const_object_expression' || nodes[i].type === 'new_expression'
      if (j - i > 1 || special) each(make(nodes.slice(i, j)))
      for (let k = i; k < j; k++) visit(named(nodes[k]))
      i = j
    }
  }
  visit(kids)
}

export const chainsIn = (root: DartNode, each: (chain: Chain) => void) => chainsInList(named(root), each)

/** A string literal's text, with each `$value` or `${value}` replaced by `\0`. Undefined when it is not a plain string. */
export function stringOf(nodes: DartNode[]): string | undefined {
  if (nodes.length !== 1 || nodes[0].type !== 'string_literal') return
  const node = nodes[0]
  let text = node.text
  const raw = /^r/.test(text)
  text = text.replace(/^r/, '')
  const quote = /^("""|'''|"|')/.exec(text)?.[1]
  if (!quote || !text.endsWith(quote) || text.length < quote.length * 2) return
  let inner = ''
  let at = node.startIndex + (raw ? 1 : 0) + quote.length
  const end = node.endIndex - quote.length
  for (const part of named(node).filter(item => item.type === 'template_substitution')) {
    inner += node.text.slice(at - node.startIndex, part.startIndex - node.startIndex) + '\0'
    at = part.endIndex
  }
  inner += node.text.slice(at - node.startIndex, end - node.startIndex)
  return raw ? inner : inner.replace(/\\(['"\\$])/g, '$1')
}

/** A syntax error inside a node, with the line it is on. */
export function firstError(node: DartNode): DartNode | undefined {
  if (!node.hasError) return
  if (node.type === 'ERROR' || node.isMissing) return node
  for (const child of node.children) {
    const found = child && firstError(child)
    if (found) return found
  }
  return node
}
