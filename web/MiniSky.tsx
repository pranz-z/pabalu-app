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
    {/* Draft colours: the large star is the brand gradient, the second is brand 2, the small one brand 4; the lines are a light cobalt and brand 3. Other themes fall back to the text colour. */}
    <path d={'M' + stars[0][0].toFixed(1) + ' ' + stars[0][1].toFixed(1) + 'L' + stars[1][0].toFixed(1) + ' ' + stars[1][1].toFixed(1)} fill="none" stroke="var(--sky-line, var(--brand-2, currentColor))" strokeWidth="2" strokeLinecap="round" />
    <path d={'M' + stars[0][0].toFixed(1) + ' ' + stars[0][1].toFixed(1) + 'L' + stars[2][0].toFixed(1) + ' ' + stars[2][1].toFixed(1)} fill="none" stroke="var(--brand-3, currentColor)" strokeWidth="2" strokeLinecap="round" />
    <circle cx={stars[0][0]} cy={stars[0][1]} r={stars[0][2]} fill={'url(#' + id + ')'} />
    <circle cx={stars[1][0]} cy={stars[1][1]} r={stars[1][2]} fill="var(--brand-2, currentColor)" />
    <circle cx={stars[2][0]} cy={stars[2][1]} r={stars[2][2]} fill="var(--brand-4, currentColor)" />
  </svg>
}
