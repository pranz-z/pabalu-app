import type { Location } from '../shared/index.js'

export const checks = ['write-without-auth', 'writes-outside-transaction', 'write-with-unknowns', 'public-variable-looks-secret', 'unenforced-link', 'variable-not-listed', 'ci-skips-tests'] as const
export type CheckId = typeof checks[number]
export interface Evidence extends Location {
  feature?: string
  node?: string
  model?: string
  field?: string
  variable?: string
  script?: string
  fileStart?: true
}
export interface Finding {
  confidence?: 'low'
  grouped?: number
  id: string
  check: CheckId
  title: string
  explanation: string
  mightBeFine: string
  evidence: Evidence[]
}
export interface Review {
  notes: string[]
  findings: Finding[]
  notChecked: string[]
  partiallyRead: number
  hasMiddleware: boolean
}
export function findingId(check: CheckId, key: string, first: Evidence) {
  return [check, key, first.file, first.line].join(':')
}
