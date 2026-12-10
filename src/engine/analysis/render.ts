import { Node, type JsxElement, type JsxFragment, type JsxSelfClosingElement } from 'ts-morph'
import { directive, importSite } from '../project/syntax.js'
import type { Walker } from './walker.js'
import { clone, external, primitive, settle, shape, type Frame, type Value } from './values.js'

type Jsx = JsxElement | JsxFragment | JsxSelfClosingElement
type Element = Extract<Value, { kind: 'jsx' }>

export function jsxText(source: string): string {
  const lines = source.split(/\r?\n/)
  return lines.map((line, index) => {
    const expanded = line.replace(/\t/g, ' ')
    const leading = index === 0 ? expanded : expanded.trimStart()
    return index === lines.length - 1 ? leading : leading.trimEnd()
  }).filter(Boolean).join(' ')
}

export function buildJsx(walk: Walker, node: Jsx, frame: Frame): Frame[] {
  const tag = Node.isJsxElement(node) ? node.getOpeningElement() : Node.isJsxSelfClosingElement(node) ? node : undefined
  const name = tag?.getTagNameNode()
  const component = name && !(Node.isIdentifier(name) && /^[a-z]/.test(name.getText()))
  const react = name && importSite(name)
  const components = component ? walk.eval(name, frame) : [settle(frame)]
  const children = Node.isJsxSelfClosingElement(node) ? [] : node.getJsxChildren()

  return components.flatMap(path => {
    if (path.kind !== 'next') return [path]
    const target = component ? path.value : undefined
    let states = [{ path, props: new Map<string, Value>(), open: false }]
    for (const attr of tag?.getAttributes() ?? []) {
      states = states.flatMap(state => {
        if (state.path.kind !== 'next') return [state]
        const init = Node.isJsxAttribute(attr) ? attr.getInitializer() : attr.getExpression()
        const expr = Node.isJsxExpression(init) ? init.getExpression() : init
        const values = expr ? walk.eval(expr, state.path) : [settle(state.path, primitive(true))]
        return values.map(path => {
          const props = new Map(state.props)
          if (path.kind !== 'next') return { ...state, path }
          if (Node.isJsxAttribute(attr)) {
            props.set(attr.getNameNode().getText(), path.value)
            return { ...state, path, props }
          }
          const spread = shape(path.value, path)
          if (!spread) return { path, props: new Map(), open: true }
          for (const [key, value] of spread) props.set(key, value)
          return { ...state, path, props }
        })
      })
    }
    const nodes = children.flatMap<Node>(child => {
      if (Node.isJsxText(child)) return jsxText(child.getText()) ? [child] : []
      const expr = Node.isJsxExpression(child) ? child.getExpression() : child
      return expr ? [expr] : []
    })
    return states.flatMap(state => walk.list(nodes, state.path).map(({ frame: rendered, values }) =>
      rendered.kind === 'next' ? settle(rendered, {
        kind: 'jsx', site: node, target, react: react?.module === 'react' ? react.name : undefined, props: state.props, open: state.open, children: values,
      }) : rendered))
  })
}

export function renderResult(walk: Walker, frame: Frame, site: Node, active: ReadonlySet<Node> = new Set()): Frame[] {
  if (frame.kind !== 'next') return [frame]
  return walk.dispatch(frame.value.kind === 'jsx' ? frame.value.site : site, frame.value, frame, (value, path) => {
    if (value.kind === 'array') return children(value.entries, path)
    if (value.kind !== 'jsx') return [settle(path, external)]
    if (!value.target || (value.target.kind === 'primitive' && typeof value.target.value === 'string')) return children(value.children, path)
    return walk.dispatch(value.site, value.target, path, (target, candidate) => renderComponent(value, target, candidate))
  })

  function children(items: Value[], path: Frame) {
    return items.reduce<Frame[]>((paths, item) =>
      paths.flatMap(current => current.kind === 'next' ? renderResult(walk, settle(current, item), site, active) : [current]), [path])
  }

  function renderComponent(element: Element, target: Value, path: Frame): Frame[] {
    const builtin = element.react ?? (target.kind === 'external' && target.module === 'react' ? target.name
      : target.kind === 'method' && target.receiver.kind === 'external' && target.receiver.module === 'react' ? target.name : undefined)
    if (builtin === 'Fragment') return children(element.children, path)
    if (target.kind === 'external' && target.name === 'default' && /^next\/(?:link|image)(?:\.js)?$/.test(target.module ?? '')) {
      const prop = element.props.get('children')
      if (element.open && !element.children.length) {
        walk.report(element.site, 'render.server-component', 'Presentation wrapper may receive unresolved server children', path)
      }
      return children(element.children.length ? element.children : prop ? [prop] : [], path)
    }
    if (builtin === 'Suspense') {
      const fallback = element.props.get('fallback')
      const branches = fallback ? [...children([fallback], clone(path)), path] : [path]
      return branches.flatMap(next => children(element.children, next))
    }
    if (target.kind !== 'fn') {
      walk.report(element.site, 'render.server-component', 'Unresolved server component may reach additional database effects', path)
      return [settle(path, external)]
    }
    const props = new Map(element.props)
    props.delete('key')
    if (element.children.length) {
      props.set('children', element.children.length === 1 ? element.children[0] : { kind: 'array', entries: element.children })
    }
    if (directive(target.node.getSourceFile(), 'use client')) return children([...props.values()], path)
    if (active.has(target.node) || active.size >= 25) {
      walk.report(element.site, 'render.server-component', 'Server component render reached its recursion limit', path)
      return [settle(path, external)]
    }
    if (element.open) {
      walk.report(element.site, 'render.server-component', 'Server component receives unresolved spread props', path)
      return [settle(path, external)]
    }
    const nested = new Set([...active, target.node])
    return walk.invoke(target, [{ kind: 'object', props }], element.site, path, true)
      .flatMap(result => renderResult(walk, result, element.site, nested))
  }
}
