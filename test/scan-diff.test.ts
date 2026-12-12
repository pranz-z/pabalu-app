import { describe, expect, it } from 'vitest'
import { diffDigests, digestOf, digestVersion, headline, parseDigest } from '../src/shared/scan-diff.js'
import type { Feature, ProjectFacts } from '../src/shared/index.js'

const feature = (id: string, extra: Partial<Feature> = {}): Feature => ({
  id, name: id.split('#')[1]!, file: id.split('#')[0]!, line: 1, triggers: [], reads: [], writes: [], nodes: [], edges: [], unknowns: [], ...extra,
})
const unknown = (cause: string, file = 'a.ts', line = 1) => ({ file, line, reason: 'r', cause })
const facts = (features: Feature[], hashes: Record<string, string> = {}, pages: ProjectFacts['pages'] = []): ProjectFacts => ({
  features, models: [], pages, diagnostics: [], declaredRelations: [], possibleRelations: [], symbolHashes: hashes,
})
const write = (model: string, op = 'create') => ({ model, op, conditional: false })
const diff = (before: ProjectFacts, after: ProjectFacts) =>
  diffDigests(digestOf(before), digestOf(after), '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z')

describe('scan diff', () => {
  it('sees nothing when nothing changed, even if lines moved', () => {
    const before = facts([feature('a.ts#GET', { line: 3, reads: ['users'], unknowns: [unknown('call.unresolved', 'a.ts', 4)] })], { 'a.ts#GET': 'h1' })
    const after = facts([feature('a.ts#GET', { line: 40, reads: ['users'], unknowns: [unknown('call.unresolved', 'a.ts', 41)] })], { 'a.ts#GET': 'h1' })
    const result = diff(before, after)
    expect(result.features).toEqual([])
    expect(result.unknowns).toEqual([])
    expect(result.empty).toBe(true)
  })

  it('keeps a handler the same when only its offset in the file moved', () => {
    const before = facts([feature('a.ts#get@registerTool:100', { reads: ['users'] }), feature('a.ts#get@registerTool:900', { reads: ['carts'] })])
    const after = facts([feature('a.ts#get@registerTool:140', { reads: ['users'] }), feature('a.ts#get@registerTool:960', { reads: ['carts'] })])
    expect(diff(before, after).features).toEqual([])
    const added = diff(before, facts([...after.features, feature('a.ts#get@registerTool:2000')])).features
    expect(added.map(item => [item.id, item.status])).toEqual([['a.ts#get@registerTool:2000', 'new']])
  })

  it('reports new and removed features and pages', () => {
    const before = facts([feature('a.ts#GET'), feature('b.ts#POST')], {}, [{ route: '/old', file: 'p.tsx', line: 1, featureIds: [] }])
    const after = facts([feature('a.ts#GET'), feature('c.ts#PUT')], {}, [{ route: '/new', file: 'q.tsx', line: 1, featureIds: [] }])
    const result = diff(before, after)
    expect(result.features.map(item => [item.id, item.status])).toEqual([['b.ts#POST', 'removed'], ['c.ts#PUT', 'new']])
    expect(result.pages).toEqual({ added: ['/new'], removed: ['/old'] })
  })

  it('names the reads, writes and calls that changed on a feature', () => {
    const external = (name: string) => ({ id: 'n', kind: 'external' as const, text: name, file: 'a.ts', line: 1, call: { name, module: 'stripe' } })
    const before = facts([feature('a.ts#POST', { reads: ['users'], writes: [write('orders', 'create')], nodes: [external('charge')] })])
    const after = facts([feature('a.ts#POST', { reads: ['users', 'carts'], writes: [write('orders', 'create'), write('orders', 'delete')], nodes: [external('refund')] })])
    const [change] = diff(before, after).features
    expect(change).toMatchObject({ id: 'a.ts#POST', status: 'changed',
      reads: { added: ['carts'], removed: [] },
      writes: { added: ['orders.delete'], removed: [] },
      calls: { added: ['stripe: refund'], removed: ['stripe: charge'] } })
  })

  it('does not count building the reply as a call', () => {
    const reply = { id: 'n', kind: 'external' as const, text: 'Return a JSON response', file: 'a.ts', line: 1, call: { module: 'Response', name: 'json' } }
    expect(diff(facts([]), facts([feature('a.ts#GET', { nodes: [reply] })])).counts.callsAdded).toBe(0)
  })

  it('does not call a code-only edit a change', () => {
    const before = facts([feature('a.ts#GET', { reads: ['users'] })], { 'a.ts#GET': 'h1' })
    const after = facts([feature('a.ts#GET', { reads: ['users'] })], { 'a.ts#GET': 'h2' })
    const result = diff(before, after)
    expect(result.features.map(item => item.status)).toEqual(['edited'])
    expect(result.counts).toMatchObject({ changed: 0, edited: 1 })
  })

  it('counts unknowns gone and new by cause, ignoring line moves', () => {
    const before = facts([feature('a.ts#GET', { unknowns: [unknown('sweep.package:x', 'a.ts', 1), unknown('call.unresolved', 'a.ts', 2), unknown('call.unresolved', 'a.ts', 3)] })])
    const after = facts([feature('a.ts#GET', { unknowns: [unknown('call.unresolved', 'a.ts', 20), unknown('scan.limit', 'a.ts', 21)] }),
      feature('b.ts#GET', { unknowns: [unknown('scan.limit', 'b.ts', 1)] })])
    const result = diff(before, after)
    expect(result.unknowns).toEqual([
      { cause: 'call.unresolved', added: 0, removed: 1 },
      { cause: 'scan.limit', added: 2, removed: 0 },
      { cause: 'sweep.package:x', added: 0, removed: 1 },
    ])
    expect(result.counts).toMatchObject({ unknownsAdded: 2, unknownsRemoved: 2 })
  })

  it('groups an unknown with no cause by its reason', () => {
    const old = { file: 'a.ts', line: 1, reason: 'Old reason' }
    const result = diff(facts([feature('a.ts#GET', { unknowns: [old] })]), facts([feature('a.ts#GET')]))
    expect(result.unknowns).toEqual([{ cause: 'reason:Old reason', added: 0, removed: 1 }])
  })

  it('counts new writes across features for the headline', () => {
    const before = facts([feature('a.ts#GET')])
    const after = facts([feature('a.ts#GET', { writes: [write('orders')] }), feature('b.ts#POST', { writes: [write('orders'), write('logs')] })])
    expect(diff(before, after).counts.writesAdded).toBe(3)
  })

  it('writes the headline for each level', () => {
    const before = facts([feature('a.ts#GET'), feature('b.ts#GET', { unknowns: [unknown('scan.limit'), unknown('scan.limit', 'b.ts', 2), unknown('scan.limit', 'b.ts', 3)] })])
    const after = facts([feature('a.ts#GET', { writes: [write('orders')] }), feature('b.ts#GET'), feature('c.ts#GET', { writes: [write('orders')] })])
    const result = diff(before, after)
    expect(headline(result, 'beginner')).toBe('2 features changed · 1 new feature · 2 new writes · 3 unknowns gone')
    expect(headline(result, 'senior')).toBe('~2 features · +1 feature · +2 writes · -3 unknowns')
  })

  it('says so when nothing changed', () => {
    const result = diff(facts([feature('a.ts#GET')]), facts([feature('a.ts#GET')]))
    expect(headline(result, 'beginner')).toBe('Nothing Pabalu can read has changed since the last scan.')
    expect(headline(result, 'senior')).toBe('No changes.')
  })

  it('round-trips a digest and rejects one from another version or shape', () => {
    const digest = digestOf(facts([feature('a.ts#GET', { reads: ['users'] })], { 'a.ts#GET': 'h' }))
    expect(parseDigest(JSON.parse(JSON.stringify(digest)))).toEqual(digest)
    expect(parseDigest({ ...digest, version: digestVersion + 1 })).toBeUndefined()
    expect(parseDigest({ version: digestVersion, features: [] })).toBeUndefined()
    expect(parseDigest(null)).toBeUndefined()
  })

  it('stays small', () => {
    const many = Array.from({ length: 300 }, (_, index) => feature(`app/api/x${index}/route.ts#POST`, { reads: ['users'], writes: [write('orders')] }))
    expect(JSON.stringify(digestOf(facts(many))).length).toBeLessThan(300 * 220)
  })
})
