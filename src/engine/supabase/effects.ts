import type { Location, Unknown } from '../../shared/index.js'
import { names, otherSearchPath, plpgsqlBody, qualify, relationKey, typeName, visit, type Body } from './ast.js'
import { harmless } from './builtins.js'
import type { Database, Routine } from './replay.js'
import type { Parser, Tree } from './sql.js'

export type Operation = 'select' | 'insert' | 'update' | 'delete' | 'truncate'
export type Via = 'cascade' | 'trigger' | 'function'

export interface Effects {
  reads: string[]
  writes: { table: string; op: 'create' | 'update' | 'delete'; via: Via }[]
  problems: Unknown[]
}

export interface QueryEffects extends Effects {
  directReads: string[]
  directWrites: { table: string; op: 'create' | 'update' | 'delete' | 'upsert' }[]
}

// Trigger event bits, from Postgres.
const events = { insert: 4, delete: 8, update: 16, truncate: 32 }
const asWrite = { insert: 'create', update: 'update', delete: 'delete', truncate: 'delete' } as const
const statements = new Set(['SelectStmt', 'InsertStmt', 'UpdateStmt', 'DeleteStmt', 'MergeStmt', 'TruncateStmt', 'CallStmt', 'VariableSetStmt', 'LockStmt', 'NotifyStmt'])
const systemSchemas = new Set(['pg_catalog', 'information_schema'])
const platformSchemas = new Set(['auth', 'storage'])

export function platformTable(key: string) {
  return platformSchemas.has(key.slice(0, key.indexOf('.')))
}

