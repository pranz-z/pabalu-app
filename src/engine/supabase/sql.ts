// Postgres's own parser, compiled to WASM. It parses text and never runs it.

/** A parser node. The AST has several hundred node types, and the few that matter are read field by field. */
export type Tree = any // eslint-disable-line @typescript-eslint/no-explicit-any

export interface Parsed {
  /** Each statement wraps one node, for example { InsertStmt: {...} }. */
  statements: { kind: string; node: Tree; text: string; line: number }[]
  lineAt(position: number | undefined): number
}

export interface Parser {
  parse(text: string): Parsed
  /** The body of a CREATE FUNCTION statement written in PL/pgSQL. */
  body(createFunction: string): Tree
}

let loading: Promise<Parser> | undefined

export function loadParser(): Promise<Parser> {
  return loading ??= load()
}

async function load(): Promise<Parser> {
  const pg = await import('libpg-query')
  await pg.loadModule()
  return {
    body: text => pg.parsePlPgSQLSync(text),
    parse(text) {
      // Positions are byte offsets.
      const bytes = Buffer.from(text)
      const breaks: number[] = []
      for (let at = bytes.indexOf(10); at >= 0; at = bytes.indexOf(10, at + 1)) breaks.push(at)
      const lineAt = (position = 0) => {
        let low = 0, high = breaks.length
        while (low < high) {
          const middle = (low + high) >> 1
          if (breaks[middle] < position) low = middle + 1
          else high = middle
        }
        return low + 1
      }
      const tree: Tree = pg.parseSync(text)
      const statements = (tree.stmts ?? []).map(({ stmt, stmt_location = 0, stmt_len = 0 }: Tree) => {
        const source = bytes.subarray(stmt_location, stmt_len ? stmt_location + stmt_len : bytes.length).toString()
        // A statement starts right after the previous semicolon, so skip to its first word.
        const lead = /^(?:\s+|--[^\n]*|\/\*[\s\S]*?\*\/)*/.exec(source)![0]
        const kind = Object.keys(stmt)[0]
        return { kind, node: stmt[kind], text: source, line: lineAt(stmt_location + Buffer.byteLength(lead)) }
      })
      return { statements, lineAt }
    },
  }
}
