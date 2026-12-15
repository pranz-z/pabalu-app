import { createContext, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Background, BackgroundVariant, BaseEdge, ControlButton, Controls, getNodesBounds, Handle, Position, ReactFlow, useViewport, ViewportPortal, type EdgeProps, type NodeProps, type OnNodesChange, type ReactFlowInstance, type Viewport } from '@xyflow/react'
import { ArrowRight, Database, Flag, Layers, Merge, OctagonMinus, Scan, TriangleAlert } from 'lucide-react'
import { brandIcon } from '../src/shared/brand.js'
import { stateLabels } from './editor/labels.js'
import { useAppearance } from './appearance.js'
import type { Position as SavedPosition } from '../src/store/records.js'
import { grid } from './editor/geometry.js'
import type { PaletteId } from './editor/palette.js'
import { decisionTextWidth, shapeInset, shapePath } from './shapes.js'
import type { DiagramEdge, DiagramNode, Graph, Selection } from './graphs.js'

type Changes = Parameters<OnNodesChange<DiagramNode>>[0]

/** The drag payload a palette item carries. */
export const shapeMime = 'application/x-pabalu-shape'

/** What the editor shell asks of the canvas. Without it the canvas behaves as it always has. */
export interface EditorCanvas {
  snap: boolean
  selected: ReadonlySet<string>
  onSelectionChange(ids: string[]): void
  /** `position` is in diagram coordinates, `client` in screen coordinates, `onto` the box under the pointer. */
  onDropShape(item: PaletteId, position: { x: number; y: number }, onto: string | undefined, client: { x: number; y: number }): void
  /** `at` is in screen coordinates, where the line was let go. */
  onConnectBoxes(source: string, target: string, at: { x: number; y: number }): void
  onRename(id: string, name: string): void
  onMoveMany(moves: { node: string; position: SavedPosition }[]): void
  onKey(event: KeyboardEvent): void
  onInstance(instance: ReactFlowInstance<DiagramNode, DiagramEdge>): void
  renaming?: string
  onCancelRename(): void
  onBeginRename(id: string): void
  /** With the connect tool on, dragging from a box edge draws a line and boxes stay where they are. */
  connectMode?: boolean
}

/** Blueprint Glow stops. The colours come from --brand-1..4, which only Blueprint sets; CSS decides whether a stroke uses it. */
function BrandStops() {
  return <>{[0, .4, .72, 1].map((offset, index) => <stop key={offset} offset={offset} style={{ stopColor: 'var(--brand-' + (index + 1) + ')' }} />)}</>
}

