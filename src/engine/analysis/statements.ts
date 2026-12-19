import { Node, SyntaxKind, VariableDeclarationKind, type Block, type Node as AstNode } from 'ts-morph'
import { functionNode, references, unwrap } from '../project/syntax.js'
import { joinValues, sameValue } from './join.js'
import { assign, parameterValue } from './bindings.js'
import { callFrame } from './teaching.js'
import type { Walker } from './walker.js'
import { executeMongo } from '../mongodb/calls.js'
import { alternatives, clone, data, empty, hasPendingEdge, primitive, properties, settle, truth, unknown, type Frame, type Value } from './values.js'

export function sequence(walk: Walker, statements: AstNode[], paths: Frame[], entryBody = false) {
  for (const node of statements) {
    if (!paths.some(path => path.kind === 'next')) {
      walk.markDead(node)
      continue
    }
    let advancing = paths.filter(path => path.kind === 'next').flatMap(path => walk.exec(node,path))
    if (entryBody && node === statements.at(-1) && (Node.isExpressionStatement(node) || Node.isReturnStatement(node))) {
      advancing = walk.recordTail(advancing)
    }
    const completions = advancing.map(path => path.kind === 'next' ? settle(path,empty) : path)
    paths = walk.merge(node,[...paths.filter(path => path.kind !== 'next'),...completions])
  }
  return paths
}

export function execute(walk: Walker, node: AstNode, frame: Frame): Frame[] {
  if (frame.kind !== 'next') return [frame]
  return walk.visit(node, frame, () => statement(walk,node,frame))
}

function statement(walk: Walker, node: AstNode, frame: Frame): Frame[] {
  if (Node.isBlock(node)) {
    const paths = walk.sequence(node.getStatements(),[frame])
    const locals = blockScope(node)
    for (const path of paths) for (const local of locals) path.env.delete(local)
    return paths
  }
  if (Node.isExpressionStatement(node)) return walk.eval(node.getExpression(),frame)
  if (Node.isVariableStatement(node)) return walk.sequence(node.getDeclarations(),[frame])
  if (Node.isVariableDeclaration(node)) {
    const initializer = node.getInitializer()
    const paths = initializer ? walk.eval(initializer,frame) : [settle(frame,parameterValue(walk,node))]
    return paths.flatMap(path => path.kind === 'next' ? walk.bind(node,node.getNameNode(),path.value,path) : [path])
  }
  if (Node.isReturnStatement(node)) {
    const expression = node.getExpression()
    return (expression ? walk.eval(expression,frame) : [settle(frame,empty)]).map(path =>
      path.kind === 'next' ? completeReturn(walk, node, path) : path)
  }
  if (Node.isThrowStatement(node)) {
    const expression = node.getExpression()
    return (expression ? walk.eval(expression,frame) : [frame]).map(path =>
      path.kind === 'next' ? walk.stop(node,path,expression?.getText() ?? 'throw') : path)
  }
  if (Node.isIfStatement(node)) {
    const cond = node.getExpression(), then = node.getThenStatement(), otherwise = node.getElseStatement()
    return walk.eval(cond,frame).flatMap(path => path.kind !== 'next' ? [path] :
      walk.branch(cond,path,truth(path.value), yes => {
        if (otherwise) walk.markDead(otherwise)
        return walk.exec(then,narrow(cond,yes,true))
      }, no => {
        walk.markDead(then)
        narrow(cond,no,false)
        return otherwise ? walk.exec(otherwise,no) : [no]
      }))
  }
  if (Node.isTryStatement(node)) return attempt(walk,node,frame)
  if (Node.isSwitchStatement(node)) return switchPaths(walk,node,frame)
  if (Node.isForStatement(node) || Node.isWhileStatement(node) || Node.isDoStatement(node)) return loop(walk,node,frame)
  if (Node.isForOfStatement(node) || Node.isForInStatement(node)) return iterator(walk,node,frame)
  if (Node.isBreakStatement(node) || Node.isContinueStatement(node)) {
    return [{ ...frame, kind:Node.isBreakStatement(node) ? 'break' : 'continue', label:node.getLabel()?.getText() }]
  }
  if (Node.isLabeledStatement(node)) {
    return walk.exec(node.getStatement(),frame).map(path =>
      path.kind === 'break' && path.label === node.getLabel().getText() ? resume(path) : path)
  }
  if (functionNode(node) || Node.isInterfaceDeclaration(node) || Node.isTypeAliasDeclaration(node) ||
      Node.isEmptyStatement(node) || Node.isDebuggerStatement(node)) return [frame]
  if (Node.isClassDeclaration(node)) {
    if (node.getProperties().some(item => item.isStatic() && item.getInitializer()) || node.getStaticBlocks().length) {
      walk.report(node, 'code.unsupported', 'Class initialization may reach static effects',frame)
    }
    return [frame]
  }
  walk.report(node, 'code.unsupported', 'Unsupported statement may reach a Prisma effect',frame)
  return [frame]
}

