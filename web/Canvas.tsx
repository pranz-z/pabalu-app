import { useEffect, useRef, useState } from 'react'
import { Background, BaseEdge, Controls, Handle, Position, ReactFlow, type EdgeProps, type NodeProps, type OnNodesChange, type ReactFlowInstance } from '@xyflow/react'
import { TriangleAlert } from 'lucide-react'
import type { Position as SavedPosition } from '../src/store/records.js'
import { grid } from './editor/geometry.js'
import type { PaletteId } from './editor/palette.js'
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

function Card({ data }: NodeProps<DiagramNode>) {
  return <div className={'node-card ' + (data.tone === 'unknown' || data.hasUnknown ? 'node-unknown' : data.terminal ? 'node-terminal' : data.planned ? 'node-planned' : '')}>
    {data.movable && <span className="node-grip" aria-hidden="true">&#8942;</span>}
    <Handle type="target" position={Position.Top} isConnectable={!!data.connectable} />
    {data.renaming
      ? <input className="node-rename nodrag" autoFocus defaultValue={data.title} aria-label="Name this box"
        onKeyDown={event => { event.stopPropagation(); if (event.key === 'Enter') data.rename?.(event.currentTarget.value); if (event.key === 'Escape') data.cancelRename?.() }}
        onBlur={() => data.cancelRename?.()} />
      : <button className={'diagram-node-button' + (data.freeDrag ? '' : ' nodrag')} onDoubleClick={() => data.beginRename?.()}
        onFocus={event => { if (event.currentTarget.matches(':focus-visible')) data.reveal?.() }} onClick={() => data.activate?.(data.selection)}>
        <strong>{data.number !== undefined && <span className="step-number">{data.number}</span>}{(data.tone === 'unknown' || data.hasUnknown) && <TriangleAlert aria-hidden />}{data.title}</strong>
        {data.detail && <span className={data.tone === 'model' ? 'diagram-fields' : 'diagram-detail'}>{data.detail}</span>}
      </button>}
    <Handle type="source" position={Position.Bottom} isConnectable={!!data.connectable} />
  </div>
}
const nodeTypes = { card: Card }

function RoutedEdge({ id, sourceX, sourceY, targetX, targetY, data, label, labelStyle, labelBgStyle, markerEnd, style }: EdgeProps<DiagramEdge>) {
  const points = data?.points ?? [{ x: sourceX, y: sourceY }, { x: targetX, y: targetY }]
  const path = points.map(({ x, y }, index) => (index === 0 ? 'M' : 'L') + x + ',' + y).join(' ')
  return <BaseEdge id={id} path={path} markerEnd={markerEnd} style={style} label={label}
    labelStyle={labelStyle} labelBgStyle={labelBgStyle} labelX={data?.x} labelY={data?.y} />
}
const edgeTypes = { routed: RoutedEdge }

export function Canvas({ graph, onSelect, selected, label, onConnect, onMove, editor }: {
  graph: Graph; onSelect: (selection: Selection) => void; selected?: string; label: string
  onConnect?: (from: string, to: string) => void
  onMove?: (id: string, position: SavedPosition) => Promise<boolean>
  editor?: EditorCanvas
}) {
  const [dragged, setDragged] = useState<ReadonlyMap<string, SavedPosition>>(new Map())
  const [instance, setInstance] = useState<ReactFlowInstance<DiagramNode, DiagramEdge>>()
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
  const fitted = useRef(false)
  useEffect(() => {
    if (!instance || !element.current) return
    const viewport = element.current
    if (onMove && instance.viewportInitialized && edited.current) return
    // In the editor the view stays where the person put it once it has been fitted.
    if (editor && fitted.current) return
    fitted.current = true
    void instance.setViewport(graph.initial(viewport.clientWidth, viewport.clientHeight))
  }, [graph, instance, width, height])

  const picked = (changes: Changes) => {
    if (!editor) return
    const choices = changes.toArray().flatMap(change => change.type === 'select' ? [change] : [])
    if (!choices.length) return
    const next = new Set(editor.selected)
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
  return <section ref={element} className="diagram-canvas" style={graph.scrollHeight && width ? { height: graph.scrollHeight(width) } : undefined} aria-label={label}
    tabIndex={editor ? 0 : undefined} onKeyDown={editor ? event => editor.onKey(event.nativeEvent) : undefined}
    onPointerUp={editor ? event => { pointer.current = { x: event.clientX, y: event.clientY } } : undefined}
    onDragOver={editor ? event => { if (event.dataTransfer.types.includes(shapeMime)) event.preventDefault() } : undefined} onDrop={editor ? dropped : undefined}>
    {graph.nodes.length || editor ? <ReactFlow<DiagramNode, DiagramEdge> nodes={graph.nodes.map(node => ({
      ...node, position: dragged.get(node.id) ?? node.position,
      dragHandle: onMove && !editor ? '.node-grip' : undefined,
      selected: editor ? editor.selected.has(node.id) : node.id === selected,
      data: { ...node.data, movable: !!onMove && !editor, freeDrag: !!editor, connectable: editor ? true : node.data.connectable ?? (!!onConnect && !node.data.planned), activate: onSelect,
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
    }))} edges={dragged.size ? graph.edges.map(edge => ({ ...edge, data: dragged.has(edge.source) || dragged.has(edge.target) ? undefined : edge.data })) : graph.edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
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
      defaultViewport={graph.initial(element.current?.clientWidth || 620)} proOptions={{ hideAttribution: true }} deleteKeyCode={null}>
      <Background color="var(--grid)" gap={grid} size={1} />
      <Controls showInteractive={false} />
    </ReactFlow> : <p className="canvas-empty">There are no items to draw in this view.</p>}
  </section>
}
