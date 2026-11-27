import { readProjectFile } from '../engine/project/files.js'
import { citableFiles, type Snapshot } from '../server/scan.js'
import type { AiFactView, AiLoadFailure } from '../shared/ai.js'
import { aiFactStore } from '../store/ai-facts.js'
import { aiFactStates } from './state.js'

/** The stored AI facts of a project, each with its state against this scan. */
export async function loadAiFacts(snapshot: Snapshot): Promise<{ views: AiFactView[]; failures: AiLoadFailure[] }> {
  const { facts, failures } = await (await aiFactStore(snapshot.root)).list()
  const views = await aiFactStates(snapshot.project.facts, citableFiles(snapshot), facts, file => readProjectFile(snapshot.root, file))
  return { views, failures }
}

/** Adds `source: "ai-read"` beside every `ai` mark, so an agent never takes its own earlier claim for a parser fact. */
export function labelAiSources(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(labelAiSources)
  if (!value || typeof value !== 'object') return value
  const entries = Object.entries(value).map(([key, item]) => [key, labelAiSources(item)])
  return Object.fromEntries('ai' in value && value.ai ? [...entries, ['source', 'ai-read']] : entries)
}
