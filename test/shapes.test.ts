import { describe, expect, test } from 'vitest'
import { shapeOf, shapePath } from '../web/shapes.js'

const card = (extra: { tone?: string; terminal?: boolean; fields?: unknown; detail?: string; kind?: string } = {}) =>
  ({ ...extra, selection: { kind: extra.kind ?? 'step' } })

describe('flowchart symbols', () => {
  test('feature steps use the standard symbols', () => {
    expect(shapeOf('a', card({ tone: 'entry' }), 'flow')).toBe('terminator')
    expect(shapeOf('a', card({ tone: 'check' }), 'flow')).toBe('decision')
    expect(shapeOf('a', card({ tone: 'read' }), 'flow')).toBe('database')
    expect(shapeOf('a', card({ tone: 'write' }), 'flow')).toBe('database')
    expect(shapeOf('a', card({ tone: 'transaction' }), 'flow')).toBe('preparation')
    expect(shapeOf('a', card({ tone: 'external' }), 'flow')).toBe('data')
    expect(shapeOf('a', card({ tone: 'stop' }), 'flow')).toBe('terminator')
    expect(shapeOf('a', card({ tone: 'finish' }), 'flow')).toBe('terminator')
    expect(shapeOf('a', card({ tone: 'note' }), 'flow')).toBe('annotation')
    expect(shapeOf('a', card({ tone: 'unknown' }), 'flow')).toBe('process')
    expect(shapeOf('a', card(), 'flow')).toBe('process')
  })

  test('the other views', () => {
    expect(shapeOf('area', card({ kind: 'group' }), 'system')).toBe('subroutine')
    expect(shapeOf('group:x', card({ kind: 'data-group' }), 'system')).toBe('database')
    expect(shapeOf('outside:stripe', card({ kind: 'outside' }), 'system')).toBe('data')
    expect(shapeOf('people', card({ terminal: true, kind: 'outside' }), 'system')).toBe('terminator')
    expect(shapeOf('page:app/page.tsx', card({ kind: 'page' }), 'system')).toBe('display')
    expect(shapeOf('f', card({ kind: 'file' }), 'system')).toBe('document')
    expect(shapeOf('d', card({ kind: 'folder' }), 'system')).toBe('documents')
    expect(shapeOf('trigger:ci.yml:0', card({ kind: 'pipeline' }), 'system')).toBe('terminator')
    expect(shapeOf('schedule:0', card({ kind: 'pipeline' }), 'system')).toBe('delay')
    expect(shapeOf('script:test', card({ kind: 'pipeline' }), 'system')).toBe('subroutine')
    expect(shapeOf('database:postgres', card({ kind: 'infra' }), 'system')).toBe('database')
    expect(shapeOf('service:resend', card({ kind: 'infra' }), 'system')).toBe('subroutine')
    expect(shapeOf('plan-page:/x', card({ kind: 'plan' }), 'map')).toBe('display')
    expect(shapeOf('plan:1', card({ kind: 'plan', detail: 'Planned table' }), 'map')).toBe('database')
  })

  test('the ERD keeps its tables', () => {
    expect(shapeOf('User', card({ tone: 'model', kind: 'model' }), 'database')).toBeUndefined()
    expect(shapeOf('User', card({ fields: [], kind: 'model' }), 'map')).toBeUndefined()
  })

  test('a diamond touches the middle of each side, where the lines join', () => {
    const [outline] = shapePath('decision', 260, 100)
    expect(outline).toBe('M130,1L259,50L130,99L1,50Z')
  })

  test('every symbol draws inside its box', () => {
    for (const shape of ['process', 'terminator', 'decision', 'database', 'preparation', 'data', 'display', 'subroutine', 'document', 'documents', 'delay', 'annotation'] as const) {
      for (const path of shapePath(shape, 200, 60).filter(Boolean) as string[]) {
        const numbers = path.match(/-?\d+(\.\d+)?/g)!.map(Number)
        expect(Math.min(...numbers), shape).toBeGreaterThanOrEqual(0)
        expect(Math.max(...numbers), shape).toBeLessThanOrEqual(200)
      }
    }
  })
})
