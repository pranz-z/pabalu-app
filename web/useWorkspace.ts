import { useEffect, useState } from 'react'
import type { ProjectView } from '../src/shared/local.js'
import type { WorkspaceData } from '../src/shared/workspace.js'
import type { Change } from '../src/changes/operations.js'
import type { Position } from '../src/store/records.js'
import { api } from './api.js'

export function useWorkspace(project: ProjectView, update?: (project: ProjectView) => void) {
  const id = project.workspaceId
  const [data, setData] = useState<WorkspaceData>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  function accept(next: WorkspaceData) {
    setData(previous => {
      if (previous && JSON.stringify(previous) === JSON.stringify(next)) return previous
      return next
    })
  }

  useEffect(() => {
    if (!id) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      try {
        const next = await api<WorkspaceData>('workspace', undefined, controller.signal, id)
        if (!controller.signal.aborted) accept(next)
      } catch (error) {
        if (!controller.signal.aborted) setError((error as Error).message)
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, 1400)
      }
    }
    if (!busy) void refresh()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [id, busy])

  async function act(path: string, body: unknown) {
    if (!id) return false
    setBusy(true)
    setError('')
    try {
      if (path === 'rescan') {
        const next = await api<{ project: ProjectView; workspace: WorkspaceData }>('workspace/rescan', body, undefined, id)
        accept(next.workspace)
        update?.(next.project)
      } else {
        await api('workspace/' + path, body, undefined, id)
        accept(await api<WorkspaceData>('workspace', undefined, undefined, id))
      }
      return true
    } catch (error) {
      setError((error as Error).message)
      return false
    } finally { setBusy(false) }
  }
  async function saveChange(route: string, body: unknown): Promise<Change> {
    if (!id) throw new Error('This project has no workspace.')
    setBusy(true)
    setError('')
    try {
      const change = await api<Change>('workspace/' + route, body, undefined, id)
      accept(await api<WorkspaceData>('workspace', undefined, undefined, id))
      return change
    } catch (error) {
      setError((error as Error).message)
      throw error
    } finally { setBusy(false) }
  }

  /** Saves several box positions, then refreshes once. */
  async function layoutMany(graph: string, moves: { node: string; position: Position }[]) {
    if (!id) throw new Error('This project has no workspace.')
    setBusy(true)
    try {
      for (const move of moves) await api('workspace/layout', { graph, node: move.node, position: move.position }, undefined, id)
      accept(await api<WorkspaceData>('workspace', undefined, undefined, id))
    } catch (error) {
      setError((error as Error).message)
      throw error
    } finally { setBusy(false) }
  }
  return { data, error, busy, act, layoutMany, create: (operation: unknown) => saveChange('change', operation),
    editField: (change: Change, operation: Change['operation']) => saveChange('edit-field', { id: change.id, version: change.version, operation }) }
}

export type WorkspaceActions = ReturnType<typeof useWorkspace>
