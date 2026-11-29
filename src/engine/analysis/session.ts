import { Node, SyntaxKind, VariableDeclarationKind, type CallExpression } from 'ts-morph'
import { functionNode, importSite, references, unwrap } from '../project/syntax.js'

function constant(node: Node) {
  if (!Node.isIdentifier(node)) return
  const [decl] = references(node)
  if (decl && Node.isVariableDeclaration(decl) && decl.getVariableStatement()?.getDeclarationKind() === VariableDeclarationKind.Const) return decl.getInitializer()
}
function localBody(call: CallExpression) {
  const [decl] = references(call.getExpression())
  const fn = decl && (functionNode(decl) ?? (Node.isVariableDeclaration(decl) && decl.getVariableStatement()?.getDeclarationKind() === VariableDeclarationKind.Const && functionNode(decl.getInitializer() ?? decl)))
  return fn || undefined
}
function awaited(node?: Node) {
  return node && Node.isAwaitExpression(unwrap(node)) ? unwrap(node).asKindOrThrow(SyntaxKind.AwaitExpression).getExpression() : undefined
}
function only(node: Node) {
  return Node.isBlock(node) ? (node.getStatements().length === 1 ? node.getStatements()[0] : undefined) : node
}
function absent(node?: Node) {
  return !node || Node.isNullLiteral(node) || Node.isFalseLiteral(node)
}
function stops(node?: Node) {
  if (!node) return false
  if (Node.isThrowStatement(node)) return true
  const expr = Node.isExpressionStatement(node) && node.getExpression()
  if (!expr || !Node.isCallExpression(expr)) return false
  const callee = importSite(expr.getExpression())
  return callee?.module === 'next/navigation' && ['redirect','permanentRedirect','notFound'].includes(callee.name)
}

function cookieToken(input: Node, depth=0): boolean {
  if (depth>6) return false
  const value=unwrap(input), init=constant(value)
  if (init) return cookieToken(init,depth+1)
  if (!Node.isPropertyAccessExpression(value) || value.getName()!=='value') return false
  const get=value.getExpression()
  if (!Node.isCallExpression(get)) return false
  const method=get.getExpression()
  if (!Node.isPropertyAccessExpression(method) || method.getName()!=='get') return false
  const receiver=unwrap(method.getExpression())
  const cookies=awaited(constant(receiver) ?? receiver)
  const imported=cookies && Node.isCallExpression(cookies) && importSite(cookies.getExpression())
  return !!imported && imported.module==='next/headers' && imported.name==='cookies'
}

/** Only a cookie passed to an awaited signature verifier with a null-on-failure wrapper qualifies. */
function verifiedCookie(call: CallExpression) {
  const fn=localBody(call), body=fn?.getBody()
  if (!fn || !body || !Node.isBlock(body) || body.getStatements().length!==1) return false
  const attempt=body.getStatements()[0]
  if (!Node.isTryStatement(attempt) || attempt.getFinallyBlock()) return false
  const catchBlock=attempt.getCatchClause()?.getBlock()
  const fallback=catchBlock && only(catchBlock)
  if (!fallback || !Node.isReturnStatement(fallback) || !absent(fallback.getExpression())) return false
  const first=attempt.getTryBlock().getStatements()[0]
  if (!first || !Node.isVariableStatement(first)) return false
  const verify=awaited(first.getDeclarations()[0]?.getInitializer())
  if (!verify || !Node.isCallExpression(verify)) return false
  const imported=importSite(verify.getExpression()), token=verify.getArguments()[0]
  if (imported?.module!=='jose' || imported.name!=='jwtVerify' || !token) return false
  const index=fn.getParameters().findIndex(p=>references(token).includes(p))
  const arg=call.getArguments()[index]
  if (!arg || !cookieToken(arg)) return false
  const binding=first.getDeclarations()[0].getNameNode()
  if (!Node.isObjectBindingPattern(binding)) return false
  const payload=binding.getElements().find(e=>(e.getPropertyNameNode() ?? e.getNameNode()).getText()==='payload')
  if (!payload) return false
  const carriesIdentity=(expr: Node):boolean => {
    expr=unwrap(expr)
    if (Node.isConditionalExpression(expr)) return [expr.getWhenTrue(),expr.getWhenFalse()].every(v=>absent(v)||carriesIdentity(v))
    if (Node.isObjectLiteralExpression(expr)) return expr.getProperties().some(p=>Node.isPropertyAssignment(p) && !!p.getInitializer() && carriesIdentity(p.getInitializerOrThrow()))
    return Node.isPropertyAccessExpression(expr) && /^(?:sub|id|.+Id)$/.test(expr.getName()) && references(expr.getExpression()).includes(payload)
  }
  const returns=attempt.getTryBlock().getDescendantsOfKind(SyntaxKind.ReturnStatement)
  return returns.some(r=>!!r.getExpression() && carriesIdentity(r.getExpressionOrThrow())) &&
    returns.every(r=>absent(r.getExpression()) || carriesIdentity(r.getExpressionOrThrow()))
}

