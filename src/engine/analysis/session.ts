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

  private gate(statement:Node,allowReturn:boolean,depth:number) {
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
    this.active.add(body)
    try {
      for(const statement of body.getStatements()) {
        // A helper's early return can resume its caller. Only null/false/void establishes a nullable result.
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
