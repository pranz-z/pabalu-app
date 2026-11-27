import type { IncomingMessage } from 'node:http'
import { z } from 'zod'
import type { ProjectFacts } from '../shared/index.js'
import type { WorkspaceData } from '../shared/workspace.js'
import { projectStore, unexplained, type ProjectStore } from '../store/project.js'
import { digest, id } from '../store/records.js'
import { HttpError, readBody } from './request.js'
import { scanFolder, type Snapshot } from './scan.js'
import { attachAiFacts } from '../ai/load.js'

const versioned = { id, version: digest }
const confirmation = z.strictObject(versioned)
const fieldEdit = z.strictObject({ ...versioned, operation: z.unknown() })
const transition = z.strictObject({ ...versioned, action: z.enum(['ready', 'unready', 'approve', 'done', 'undone', 'delete']) })

function validated<T>(schema: z.ZodType<T>, value: unknown) {
  const result = schema.safeParse(value)
  if (!result.success) throw new HttpError(400, 'Invalid workspace request.')
  return result.data
}

async function data(store: ProjectStore, facts: ProjectFacts): Promise<WorkspaceData> {
  const [decisions, changes, layout, labels] = await Promise.all([store.decisions(facts), store.changes(facts), store.layout(), store.labels()])
  return { decisions, unexplained: unexplained(facts, decisions), changes, layout, labels }
}

export async function workspaceRoute(req: IncomingMessage, path: string, snapshot: Snapshot,
  store: ProjectStore, update: (next?: Snapshot) => void | Promise<void>, signal: AbortSignal) {
  const facts = snapshot.project.facts
  if (req.method === 'GET' && path === '/api/workspace') return data(store, facts)
  if (req.method !== 'POST') throw new HttpError(404, 'Route not found.')
  const body = await readBody(req)
  update()
  switch (path) {
    case '/api/workspace/change': return store.createChange(body, facts, 'human')
    case '/api/workspace/edit-field': {
      const { id, version, operation } = validated(fieldEdit, body)
      return store.editField(id, version, operation, facts)
    }
    case '/api/workspace/decision': {
      const fresh = await scanFolder(snapshot.root, undefined, signal, true)
      update()
      return store.recordDecision(body, fresh.project.facts, 'human')
    }
    case '/api/workspace/label':
      await store.saveLabel(body, 'human')
      return { saved: true }
    case '/api/workspace/layout':
      await store.move(body)
      return { saved: true }
    case '/api/workspace/rescan': {
      validated(z.strictObject({}), body)
      const next = await attachAiFacts(await scanFolder(snapshot.root, undefined, signal, true))
      update()
      store.useAiFacts(next.project.aiFacts ?? [])
      await store.rememberScan(next.project.facts.symbolHashes)
      await update(next)
      return { project: next.project, workspace: await data(store, next.project.facts) }
    }
    case '/api/workspace/change-action': {
      const { id, version, action } = validated(transition, body)
      const current = action === 'delete' ? snapshot : await scanFolder(snapshot.root, undefined, signal, true)
      update()
      await store.transition(id, action, current.project.facts, version)
      return { saved: true }
    }
    case '/api/workspace/decision-confirm': {
      const { id, version } = validated(confirmation, body)
      const fresh = await scanFolder(snapshot.root, undefined, signal, true)
      update()
      await store.confirmDecision(id, fresh.project.facts, version)
      return { saved: true }
    }
    default: throw new HttpError(404, 'Route not found.')
  }
}
