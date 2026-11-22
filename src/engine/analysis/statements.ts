import { Node, type Node as AstNode } from 'ts-morph'
import { functionNode } from '../project/syntax.js'
import { assign, parameterValue } from './bindings.js'
import type { Walker } from './walker.js'
import { capabilities, clone, empty, primitive, settle, truth, unknown, type Frame, type Value } from './values.js'

export function sequence(walk: Walker, statements: AstNode[], paths: Frame[]) {
  for (const node of statements) {
    if (!paths.some(path => path.kind === 'next')) {
      walk.markDead(node)
      continue
    }
    paths = walk.limit(node,paths.flatMap(frame => frame.kind === 'next' ? walk.exec(node,frame) : [frame]))
  }
  return paths
}

export function execute(walk: Walker, node: AstNode, frame: Frame): Frame[] {
  if (frame.kind !== 'next') return [frame]
  return walk.visit(node, frame, () => statement(walk,node,frame))
}

function statement(walk: Walker, node: AstNode, frame: Frame): Frame[] {
  if (Node.isBlock(node)) return walk.sequence(node.getStatements(),[frame])
  if (Node.isExpressionStatement(node)) return walk.eval(node.getExpression(),frame)
  if (Node.isVariableStatement(node)) return walk.sequence(node.getDeclarations(),[frame])
  if (Node.isVariableDeclaration(node)) {
    const initializer = node.getInitializer()
    const paths = initializer ? walk.eval(initializer,frame) : [settle(frame,parameterValue(walk,node))]
    return paths.flatMap(path => path.kind === 'next' ? walk.bind(node,node.getNameNode(),path.value,path) : [path])
  }
  if (Node.isReturnStatement(node)) {
    const expression = node.getExpression()
    return (expression ? walk.eval(expression,frame,true) : [settle(frame,empty)]).map(path =>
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
        return walk.exec(then,yes)
      }, no => {
        walk.markDead(then)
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
      walk.report(node,'Class initialization may reach static effects',frame)
    }
    return [frame]
  }
  walk.report(node,'Unsupported statement may reach a Prisma effect',frame)
  return [frame]
}

function completeReturn(walk: Walker, site: AstNode, path: Frame): Frame {
  if (path.edge) walk.flow.step(site, 'stop', 'return', path)
  return { ...path, kind:'return' }
}

function attempt(walk: Walker, node: import('ts-morph').TryStatement, frame: Frame): Frame[] {
  const catcher = node.getCatchClause(), finalizer = node.getFinallyBlock()
  let paths = walk.exec(node.getTryBlock(),clone(frame,{capture:!!catcher || frame.capture}))
  if (catcher) {
    if (!paths.some(path => path.kind === 'throw')) walk.markDead(catcher)
    paths = paths.flatMap(path => {
      if (path.kind !== 'throw') return [{...path,capture:frame.capture}]
      const open = {...resume(path),edge:'catch',capture:frame.capture}
      const variable = catcher.getVariableDeclaration()
      const starts = variable ? walk.bind(variable,variable.getNameNode(),path.value,open) : [open]
      return starts.flatMap(start => walk.exec(catcher.getBlock(),start))
    })
  }
  if (finalizer) {
    paths = paths.flatMap(path => {
      if (path.kind === 'diverge') return [path]
      return walk.exec(finalizer,{...resume(path),edge:'finally'}).map(end =>
        end.kind !== 'next' ? end : {...end,kind:path.kind,label:path.label,value:path.value})
    })
  }
  return paths
}

function switchPaths(walk: Walker, node: import('ts-morph').SwitchStatement, frame: Frame) {
  const clauses = node.getClauses()
  function body(index: number,path: Frame) {
    return walk.sequence(clauses.slice(index).flatMap(clause => clause.getStatements()),[path])
      .map(end => end.kind === 'break' && !end.label ? resume(end) : end)
  }
  return walk.eval(node.getExpression(),frame).flatMap(start => {
    if (start.kind !== 'next') return [start]
    const selected = start.value
    let pending = [start]
    const paths: Frame[] = []
    const fallback = clauses.findIndex(Node.isDefaultClause)
    for (const [index,clause] of clauses.entries()) {
      if (!Node.isCaseClause(clause)) continue
      pending = pending.flatMap(path => {
        if (path.kind !== 'next') { paths.push(path); return [] }
        return walk.eval(clause.getExpression(),path).flatMap(candidate => {
          if (candidate.kind !== 'next') { paths.push(candidate); return [] }
          const value = candidate.value
          const match = selected.kind === 'primitive' && value.kind === 'primitive' ? selected.value === value.value : undefined
          walk.flow.step(clause.getExpression(),'check',clause.getExpression().getText(),candidate)
          if (match !== false) paths.push(...body(index,clone(candidate,{edge:'case ' + clause.getExpression().getText()})))
          return match === true ? [] : [clone(candidate,{edge:'no match'})]
        })
      })
    }
    const results = paths.concat(pending.flatMap(path => fallback < 0 ? [path] : body(fallback,{...path,edge:'default'})))
    return results
  })
}