function methodCall(node:Node|undefined,name:string) {
  if (!node || !Node.isCallExpression(node)) return
  const target=node.getExpression()
  if (Node.isPropertyAccessExpression(target) && target.getName()===name) return {base:target.getExpression(),args:node.getArguments()}
}

function builtin(node:Node,name:string) {
  return Node.isIdentifier(node) && node.getText()===name && references(node).every(d=>d.getSourceFile().isDeclarationFile())
}

function cryptoCall(node:Node|undefined,name:string) {
  if (!node || !Node.isCallExpression(node)) return
  const ref=importSite(node.getExpression())
  if (ref?.name===name && ['crypto','node:crypto'].includes(ref.module)) return node
}

function bufferArg(node:Node|undefined) {
  const from=methodCall(node,'from')
  if (from && builtin(from.base,'Buffer')) return from.args[0]
}

/** Trace both halves of one cookie through the verifier and back to the returned payload. */
function hmacComparison(condition:Node): Node|undefined {
  if (!Node.isPrefixUnaryExpression(condition) || condition.getOperatorToken()!==SyntaxKind.ExclamationToken) return
  const equal=cryptoCall(condition.getOperand(),'timingSafeEqual')
  if (!equal || equal.getArguments().length!==2) return
  const [signature,expected]=equal.getArguments().map(bufferArg)
  const signer=expected && constant(expected)
  if (!signature || !signer || !Node.isCallExpression(signer)) return
  const fn=localBody(signer), body=fn?.getBody()
  const ret=body && only(body)
  if (!fn || !ret || !Node.isReturnStatement(ret)) return
  const digest=methodCall(ret.getExpression(),'digest'), update=methodCall(digest?.base,'update')
  const hmac=cryptoCall(update?.base,'createHmac')
  if (!hmac || !update || !update.args[0] || !hmac.getArguments()[1]) return
  const params=fn.getParameters()
  const index=(arg:Node)=>params.findIndex(p=>references(arg).includes(p))
  const data=signer.getArguments()[index(update.args[0])]
  const key=signer.getArguments()[index(hmac.getArguments()[1])]
  const keySource=key && awaited(key)
  // Recognize a separate zero-argument key provider, never cookie material as the key.
  if (!data || !keySource || !Node.isCallExpression(keySource) || keySource.getArguments().length || !localBody(keySource)) return
  const payload=references(data)[0], tag=references(signature)[0]
  if (!payload || !tag || !Node.isBindingElement(payload) || !Node.isBindingElement(tag)) return
  const pattern=payload.getParent()
  if (!Node.isArrayBindingPattern(pattern) || pattern!==tag.getParent() || pattern.getElements()[0]!==payload || pattern.getElements()[1]!==tag ||
      payload.getInitializer() || tag.getInitializer()) return
  const decl=pattern.getParent()
  if (!Node.isVariableDeclaration(decl) || decl.getVariableStatement()?.getDeclarationKind()!==VariableDeclarationKind.Const) return
  const split=methodCall(decl.getInitializer(),'split')
  if (split && split.args.length===1 && Node.isStringLiteral(split.args[0]) && cookieToken(split.base)) return payload
}

