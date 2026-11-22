import type { Diagnostic, Location } from '../../shared/index.js'
import { expression, names, otherSearchPath, plpgsqlBody, qualify, relationKey, text, typeName, visit } from './ast.js'
import { harmless } from './builtins.js'
import type { Parser, Tree } from './sql.js'

export interface Column extends Location {
  name: string
  type: string
  list: boolean
  notNull: boolean
  /** An expression that runs when a row is written: a default or a generated value. */
  value?: Tree
  default?: string
}

export interface Table extends Location {
  key: string
  /** False when the SQL changes a table it never creates, such as auth.users. */
  created: boolean
  columns: Column[]
  keys: { name: string; columns: string[]; primary: boolean }[]
  checks: { name?: string; node: Tree }[]
  indexes: Tree[]
  rls: boolean
}

export interface ForeignKey extends Location {
  name: string
  from: string
  to: string
  columns: string[]
  onDelete: string
  onUpdate: string
}

export interface Routine extends Location {
  key: string
  signature: string
  language: string
  definer: boolean
  source: string
  sql?: string
  inline?: Tree
  /** Unqualified names in its body resolve in this schema. */
  searchPath?: string
}

export interface Trigger extends Location {
  name: string
  table: string
  routine: string[]
  events: number
  when?: Tree
  transitions: string[]
}

export interface Policy extends Location {
  name: string
  table: string
  command: string
  rules: Tree[]
}

export interface View extends Location {
  key: string
  query: Tree
}

export interface Database {
  tables: Map<string, Table>
  views: Map<string, View>
  routines: Map<string, Routine[]>
  foreignKeys: ForeignKey[]
  triggers: Trigger[]
  policies: Policy[]
  domains: Map<string, Tree[]>
  /** Set by the first thing that can't be accounted for. */
  incomplete?: Diagnostic
}

interface Context extends Location {
  /** A schemas file: its definitions replace the ones from migrations. */
  declarative: boolean
  /** Inside a DO block, so it may not run. */
  conditional: boolean
  lineAt(position: number | undefined): number
}

// Statements that can't add a database effect to an app query.
const ignored = new Set(`
  GrantStmt GrantRoleStmt AlterDefaultPrivilegesStmt CreateExtensionStmt AlterExtensionStmt AlterExtensionContentsStmt
  CommentStmt SecLabelStmt VariableShowStmt TransactionStmt CreateSeqStmt AlterSeqStmt AlterOwnerStmt
  CompositeTypeStmt CreateEnumStmt CreateRangeStmt AlterEnumStmt AlterTypeStmt CreateSchemaStmt CreateRoleStmt
  AlterRoleStmt AlterRoleSetStmt DropRoleStmt DropOwnedStmt ReassignOwnedStmt CreatePublicationStmt AlterPublicationStmt
  AlterDatabaseSetStmt CreateStatsStmt RefreshMatViewStmt ReindexStmt VacuumStmt LockStmt NotifyStmt DiscardStmt
  CreateEventTrigStmt AlterEventTrigStmt AlterFunctionStmt InsertStmt UpdateStmt DeleteStmt CopyStmt TruncateStmt
`.trim().split(/\s+/))

const droppable = new Set(['OBJECT_TABLE', 'OBJECT_VIEW', 'OBJECT_MATVIEW', 'OBJECT_FUNCTION', 'OBJECT_ROUTINE', 'OBJECT_PROCEDURE', 'OBJECT_TRIGGER', 'OBJECT_POLICY'])
const setupSchemas = new Set(['cron', 'net', 'pg_catalog', 'extensions', 'auth', 'storage', 'vault'])
const routineModes = new Set(['FUNC_PARAM_DEFAULT', 'FUNC_PARAM_IN', 'FUNC_PARAM_INOUT', 'FUNC_PARAM_VARIADIC'])

