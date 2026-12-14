import { groupFindings } from './groups.js'
import { projectFindings } from './project.js'
import { writeFindings } from './writes.js'
import { authFinding } from './auth.js'
import { isMobile, type ProjectFacts } from '../shared/index.js'
import { checks, type Finding, type Review } from './types.js'
export { findingId } from './types.js'

export function orderFindings(findings: Finding[]) {
  return [...findings].sort((a,b) => checks.indexOf(a.check) - checks.indexOf(b.check)
    || a.evidence[0].file.localeCompare(b.evidence[0].file, 'en')
    || a.evidence[0].line - b.evidence[0].line || a.id.localeCompare(b.id, 'en'))
}

export function reviewProject(facts: ProjectFacts): Review {
  const hasMiddleware = Boolean(facts.infrastructure?.middleware || facts.schemaFiles?.some(file => /^(src\/)?middleware\.[jt]s$/.test(file)))
  const notes: string[] = []
  if (!facts.reviewEvidenceVersion && facts.features.some(f=>f.writes.length)) notes.push('Rescan this saved project to update session and data-reachability evidence.')
  if (isMobile(facts) && facts.features.some(f=>f.writes.length)) notes.push('This app writes to the database from the phone, so your database access rules (row level security or Firestore rules) decide who can.')
  const nextApp = Boolean(facts.stack?.some(s => s.id === 'nextjs'))
  const findings = facts.features.flatMap(f => [...authFinding(f,hasMiddleware,nextApp), ...writeFindings(f,notes)])
  return { findings: orderFindings([...groupFindings(orderFindings(findings),facts.features),...projectFindings(facts)]), notes, hasMiddleware, partiallyRead: facts.features.filter(f => f.unknowns.length).length,
    notChecked: ['security scanning', 'logic', 'UI', 'tests'] }
}
