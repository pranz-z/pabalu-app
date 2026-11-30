import type { KeyboardEvent } from 'react'
import type { FeatureSequence } from '../src/explain/sequence.js'
import { sequenceLayout } from './sequenceLayout.js'

const colour = { shows: 'var(--flow-read)', saves: 'var(--flow-write)', plain: 'currentColor' } as const

/** The sequence as an SVG, with the same items as a text list under it. */
export function Sequence({ sequence, selected, onSelect }: { sequence: FeatureSequence; selected?: number; onSelect: (index: number) => void }) {
  const frame = sequenceLayout(sequence)
  const label = (id: string) => sequence.lifelines.find(item => item.id === id)?.label ?? id
  const press = (index: number) => (event: KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelect(index) }
  }
  return <div className="sequence">
    <div style={{ overflowX: 'auto' }}>
      <svg viewBox={'0 0 ' + frame.width + ' ' + frame.height} role="group" aria-label="Sequence diagram" style={{ display: 'block', width: frame.width, height: frame.height, maxWidth: 'none', color: 'var(--ink)' }}>
        <defs>
          {(['shows', 'saves', 'plain'] as const).map(tone => <marker key={tone} id={'seq-arrow-' + tone} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill={colour[tone]} /></marker>)}
        </defs>
        {frame.columns.map(column => <g key={column.id}>
          <rect x={column.x - 60} y={14} width={120} height={32} rx={8} fill="var(--surface, #fff)" stroke="currentColor" opacity={0.9} />
          <text x={column.x} y={35} textAnchor="middle" fontSize={13} fontWeight={700} fill="currentColor">{column.label}</text>
          <line x1={column.x} y1={46} x2={column.x} y2={frame.height - 24} stroke="currentColor" strokeDasharray="4 5" opacity={0.35} />
        </g>)}
        {frame.rows.map(row => {
          const chosen = selected === row.index
          // An AI-read message is dotted and says so, like every AI-read item.
          const ai = sequence.items[row.index]?.ai
          return <g key={row.index} role="button" tabIndex={0} aria-label={row.text} aria-pressed={chosen} style={{ cursor: 'pointer' }}
            onClick={() => onSelect(row.index)} onKeyDown={press(row.index)}>
            <rect x={Math.min(row.fromX, row.toX) - 70} y={row.y - 26} width={Math.abs(row.toX - row.fromX) + 140} height={40} fill={chosen ? 'var(--selected)' : 'transparent'} />
            {row.type === 'note'
              ? <><rect x={row.fromX - 70} y={row.y - 18} width={140} height={28} rx={4} fill="var(--annotation-fill)" stroke="var(--annotation)" strokeDasharray={ai ? '2 3' : undefined} />
                <text x={row.fromX} y={row.y} textAnchor="middle" fontSize={11} fill="var(--annotation)">{row.text.length > 24 ? row.text.slice(0, 23) + '\u2026' : row.text}</text></>
              : row.fromX === row.toX
                ? <><path d={'M' + row.fromX + ',' + (row.y - 6) + ' h30 v14 h-30'} fill="none" stroke={colour[row.tone]} markerEnd={'url(#seq-arrow-' + row.tone + ')'} />
                  <text x={row.fromX + 36} y={row.y + 2} fontSize={12} fill="currentColor">{ai ? 'AI-read: ' : ''}{row.text}</text></>
                : <><line x1={row.fromX} y1={row.y} x2={row.toX} y2={row.y} stroke={colour[row.tone]} strokeWidth={chosen ? 2.6 : 1.6}
                  strokeDasharray={ai ? '2 4' : row.may ? '7 5' : undefined} markerEnd={'url(#seq-arrow-' + row.tone + ')'} />
                  <text x={(row.fromX + row.toX) / 2} y={row.y - 6} textAnchor="middle" fontSize={12} fill="currentColor">{ai ? 'AI-read: ' : ''}{row.text}</text></>}
          </g>
        })}
      </svg>
    </div>
    <ol className="sequence-list" aria-label="The same steps as text">
      {sequence.items.map((item, index) => <li key={index}>
        <button className="text-button" aria-pressed={selected === index} onClick={() => onSelect(index)}>
          {item.ai ? 'AI-read: ' : ''}{item.type === 'message' ? label(item.from) + ' \u2192 ' + label(item.to) + ': ' + item.text + (item.count > 1 ? ' (' + item.count + ' times)' : '') + (item.may ? ' (may)' : '')
            : 'Note on ' + label(item.on) + ': ' + item.text}
        </button></li>)}
    </ol>
  </div>
}
