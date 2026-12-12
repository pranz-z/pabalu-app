import { diffDigests, digestOf, parseDigest, type ScanChanges, type ScanDiff, type ScanDigest } from '../shared/scan-diff.js'
import type { ProjectFacts } from '../shared/index.js'

export type DigestRecord = { scannedAt: string; digest: ScanDigest; diff?: ScanDiff }

/** Reads the stored record. A digest from another Pabalu format is treated as missing, never repaired. */
export function parseDigestRecord(value: unknown): DigestRecord | undefined {
  if (!value || typeof value !== 'object') return
  const { scannedAt, digest, diff } = value as Partial<DigestRecord>
  const read = parseDigest(digest)
  if (!read || typeof scannedAt !== 'string') return
  const usable = diff && typeof diff === 'object' && Array.isArray(diff.features) && Array.isArray(diff.unknowns) && diff.counts && diff.pages
  return { scannedAt, digest: read, ...(usable && { diff }) }
}

export interface Comparison {
  /** What was read from the stored file, if there was one. */
  stored?: unknown
  facts: ProjectFacts
  scannedAt: string
  /** The library had already saved a scan of this project. */
  scannedBefore: boolean
}

/** The record to keep for a finished scan, and what to show: the change since the record before it, or why there is none. */
export function compareScan({ stored, facts, scannedAt, scannedBefore }: Comparison): { record: DigestRecord; changes: ScanChanges } {
  const previous = parseDigestRecord(stored)
  const digest = digestOf(facts)
  const diff = previous && diffDigests(previous.digest, digest, previous.scannedAt, scannedAt)
  // A scan saved before this record existed, or in another format, cannot be compared. Say so instead of claiming no change.
  return { record: { scannedAt, digest, ...(diff && { diff }) }, changes: diff ? { diff } : { none: stored !== undefined || scannedBefore ? 'updated' : 'first' } }
}