/** Works out what the database does beyond the operation the app asked for. Everything it finds is a "may". */
export function effectsReader(parser: Parser, db: Database, label: (key: string) => string) {
  const bodies = new Map<Routine, Body | string>()

  function bodyOf(routine: Routine): Body | string {
    let body = bodies.get(routine)
    if (body !== undefined) return body
    try {
      if (routine.searchPath) {
        body = `resolves names in the ${routine.searchPath} schema, which isn't followed`
      } else if (routine.language === 'plpgsql') {
        body = plpgsqlBody(parser, routine.source)
        if (body.dynamic) body = 'builds SQL at run time'
      } else if (routine.language !== 'sql') {
        body = `is written in ${routine.language || 'an unknown language'}`
      } else if (routine.inline) {
        body = { statements: [{ kind: 'SelectStmt', node: routine.inline }], dynamic: false }
      } else {
        body = { statements: parser.parse(routine.sql ?? '').statements, dynamic: false }
      }
      if (typeof body !== 'string' && body.statements.some(item => item.kind === 'VariableSetStmt' && otherSearchPath(item.node))) {
        body = "changes search_path, so its table names can't be resolved"
      }
    } catch {
      body = "has a body Pabalu can't parse"
    }
    bodies.set(routine, body)
    return body
  }

  function trace(cataloguedOnly = false) {
    const directReads = new Set<string>()
    const directWrites = new Map<string, QueryEffects['directWrites'][number]>()
    const reads = new Set<string>()
    const writes = new Map<string, Effects['writes'][number]>()
    const problems = new Map<string, Unknown>()
    const done = new Set<string>()

    function first(key: string) {
      if (done.has(key)) return false
      done.add(key)
      return true
    }

    function problem(at: Location, reason: string) {
      problems.set(at.file + at.line + reason, { file: at.file, line: at.line, reason })
    }

    function known(key: string, at: Location) {
      if (!cataloguedOnly || db.tables.get(key)?.created || db.views.has(key)) return true
      problem(at, `${label(key)} is not defined in the PostgreSQL migrations`)
      return false
    }

    function read(key: string, via: Via, at: Location, bypass: boolean, direct = false) {
      if (systemSchemas.has(key.slice(0, key.indexOf('.')))) return
      if (!known(key, at)) return
      if (direct) directReads.add(label(key))
      else reads.add(label(key))
      relation(key, 'select', via, at, bypass)
    }

    function write(key: string, op: keyof typeof asWrite, via: Via, at: Location, bypass: boolean) {
      if (!known(key, at)) return
      const table = label(key)
      writes.set(table + asWrite[op] + via, { table, op: asWrite[op], via })
      relation(key, op, via, at, bypass)
    }

    function relation(key: string, op: Operation, via: Via, at: Location, bypass: boolean) {
      if (!first(['relation', key, op, via, bypass].join(':'))) return
      const table = db.tables.get(key), view = db.views.get(key)
      if (view && op === 'select') evaluate(view.query, via, view, [], bypass)
      else if (view) problem(view, `Writes through the view ${label(key)}, whose effects Pabalu doesn't follow`)
      else if (!table?.created && !platformTable(key)) problem(at, `${label(key)} isn't created in your SQL files, so its effects are unknown`)

      if (!bypass && op !== 'truncate' && (table?.rls || (table && !table.created))) {
        for (const policy of db.policies) {
          // Filters and returned rows also apply the select rules.
          if (policy.table !== key || !['all', 'select', op].includes(policy.command)) continue
          for (const rule of policy.rules) evaluate(rule, 'function', policy, [], bypass)
        }
      }
      if (op === 'select') return

      if (op === 'delete' || op === 'update') {
        for (const link of db.foreignKeys) {
          if (link.to !== key) continue
          const action = op === 'delete' ? link.onDelete : link.onUpdate
          // c: cascade, n: set null, d: set default.
          if (action !== 'c' && action !== 'n' && action !== 'd') continue
          // Postgres applies these without checking access rules.
          write(link.from, op === 'delete' && action === 'c' ? 'delete' : 'update', 'cascade', link, true)
        }
      }
      for (const trigger of db.triggers) {
        if (trigger.table !== key || !(trigger.events & events[op])) continue
        evaluate(trigger.when, 'trigger', trigger, trigger.transitions, bypass)
        call(trigger.routine, 'trigger', trigger, trigger.transitions, bypass)
      }
      if (!table || op === 'delete' || op === 'truncate') return
      const computed = [
        ...table.columns.flatMap(column => [column.value, ...(db.domains.get(column.type) ?? [])]),
        ...table.checks.map(check => check.node), ...table.indexes,
      ]
      for (const node of computed) evaluate(node, 'function', table, [], bypass)
    }

    function call(parts: string[], via: Via, at: Location, locals: string[], bypass: boolean) {
      const key = qualify(parts)
      const routines = db.routines.get(key)
      if (!routines) {
        if (!harmless(parts)) problem(at, `Calls the SQL function ${parts.join('.')}, which isn't in your SQL files. It may read or write data`)
        return
      }
      if (cataloguedOnly && routines.length > 1) {
        problem(at, `Pabalu couldn't resolve the SQL overload for ${label(key)}`)
        return
      }
      if (!first(['call', key, via, bypass, locals].join(':'))) return
      for (const routine of routines) {
        const body = bodyOf(routine)
        if (typeof body === 'string') {
          problem(routine, `The SQL function ${label(key)} ${body}. It may read or write data`)
          continue
        }
        for (const { kind, node } of body.statements) {
          if (statements.has(kind)) evaluate({ [kind]: node }, via, routine, locals, bypass || routine.definer)
          else problem(routine, `The SQL function ${label(key)} runs ${kind.replace(/Stmt$/, '')}, which Pabalu doesn't follow`)
        }
      }
    }

    function evaluate(root: Tree, via: Via, at: Location, locals: string[], bypass: boolean, direct = false) {
      if (!root) return
      const local = new Set(locals)
      const each = (kind: string, node: Tree): boolean | void => {
        if (cataloguedOnly && (node?.withClause || node?.intoClause)) {
          problem(at, "Pabalu doesn't resolve PostgreSQL WITH or SELECT INTO statements")
          return false
        }
        // A WITH name hides a table only inside its own statement.
        const ctes: string[] = (node?.withClause?.ctes ?? []).map((item: Tree) => item.CommonTableExpr?.ctename).filter((name: string) => !local.has(name))
        if (!ctes.length) return inScope(kind, node)
        for (const name of ctes) local.add(name)
        if (inScope(kind, node) !== false) visit(node, each)
        for (const name of ctes) local.delete(name)
        return false
      }
      const inScope = (kind: string, node: Tree): boolean | void => {
        if (node?.intoClause) problem(at, "Creates a table with SELECT INTO, which Pabalu doesn't follow")
        const target = (op: keyof typeof asWrite, upsert = false) => {
          const key = relationKey(node.relation)
          if (!direct) return write(key, op, via, at, bypass)
          if (!known(key, at)) return
          const table = label(key)
          const action = upsert ? 'upsert' : asWrite[op]
          directWrites.set(table + ':' + action, { table, op: action })
          relation(key, op, via, at, bypass)
          if (upsert) relation(key, 'update', via, at, bypass)
        }
        const children = (...skip: string[]) => {
          for (const [key, value] of Object.entries(node)) if (key !== 'relation' && !skip.includes(key)) visit({ [key]: value }, each)
          return false
        }
        switch (kind) {
          case 'InsertStmt':
            if (node.onConflictClause?.action === 'ONCONFLICT_UPDATE') {
              target('insert', true)
              if (!direct) target('update')
            } else target('insert')
            return children()
          case 'UpdateStmt':
            target('update')
            return children()
          case 'DeleteStmt':
            target('delete')
            return children()
          case 'MergeStmt':
            for (const { MergeWhenClause: when } of node.mergeWhenClauses ?? []) {
              if (when?.commandType === 'CMD_INSERT') target('insert')
              else if (when?.commandType === 'CMD_UPDATE') target('update')
              else if (when?.commandType === 'CMD_DELETE') target('delete')
            }
            return children()
          case 'TruncateStmt':
            for (const { RangeVar: range } of node.relations ?? []) write(relationKey(range), 'truncate', via, at, bypass)
            return false
          // FOR UPDATE OF names aliases, and LOCK reads nothing.
          case 'LockingClause':
          case 'LockStmt':
            return false
          case 'CallStmt':
            // Its call is not wrapped like other calls.
            visit({ FuncCall: node.funccall }, each)
            return false
          case 'TypeCast':
            for (const rule of db.domains.get(typeName(node.typeName)) ?? []) if (first(`domain:${typeName(node.typeName)}:${via}`)) evaluate(rule, via, at, [], bypass)
            return
          case 'CommonTableExpr': {
            // Unless recursive, its own name means the real table inside it.
            const name = node.ctename
            if (!local.has(name) || !db.tables.get('public.' + name)?.created) return
            local.delete(name)
            visit(node.ctequery, each)
            local.add(name)
            return false
          }
          case 'FuncCall':
            call(names(node.funcname), via, at, locals, bypass)
            return
          case 'RangeVar': {
            if (!node.schemaname && (local.has(node.relname) || (!cataloguedOnly && /^pg_/.test(node.relname)))) return false
            read(relationKey(node), via, at, bypass, direct)
            return false
          }
        }
      }
      visit(root, each)
    }

    function result(): Effects {
      if (db.incomplete) problem(db.incomplete, db.incomplete.message)
      return {
        reads: [...reads].sort(),
        writes: [...writes.values()],
        problems: [...problems.values()],
      }
    }
    function query(sql: string, at: Location): QueryEffects {
      try {
        const { statements } = parser.parse(sql)
        const statement = statements[0]
        if (statements.length === 1 && ['SelectStmt', 'InsertStmt', 'UpdateStmt', 'DeleteStmt', 'CallStmt'].includes(statement.kind)) {
          evaluate({ [statement.kind]: statement.node }, 'function', at, [], false, true)
        } else if (!(statements.length === 1 && statement.kind === 'TransactionStmt' &&
          ['TRANS_STMT_BEGIN', 'TRANS_STMT_START', 'TRANS_STMT_COMMIT', 'TRANS_STMT_ROLLBACK'].includes(statement.node.kind))) {
          problem(at, "Pabalu doesn't resolve this PostgreSQL statement or batch")
        }
      } catch {
        problem(at, 'Pabalu could not parse the PostgreSQL statement')
      }
      return { ...result(), directReads: [...directReads], directWrites: [...directWrites.values()] }
    }

    return { relation, call, result, query }
  }

  return {
    query(sql: string, at: Location) {
      return trace(true).query(sql, at)
    },
    table(key: string, ops: readonly Operation[], at: Location): Effects {
      const run = trace()
      for (const op of ops) run.relation(key, op, 'function', at, false)
      return run.result()
    },
    routine(key: string, at: Location): Effects {
      const run = trace()
      const [schema, name] = [key.slice(0, key.indexOf('.')), key.slice(key.indexOf('.') + 1)]
      // An RPC must be in the project's SQL: a built-in name is no proof of what is exposed.
      if (!db.routines.has(key)) {
        const result = run.result()
        return { ...result, problems: [...result.problems, { file: at.file, line: at.line, reason: `The database function ${label(key)} isn't in your SQL files. It may read or write data` }] }
      }
      run.call([schema, name], 'function', at, [], false)
      return run.result()
    },
  }
}
