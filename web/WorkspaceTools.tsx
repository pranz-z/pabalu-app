import { CodeXml, ListChecks, PanelRight, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import type { PanelPlace, WorkspaceTool } from '../src/shared/appearance.js'
import { dockMime } from './WorkspaceDock.js'

export const toolTitles = { source: 'Source', changes: 'Changes', unknowns: 'Unknowns' }
const icons = { source: CodeXml, changes: ListChecks, unknowns: TriangleAlert }
export type PanelId = WorkspaceTool | 'inspector' | 'tools'

export function ToolTabs({ ids, active, host, onChoose, onDrag, onDrop, counts, sourceAvailable, children, grip, inspector }: {
  ids: WorkspaceTool[]; active?: WorkspaceTool | 'inspector'; host: PanelPlace
  onChoose: (id: WorkspaceTool | 'inspector') => void; onDrag?: (id?: PanelId) => void; onDrop: (id: PanelId) => void
  counts: { changes: number; unknowns: number }; sourceAvailable: boolean; inspector?: boolean; grip?: ReactNode; children?: ReactNode
}) {
  return <div className="workspace-tool-tabs" role="group" aria-label={host === 'tools' ? 'Workspace tools' : 'Panel tabs'}
    onDragOver={event => { if (event.dataTransfer.types.includes(dockMime)) event.preventDefault() }}
    onDrop={event => {
      const id = event.dataTransfer.getData(dockMime)
      if (id === 'inspector' || id === 'tools' || id === 'source' || id === 'changes' || id === 'unknowns') {
        event.preventDefault(); event.stopPropagation(); onDrop(id)
      }
    }}>
    {grip}
    {inspector && <button aria-expanded={active === 'inspector' || (host === 'inspector' && !active)} onClick={() => onChoose('inspector')}><PanelRight aria-hidden /> Inspector</button>}
    {ids.map(id => {
      const Icon = icons[id]
      return <button key={id} disabled={id === 'source' && !sourceAvailable} aria-expanded={active === id} draggable={!!onDrag}
        onDragStart={event => { event.dataTransfer.setData(dockMime, id); event.dataTransfer.effectAllowed = 'move'; onDrag?.(id) }}
        onDragEnd={() => onDrag?.()} onClick={() => onChoose(id)}><Icon aria-hidden />{toolTitles[id]}
        {id !== 'source' && counts[id] > 0 && <span className={id === 'unknowns' && host === 'tools' ? 'sr-only' : undefined}>{counts[id]}</span>}</button>
    })}
    {children}
  </div>
}