function resume(path: Frame): Frame {
  return { ...path, kind:'next', label:undefined }
}

type Loop = import('ts-morph').ForStatement | import('ts-morph').WhileStatement | import('ts-morph').DoStatement
function loop(walk: Walker, node: Loop, frame: Frame): Frame[] {
  const init = Node.isForStatement(node) ? node.getInitializer() : undefined
  const increment = Node.isForStatement(node) ? node.getIncrementor() : undefined
  const cond = Node.isForStatement(node) ? node.getCondition() : node.getExpression()
  const body = node.getStatement()
  const literalForever = !cond || Node.isTrueLiteral(cond)
  const labelOwner = node.getParent()
  const label = Node.isLabeledStatement(labelOwner) ? labelOwner.getLabel().getText() : undefined
  const initial = init && Node.isVariableDeclarationList(init) ? walk.sequence(init.getDeclarations(),[frame]) : init ? walk.eval(init,frame) : [frame]
  function iteration(path: Frame, round: number, firstDo = false, previous?: Frame): Frame[] {
    if (path.kind !== 'next') return [path]
    const enter = (open: Frame): Frame[] => {
      if (round >= 3) {
        if (previous && sameState(open,previous)) return [{...open,kind:'diverge'}]
        // Values can change between iterations. Preserve the possibility of a later exit.
        walk.report(node,'Loop analysis limit may reach additional effects',open)
        if (literalForever) return [{...open,kind:'diverge'}, clone(open)]
        return [open]
      }
      const snapshot = clone(open)
      return walk.exec(body,open).flatMap(end => {
        if (end.kind === 'break' && (!end.label || end.label === label)) return [resume(end)]
        if (end.kind !== 'next' && (end.kind !== 'continue' || (end.label && end.label !== label))) return [end]
        const step = resume(end)
        return (increment ? walk.eval(increment,step) : [step]).flatMap(next => iteration(next,round + 1,false,snapshot))
      })
    }
    if (firstDo || !cond) return enter(path)
    return walk.eval(cond,path).flatMap(candidate => {
      if (candidate.kind !== 'next') return [candidate]
      return walk.branch(cond,candidate,truth(candidate.value),enter,no => {
        if (round === 0) walk.markDead(body)
        return [no]
      })
    })
  }
  return initial.flatMap(path => iteration(path,0,Node.isDoStatement(node)))
}

function sameState(left: Frame, right: Frame) {
  const equal = (a: Value, b: Value | undefined) => a === b || (a.kind === 'primitive' && b?.kind === 'primitive' && Object.is(a.value,b.value))
  return left.env.size === right.env.size && [...left.env].every(([key,value]) => equal(value,right.env.get(key))) &&
    left.globals.size === right.globals.size && [...left.globals].every(([key,value]) => equal(value,right.globals.get(key))) &&
    left.objects.size === right.objects.size && [...left.objects].every(([key,value]) => value === right.objects.get(key)) &&
    left.writes.size === right.writes.size && [...left.writes].every(key => right.writes.has(key))
}

function iterator(walk: Walker, node: import('ts-morph').ForOfStatement | import('ts-morph').ForInStatement, frame: Frame) {
  const body = node.getStatement()
  const binding = node.getInitializer()
  return walk.eval(node.getExpression(),frame).flatMap(start => {
    if (start.kind !== 'next') return [start]
    const sequence = start.value
    const exact = Node.isForOfStatement(node) && sequence.kind === 'array' && !sequence.open
    const values: Value[] = exact ? sequence.entries : [unknown]
    if (!values.length) { walk.markDead(body); return [start] }
    walk.flow.step(node.getExpression(),'check',node.getExpression().getText(),start)
    let paths = [clone(start,{edge:'item'})]
    const stopped: Frame[] = exact ? [] : [clone(start,{edge:'empty'})]
    for (const item of values.slice(0,24)) {
      paths = walk.limit(node,paths.flatMap(path => {
        if (path.kind !== 'next') { stopped.push(path); return [] }
        const decl = Node.isVariableDeclarationList(binding) ? binding.getDeclarations()[0] : undefined
        const inputs = decl ? walk.bind(decl,decl.getNameNode(),item,path) : assign(walk,binding,item,path)
        return inputs.flatMap(input => walk.exec(body,input)).flatMap(end => {
          if (end.kind === 'break' && !end.label) { stopped.push(resume(end)); return [] }
          return [end.kind === 'continue' && !end.label ? resume(end) : end]
        })
      }))
    }
    if (values.length > 24 && paths.some(path => path.kind === 'next')) walk.report(node,'Iterator analysis limit may reach additional effects',paths[0])
    return [...stopped,...paths]
  })
}
