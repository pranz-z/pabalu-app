// A small reader for the SQL that MySQL and SQLite apps write. It reads text and never runs it.

export type Dialect = 'mysql' | 'sqlite'

/** `word` is a bare word, `id` a quoted name, `str` a string, `sym` any other single character. `up` is a word in upper case. */
export interface Token { kind: 'word' | 'id' | 'str' | 'num' | 'sym'; text: string; up: string; line: number }
export interface Statement { tokens: Token[]; line: number }

const wordStart = /[A-Za-z_\u0080-￿]/
const wordPart = /[\w$\u0080-￿]/

export function tokenize(source: string, dialect: Dialect): Token[] {
  const tokens: Token[] = []
  let line = 1
  const add = (kind: Token['kind'], text: string, at: number) => tokens.push({ kind, text, up: kind === 'word' ? text.toUpperCase() : '', line: at })
  for (let i = 0; i < source.length;) {
    const c = source[i]
    if (c === '\n') { line++; i++; continue }
    if (/\s/.test(c)) { i++; continue }
    if ((c === '-' && source[i + 1] === '-') || (c === '#' && dialect === 'mysql')) {
      while (i < source.length && source[i] !== '\n') i++
      continue
    }
    if (c === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2)
      const stop = end < 0 ? source.length : end + 2
      for (let k = i; k < stop; k++) if (source[k] === '\n') line++
      i = stop
      continue
    }
    const start = line
    if (c === "'" || (c === '"' && dialect === 'mysql')) {
      let text = '', k = i + 1
      for (; k < source.length; k++) {
        if (source[k] === '\\' && dialect === 'mysql') { text += source[++k] ?? ''; continue }
        if (source[k] === c) {
          if (source[k + 1] === c) { text += c; k++; continue }
          break
        }
        if (source[k] === '\n') line++
        text += source[k]
      }
      add('str', text, start)
      i = k + 1
      continue
    }
    if (c === '`' || c === '"' || (c === '[' && dialect === 'sqlite')) {
      const close = c === '[' ? ']' : c
      let text = '', k = i + 1
      for (; k < source.length; k++) {
        if (source[k] === close) {
          if (source[k + 1] === close && close !== ']') { text += close; k++; continue }
          break
        }
        text += source[k]
      }
      add('id', text, start)
      i = k + 1
      continue
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(source[i + 1] ?? ''))) {
      let k = i + 1
      while (k < source.length && /[\w.]/.test(source[k])) k++
      add('num', source.slice(i, k), start)
      i = k
      continue
    }
    if (wordStart.test(c)) {
      let k = i + 1
      while (k < source.length && wordPart.test(source[k])) k++
      add('word', source.slice(i, k), start)
      i = k
      continue
    }
    add('sym', c, start)
    i++
  }
  return tokens
}

const routine = new Set(['TRIGGER', 'PROCEDURE', 'FUNCTION', 'EVENT'])

/** Splits at `;`. A trigger, procedure or function keeps the `;` inside its BEGIN ... END body. */
export function statements(tokens: Token[]): Statement[] {
  const found: Statement[] = []
  let current: Token[] = []
  let body = false, depth = 0
  const flush = () => {
    if (current.length) found.push({ tokens: current, line: current[0].line })
    current = []
    body = false
    depth = 0
  }
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (!current.length) body = false
    current.push(token)
    if (!body && current.length <= 10 && current[0].up === 'CREATE' && routine.has(token.up)) body = true
    if (body) {
      const next = tokens[i + 1]?.up
      if (token.up === 'BEGIN') depth++
      else if (token.up === 'CASE' && tokens[i - 1]?.up !== 'END') depth++
      else if (token.up === 'END') {
        if (next === 'IF' || next === 'LOOP' || next === 'WHILE' || next === 'REPEAT') continue
        depth = Math.max(0, depth - 1)
      }
    }
    if (token.kind === 'sym' && token.text === ';' && depth === 0) {
      current.pop()
      flush()
    }
  }
  flush()
  return found
}

/** A `DELIMITER $$` script is rewritten to plain semicolons; the bodies keep theirs. */
export function withoutDelimiters(source: string): string {
  const match = /^[ \t]*DELIMITER[ \t]+(\S+)[ \t]*$/im.exec(source)
  if (!match) return source
  let custom = ''
  const lines = source.split('\n').map(text => {
    const set = /^[ \t]*DELIMITER[ \t]+(\S+)[ \t]*$/i.exec(text)
    if (set) { custom = set[1] === ';' ? '' : set[1]; return '' }
    return custom && text.trimEnd().endsWith(custom) ? text.trimEnd().slice(0, -custom.length) + ';' : text
  })
  return lines.join('\n')
}

/** Splits tokens at top-level commas, leaving parentheses intact. */
export function splitCommas(tokens: Token[]): Token[][] {
  const parts: Token[][] = [[]]
  let depth = 0
  for (const token of tokens) {
    if (token.kind === 'sym') {
      if (token.text === '(') depth++
      else if (token.text === ')') depth--
      else if (token.text === ',' && depth === 0) { parts.push([]); continue }
    }
    parts.at(-1)!.push(token)
  }
  return parts.filter(part => part.length)
}

export const isSym = (token: Token | undefined, text: string) => token?.kind === 'sym' && token.text === text
export const isName = (token: Token | undefined) => token?.kind === 'id' || (token?.kind === 'word')

/** The index after the `)` that closes the `(` at `at`, or the end. */
export function closing(tokens: Token[], at: number): number {
  let depth = 0
  for (let i = at; i < tokens.length; i++) {
    if (isSym(tokens[i], '(')) depth++
    else if (isSym(tokens[i], ')') && --depth === 0) return i + 1
  }
  return tokens.length
}