function hmacSession(body:Node):boolean {
  if (!Node.isBlock(body)) return false
  let verified:Node|undefined
  for(const stmt of body.getStatements()) {
    if (Node.isVariableStatement(stmt)) continue
    if (Node.isIfStatement(stmt) && !stmt.getElseStatement()) {
      const end=only(stmt.getThenStatement())
      if (!end || !Node.isReturnStatement(end) || !absent(end.getExpression())) return false
      verified ??= hmacComparison(stmt.getExpression())
      continue
    }
    if (!verified || !Node.isTryStatement(stmt) || stmt.getFinallyBlock() || stmt!==body.getStatements().at(-1)) return false
    const catcher=stmt.getCatchClause()?.getBlock(), fallback=catcher && only(catcher)
    if (!fallback || !Node.isReturnStatement(fallback) || !absent(fallback.getExpression())) return false
    const statements=stmt.getTryBlock().getStatements()
    for(const s of statements.slice(0,-1)) {
      if(Node.isVariableStatement(s)) continue
      const end=Node.isIfStatement(s) && !s.getElseStatement() && only(s.getThenStatement())
      if(!end || !Node.isReturnStatement(end) || !absent(end.getExpression())) return false
    }
    const ret=statements.at(-1), id=ret && Node.isReturnStatement(ret) && ret.getExpression()
    const init=id ? constant(id) : undefined, parse=init && methodCall(unwrap(init),'parse')
    const decode=parse && methodCall(parse.args[0],'toString'), encoded=bufferArg(decode?.base)
    return !!parse && builtin(parse.base,'JSON') && !!encoded && references(encoded).includes(verified)
  }
  return false
}

function forwardedGuard(statement:Node) {
  if (!Node.isTryStatement(statement) || statement.getFinallyBlock()) return
  const returned=only(statement.getTryBlock())
  const call=returned && Node.isReturnStatement(returned) && awaited(returned.getExpression())
  const handler=statement.getCatchClause()?.getBlock().getStatements()
  if (!call || !Node.isCallExpression(call) || !handler?.length || !stops(handler.at(-1))) return
  if (handler.slice(0,-1).every(s=>Node.isIfStatement(s) && !s.getElseStatement() && stops(only(s.getThenStatement())))) return call
}

export class SessionGuards {
  readonly reads = new Map<Node,'session'|'supabase'>()
  private readonly active=new Set<Node>()
  private readonly guards=new Map<Node,boolean>()

  private subject(input: Node,depth=0): boolean {
    if (depth>12) return false
    const node=unwrap(input), init=constant(node)
    if (init) return this.subject(init,depth+1)
    const source=awaited(node)
    if (Node.isPropertyAccessExpression(node) && ['user','id','sub'].includes(node.getName()) && this.subject(node.getExpression(),depth+1)) return true
    if (source && Node.isCallExpression(source)) {
      const ref=importSite(source.getExpression())
      if (this.reads.get(source)==='session' || (ref?.module==='next-auth' || ref?.module==='next-auth/next') && ref.name==='getServerSession') return true
      return verifiedCookie(source) || this.summary(source,true,depth+1)
    }
    // A Supabase response envelope is truthy even for anonymous callers.
    // Resolve object destructuring and property reads back to the exact auth call.
    const path:string[]=[]
    let base:Node|undefined=node
    for(let i=0;base && i<12;i++) {
      if(Node.isPropertyAccessExpression(base)) {path.unshift(base.getName());base=base.getExpression();continue}
      if(Node.isIdentifier(base)) {
        const value=constant(base)
        if(value) {base=unwrap(value);continue}
        let decl:Node|undefined=references(base)[0]
        while(decl && Node.isBindingElement(decl)) {
          if(decl.getInitializer() || !Node.isObjectBindingPattern(decl.getParent())) return false
          path.unshift((decl.getPropertyNameNode() ?? decl.getNameNode()).getText())
          decl=decl.getParent().getParent()
        }
        if(decl && Node.isVariableDeclaration(decl) && decl.getVariableStatement()?.getDeclarationKind()===VariableDeclarationKind.Const) {base=decl.getInitializer();continue}
      }
      break
    }
    const origin=base && awaited(base)
    return !!origin && this.reads.get(origin)==='supabase' && ['data.user','data.session','data.claims'].includes(path.join('.'))
  }