function Card({ data, width, height, selected }: NodeProps<DiagramNode>) {
  const ring = 'ring' + useId().replace(/[^\w-]/g, '')
  if (data.frameTitleOffset) return <div className="transaction-anchor">
    <Handle type="target" position={Position.Top} isConnectable={false} />
    <button className="transaction-title nodrag" style={data.frameTitleOffset} title={data.title}
      onFocus={event => { if (event.currentTarget.matches(':focus-visible')) data.reveal?.() }}
      onClick={() => data.activate?.(data.selection)}><Layers aria-hidden /> Database transaction</button>
    <Handle type="source" position={Position.Bottom} isConnectable={false} />
  </div>
  // The standard symbol already says start, end, decision, database or preparation, so those boxes drop the matching icon.
  const said = !!data.shape && ['terminator', 'decision', 'database', 'preparation'].includes(data.shape)
  const outline = data.shape && width && height ? shapePath(data.shape, width, height) : undefined
  const inset = data.shape ? shapeInset[data.shape] : undefined
  const room = data.shape === 'decision' && width ? { paddingInline: (width - decisionTextWidth) / 2 - 1 }
    : inset && { paddingInline: 12 + inset.x, paddingTop: 8 + inset.top, paddingBottom: 8 + inset.bottom }
  const Icon = data.tone === 'unknown' || data.hasUnknown ? TriangleAlert : said ? undefined : data.tone === 'entry' ? Flag : data.tone === 'check' ? Merge :
    data.tone === 'stop' ? OctagonMinus : data.tone === 'transaction' ? Layers : data.tone === 'finish' ? ArrowRight :
    ['model', 'read', 'write'].includes(data.tone ?? '') ? Database : undefined
  return <div data-tone={data.tone} data-ai={data.ai} data-shape={data.shape} style={room || undefined} className={'node-card ' + (data.tone === 'unknown' || data.hasUnknown ? 'node-unknown' : data.terminal ? 'node-terminal' : data.planned ? 'node-planned' : '') +
    (data.ai ? ' node-ai' + (data.ai === 'outdated' ? ' ai-outdated' : '') : '')}>
    {outline && <svg className="node-shape" aria-hidden="true" width={width} height={height} style={selected ? { '--shape-ring': 'url(#' + ring + ')' } as React.CSSProperties : undefined}>
      {selected && <defs><linearGradient id={ring} x1="0" y1="0" x2="1" y2="1"><BrandStops /></linearGradient></defs>}<path className="shape-outline" d={outline[0]} />{outline[1] && <path className="shape-line" d={outline[1]} />}</svg>}
    {data.movable && <span className="node-grip" aria-hidden="true">&#8942;</span>}
    <Handle type="target" position={Position.Top} isConnectable={!!data.connectable} />
    {data.renaming
      ? <input className="node-rename nodrag" autoFocus defaultValue={data.title} aria-label="Name this box"
        onKeyDown={event => { event.stopPropagation(); if (event.key === 'Enter') data.rename?.(event.currentTarget.value); if (event.key === 'Escape') data.cancelRename?.() }}
        onBlur={() => data.cancelRename?.()} />
      : <button className={'diagram-node-button' + (data.freeDrag ? '' : ' nodrag')} aria-label={data.compactTitle ? data.compactTitle + '. ' + data.title : undefined} title={data.compactTitle ? data.title : undefined} onDoubleClick={() => data.beginRename?.()}
        onFocus={event => { if (event.currentTarget.matches(':focus-visible')) data.reveal?.() }} onClick={event => {
          if (!data.freeDrag || (!event.shiftKey && !event.ctrlKey && !event.metaKey)) data.activate?.(data.selection)
        }}>
        <strong>{Icon ? <Icon aria-hidden /> : data.number !== undefined && <span className="step-number">{data.number}</span>}{data.compactTitle ?? data.title}</strong>
        {data.changed && <span className="change-chip" title="Added or changed since the last scan">{data.changed === 'new' ? 'New' : 'Changed'}</span>}
        {data.ai && <span className="ai-chip" title={data.ai === 'outdated' ? 'AI-read: code changed since your agent read it' : 'AI-read: your agent says this; Pabalu checked only the cited code'}>
          AI-read{data.ai === 'outdated' ? ' · outdated' : ''}</span>}
        {data.fields ? <span className="schema-fields">{data.fields.map(field => <span key={field.name} className={field.ai ? 'ai-field' : undefined}><span>{field.key && <span className="sr-only">Key </span>}{field.ai && <span className="ai-field-chip" title="AI-read: your agent says this field exists">AI </span>}{field.name}</span><span>{field.type}</span></span>)}
          {!!data.moreFields && <small>+{data.moreFields} more fields</small>}</span>
          : data.detail && <span className="diagram-detail">{data.detail}</span>}
      </button>}
    {data.drafts?.map(field => <button key={field.id} data-change-id={field.id} className="inline-field nodrag" aria-pressed={data.selectedField === field.id}
      onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); data.activate?.({ kind: 'plan', id: field.id }) }}>
      <span>+ {field.name}</span><small>{field.type} · {stateLabels[field.state]}</small></button>)}
    <Handle type="source" position={Position.Bottom} isConnectable={!!data.connectable} />
  </div>
}
const nodeTypes = { card: Card }

function RoutedEdge({ id, sourceX, sourceY, targetX, targetY, data, label, labelStyle, labelBgStyle, markerEnd, style }: EdgeProps<DiagramEdge>) {
  const glow = 'glow' + useId().replace(/[^\w-]/g, '')
  const points = data?.points ?? [{ x: sourceX, y: sourceY }, { x: targetX, y: targetY }]
  const path = points.map(({ x, y }, index) => (index === 0 ? 'M' : 'L') + x + ',' + y).join(' ')
  const ends = data?.cardinality
  // The explained path runs the brand gradient from its source to its target, in flow coordinates so straight wires still draw.
  const start = points[0], end = points.at(-1)!
  const explained = data?.explained && { ...style, '--edge-glow': 'url(#' + glow + ')' } as React.CSSProperties
  return <>{explained && <defs><linearGradient id={glow} gradientUnits="userSpaceOnUse" x1={start.x} y1={start.y}
    x2={end.x === start.x && end.y === start.y ? end.x + 1 : end.x} y2={end.y}><BrandStops /></linearGradient></defs>}
    <BaseEdge id={id} path={path} markerEnd={markerEnd} style={explained || style} label={ends ? undefined : data?.answer ?? label}
    labelShowBg labelStyle={labelStyle} labelBgStyle={labelBgStyle} labelX={data?.x} labelY={data?.y} />
    {ends && points.length > 1 && <g className="relation-ends" aria-label={String(label)}><title>{label}</title>{ends.map((value, index) => {
      const tip = index ? points.at(-1)! : points[0]
      const inner = index ? points.at(-2)! : points[1]
      const direction = Math.sign(inner.x - tip.x)
      return <text key={index} x={tip.x + direction * 7} y={tip.y - 8}
        textAnchor={direction < 0 ? 'end' : direction > 0 ? 'start' : 'middle'}>{value}</text>
    })}</g>}</>
}
const edgeTypes = { routed: RoutedEdge }
function ZoomPercentage() {
  const { zoom } = useViewport()
  return <span className="zoom-percentage" aria-label="Current zoom">{Math.round(zoom * 100)}%</span>
}
export const CanvasSession = createContext<{ initial?: Viewport; save: (viewport: Viewport) => void } | undefined>(undefined)

