import { randomUUID } from 'node:crypto'
import { readProjectFile } from '../engine/project/files.js'
import type { Snapshot } from '../server/scan.js'
import type { AiFactView, AiLoadFailure } from '../shared/ai.js'
import { aiFactStore } from '../store/ai-facts.js'
import { safeText } from '../store/records.js'
import { citationsOf } from './check.js'
import { aiFactStates } from './state.js'

/** Files an AI fact may cite: every one already passed the scanner's skip rules. */
export function citableFiles(snapshot: Snapshot): Set<string> {
  return new Set([...snapshot.project.sources.map(source => source.file), ...(snapshot.project.facts.unparsedFiles ?? [])])
}

/**
 * Puts the project's AI facts, with their states, on the project view. `facts` stays parser-only.
 * Cited files the parser did not read are added as sources, so the source viewer and the export can show them.
 */
export async function attachAiFacts(snapshot: Snapshot): Promise<Snapshot> {
  const { views, failures } = await loadAiFacts(snapshot)
  snapshot.project.aiFacts = views
  if (failures.length) snapshot.project.aiLoadFailures = failures
  else delete snapshot.project.aiLoadFailures
  const known = new Set(snapshot.project.sources.map(source => source.file))
  const cited = new Set(views.filter(view => view.state === 'checked' || view.state === 'outdated')
    .flatMap(view => citationsOf(view.fact).map(citation => citation.file)))
  for (const file of cited) {
    if (known.has(file)) continue
    const text = await readProjectFile(snapshot.root, file)
    // A file that looks like it holds a secret is never put in the source viewer or an export. Its quotes still show.
    if (text === undefined || !safeText(text)) continue
    const lines = text.replace(/\r\n?/g, '\n').split('\n')
    const id = randomUUID()
    snapshot.linesById.set(id, lines)
    snapshot.project.sources.push({ id, file, lines: lines.length })
    known.add(file)
  }
  return snapshot
}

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
  // A fill is the agent's text on a parser unknown: it is labelled where it sits, and the unknown stays a parser fact.
  const marked = ('ai' in value && value.ai) || ('factId' in value && 'state' in value && 'text' in value)
  return Object.fromEntries(marked ? [...entries, ['source', 'ai-read']] : entries)
}
