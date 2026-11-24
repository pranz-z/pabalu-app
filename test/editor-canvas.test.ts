import { expect, test } from 'vitest'
import { nudge, snapPoint } from '../web/editor/geometry.js'

test('a point snaps to the 20 pixel grid, symmetrically for negatives', () => {
  expect(snapPoint({ x: 33, y: 47 })).toEqual({ x: 40, y: 40 })
  expect(snapPoint({ x: -33, y: -47 })).toEqual({ x: -40, y: -40 })
  expect(snapPoint({ x: -5, y: 4 })).toEqual({ x: 0, y: 0 })
  expect(snapPoint({ x: 33, y: 47 }, 10)).toEqual({ x: 30, y: 50 })
})

test('arrow keys nudge by a grid step, or one pixel when held fine, and other keys do nothing', () => {
  expect(nudge({ x: 100, y: 100 }, 'ArrowRight')).toEqual({ x: 120, y: 100 })
  expect(nudge({ x: 100, y: 100 }, 'ArrowUp')).toEqual({ x: 100, y: 80 })
  expect(nudge({ x: 100, y: 100 }, 'ArrowLeft', 20, true)).toEqual({ x: 99, y: 100 })
  expect(nudge({ x: 100, y: 100 }, 'ArrowDown', 20, true)).toEqual({ x: 100, y: 101 })
  expect(nudge({ x: 100, y: 100 }, 'a')).toEqual({ x: 100, y: 100 })
})