function transactionFrames(nodes: DiagramNode[]) {
  const groups = new Map<string, DiagramNode[]>()
  for (const node of nodes) if (node.data.transaction) {
    const group = groups.get(node.data.transaction) ?? []
    group.push(node)
    groups.set(node.data.transaction, group)
  }
  return [...groups].flatMap(([id, members]) => {
    if (members.length < 2) return []
    const bounds = getNodesBounds(members)
    // An unrelated box inside the outline would wrongly imply transaction membership.
    if (nodes.some(node => node.data.transaction !== id && node.position.x < bounds.x + bounds.width &&
      node.position.x + node.width! > bounds.x && node.position.y < bounds.y + bounds.height && node.position.y + node.height! > bounds.y)) return []
    const headers = members.filter(node => node.data.tone === 'transaction')
    const header = headers.length === 1 ? headers[0] : undefined
    const top = bounds.y - (header ? 5 : 24)
    const left = bounds.x - 16
    const offset = header && { left: left + 12 - header.position.x, top: top + 8 - header.position.y }
    return [{ id, header, offset, left, top, width: bounds.width + 32, height: bounds.y + bounds.height + 24 - top }]
  })
}

export function Canvas({ graph, onSelect, selected, label, onConnect, onMove, editor }: {
  graph: Graph; onSelect: (selection: Selection) => void; selected?: string; label: string
  onConnect?: (from: string, to: string) => void
  onMove?: (id: string, position: SavedPosition) => Promise<boolean>
  editor?: EditorCanvas
}) {
  const [dragged, setDragged] = useState<ReadonlyMap<string, SavedPosition>>(new Map())
  const [instance, setInstance] = useState<ReactFlowInstance<DiagramNode, DiagramEdge>>()
  const session = useContext(CanvasSession)
  const { theme } = useAppearance()
  const nodeIds = useMemo(() => new Set(graph.nodes.map(node => node.id)), [graph.nodes])
  const fitFlow = !!session && !editor && !!graph.steps && graph.nodes.length > 0 && graph.nodes.length <= 18
  const frames = useMemo(() => session && !editor && graph.steps ? transactionFrames(graph.nodes) : [], [graph, editor, !!session])
  const frameHeaders = useMemo(() => new Map(frames.flatMap(frame => frame.header ? [[frame.header.id, frame] as const] : [])), [frames])
  const visibleEdges = useMemo(() => graph.edges.map(edge => {
    if (dragged.has(edge.source) || dragged.has(edge.target)) return { ...edge, data: undefined }
    const header = frameHeaders.get(edge.target)?.header
    const entry = edge.data?.points.at(-1)
    // Continue the incoming wire through the transaction boundary to its outgoing handle.
    if (header && entry && entry.y === header.position.y && edge.data) return {
      ...edge, markerEnd: undefined, data: { ...edge.data, points: [...edge.data.points, { x: entry.x, y: header.position.y + header.height! }] },
    }
    // The node being explained lights the wires into and out of it.
    if (edge.data && (editor ? editor.selected.has(edge.source) || editor.selected.has(edge.target) : selected !== undefined && (edge.source === selected || edge.target === selected)))
      return { ...edge, className: [edge.className, 'edge-explained'].filter(Boolean).join(' '), data: { ...edge.data, explained: true } }
    return edge
  }), [graph.edges, dragged, frameHeaders, editor?.selected, selected])
  const [restored] = useState(() => session?.initial)
  const userPosition = useRef(!!restored)
  const automatic = useRef<Viewport>(undefined)
  const element = useRef<HTMLElement>(null)
  const pointer = useRef({ x: 0, y: 0 })
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 })
  useEffect(() => {
    const viewport = element.current
    if (!viewport) return
    const layout = viewport.closest('.diagram-layout')
    const update = () => {
      if (layout) {
        // Where the canvas starts on the page, whatever sits above it (the editor toolbar, banners).
        const top = viewport.getBoundingClientRect().top + window.scrollY
        viewport.style.setProperty('--canvas-top', Math.max(0, top) + 'px')
      }
      const width = viewport.clientWidth, height = viewport.clientHeight
      setSize(previous => previous.width === width && previous.height === height ? previous : { width, height })
    }
    const observer = new ResizeObserver(update)
    observer.observe(viewport)
    if (layout) observer.observe(layout)
    window.addEventListener('resize', update)
    update()
    return () => { observer.disconnect(); window.removeEventListener('resize', update) }
  }, [graph])
  const edited = useRef(false)
  const fitted = useRef<{ width: number; height: number; graph: Graph }>(undefined)
  useEffect(() => {
    if (!instance || !element.current) return
    const viewport = element.current
    if (userPosition.current) return
    if (onMove && instance.viewportInitialized && edited.current) return
    // In the editor the view stays where the person put it once it has been fitted.
    if (editor && fitted.current?.width === viewport.clientWidth && fitted.current.height === viewport.clientHeight && fitted.current.graph === graph) return
    fitted.current = { width: viewport.clientWidth, height: viewport.clientHeight, graph }
    automatic.current = graph.initial(viewport.clientWidth, viewport.clientHeight)
    if (fitFlow) {
      const bounds = getNodesBounds(graph.nodes)
      // 16px above the boxes and 56px below them, the same room Fit leaves for the zoom bar in the corner.
      const zoom = Math.max(0.25, Math.min(1, (viewport.clientWidth - 60) / Math.max(1, bounds.width), (viewport.clientHeight - 72) / Math.max(1, bounds.height)))
      automatic.current = { x: (viewport.clientWidth - bounds.width * zoom) / 2 - bounds.x * zoom, y: 16 - bounds.y * zoom, zoom }
    }
    void instance.setViewport(automatic.current)
  }, [graph, instance, width, height])

  // React Flow's own fitView does nothing on this controlled canvas, so Fit frames the boxes with fitBounds.
  const fitAll = () => {
    const nodes = instance?.getNodes() ?? []
    if (!instance || !nodes.length) return
    void instance.fitBounds(getNodesBounds(nodes), { padding: { top: '24px', left: '24px', right: '24px', bottom: '56px' }, duration: 150 })
  }
  const picked = (changes: Changes) => {
    if (!editor) return
    const choices = changes.toArray().flatMap(change => change.type === 'select' ? [change] : [])
    if (!choices.length) return
    // React Flow tracks whole nodes. A field selected inside a node belongs only to the editor.
    const next = new Set([...editor.selected].filter(id => nodeIds.has(id)))
    for (const change of choices) { if (change.selected) next.add(change.id); else next.delete(change.id) }
    editor.onSelectionChange([...next])
  }
  const moved = (changes: Changes) => {
    const positions = changes.toArray().flatMap(change => change.type === 'position' && change.position ? [[change.id, change.position] as const] : [])
    if (positions.length) setDragged(previous => new Map([...previous, ...positions]))
  }
  const dropped = (event: React.DragEvent) => {
    const item = event.dataTransfer.getData(shapeMime) as PaletteId
    if (!editor || !instance || !item) return
    event.preventDefault()
    const at = instance.screenToFlowPosition({ x: event.clientX, y: event.clientY })
    const onto = instance.getIntersectingNodes({ x: at.x, y: at.y, width: 1, height: 1 })[0]?.id
    editor.onDropShape(item, at, onto, { x: event.clientX, y: event.clientY })
  }
  return <section ref={element} className="diagram-canvas" style={!fitFlow && graph.scrollHeight && width ? { height: graph.scrollHeight(width) } : undefined} aria-label={label}
    tabIndex={editor ? 0 : undefined} onKeyDown={editor ? event => editor.onKey(event.nativeEvent) : undefined}
    onPointerUp={editor ? event => { pointer.current = { x: event.clientX, y: event.clientY } } : undefined}
    onDragOver={editor ? event => { if (event.dataTransfer.types.includes(shapeMime)) event.preventDefault() } : undefined} onDrop={editor ? dropped : undefined}>
    {graph.nodes.length || editor ? <ReactFlow<DiagramNode, DiagramEdge> nodes={graph.nodes.map(node => ({
      ...node, position: dragged.get(node.id) ?? node.position,
      dragHandle: onMove && !editor ? '.node-grip' : undefined,
      selected: editor ? editor.selected.has(node.id) : node.id === selected,
      data: { ...node.data, frameTitleOffset: frameHeaders.get(node.id)?.offset,
        movable: !!onMove && !editor, freeDrag: !!editor, connectable: editor ? true : node.data.connectable ?? (!!onConnect && !node.data.planned),
        activate: (item: Selection) => {
          if (editor) editor.onSelectionChange([item.kind === 'plan' && node.data.drafts?.some(field => field.id === item.id) ? 'plan:' + item.id : node.id])
          else onSelect(item)
        },
        selectedField: node.data.drafts?.find(field => editor?.selected.has('plan:' + field.id))?.id,
        renaming: editor?.renaming === node.id, beginRename: () => editor?.onBeginRename(node.id), cancelRename: () => editor?.onCancelRename(),
        rename: (name: string) => editor?.onRename(node.id, name), reveal: () => {
        if (!instance) return
        const { x, y, zoom } = instance.getViewport()
        const viewport = element.current
        if (!viewport) return
        const left = node.position.x * zoom + x, top = node.position.y * zoom + y
        const width = (node.width ?? 0) * zoom, height = (node.height ?? 0) * zoom
        if (left < 8 || top < 8 || left + width > viewport.clientWidth - 8 || top + height > viewport.clientHeight - 8) {
          void instance.setCenter(node.position.x + (node.width ?? 0) / 2, node.position.y + (node.height ?? 0) / 2, { zoom })
        }
      }},
    }))} edges={visibleEdges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
      onInit={ready => { setInstance(ready); editor?.onInstance(ready) }}
      zoomOnScroll={false} zoomActivationKeyCode={editor ? ['Control', 'Meta'] : undefined} preventScrolling={false} minZoom={0.25} maxZoom={2}
      nodesDraggable={!!onMove || (!!editor && !editor.connectMode)} nodesConnectable={!!onConnect || !!editor}
      selectionOnDrag={!!editor} panOnDrag={editor ? [1, 2] : true} panActivationKeyCode={editor ? 'Space' : undefined}
      multiSelectionKeyCode={editor ? ['Shift', 'Control', 'Meta'] : undefined} snapToGrid={!!editor?.snap} snapGrid={[grid, grid]}
      onConnect={connection => {
        if (!connection.source || !connection.target) return
        if (editor) editor.onConnectBoxes(connection.source, connection.target, pointer.current)
        else onConnect?.(connection.source, connection.target)
      }}
      onNodesChange={changes => { picked(changes); if (onMove || editor) moved(changes) }}
      onNodeDragStop={(_event, node, all) => {
        if (editor) {
          const done = all.length ? all : [node]
          editor.onMoveMany(done.map(item => ({ node: item.id, position: item.position })))
          setDragged(new Map())
          return
        }
        if (!onMove) return
        edited.current = true
        void onMove(node.id, node.position).finally(() => setDragged(new Map()))
      }}
      nodesFocusable={false} edgesFocusable={false} elementsSelectable={!!editor}
      onMoveEnd={(event, viewport) => {
        const fit = automatic.current
        if (!session || (!event && fit && Math.abs(fit.x - viewport.x) < 0.001 &&
          Math.abs(fit.y - viewport.y) < 0.001 && Math.abs(fit.zoom - viewport.zoom) < 0.001)) return
        userPosition.current = true
        session.save(viewport)
      }}
      defaultViewport={restored ?? graph.initial(element.current?.clientWidth || 620)} proOptions={{ hideAttribution: true }} deleteKeyCode={null}>
      <Background variant={BackgroundVariant.Dots} color="var(--grid)" gap={grid} size={theme.material === 'blueprint' ? 1.6 : 1} />
      {!!frames.length && <ViewportPortal>{frames.map(({ id, header, left, top, width, height }) => <div key={id} className="transaction-frame" style={{ left, top, width, height }}>
        {!header && <><Layers aria-hidden />Database transaction</>}</div>)}</ViewportPortal>}
      <Controls showInteractive={false} showFitView={false} orientation={session ? 'horizontal' : 'vertical'}>
        <ControlButton className="react-flow__controls-fitview" onClick={fitAll} title="Fit view" aria-label="Fit view"><Scan aria-hidden /></ControlButton>
        {session && <ZoomPercentage />}
      </Controls>
    </ReactFlow> : <div className="canvas-empty"><img src={brandIcon} width="44" height="44" alt="" /><p>There are no items to draw in this view.</p></div>}
  </section>
}
