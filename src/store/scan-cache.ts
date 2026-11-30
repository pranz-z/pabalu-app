import { z } from 'zod'
import type { ProjectFacts } from '../shared/index.js'

export const scanCacheVersion = 1
export const scanCacheLimit = 32_000_000

const relativePath = z.string().min(1).refine(path =>
  !/^(?:[a-z]:|[/\\])/i.test(path) && !path.includes('\0') &&
  path.split(/[/\\]/).every(part => part && part !== '.' && part !== '..'))
const factLists = ['features', 'models', 'pages', 'diagnostics', 'declaredRelations', 'possibleRelations'] as const
const facts = z.custom<ProjectFacts>(input => {
  if (!input || typeof input !== 'object') return false
  const record = input as Record<string, unknown>
  return factLists.every(key => Array.isArray(record[key])) && !!record.symbolHashes &&
    typeof record.symbolHashes === 'object' && !Array.isArray(record.symbolHashes)
})

export const savedScanSchema = z.strictObject({
  version: z.literal(scanCacheVersion),
  id: z.string().regex(/^[a-f0-9]{64}$/),
  scannedAt: z.iso.datetime(),
  project: z.strictObject({
    name: z.string(),
    sampleVersion: z.number().int().optional(),
    facts,
    folder: z.strictObject({ supported: z.boolean(), apps: z.array(relativePath) }).optional(),
    sources: z.array(z.strictObject({ id: z.uuid(), file: relativePath, lines: z.number().int().nonnegative() })),
  }),
  snippets: z.record(z.string().regex(/^[a-f0-9-]{36}:\d+$/), z.strictObject({
    start: z.number().int().positive(), lines: z.array(z.string().max(1201)).max(11),
  })),
})

export type SavedScan = z.infer<typeof savedScanSchema>