const blockScopes = new WeakMap<Block, AstNode[]>()

function blockScope(block: Block) {
  let declarations = blockScopes.get(block)
  if (declarations) return declarations
  declarations = block.getStatements().flatMap(node =>
    Node.isVariableStatement(node) && node.getDeclarationKind() !== VariableDeclarationKind.Var
      ? node.getDeclarations().flatMap(declaration => bindings(declaration)) : [])
  blockScopes.set(block,declarations)
  return declarations
}

function bindings(node: import('ts-morph').VariableDeclaration | import('ts-morph').ParameterDeclaration) {
  return [node, ...node.getNameNode().getDescendants().filter(Node.isBindingElement)]
}

function narrow(input: AstNode, frame: Frame, expected: boolean): Frame {
  const node = unwrap(input)
  if (Node.isPrefixUnaryExpression(node) && node.getOperatorToken() === SyntaxKind.ExclamationToken) {
    return narrow(node.getOperand(),frame,!expected)
  }
  if (!Node.isIdentifier(node)) return frame
  const decl = references(node).find(item => frame.env.has(item))
  const previous = decl && frame.env.get(decl)
  if (decl && previous?.kind === 'alternatives') {
    const items = alternatives(previous).filter(item => truth(item) !== !expected)
    if (items.length) frame.env.set(decl,joinValues(items))
  }
  return frame
}

function completeReturn(walk: Walker, site: AstNode, path: Frame): Frame {
  if (hasPendingEdge(path)) walk.flow.step(site, 'stop', 'return', path, { stopValue: returnValue(site) })
  return { ...path, kind:'return' }
}

function returnValue(site: AstNode) {
  if (!Node.isReturnStatement(site)) return
  const expression = site.getExpression()
  if (!expression) return
  if (Node.isNullLiteral(expression)) return 'null'
  if (Node.isObjectLiteralExpression(expression)) {
    const property = expression.getProperty('error')
    const value = property && Node.isPropertyAssignment(property) && property.getInitializer()
    if (value && Node.isStringLiteral(value)) return value.getLiteralText()
  }
}

function attempt(walk: Walker, node: import('ts-morph').TryStatement, frame: Frame): Frame[] {
  const catcher = node.getCatchClause(), finalizer = node.getFinallyBlock()
  let paths = walk.exec(node.getTryBlock(),clone(frame,{capture:!!catcher || frame.capture}))
  if (catcher) {
    if (!paths.some(path => path.kind === 'throw' || path.kind === 'terminate')) walk.markDead(catcher)
    const failures = paths.filter(path => path.kind === 'throw' || path.kind === 'terminate')
    const catches = walk.merge(catcher,failures.map(path => ({...resume(path),edge:'catch',capture:frame.capture})))
    paths = [
      ...paths.filter(path => path.kind !== 'throw' && path.kind !== 'terminate').map(path => ({...path,capture:frame.capture})),
      ...catches.flatMap(path => {
        const variable = catcher.getVariableDeclaration()
        const starts = variable ? walk.bind(variable,variable.getNameNode(),path.value,path) : [path]
        const results = starts.flatMap(start => walk.exec(catcher.getBlock(),start))
        if (variable) for (const result of results) for (const binding of bindings(variable)) result.env.delete(binding)
        return results
      }),
    ]
  }
  if (finalizer) {
    paths = walk.merge(finalizer,paths).flatMap(path => {
      if (path.kind === 'diverge') return [path]
      return walk.exec(finalizer,{...resume(path),edge:'finally'}).map(end =>
        end.kind !== 'next' ? end : {...end,kind:path.kind,label:path.label,value:path.value})
    })
  }
  return paths
}

