import type { Parser, Tree } from './sql.js'

export const text = (part: Tree): string => part?.String?.sval ?? ''
export const names = (parts: Tree[] | undefined): string[] => (parts ?? []).map(text)

/** Tables and functions are keyed by schema and name. */
export function qualify(parts: string[]) {
  return parts.length > 1 ? parts.at(-2) + '.' + parts.at(-1) : 'public.' + parts[0]
}

export function relationKey(relation: Tree) {
  return (relation.schemaname ?? 'public') + '.' + relation.relname
}

const shortTypes: Record<string, string> = {
  int2: 'smallint', int4: 'integer', int: 'integer', int8: 'bigint', bool: 'boolean', float4: 'real', float8: 'double precision',
  serial4: 'serial', serial8: 'bigserial', bpchar: 'char', decimal: 'numeric',
}

export function typeName(type: Tree): string {
  const parts = names(type?.names).filter(part => part !== 'pg_catalog' && part !== 'public')
  const name = parts.join('.')
  return shortTypes[name] ?? name
}

export function normalType(type: string) {
  return shortTypes[type.toLowerCase()] ?? type.toLowerCase()
}

/** Short display text for a default. Anything complex only needs a stable label. */
export function expression(node: Tree): string {
  if (node?.A_Const) {
    const value = node.A_Const
    if (value.isnull) return 'null'
    if (value.ival) return String(value.ival.ival ?? 0)
    if (value.fval) return value.fval.fval
    if (value.boolval) return String(!!value.boolval.boolval)
    if (value.sval) return "'" + (value.sval.sval ?? '') + "'"
  }
  if (node?.TypeCast) return expression(node.TypeCast.arg)
  if (node?.FuncCall) {
    const call = node.FuncCall
    return names(call.funcname).filter(part => part !== 'pg_catalog').join('.') + '(' + (call.args ?? []).map(expression).join(', ') + ')'
  }
  if (node?.SQLValueFunction) return String(node.SQLValueFunction.op).replace(/^SVFOP_/, '').toLowerCase()
  if (node?.A_ArrayExpr) return '{' + (node.A_ArrayExpr.elements ?? []).map(expression).join(', ') + '}'
  return '(expression)'
}

/** Visits every wrapped node, such as { FuncCall: {...} }, parent first. Return false to skip its children. */
export function visit(root: Tree, each: (kind: string, node: Tree) => boolean | void) {
  if (!root || typeof root !== 'object') return
  if (Array.isArray(root)) {
    for (const item of root) visit(item, each)
    return
  }
  for (const [key, value] of Object.entries(root)) {
    if (!value || typeof value !== 'object') continue
    if (/^[A-Z]/.test(key) && each(key, value) === false) continue
    visit(value, each)
  }
}

export interface Body {
  statements: { kind: string; node: Tree }[]
  /** Set when the body builds SQL at run time. */
  dynamic: boolean
}

/** Every statement and expression inside a PL/pgSQL body, as parsed SQL. Throws when one can't be parsed. */
export function plpgsqlBody(parser: Parser, createFunction: string): Body {
  const body: Body = { statements: [], dynamic: false }
  const queue: Tree[] = [parser.body(createFunction)]
  while (queue.length) {
    const item = queue.pop()
    if (!item || typeof item !== 'object') continue
    for (const [key, value] of Object.entries<Tree>(item)) {
      if (key === 'PLpgSQL_stmt_dynexecute' || key === 'PLpgSQL_stmt_dynfors' || key === 'dynquery') body.dynamic = true
      if (key !== 'PLpgSQL_expr') {
        queue.push(value)
        continue
      }
      // Parse modes: 0 statement, 1 type name, 2 expression, 3 to 5 assignment.
      const mode = value.parseMode ?? 0
      if (mode === 1 || !value.query?.trim()) continue
      const sql = mode === 0 ? value.query : 'SELECT ' + (mode === 2 ? value.query : value.query.replace(/^[^:=]*(?::=|=)/, ''))
      body.statements.push(...parser.parse(sql).statements)
    }
  }
  return body
}
