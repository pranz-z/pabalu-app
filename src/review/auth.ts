import { framesFor, type Feature, type FlowNode } from '../shared/index.js'
import { graphOf, stepEvidence } from './flow.js'
import { findingId, type Finding } from './types.js'

function signIn(feature: Feature, node: FlowNode) {
  if (framesFor(feature,node).some(frame => frame.boundary === 'auth')) return true
  if (node.kind !== 'external' && node.kind !== 'read') return false
  const call = node.call
  return call?.module === 'next-auth' && call.name === 'auth'
    || call?.module === 'supabase' && ['auth.getUser','auth.getSession','auth.getClaims'].includes(call.name)
}

export function authFinding(feature: Feature, middleware: boolean, nextApp: boolean): Finding[] {
  if (feature.kind || !(nextApp || feature.method || feature.triggers.some(t => t.kind === 'action' || t.kind === 'formAction'))) return []
  const { entry, next } = graphOf(feature)
  if (!entry) return []
  const queue = [entry], seen = new Set<string>()
  // Search only paths still lacking a recognized sign-in call.
  for (let i = 0; i < queue.length; i++) {
    const node = queue[i]
    if (seen.has(node.id)) continue
    seen.add(node.id)
    if (signIn(feature,node)) continue
    if (node.kind === 'write' && !(node.model === 'Supabase Auth' && node.op === 'auth')) {
      const evidence = [stepEvidence(feature,node),stepEvidence(feature,entry)]
      const caveats = ['The action may be intentionally public.']
      if (middleware) caveats.push('This project has middleware that Pabalu does not trace.')
      if (node.attempt || node.via) caveats.push('Supabase access rules may protect the table.')
      return [{ id: findingId('write-without-auth',feature.id + ':' + node.model,evidence[0]), check:'write-without-auth',
        title:'Check sign-in before writing ' + (node.model ?? 'data'), explanation:'A path from the entry reaches this write before a recognized sign-in check.',
        mightBeFine:caveats.join(' '), evidence }]
    }
    for (const successor of next.get(node.id) ?? []) queue.push(successor)
  }
  return []
}
