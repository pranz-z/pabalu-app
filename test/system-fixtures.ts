import type { Feature, FlowNode, Model, Page, ProjectFacts, Write } from '../src/shared/index.js'

export const at = { file: 'app/x.ts', line: 1 }
export const feature = (id: string, extra: Partial<Feature> = {}): Feature => ({
  ...at, id, name: id, reads: [], writes: [], triggers: [], unknowns: [], nodes: [], edges: [], ...extra,
})
export const page = (route: string, featureIds: string[] = []): Page => ({ file: 'app' + route + '/page.tsx', line: 1, route, featureIds })
export const table = (name: string): Model => ({ ...at, name, kind: 'model', fields: [] })
export const write = (model: string, extra: Partial<Write> = {}): Write => ({ model, op: 'create', conditional: false, ...extra })
export const facts = (parts: Partial<ProjectFacts>): ProjectFacts => ({
  features: [], models: [], declaredRelations: [], possibleRelations: [], pages: [], diagnostics: [], symbolHashes: {}, ...parts,
})

export const gymPage = (route: string, featureIds: string[]) => ({ ...at, file: 'app' + route + '/page.tsx', route, featureIds })
export const gymTable = (name: string) => ({ ...at, name, kind: 'model' as const, fields: [] })
export const node = (id: string, file: string, kind: FlowNode['kind'], extra: Partial<FlowNode> = {}): FlowNode => ({ id, file, line: 1, kind, text: id, ...extra })

export const systemFacts = (): ProjectFacts => {
  const names = ['User', 'Order', 'Payment', 'DayPass', 'Post', 'Reply', 'Report', 'Event', 'Rsvp', 'MembershipTerm', 'Plan', 'Promo', 'GymProfile', 'Equipment', 'Activity', 'Lock']
  const features: Feature[] = [
    { ...feature('home'), id: 'home', reads: ['GymProfile', 'Plan', 'Promo', 'Equipment', 'Activity'] },
    { ...feature('community'), id: 'community', file: 'app/community/actions.ts', nodes: [node('m1', 'lib/community.ts', 'write', { model: 'Lock', op: 'create', via: 'trigger' }), node('m2', 'lib/community.ts', 'unknown')], reads: ['Post', 'Reply', 'User'], writes: [{ model: 'Post', op: 'create', conditional: false }, { model: 'Lock', op: 'create', conditional: false, via: 'trigger' as const }], unknowns: [{ ...at, reason: 'Unknown call' }] },
    { ...feature('checkout'), id: 'checkout', file: 'app/checkout/actions.ts', nodes: [node('c1', 'lib/billing.ts', 'read', { model: 'Order' }), node('c2', 'app/checkout/actions.ts', 'write', { model: 'Order', op: 'create' }), node('c3', 'lib/billing.ts', 'write', { model: 'Payment', op: 'create' })], reads: ['Order'], writes: [{ model: 'Order', op: 'create', conditional: false }, { model: 'Payment', op: 'create', conditional: false }] },
    { ...feature('events'), id: 'events', reads: ['Event'], writes: [{ model: 'Rsvp', op: 'create', conditional: false }] },
  ]
  features[2].outside = [{ ...at, reason: "Uses fetch, which Pabalu doesn't follow" }]
  const routes = ['/', '/gym', '/plans', '/sign-in', '/sign-up', '/account', '/community', '/community/post', '/checkout', '/checkout/pay', '/events', '/staff', '/staff/events', '/staff/demo']
  const using: Record<string, string> = { '/': 'home', '/gym': 'home', '/plans': 'home', '/community': 'community', '/community/post': 'community', '/checkout': 'checkout', '/checkout/pay': 'checkout', '/events': 'events', '/staff/events': 'events' }
  return {
    features, diagnostics: [], symbolHashes: {}, possibleRelations: [], models: names.map(gymTable),
    declaredRelations: [['Order', 'User'], ['Post', 'User'], ['Reply', 'User'], ['Rsvp', 'User'], ['MembershipTerm', 'User'], ['Payment', 'Order'], ['DayPass', 'Order'], ['Reply', 'Post'], ['Report', 'Post'], ['Rsvp', 'Event']]
      .map(([from, to]) => ({ ...at, from, to, field: to.toLowerCase() })),
    pages: routes.map(route => gymPage(route, using[route] ? [using[route]] : [])),
  }
}
