import { enumerationRisk } from '../shared/index.js'
import { framesFor, type Feature, type FlowNode } from '../shared/index.js'
import { graphOf, stepEvidence } from './flow.js'
import { findingId, type Finding } from './types.js'

function outsideTransaction(f: Feature, notes: string[]): Finding[] {
  const conditional = new Set(f.writes.filter(w => w.conditional && !w.attempt).map(w => JSON.stringify([w.model,w.op])))
  const direct = f.nodes.filter(n => n.kind === 'write' && n.model && !n.via && !n.transactionKey && !n.postgres
    && !conditional.has(JSON.stringify([n.model,n.op]))
    && !framesFor(f,n).some(frame => frame.boundary === 'transaction'))
  if (new Set(direct.map(n => n.model)).size < 2) return []
  if (f.nodes.some(n => n.transactionSize !== undefined)) {
    notes.push(f.id + ': batch transaction membership unavailable.')
    return []
  }
  const eligible = new Set(direct)
  const failed = new Set(f.edges.filter(e => e.label === 'catch' || e.label === 'query failed').map(e => e.from + ':' + e.to))
  const {entry,next} = graphOf(f)
  if (!entry) return []
  // Paths with the same current node and first successful write have equivalent witnesses.
  const pending: {at: FlowNode; first?: FlowNode}[] = [{at:entry}]
  const seen = new Set<string>()
  for (let i=0; i<pending.length; i++) {
    if (i >= 20000) { notes.push(f.id + ': too many paths to check transactions.'); return [] }
    const {at,first} = pending[i]
    const key = JSON.stringify([at.id,first?.id])
    if (seen.has(key)) continue
    seen.add(key)
    const successors = next.get(at.id) ?? []
    const wrote = eligible.has(at)
    if (first && wrote && first.model !== at.model && (!successors.length || successors.some(n=>!failed.has(at.id+':'+n.id)))) {
      const evidence = [stepEvidence(f,first),stepEvidence(f,at)]
      return [{ check:'writes-outside-transaction',id:findingId('writes-outside-transaction',f.id+':'+first.model+':'+at.model,evidence[0]),
        title:'Check separate writes to '+first.model+' and '+at.model, explanation:'One path writes to both tables outside a recorded transaction.',
        mightBeFine:'The writes may be independent, or a failure halfway may be harmless.',evidence }]
    }
    for (const n of successors) pending.push({ at:n, first:first ?? (wrote && !failed.has(at.id+':'+n.id) ? at : undefined) })
  }
  return []
}

/** Only traced control flow can connect a gap to a write. A sweep link is a possibility. */
function onWritePath(f: Feature): Set<string> {
  const next=new Map<string,string[]>(), previous=new Map<string,string[]>()
  for(const {from,to,label} of f.edges) {
    if(label==='may reach') continue
    if(!next.has(from)) next.set(from,[])
    if(!previous.has(to)) previous.set(to,[])
    next.get(from)!.push(to)
    previous.get(to)!.push(from)
  }
  function reachable(starts:string[], edges:Map<string,string[]>) {
    const pending=[...starts], seen=new Set(starts)
    for(const id of pending) for(const other of edges.get(id) ?? []) {
      if(!seen.has(other)) {seen.add(other);pending.push(other)}
    }
    return seen
  }
  const entered=reachable(f.nodes.filter(n=>n.kind==='entry').map(n=>n.id),next)
  const writes=f.nodes.filter(n=>n.kind==='write' && entered.has(n.id)).map(n=>n.id)
  return new Set([...reachable(writes,next),...reachable(writes,previous)].filter(id=>entered.has(id)))
}

export function writeFindings(feature: Feature, notes: string[]): Finding[] {
  const result = outsideTransaction(feature,notes)
  if (!feature.writes.length || !feature.unknowns.length) return result
  const bySite = new Map(feature.nodes.filter(n => n.kind === 'unknown').map(n => [JSON.stringify([n.file,n.line,n.text]),n.id]))
  const dataGaps = feature.unknowns.filter(u => u.dataReach)
  if (!dataGaps.length) return result
  const evidence = dataGaps.map(u => ({file:u.file,line:u.line,feature:feature.id,node:bySite.get(JSON.stringify([u.file,u.line,u.reason]))}))
  const path=onWritePath(feature)
  const traced=evidence.filter((e, index)=>dataGaps[index].reason !== enumerationRisk && e.node && path.has(e.node))
  const ordered=traced.length ? [...traced,...evidence.filter(e=>!traced.includes(e))] : evidence
  result.push({check:'write-with-unknowns',...(traced.length ? {} : {confidence:'low' as const}),id:findingId('write-with-unknowns',feature.id,ordered[0]),
    title:'Check unresolved effects in '+feature.name,explanation:'The feature writes data and has unresolved calls that could reach data.',
    mightBeFine:'The unresolved code may have no additional database effects.',evidence:ordered})
  return result
}
