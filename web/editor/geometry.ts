export interface Point { x: number; y: number }

/** The canvas grid, in pixels. It matches the dotted background. */
export const grid = 20

/** The nearest grid point. The `+ 0` keeps a negative zero out of saved positions. */
export const snapPoint = (point: Point, size = grid): Point => ({ x: Math.round(point.x / size) * size + 0, y: Math.round(point.y / size) * size + 0 })

/** An arrow key moves a point by one grid step, or by one pixel when held fine. */
export function nudge(point: Point, key: string, size = grid, fine = false): Point {
  const step = fine ? 1 : size
  if (key === 'ArrowLeft') return { x: point.x - step, y: point.y }
  if (key === 'ArrowRight') return { x: point.x + step, y: point.y }
  if (key === 'ArrowUp') return { x: point.x, y: point.y - step }
  if (key === 'ArrowDown') return { x: point.x, y: point.y + step }
  return point
}