function switchPaths(walk: Walker, node: import('ts-morph').SwitchStatement, frame: Frame) {
  const clauses = node.getClauses()
  return walk.eval(node.getExpression(),frame).flatMap(start => {
    if (start.kind !== 'next') return [start]
    const selected = start.value
    let pending: Frame[] = [start]
    let stopped: Frame[] = []
    const entries = new Map<number, Frame[]>()
    const fallback = clauses.findIndex(Node.isDefaultClause)
    for (const [index,clause] of clauses.entries()) {
      if (!Node.isCaseClause(clause)) continue
      pending = walk.merge(clause, pending.flatMap(path =>
        walk.eval(clause.getExpression(),path).flatMap(candidate => {
          if (candidate.kind !== 'next') { stopped.push(candidate); return [] }
          const value = candidate.value
          const match = selected.kind === 'primitive' && value.kind === 'primitive' ? selected.value === value.value : undefined
          walk.flow.step(clause.getExpression(),'check',clause.getExpression().getText(),candidate,{ checkMode: 'switch' })
          if (match !== false) entries.set(index, [clone(candidate,{edge:'case ' + clause.getExpression().getText()})])
          return match === true ? [] : [clone(candidate,{edge:'no match'})]
        })))
    }
    if (fallback >= 0) entries.set(fallback, pending.map(path => ({...path, edge:'default'})))
    else stopped.push(...pending)
    let fallthrough: Frame[] = []
    for (const [index,clause] of clauses.entries()) {
      const incoming = walk.merge(clause, [...fallthrough, ...(entries.get(index) ?? [])])
      fallthrough = []
      for (const end of walk.sequence(clause.getStatements(),incoming)) {
        if (end.kind === 'next') fallthrough.push(end)
        else stopped.push(end.kind === 'break' && !end.label ? resume(end) : end)
      }
      stopped = walk.merge(clause, stopped)
    }
    return [...stopped,...fallthrough]
  })
}

function resume(path: Frame): Frame {
  return { ...path, kind:'next', label:undefined }
}

type Loop = import('ts-morph').ForStatement | import('ts-morph').WhileStatement | import('ts-morph').DoStatement
function loop(walk: Walker, node: Loop, frame: Frame): Frame[] {
  const outer = frame.displayFrames
  const retry = retryRoutine(node)
  if (retry) frame = { ...frame, displayFrames: [...(outer ?? []), callFrame(node, node, 'Retry on error', frame, 'retry')] }
  const init = Node.isForStatement(node) ? node.getInitializer() : undefined
  const increment = Node.isForStatement(node) ? node.getIncrementor() : undefined
  const cond = Node.isForStatement(node) ? node.getCondition() : node.getExpression()
  const body = node.getStatement()
  const labelOwner = node.getParent()
  const label = Node.isLabeledStatement(labelOwner) ? labelOwner.getLabel().getText() : undefined
  const initial = init && Node.isVariableDeclarationList(init) ? walk.sequence(init.getDeclarations(),[frame]) : init ? walk.eval(init,frame) : [frame]
  return initial.flatMap(start => {
    if (start.kind !== 'next') return [start]
    function iteration(path: Frame, firstDo: boolean) {
      const exits: Frame[] = []
      const enter = (open: Frame) => walk.exec(body,open).flatMap(end => {
        if (end.kind === 'break' && (!end.label || end.label === label)) {
          exits.push(resume(end))
          return []
        }
        if (end.kind !== 'next' && (end.kind !== 'continue' || (end.label && end.label !== label))) return [end]
        const step = resume(end)
        return increment ? walk.eval(increment,step) : [step]
      })
      const back = firstDo || !cond ? enter(path) : walk.eval(cond,path).flatMap(candidate => {
        if (candidate.kind !== 'next') return [candidate]
        return walk.branch(cond,candidate,truth(candidate.value),enter,no => {
          walk.markDead(body)
          exits.push(no)
          return []
        }, 'loop')
      })
      const joined = walk.merge(node,back)
      return { exits:[...exits, ...joined.filter(end => end.kind !== 'next')], back:joined.find(end => end.kind === 'next') }
    }
    return loopDataflow(walk,node,start,iteration,Node.isDoStatement(node))
  }).map(path => retry ? { ...path, displayFrames: outer } : path)
}

