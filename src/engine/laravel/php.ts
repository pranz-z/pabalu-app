export interface Token {
  text: string
  line: number
  group?: Token[]
  literal?: string
}

// This lexer deliberately accepts a subset of PHP and never interprets source.
const lexeme = /\s+|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|#(?!\[)[^\r\n]*|'(?:\\[\s\S]|[^'\\])*'|"(?:\\[\s\S]|[^"\\])*"|\\?[A-Za-z_]\w*(?:\\[A-Za-z_]\w*)*|\$[A-Za-z_]\w*|\d+(?:\.\d+)?|::|->|=>|[()[\]{};,:?=<>!|&.+*/%@~-]/gy
const close: Record<string, string> = { '(': ')', '[': ']', '{': '}' }

export function tokenize(source: string): Token[] | number {
  const header = /^(?:\uFEFF)?<\?php\b/.exec(source)
  if (!header) return 1
  let line = 1
  const tokens: Token[] = []
  const stack: { items: Token[]; close: string }[] = [{ items: tokens, close: '' }]
  for (let offset = header[0].length; offset < source.length;) {
    if (source.startsWith('<<<', offset) || source.startsWith('#[', offset) ||
        source.startsWith('?>', offset) || (source.startsWith('/*', offset) && source.indexOf('*/', offset + 2) < 0)) return line
    lexeme.lastIndex = offset
    const match = lexeme.exec(source)
    if (!match) return line
    const text = match[0]
    const at = line
    line += text.match(/\n/g)?.length ?? 0
    offset += text.length
    if (/^(?:\s|\/\/|#|\/\*)/.test(text)) continue
    const parent = stack.at(-1)!
    if (Object.hasOwn(close, text)) {
      if (stack.length >= 80) return at
      const group: Token[] = []
      parent.items.push({ text, line: at, group })
      stack.push({ items: group, close: close[text] })
    } else if (/^[)}\]]$/.test(text)) {
      if (parent.close !== text) return at
      stack.pop()
    } else {
      const literal = /^'(?:[^'\\])*'$/.test(text) || /^"[^"$\\]*"$/.test(text) ? text.slice(1, -1) : undefined
      parent.items.push({ text, line: at, ...(literal !== undefined && { literal }) })
    }
  }
  return stack.length === 1 ? tokens : line
}

export function split(tokens: readonly Token[], separator: string): Token[][] {
  const groups: Token[][] = []
  let start = 0
  for (let index = 0; index < tokens.length; index++) {
    if (tokens[index].text !== separator) continue
    groups.push(tokens.slice(start, index))
    start = index + 1
  }
  if (start < tokens.length) groups.push(tokens.slice(start))
  return groups
}

export const text = (tokens: readonly Token[]) => tokens.map(token => token.text).join(' ')
export const identifier = (value: string | undefined): value is string => !!value && /^[A-Za-z_]\w*$/.test(value)
export const literal = (tokens: readonly Token[]) => tokens.length === 1 ? tokens[0].literal : undefined

export interface PhpFile {
  path: string
  namespace?: string
  imports: Map<string, string>
  body: Token[]
}

export function moduleInfo(path: string, tokens: Token[]): PhpFile {
  const imports = new Map<string, string>()
  let namespace: string | undefined
  let index = 0
  for (; index < tokens.length;) {
    if (!['namespace', 'use', 'declare'].includes(tokens[index].text)) break
    const end = tokens.findIndex((token, at) => at > index && token.text === ';')
    if (end < 0) break
    const [kind, name, as, alias] = tokens.slice(index, end).map(token => token.text)
    if (kind === 'namespace' && end === index + 2) namespace = name
    if (kind === 'use' && (end === index + 2 || (end === index + 4 && as === 'as' && identifier(alias)))) {
      imports.set(alias ?? name.split('\\').at(-1)!, name.replace(/^\\/, ''))
    }
    index = end + 1
  }
  return { path, namespace, imports, body: tokens.slice(index) }
}

export function resolveClass(file: PhpFile, name?: string) {
  if (!name || !/^\\?[A-Za-z_]\w*(?:\\[A-Za-z_]\w*)*$/.test(name)) return
  if (name.startsWith('\\')) return name.slice(1)
  const [first, ...tail] = name.split('\\')
  const imported = file.imports.get(first)
  return imported ? [imported, ...tail].join('\\') : file.namespace ? file.namespace + '\\' + name : name
}

export function classBody(file: PhpFile) {
  const tokens = file.body
  const index = tokens.findIndex(token => token.text === 'class')
  if (index < 0 || !/^(?:(?:final|abstract|readonly|return|new) )*$/.test(text(tokens.slice(0, index)) + (index ? ' ' : ''))) return
  const brace = tokens.findIndex((token, at) => at > index && token.text === '{')
  if (brace < 0 || tokens.slice(brace + 1).some(token => token.text !== ';')) return
  const header = tokens.slice(index + 1, brace)
  const name = header[0]?.text === 'extends' ? undefined : header[0]?.text
  const parent = header[0]?.text === 'extends' ? header[1]?.text : header[1]?.text === 'extends' ? header[2]?.text : undefined
  return { name, parent, members: tokens[brace].group! }
}

export function method(members: Token[], name: string) {
  for (let index = 0; index < members.length; index++) {
    if (members[index].text !== 'function' || members[index + 1]?.text !== name || members[index + 2]?.text !== '(') continue
    if (['private', 'protected', 'static'].includes(members[index - 1]?.text)) return
    const brace = members.slice(index + 3).find(token => ['{', ';'].includes(token.text))
    if (brace?.text !== '{') return
    return { line: members[index].line, params: members[index + 2].group!, body: brace.group! }
  }
}

// Literals, variables and literal array shapes can appear in the supported query arguments.
export function inert(tokens: Token[]): boolean {
  return tokens.every(token => token.literal !== undefined || /^\$[A-Za-z_]\w*$|^\d+(?:\.\d+)?$|^(?:true|false|null|=>|,)$/.test(token.text) ||
    (token.text === '[' && inert(token.group!)))
}
