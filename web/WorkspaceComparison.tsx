import { useMemo } from 'react'
import { ArrowLeftRight, X } from 'lucide-react'
import type { ProjectFacts } from '../src/shared/index.js'
import type { ProjectDocument } from '../src/shared/local.js'
import type { systemView } from '../src/shared/system.js'
import { structureView } from '../src/explain/structure.js'
import { Canvas } from './Canvas.js'
import { areaGraph, databaseGraph, databaseHub, flowGraph, infrastructureGraph, pipelineGraph, structureGraph, systemGraph, type Selection } from './graphs.js'
import { routeDecisions } from './shapes.js'

const empty = new Set<string>()

export function WorkspaceComparison({ document, title, facts, system, group, model, mainSteps, revealFeature, onActivate, onClose }: {
  document: ProjectDocument; title: string; facts: ProjectFacts; system: ReturnType<typeof systemView>
  group?: string; model?: string; mainSteps: boolean; revealFeature: boolean
  onActivate: (selection?: Selection) => void; onClose: () => void
}) {
  const graph = useMemo(() => {
    switch (document.view) {
      case 'feature': {
        const feature = revealFeature && facts.features.find(item => item.id === document.featureId)
        return feature ? routeDecisions(flowGraph(feature, mainSteps, false, empty)) : undefined
      }
      case 'database':
        return databaseGraph(facts, false, empty, model ?? databaseHub(facts))
      case 'map':
        return group && system.areas.some(area => area.id === group) ? areaGraph(system, group, false) : systemGraph(system, '', false)
      case 'structure':
        return structureGraph(structureView(facts), '', false)
      case 'infrastructure':
        return facts.infrastructure && infrastructureGraph(facts.infrastructure, false, undefined, (facts.stack ?? []).map(item => item.id))
      case 'pipeline':
        return facts.pipeline && pipelineGraph(facts.pipeline, false)
    }
  }, [document, facts, system, group, model, mainSteps, revealFeature])

  return <section className="workspace-comparison" aria-label="Comparison view">
    <header>
      <div><strong>{title}</strong><small>Comparison</small></div>
      <div className="button-row">
        <button onClick={() => onActivate()}><ArrowLeftRight aria-hidden /> Make active</button>
        <button aria-label="Close comparison" onClick={onClose}><X aria-hidden /></button>
      </div>
    </header>
    {graph ? <Canvas graph={graph} label="Comparison diagram" onSelect={onActivate} />
      : <p className="canvas-empty">{document.view === 'feature' && !revealFeature
        ? 'Open this feature and finish Guess first to compare its diagram.' : 'No diagram is available for this document.'}</p>}
  </section>
}
