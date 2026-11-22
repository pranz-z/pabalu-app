import { useEffect, useRef, useState } from 'react'
import { Background, BaseEdge, Controls, Handle, Position, ReactFlow, type EdgeProps, type NodeProps, type ReactFlowInstance } from '@xyflow/react'
import { TriangleAlert } from 'lucide-react'
import type { DiagramEdge, DiagramNode, Graph, Selection } from './graphs.js'

function Card({ data }: NodeProps<DiagramNode>) {
  return <div className={'node-card ' + (data.tone === 'unknown' || data.hasUnknown ? 'node-unknown' : data.terminal ? 'node-terminal' : '')}>
    <Handle type="target" position={Position.Top} isConnectable={false} />
    <button className="diagram-node-button nodrag" onFocus={event => { if (event.currentTarget.matches(':focus-visible')) data.reveal?.() }} onClick={() => data.activate?.(data.selection)}>
      <strong>{data.number !== undefined && <span className="step-number">{data.number}</span>}{(data.tone === 'unknown' || data.hasUnknown) && <TriangleAlert aria-hidden />}{data.title}</strong>
      {data.detail && <span className={data.tone === 'model' ? 'diagram-fields' : 'diagram-detail'}>{data.detail}</span>}
    </button>
    <Handle type="source" position={Position.Bottom} isConnectable={false} />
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

export function Canvas({ graph, onSelect, selected, label }: {
  graph: Graph; onSelect: (selection: Selection) => void; selected?: string; label: string
}) {
  const [instance, setInstance] = useState<ReactFlowInstance<DiagramNode, DiagramEdge>>()
  const element = useRef<HTMLElement>(null)
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 })
  useEffect(() => {
    const viewport = element.current
    if (!viewport) return
    const layout = viewport.closest('.diagram-layout')
    const update = () => {
      if (layout) {
        const top = layout.getBoundingClientRect().top + window.scrollY + viewport.offsetTop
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
  useEffect(() => {
    if (!instance || !element.current) return
    const viewport = element.current
    void instance.setViewport(graph.initial(viewport.clientWidth, viewport.clientHeight))
  }, [graph, instance, width, height])
  return <section ref={element} className="diagram-canvas" style={graph.scrollHeight && width ? { height: graph.scrollHeight(width) } : undefined} aria-label={label}>
    {graph.nodes.length ? <ReactFlow<DiagramNode, DiagramEdge> nodes={graph.nodes.map(node => ({
      ...node, selected: node.id === selected, data: { ...node.data, activate: onSelect, reveal: () => {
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
    }))} edges={graph.edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} onInit={setInstance}
      zoomOnScroll={false} preventScrolling={false} minZoom={0.25} maxZoom={2} nodesDraggable={false} nodesConnectable={false}
      nodesFocusable={false} edgesFocusable={false} elementsSelectable={false}
      defaultViewport={graph.initial(element.current?.clientWidth || 620)} proOptions={{ hideAttribution: true }} deleteKeyCode={null}>
      <Background color="var(--grid)" gap={20} size={1} />
      <Controls showInteractive={false} />
    </ReactFlow> : <p className="canvas-empty">There are no items to draw in this view.</p>}
  </section>
}