export function replay(parser: Parser, files: ReadonlyMap<string, string>, order: { file: string; declarative: boolean }[], diagnostics: Diagnostic[]): Database {
  const db: Database = { tables: new Map(), views: new Map(), routines: new Map(), foreignKeys: [], triggers: [], policies: [], domains: new Map() }

  function unclear(at: Location, what: string) {
    const problem = { file: at.file, line: at.line, message: `${what}, so Supabase effects may be incomplete` }
    db.incomplete ??= problem
    diagnostics.push(problem)
  }

  function table(key: string, at: Location) {
    let found = db.tables.get(key)
    if (!found) db.tables.set(key, found = { key, file: at.file, line: at.line, created: false, columns: [], keys: [], checks: [], indexes: [], rls: false })
    return found
  }

  function removeTable(key: string) {
    db.tables.delete(key)
    db.foreignKeys = db.foreignKeys.filter(link => link.from !== key && link.to !== key)
    db.triggers = db.triggers.filter(trigger => trigger.table !== key)
    db.policies = db.policies.filter(policy => policy.table !== key)
  }

  function setColumn(owner: Table, node: Tree, at: Context, keepExisting = false) {
    const index = owner.columns.findIndex(column => column.name === node.colname)
    if (index >= 0 && keepExisting) return
    const type = typeName(node.typeName)
    const column: Column = {
      file: at.file, line: node.location === undefined ? at.line : at.lineAt(node.location),
      name: node.colname, type, list: !!node.typeName?.arrayBounds, notNull: /serial$/.test(type),
    }
    if (index >= 0) owner.columns[index] = column
    else owner.columns.push(column)
    for (const item of node.constraints ?? []) constraint(owner, item.Constraint, at, column)
  }

  function constraint(owner: Table, node: Tree, at: Context, column?: Column) {
    const table = owner.key.slice(owner.key.indexOf('.') + 1)
    const line = node.location === undefined ? at.line : at.lineAt(node.location)
    switch (node.contype) {
      case 'CONSTR_NOTNULL': {
        const target = column ?? owner.columns.find(item => item.name === text(node.keys?.[0]))
        if (target) target.notNull = true
        return
      }
      case 'CONSTR_DEFAULT':
        if (column) Object.assign(column, { value: node.raw_expr, default: expression(node.raw_expr) })
        return
      case 'CONSTR_IDENTITY':
        if (column) column.notNull = true
        return
      case 'CONSTR_GENERATED':
        if (column) column.value = node.raw_expr
        return
      case 'CONSTR_CHECK':
        owner.checks.push({ name: node.conname, node: node.raw_expr })
        return
      case 'CONSTR_PRIMARY':
      case 'CONSTR_UNIQUE': {
        const primary = node.contype === 'CONSTR_PRIMARY'
        const columns = node.keys ? names(node.keys) : column ? [column.name] : []
        owner.keys.push({ name: node.conname ?? (primary ? table + '_pkey' : `${table}_${columns.join('_')}_key`), columns, primary })
        return
      }
      case 'CONSTR_FOREIGN': {
        const columns = node.fk_attrs ? names(node.fk_attrs) : column ? [column.name] : []
        const name = node.conname ?? `${table}_${columns.join('_')}_fkey`
        db.foreignKeys = db.foreignKeys.filter(link => link.from !== owner.key || link.name !== name)
        db.foreignKeys.push({
          file: at.file, line, name, from: owner.key, to: relationKey(node.pktable), columns,
          onDelete: node.fk_del_action ?? 'a', onUpdate: node.fk_upd_action ?? 'a',
        })
      }
    }
  }

  function createTable(node: Tree, at: Context) {
    if (node.relation.relpersistence === 't') return
    const key = relationKey(node.relation)
    if (node.partspec || node.partbound || node.inhRelations) unclear(at, 'Partitioned or inherited tables are not read')
    if (db.tables.get(key)?.created) {
      if (at.declarative) db.foreignKeys = db.foreignKeys.filter(link => link.from !== key)
      else if (node.if_not_exists || at.conditional) return
    }
    const line = node.relation.location === undefined ? at.line : at.lineAt(node.relation.location)
    const owner = table(key, at)
    Object.assign(owner, { file: at.file, line, created: true, columns: [], keys: [], checks: [] })
    const later: Tree[] = []
    for (const element of node.tableElts ?? []) {
      if (element.ColumnDef) setColumn(owner, element.ColumnDef, at)
      else if (element.Constraint) later.push(element.Constraint)
      else unclear(at, 'A table copied with LIKE is not read')
    }
    for (const item of later) constraint(owner, item, at)
  }

  function alterTable(node: Tree, at: Context) {
    if (node.objtype && node.objtype !== 'OBJECT_TABLE') return
    const key = relationKey(node.relation)
    const owner = table(key, at)
    for (const { AlterTableCmd: command } of node.cmds ?? []) {
      const column = owner.columns.find(item => item.name === command.name)
      switch (command.subtype) {
        case 'AT_AddColumn':
          setColumn(owner, command.def.ColumnDef, at, !!command.missing_ok || at.conditional)
          break
        case 'AT_DropColumn':
          if (at.conditional) break
          owner.columns = owner.columns.filter(item => item !== column)
          owner.keys = owner.keys.filter(item => !item.columns.includes(command.name))
          db.foreignKeys = db.foreignKeys.filter(link => link.from !== key || !link.columns.includes(command.name))
          break
        case 'AT_AlterColumnType':
          if (column) Object.assign(column, { type: typeName(command.def.ColumnDef.typeName), list: !!command.def.ColumnDef.typeName?.arrayBounds, file: at.file, line: at.line })
          break
        case 'AT_SetNotNull':
          if (column) column.notNull = true
          break
        case 'AT_DropNotNull':
          if (column) column.notNull = false
          break
        case 'AT_ColumnDefault':
          if (column && command.def) Object.assign(column, { value: command.def, default: expression(command.def) })
          else if (column && !at.conditional) Object.assign(column, { value: undefined, default: undefined })
          break
        case 'AT_AddConstraint':
          constraint(owner, command.def.Constraint, at)
          break
        case 'AT_DropConstraint':
          if (at.conditional) break
          db.foreignKeys = db.foreignKeys.filter(link => link.from !== key || link.name !== command.name)
          owner.keys = owner.keys.filter(item => item.name !== command.name)
          owner.checks = owner.checks.filter(item => item.name !== command.name)
          break
        case 'AT_EnableRowSecurity':
        case 'AT_ForceRowSecurity':
          owner.rls = true
          break
        case 'AT_DisableRowSecurity':
          if (!at.conditional) owner.rls = false
          break
        // A disabled trigger stays listed: an extra "may" is cheaper than a missing effect.
        case 'AT_NoForceRowSecurity': case 'AT_ChangeOwner': case 'AT_ValidateConstraint': case 'AT_ReplicaIdentity':
        case 'AT_SetStatistics': case 'AT_SetRelOptions': case 'AT_ResetRelOptions': case 'AT_SetOptions': case 'AT_SetStorage':
        case 'AT_AddIdentity': case 'AT_SetIdentity': case 'AT_DropIdentity': case 'AT_AlterConstraint':
        case 'AT_EnableTrig': case 'AT_EnableAlwaysTrig': case 'AT_EnableTrigAll': case 'AT_EnableTrigUser':
        case 'AT_DisableTrig': case 'AT_DisableTrigAll': case 'AT_DisableTrigUser':
          break
        default:
          unclear(at, 'An ALTER TABLE change could not be read')
      }
    }
  }

  function rename(node: Tree, at: Context) {
    const relevant = /^OBJECT_(?:TABLE|VIEW|MATVIEW|COLUMN|TABCONSTRAINT|TRIGGER|POLICY|FUNCTION|ROUTINE|PROCEDURE|DOMAIN|SCHEMA)$/.test(node.renameType)
    if (!relevant) return
    if (at.conditional) return unclear(at, 'A rename inside a DO block could not be followed')
    const key = node.relation && relationKey(node.relation)
    const next: string = node.newname
    switch (node.renameType) {
      case 'OBJECT_TABLE':
      case 'OBJECT_VIEW':
      case 'OBJECT_MATVIEW': {
        const renamed = key.slice(0, key.indexOf('.') + 1) + next
        const view = db.views.get(key), owner = db.tables.get(key)
        if (view) {
          db.views.delete(key)
          db.views.set(renamed, { ...view, key: renamed })
        }
        if (owner) {
          db.tables.delete(key)
          db.tables.set(renamed, { ...owner, key: renamed })
        }
        for (const link of db.foreignKeys) {
          if (link.from === key) link.from = renamed
          if (link.to === key) link.to = renamed
        }
        for (const item of [...db.triggers, ...db.policies]) if (item.table === key) item.table = renamed
        return
      }
      case 'OBJECT_COLUMN': {
        const owner = db.tables.get(key)
        const column = owner?.columns.find(item => item.name === node.subname)
        if (column) Object.assign(column, { name: next, file: at.file, line: at.line })
        const swap = (list: string[]) => list.map(item => item === node.subname ? next : item)
        for (const item of owner?.keys ?? []) item.columns = swap(item.columns)
        for (const link of db.foreignKeys) if (link.from === key) link.columns = swap(link.columns)
        return
      }
      case 'OBJECT_TABCONSTRAINT':
        for (const link of db.foreignKeys) if (link.from === key && link.name === node.subname) link.name = next
        for (const item of db.tables.get(key)?.keys ?? []) if (item.name === node.subname) item.name = next
        return
      case 'OBJECT_TRIGGER':
        for (const item of db.triggers) if (item.table === key && item.name === node.subname) item.name = next
        return
      case 'OBJECT_POLICY':
        for (const item of db.policies) if (item.table === key && item.name === node.subname) item.name = next
        return
      default:
        unclear(at, 'A rename could not be followed')
    }
  }

  function drop(node: Tree, at: Context) {
    if (node.removeType === 'OBJECT_SCHEMA' && node.behavior === 'DROP_CASCADE') return unclear(at, 'A dropped schema could not be followed')
    // Inside DO it may not happen, so keep the object.
    if (at.conditional || !droppable.has(node.removeType)) return
    for (const object of node.objects ?? []) {
      const parts = names(object.List?.items ?? object.ObjectWithArgs?.objname)
      switch (node.removeType) {
        case 'OBJECT_TABLE':
          removeTable(qualify(parts))
          break
        case 'OBJECT_VIEW':
        case 'OBJECT_MATVIEW':
          db.views.delete(qualify(parts))
          break
        case 'OBJECT_TRIGGER':
          db.triggers = db.triggers.filter(item => item.table !== qualify(parts.slice(0, -1)) || item.name !== parts.at(-1))
          break
        case 'OBJECT_POLICY':
          db.policies = db.policies.filter(item => item.table !== qualify(parts.slice(0, -1)) || item.name !== parts.at(-1))
          break
        default: {
          const key = qualify(parts), all = db.routines.get(key) ?? []
          const signature = (object.ObjectWithArgs?.objargs ?? []).map((item: Tree) => argumentType(item.TypeName)).join(',')
          const kept = all.length > 1 ? all.filter(item => item.signature !== signature) : []
          if (kept.length) db.routines.set(key, kept)
          else {
            db.routines.delete(key)
            if (node.behavior === 'DROP_CASCADE') db.triggers = db.triggers.filter(item => qualify(item.routine) !== key)
          }
        }
      }
    }
  }

  function createRoutine(node: Tree, source: string, at: Context) {
    let language = node.sql_body ? 'sql' : ''
    let definer = false
    let sql: string | undefined
    let searchPath: string | undefined
    for (const { DefElem: option } of node.options ?? []) {
      if (option.defname === 'language') language = text(option.arg).toLowerCase()
      if (option.defname === 'as') sql = text(option.arg?.List?.items?.[0])
      if (option.defname === 'security') definer = !!option.arg?.Boolean?.boolval
      if (option.defname === 'set') searchPath = otherSearchPath(option.arg?.VariableSetStmt)
    }
    const signature = (node.parameters ?? []).map((item: Tree) => item.FunctionParameter)
      .filter((item: Tree) => !item.mode || routineModes.has(item.mode)).map((item: Tree) => argumentType(item.argType)).join(',')
    const key = qualify(names(node.funcname))
    db.routines.set(key, [...(db.routines.get(key) ?? []).filter(item => item.signature !== signature),
      { key, signature, language, definer, source, sql, searchPath, inline: node.sql_body, file: at.file, line: at.line }])
  }

  function createTrigger(node: Tree, at: Context) {
    const trigger: Trigger = {
      file: at.file, line: at.line, name: node.trigname, table: relationKey(node.relation), routine: names(node.funcname),
      events: node.events ?? 0, when: node.whenClause,
      transitions: (node.transitionRels ?? []).map((item: Tree) => item.TriggerTransition?.name),
    }
    table(trigger.table, at)
    db.triggers = db.triggers.filter(item => item.table !== trigger.table || item.name !== trigger.name)
    db.triggers.push(trigger)
  }

  function createPolicy(node: Tree, at: Context, altered = false) {
    const key = relationKey(node.table)
    table(key, at)
    const previous = db.policies.find(item => item.table === key && item.name === node.policy_name)
    const rules = [node.qual, node.with_check].filter(Boolean)
    const policy: Policy = {
      file: at.file, line: at.line, name: node.policy_name, table: key,
      command: node.cmd_name ?? previous?.command ?? 'all',
      rules: altered || at.conditional ? [...(previous?.rules ?? []), ...rules] : rules,
    }
    db.policies = db.policies.filter(item => item !== previous)
    db.policies.push(policy)
  }

  function doBlock(node: Tree, at: Context) {
    let code = ''
    let language = 'plpgsql'
    for (const { DefElem: option } of node.args ?? []) {
      if (option.defname === 'as') code = text(option.arg)
      if (option.defname === 'language') language = text(option.arg)
    }
    if (language !== 'plpgsql') return unclear(at, 'A DO block could not be read')
    const body = plpgsqlBody(parser, `CREATE FUNCTION pg_temp.setup() RETURNS void LANGUAGE plpgsql AS $pabalu_do$${code}$pabalu_do$`)
    if (body.dynamic) unclear(at, 'A DO block builds SQL at run time')
    const inner: Context = { ...at, conditional: true, lineAt: () => at.line }
    for (const statement of body.statements) apply(statement.kind, statement.node, '', inner)
  }

  /** A one-off SELECT can still create objects through the function it calls. */
  function setupCall(node: Tree, at: Context) {
    visit(node, (kind, part) => {
      if (kind !== 'FuncCall') return
      const parts = names(part.funcname)
      const routines = db.routines.get(qualify(parts))
      if (routines?.some(item => /\b(?:execute|create|alter|drop)\b/i.test(item.source.replace(/^[^$]*/, '')))) {
        unclear(at, `${parts.join('.')}() may change the schema`)
      } else if (!routines && !harmless(parts) && !(parts.length > 1 && setupSchemas.has(parts.at(-2)!)) && !/^pg_/.test(parts[0])) {
        unclear(at, `${parts.join('.')}() could not be read`)
      }
    })
  }

  function apply(kind: string, node: Tree, source: string, at: Context) {
    switch (kind) {
      case 'CreateStmt': return createTable(node, at)
      case 'AlterTableStmt': return alterTable(node, at)
      case 'RenameStmt': return rename(node, at)
      case 'DropStmt': return drop(node, at)
      case 'CreateTrigStmt': return createTrigger(node, at)
      case 'CreatePolicyStmt': return createPolicy(node, at)
      case 'AlterPolicyStmt': return createPolicy(node, at, true)
      case 'DoStmt': return doBlock(node, at)
      case 'SelectStmt':
        if (node.intoClause) return unclear(at, 'A table created with SELECT INTO is not read')
        return setupCall(node, at)
      case 'CallStmt': return setupCall({ FuncCall: node.funccall }, at)
      case 'VariableSetStmt':
        if (otherSearchPath(node)) unclear(at, 'A changed search_path is not followed')
        return
      case 'CreateFunctionStmt':
        // Nested in a DO block there is no source text to parse the body from.
        return source ? createRoutine(node, source, at) : unclear(at, 'A function created inside a DO block could not be read')
      case 'ViewStmt': {
        const key = relationKey(node.view)
        db.views.set(key, { key, query: node.query, file: at.file, line: at.line })
        return
      }
      case 'CreateTableAsStmt': {
        if (node.objtype !== 'OBJECT_MATVIEW') return unclear(at, 'CREATE TABLE AS is not read')
        const key = relationKey(node.into.rel)
        db.views.set(key, { key, query: node.query, file: at.file, line: at.line })
        return
      }
      case 'IndexStmt': {
        const owner = table(relationKey(node.relation), at)
        const parts = (node.indexParams ?? []).map((item: Tree) => item.IndexElem)
        owner.indexes.push(...parts.map((item: Tree) => item.expr).filter(Boolean), ...(node.whereClause ? [node.whereClause] : []))
        if (node.unique && !node.whereClause && parts.every((item: Tree) => item.name)) {
          owner.keys.push({ name: node.idxname ?? '', columns: parts.map((item: Tree) => item.name), primary: false })
        }
        return
      }
      case 'CreateDomainStmt':
        db.domains.set(typeName({ names: node.domainname }), (node.constraints ?? []).map((item: Tree) => item.Constraint.raw_expr).filter(Boolean))
        return
      case 'DefineStmt':
        if (node.kind === 'OBJECT_OPERATOR') unclear(at, 'Custom operators are not read')
        return
      default:
        if (!ignored.has(kind)) unclear(at, kind.replace(/Stmt$/, '') + ' statements are not read')
    }
  }

  const pending: { kind: string; node: Tree; source: string; at: Context }[] = []
  for (const { file, declarative } of order) {
    try {
      const parsed = parser.parse(files.get(file)!.replace(/^﻿/, ''))
      for (const statement of parsed.statements) {
        pending.push({ kind: statement.kind, node: statement.node, source: statement.text,
          at: { file, line: statement.line, declarative, conditional: false, lineAt: parsed.lineAt } })
      }
    } catch (error) {
      unclear({ file, line: errorLine(files.get(file)!, error) }, 'This SQL could not be parsed')
    }
  }
  // Declarative files have no order, so their tables come first.
  const ordered = [
    ...pending.filter(item => !item.at.declarative),
    ...pending.filter(item => item.at.declarative && item.kind === 'CreateStmt'),
    ...pending.filter(item => item.at.declarative && item.kind !== 'CreateStmt'),
  ]
  for (const { kind, node, source, at } of ordered) {
    try {
      apply(kind, node, source, at)
    } catch {
      unclear(at, 'A statement could not be read')
    }
  }
  return db
}

function argumentType(type: Tree) {
  return typeName(type) + (type?.arrayBounds ? '[]' : '')
}

function errorLine(sql: string, error: unknown) {
  // This position counts characters, unlike the byte offsets in a successful parse.
  const position = (error as { sqlDetails?: { cursorPosition?: number } })?.sqlDetails?.cursorPosition
  return position === undefined ? 1 : sql.slice(0, position).split('\n').length
}
