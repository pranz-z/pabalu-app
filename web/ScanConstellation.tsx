import { useEffect, useRef } from 'react'
import { constellation } from '../src/shared/brand.js'

/** Stars are placed on a fixed pattern, never random: the same scan always draws the same sky. */
const maxStars = 24
function sky(count: number) {
  return Array.from({ length: count }, (_, i) => {
    const angle = i * 2.399963, radius = Math.sqrt((i + .6) / count)
    return { x: .5 + Math.cos(angle) * radius * .46 + Math.sin(i * 7.3) * .02, y: .5 + Math.sin(angle) * radius * .42 + Math.cos(i * 5.1) * .02, size: 5 + ((i * 7) % 5) * 2.2 }
  })
}
function ink(style: CSSStyleDeclaration) {
  const read = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback
  const accent = read('--accent', '#4f7bff')
  return [read('--brand-1', accent), read('--brand-2', accent), read('--brand-3', accent), read('--brand-4', accent)]
}

/**
 * A constellation that builds as the scan reports real work: one star per traced entry, up to a cap.
 * With no total, it is a quiet loop and claims nothing. Purely decorative: the text beside it says what is happening.
 */
export function ScanConstellation({ traced, total, compact }: { traced?: number; total?: number; compact?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const state = useRef({ traced, total })
  state.current = { traced, total }

  useEffect(() => {
    const element = canvas.current
    const context = element?.getContext('2d')
    if (!element || !context) return
    const reduced = matchMedia('(prefers-reduced-motion: reduce)')
    const forced = matchMedia('(forced-colors: active)')
    const width = element.width, height = element.height
    let frame = 0, lit = 0, settle = 0, previous = performance.now()
    const stars = sky(total ? Math.min(total, maxStars) : 9)
    // Each star joins the nearest star before it, so the sky grows as a tree and edges never cross a long way.
    const partners = stars.map((star, i) => stars.slice(0, i).reduce((best, other, j) => Math.hypot(other.x - star.x, (other.y - star.y) * .7) < Math.hypot(stars[best].x - star.x, (stars[best].y - star.y) * .7) ? j : best, 0))

    const draw = (time: number) => {
      const { traced: done, total: all } = state.current
      const elapsed = Math.min(time - previous, 64)
      previous = time
      const target = all ? Math.min(stars.length, Math.round(stars.length * (done ?? 0) / all)) : (time / 700) % (stars.length + 3)
      lit = reduced.matches ? target : lit + (target - lit) * Math.min(1, elapsed / 220)
      const finished = !!all && (done ?? 0) >= all
      settle = reduced.matches ? +finished : Math.max(0, Math.min(1, settle + (finished ? 1 : -1) * elapsed / 700))
      const colors = forced.matches ? ['CanvasText', 'CanvasText', 'CanvasText', 'CanvasText'] : ink(getComputedStyle(document.documentElement))
      const gradient = context.createLinearGradient(0, 0, width, height)
      ;[0, .4, .72, 1].forEach((offset, i) => gradient.addColorStop(offset, colors[i]))
      context.clearRect(0, 0, width, height)
      const ease = settle * settle * (3 - 2 * settle)
      // The logo's own geometry, centred and scaled to the canvas: the three stars it settles onto.
      const k = Math.min(width, height) * .8 / 512
      const place = (index: number) => {
        const star = stars[index], home = constellation.nodes[index]
        const from = { x: star.x * width, y: star.y * height, r: star.size * (width / 220) }
        if (!home) return from
        const to = { x: width / 2 + (home[0] - 256) * k, y: height / 2 + (home[1] - 256) * k, r: home[2] * k }
        return { x: from.x + (to.x - from.x) * ease, y: from.y + (to.y - from.y) * ease, r: from.r + (to.r - from.r) * ease }
      }
      const count = Math.ceil(lit)
      context.lineCap = 'round'
      context.strokeStyle = gradient
      context.lineWidth = Math.max(1, width / 160)
      for (let i = 1; i < count && i < stars.length; i++) {
        const b = place(i), a = place(partners[i])
        const reveal = Math.min(1, lit - i + 1)
        context.globalAlpha = (i < 3 ? 1 : 1 - ease) * .55
        context.beginPath(); context.moveTo(a.x, a.y); context.lineTo(a.x + (b.x - a.x) * reveal, a.y + (b.y - a.y) * reveal); context.stroke()
      }
      if (ease > 0) { // The logo's own triangle closes as the sky settles into it.
        context.globalAlpha = ease; context.lineWidth = Math.max(2, 24 * k); context.lineJoin = 'round'
        context.beginPath(); [0, 1, 2, 0].forEach((i, n) => { const p = place(i); if (n) context.lineTo(p.x, p.y); else context.moveTo(p.x, p.y) }); context.stroke()
      }
      context.fillStyle = gradient
      context.globalAlpha = .22 // Stars the scan has not reached yet: a quiet map of what is still to come.
      for (let i = count; i < stars.length; i++) {
        const p = place(i)
        context.beginPath(); context.arc(p.x, p.y, Math.max(1.5, p.r * .45), 0, Math.PI * 2); context.fill()
      }
      for (let i = 0; i < Math.min(count, stars.length); i++) {
        const p = place(i)
        context.globalAlpha = (i < 3 ? 1 : 1 - ease) * Math.min(1, lit - i + 1) * .95
        context.beginPath(); context.arc(p.x, p.y, p.r, 0, Math.PI * 2); context.fill()
      }
      context.globalAlpha = 1
      if (!reduced.matches && !document.hidden && !(finished && settle >= 1)) frame = requestAnimationFrame(draw)
    }
    const restart = () => { cancelAnimationFrame(frame); previous = performance.now(); frame = requestAnimationFrame(draw) }
    restart()
    document.addEventListener('visibilitychange', restart)
    reduced.addEventListener('change', restart)
    return () => { cancelAnimationFrame(frame); document.removeEventListener('visibilitychange', restart); reduced.removeEventListener('change', restart) }
  }, [!!total, Math.min(total ?? 0, maxStars)])

  const size = compact ? 56 : 220
  return <canvas ref={canvas} className={'scan-constellation' + (compact ? ' compact' : '')} width={size * 2} height={compact ? size * 2 : Math.round(size * 1.4)} aria-hidden="true" />
}