  private missing(node: Node,depth:number): boolean {
    node=unwrap(node)
    if (Node.isPrefixUnaryExpression(node) && node.getOperatorToken()===SyntaxKind.ExclamationToken) return this.subject(node.getOperand(),depth+1)
    if (Node.isBinaryExpression(node) && node.getOperatorToken().getKind()===SyntaxKind.BarBarToken) return this.missing(node.getLeft(),depth+1) || this.missing(node.getRight(),depth+1)
    return false
  }

  private gate(statement:Node,allowReturn:boolean,depth:number): boolean {
    if (depth>12) return false
    if (Node.isTryStatement(statement) && !statement.getFinallyBlock()) {
      const catcher=statement.getCatchClause()?.getBlock()
      const exit=catcher && only(catcher)
      const first=statement.getTryBlock().getStatements()[0]
      return !!exit && (stops(exit) || allowReturn && Node.isReturnStatement(exit)) &&
        !!first && this.gate(first,false,depth+1)
    }
    if (Node.isIfStatement(statement) && this.missing(statement.getExpression(),depth)) {
      const end=only(statement.getThenStatement())
      return !!end && (stops(end) || allowReturn && Node.isReturnStatement(end))
    }
    const call=Node.isExpressionStatement(statement) ? awaited(statement.getExpression())
      : Node.isVariableStatement(statement) ? awaited(statement.getDeclarations()[0]?.getInitializer()) : undefined
    return !!call && Node.isCallExpression(call) && this.summary(call,false,depth+1)
  }

  private summary(call:CallExpression,nullable:boolean,depth:number):boolean {
    const fn=localBody(call),body=fn?.getBody()
    if (!body || !Node.isBlock(body) || depth>12 || this.active.has(body)) return false
    if (nullable && hmacSession(body)) return true
    this.active.add(body)
    try {
      for(const statement of body.getStatements()) {
        // A helper's early return can resume its caller. Only null/false/void establishes a nullable result.
        const forwarded=forwardedGuard(statement)
        if (forwarded) return this.summary(forwarded,nullable,depth+1)
        if(this.gate(statement,false,depth)) return true
        if(nullable && Node.isIfStatement(statement) && !statement.getElseStatement()) {
          const end=only(statement.getThenStatement())
          if(end && Node.isReturnStatement(end) && absent(end.getExpression())) {
            if(this.missing(statement.getExpression(),depth)) return true
            continue
          }
        }
        if(Node.isReturnStatement(statement)) {
          const expr=statement.getExpression()
          return !!expr && nullable && this.subject(expr,depth+1)
        }
        if(!Node.isVariableStatement(statement) && !Node.isExpressionStatement(statement)) return false
      }
      return false
    } finally {this.active.delete(body)}
  }

  guarded(site:Node):boolean {
    const cached=this.guards.get(site)
    if(cached!==undefined) return cached
    let child:Node=site
    let found=false
    for(let parent=child.getParent();parent && !functionNode(parent);child=parent,parent=parent.getParent()) {
      if (!Node.isBlock(parent)) continue
      const statements = parent.getStatements()
      const index = statements.findIndex(s => s === child)
      if (index > 0 && statements.slice(0,index).some(s=>this.gate(s,true,0))) {found=true;break}
    }
    this.guards.set(site,found)
    return found
  }
}
