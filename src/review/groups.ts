import type { Feature } from '../shared/index.js'
import { areaIdOf } from '../shared/system.js'
import type { Finding } from './types.js'

function areaOf(feature: Feature) {
  if (feature.route) return areaIdOf(feature.route)
  const file = /^(?:src\/)?app\/(.*)$/.exec(feature.file)?.[1]
  if (file) return areaIdOf(file.slice(0, Math.max(0, file.lastIndexOf('/'))))
  return feature.file
}

/** Group only identical primary evidence in one area. Keep secondary evidence for every member. */
export function groupFindings(ordered: Finding[], features: Feature[]): Finding[] {
  const byId = new Map(features.map(f => [f.id,f]))
  const groups = new Map<string,Finding[]>()
  const result: Finding[] = []
  for (const finding of ordered) {
    const site = finding.evidence[0]
    const feature = byId.get(site.feature ?? '')
    if (!feature || (finding.check !== 'write-without-auth' && finding.check !== 'write-with-unknowns')) {
      result.push(finding)
      continue
    }
    const cause = finding.check === 'write-without-auth' ? site.model : feature.unknowns.find(u => u.dataReach && u.file === site.file && u.line === site.line)?.reason
    const key = JSON.stringify([finding.check,areaOf(feature),site.file,site.line,cause,...(finding.check==='write-with-unknowns' && !finding.confidence ? ['traced'] : [])])
    const list = groups.get(key)
    if (list) list.push(finding)
    else groups.set(key,[finding])
  }
  for (const [key,members] of groups) {
    const first = members[0]
    if (members.length === 1) { result.push(first); continue }
    const area = areaOf(byId.get(first.evidence[0].feature!)!)
    const title = first.check === 'write-without-auth' ? first.title : 'Check shared unresolved effects'
    result.push({ ...first, id:'group:'+key, title:title+' in '+area, grouped:members.length,
      explanation:first.explanation+' The same source location appears in '+members.length+' features.',
      evidence:members.flatMap(m => m.evidence) })
  }
  return result
}
