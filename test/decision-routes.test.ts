import { describe, expect, test } from 'vitest'
import { routeDecision, routeDecisions, type Box } from '../web/shapes.js'

const diamond: Box = { x: 100, y: 0, width: 260, height: 100 } // tips: bottom (230,100), right (360,50), left (100,50)
const box = (x: number, y: number, width = 200, height = 40): Box => ({ x, y, width, height })
const orthogonal = (points: { x: number; y: number }[]) => points.every((p, i) => i === 0 || p.x === points[i - 1].x || p.y === points[i - 1].y)

describe('decision exits', () => {
  test('two branches to different boxes leave from different tips, orthogonally', () => {
    const below = box(130, 160), toLeft = box(-60, 160)
    const routes = routeDecision(diamond, [{ id: 'a', box: below }, { id: 'b', box: toLeft }])
    expect(routes[0].points[0]).toEqual({ x: 230, y: 100 }) // straight down from the bottom tip
    expect(routes[1].points[0]).toEqual({ x: 100, y: 50 }) // out the left tip
    for (const route of routes) expect(orthogonal(route.points)).toBe(true)
    expect(routes[0].points.at(-1)).toEqual({ x: 230, y: 160 })
    expect(routes[1].points.at(-1)).toEqual({ x: 40, y: 160 })
  })

  test('boxes on opposite sides use the left and right tips and never cross', () => {
    const routes = routeDecision(diamond, [{ id: 'a', box: box(-80, 160) }, { id: 'b', box: box(380, 160) }])
    expect(routes.map(route => route.points[0])).toEqual([{ x: 100, y: 50 }, { x: 360, y: 50 }])
    expect(Math.max(...routes[0].points.map(p => p.x))).toBeLessThanOrEqual(100)
    expect(Math.min(...routes[1].points.map(p => p.x))).toBeGreaterThanOrEqual(360)
  })

  test('both outcomes to one box: one straight down, the other out the side and back in', () => {
    const target = box(130, 160)
    const routes = routeDecision(diamond, [{ id: 'same', box: target }, { id: 'same', box: target }])
    expect(routes[0].points).toEqual([{ x: 230, y: 100 }, { x: 230, y: 160 }])
    expect(routes[1].points[0]).toEqual({ x: 360, y: 50 })
    expect(routes[1].points.at(-1)).toEqual({ x: 330, y: 180 }) // the target's right edge
    expect(orthogonal(routes[1].points)).toBe(true)
    expect(routes[1].points.slice(1, -1).every(p => p.x > 360)).toBe(true) // clear of the first line
  })

  test('a stop box beside the diamond gets a straight side line', () => {
    const routes = routeDecision(diamond, [{ id: 'next', box: box(130, 160) }, { id: 'stop', box: box(482, 30, 200, 40) }])
    expect(routes[1].points).toEqual([{ x: 360, y: 50 }, { x: 482, y: 50 }])
  })

  test('each label sits on its own line', () => {
    const routes = routeDecision(diamond, [{ id: 'a', box: box(130, 160) }, { id: 'b', box: box(-60, 160) }])
    for (const route of routes) {
      const onLine = route.points.some((p, i) => {
        const q = route.points[i + 1]
        return q && Math.min(p.x, q.x) <= route.x && route.x <= Math.max(p.x, q.x) && Math.min(p.y, q.y) <= route.y && route.y <= Math.max(p.y, q.y)
      })
      expect(onLine).toBe(true)
    }
  })
})

describe('decision exits in a laid-out flowchart', () => {
  test('both outcomes to the same next box give two separate, uncrossed lines', async () => {
    const { layout } = await import('../web/graphs.js')
    const card = (id: string, tone: string) => ({ id, data: { title: id, tone, selection: { kind: 'step', ids: [] } } as never })
    const edge = (id: string, source: string, target: string, label: string) => ({ id, source, target, label, type: 'routed' as const, data: { points: [] } })
    const graph = routeDecisions(layout([card('start', 'entry'), card('check', 'check'), card('next', 'read')],
      [edge('0', 'start', 'check', ''), edge('1', 'check', 'next', 'false'), edge('2', 'check', 'next', 'true')], false, 'map'))
    const [a, b] = graph.edges.filter(item => item.source === 'check').map(item => item.data!.points)
    expect(a[0]).not.toEqual(b[0])
    for (const points of [a, b]) expect(orthogonal(points)).toBe(true)
    const next = graph.nodes.find(node => node.id === 'next')!
    expect(a.at(-1)!.y).toBe(next.position.y) // straight down into its top
    expect(b.at(-1)!.x).toBe(next.position.x + next.width!) // round the side into its right edge
  })
})
