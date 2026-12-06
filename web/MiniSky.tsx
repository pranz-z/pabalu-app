import { useId } from 'react'

/** A small decorative constellation for a project card. The same name always draws the same sky. */
export function MiniSky({ name }: { name: string }) {
  const id = 'sky' + useId().replace(/[^\w-]/g, '')
  let seed = 0
  for (const char of name) seed = (seed * 31 + char.charCodeAt(0)) >>> 0
  const next = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }
  const stars = [[22 + next() * 12, 40 + next() * 16, 9 + next() * 3], [52 + next() * 14, 14 + next() * 10, 5 + next() * 3], [58 + next() * 14, 48 + next() * 14, 4 + next() * 3]]
  return <svg className="mini-sky" viewBox="0 0 96 80" aria-hidden="true">
    <defs><linearGradient id={id} x1="0" y1="0" x2="1" y2="1">{[0, .4, .72, 1].map((offset, index) => <stop key={offset} offset={offset} style={{ stopColor: 'var(--brand-' + (index + 1) + ', currentColor)' }} />)}</linearGradient></defs>
    <path d={'M' + stars.map(([x, y]) => x.toFixed(1) + ' ' + y.toFixed(1)).join('L') + 'Z'} fill="none" stroke={'url(#' + id + ')'} strokeWidth="2" strokeLinejoin="round" />
    {stars.map(([x, y, r], index) => <circle key={index} cx={x} cy={y} r={r} fill={'url(#' + id + ')'} />)}
  </svg>
}