function retryRoutine(node: Loop) {
  const condition = Node.isForStatement(node) ? node.getCondition() : node.getExpression()
  if (condition && condition.getKind() !== SyntaxKind.TrueKeyword) return false
  const body = node.getStatement()
  const statements = Node.isBlock(body) ? body.getStatements() : [body]
  const attempt = statements.length === 1 && statements[0]
  if (!attempt || !Node.isTryStatement(attempt) || attempt.getFinallyBlock()) return false
  const catcher = attempt.getCatchClause()
  const success = attempt.getTryBlock().getStatements().at(-1)
  if (!catcher || !success || !Node.isReturnStatement(success) || !success.getExpression()) return false
  const failure = catcher.getBlock().getStatements().at(-1)
  return !failure || !(Node.isReturnStatement(failure) || Node.isThrowStatement(failure) || Node.isBreakStatement(failure))
}

function loopDataflow(
  walk: Walker, site: AstNode, start: Frame,
  iteration: (path: Frame, first: boolean) => { exits: Frame[]; back?: Frame },
  first: boolean,
) {
  const { exits:initialExits, back } = iteration(start,first)
  let exits = initialExits
  let header = back && loopHeader(back)
  for (let round = 0; header && round < 16; round++) {
    const step = iteration(clone(header),false)
    exits = walk.merge(site,[...exits,...step.exits])
    if (!step.back) return exits
    const joined = walk.merge(site,[header,loopHeader(step.back)])[0]
    if (sameState(header,joined)) return [...exits,{ ...joined, kind:'diverge' as const }]
    header = joined
  }
  if (header) {
    walk.report(site, 'scan.limit', 'Loop state did not stabilize and may reach additional effects',header)
    return [...exits, { ...header, kind:'diverge' as const }]
  }
  return exits
}

function loopHeader(path: Frame) {
  const frame = settle(path,empty)
  if (!frame.objects.size) return frame
  const live = new Set<Value>()
  const pending = [...frame.env.values(), ...frame.globals.values(), ...(frame.receiver ? [frame.receiver] : [])]
  while (pending.length) {
    const value = pending.pop()!
    if (live.has(value)) continue
    live.add(value)
    if (value.kind === 'object') {
      pending.push(...properties(value,frame).values(), ...(value.setters?.values() ?? []))
    } else if (value.kind === 'alternatives') pending.push(...value.items)
    else if (value.kind === 'map') pending.push(...(frame.objects.get(value)?.values() ?? []))
    else if (value.kind === 'array') pending.push(...value.entries,...(frame.objects.get(value)?.values() ?? []))
    else if (value.kind === 'promise') pending.push(value.value)
    else if (value.kind === 'external' && value.auth) pending.push(value.auth.config)
    else if (value.kind === 'method') pending.push(value.receiver)
    else if (value.kind === 'fn') {
      pending.push(...(value.closure?.values() ?? []), ...(value.bound ?? []))
      if (value.receiver) pending.push(value.receiver)
    }
  }
  frame.objects = new Map([...frame.objects].filter(([object]) => live.has(object)))
  return frame
}

function sameState(left: Frame, right: Frame) {
  const equal = (a: Value, b: Value | undefined) => b !== undefined && sameValue(a,b)
  const sameMap = <K>(a: Map<K,Value>, b: Map<K,Value> | undefined) =>
    b !== undefined && a.size === b.size && [...a].every(([key,value]) => equal(value,b.get(key)))
  return sameMap(left.env,right.env) && sameMap(left.globals,right.globals) &&
    left.objects.size === right.objects.size && [...left.objects].every(([key,value]) => sameMap(value,right.objects.get(key))) &&
    left.predecessors.size === right.predecessors.size && [...left.predecessors.keys()].every(edge => right.predecessors.has(edge)) &&
    left.writes.size === right.writes.size && [...left.writes].every(key => right.writes.has(key)) &&
    left.mayWrites.size === right.mayWrites.size && [...left.mayWrites].every(key => right.mayWrites.has(key))
}

function iterator(walk: Walker, node: import('ts-morph').ForOfStatement | import('ts-morph').ForInStatement, frame: Frame) {
  const body = node.getStatement()
  const binding = node.getInitializer()
  const owner = node.getParent()
  const label = Node.isLabeledStatement(owner) ? owner.getLabel().getText() : undefined
  const declaration = Node.isVariableDeclarationList(binding) ? binding.getDeclarations()[0] : undefined
  // `for await` over a MongoDB cursor or query runs it.
  const awaited = Node.isForOfStatement(node) && node.isAwaited()
  const run = (path: Frame): Frame[] => awaited && path.kind === 'next' && (path.value.kind === 'mongo-cursor' || path.value.kind === 'mongo-query')
    ? executeMongo(walk,path.value,path,node.getExpression()).map(done => done.kind === 'next' ? settle(done,data) : done) : [path]
  return walk.eval(node.getExpression(),frame).flatMap(run).flatMap(start => {
    if (start.kind !== 'next') return [start]
    const iterable = start.value
    const changes = start.objects.get(iterable)
    const exact = Node.isForOfStatement(node) && iterable.kind === 'array' && !iterable.open && !changes
    if (exact && !iterable.entries.length) { walk.markDead(body); return [start] }
    walk.flow.step(node.getExpression(),'check',node.getExpression().getText(),start)

    function item(path: Frame, value: Value) {
      const inputs = declaration ? walk.bind(declaration,declaration.getNameNode(),value,path) : assign(walk,binding,value,path)
      const exits: Frame[] = []
      const continuing: Frame[] = []
      for (const end of inputs.flatMap(input => walk.exec(body,input))) {
        if (end.kind === 'next' || (end.kind === 'continue' && (!end.label || end.label === label))) {
          continuing.push(resume(end))
        } else {
          exits.push(end.kind === 'break' && (!end.label || end.label === label) ? resume(end) : end)
        }
      }
      return { exits, back:walk.merge(node,continuing)[0] }
    }

    const first = clone(start,{edge:'item'})
    if (!exact) {
      const entries = iterable.kind === 'array' && Node.isForOfStatement(node) ?
        [...iterable.entries,...(changes?.values() ?? [])] : []
      const expression = node.getExpression()
      const element = Node.isForOfStatement(node) ? expression.getType().getArrayElementType() : undefined
      const typed: Value = element && !element.isAny() && !element.isUnknown() ? {kind:'typed',node:expression,type:element} : unknown
      const value = entries.length ? joinValues(entries,() =>
        walk.report(node, 'value.hidden', 'Iterable values may hide additional effects',start),start) : typed
      const outcomes = loopDataflow(walk,node,first,path => {
        const step = item(path,value)
        if (step.back) step.exits.push(clone(step.back,{edge:'done'}))
        return step
      },false)
      return [clone(start,{edge:'empty'}), ...outcomes]
    }
    let continuing: Frame | undefined = first
    let exits: Frame[] = []
    for (const value of iterable.entries) {
      if (!continuing) break
      const step = item(continuing,value)
      exits = walk.merge(node,[...exits,...step.exits])
      continuing = step.back
    }
    return continuing ? [...exits,continuing] : exits
  })
}
