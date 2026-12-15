import { readFile } from 'node:fs/promises'
import { expect, test } from 'vitest'
// @ts-expect-error plain ESM script without types
import { bundledFacts, renderSheet, sheetPath } from '../scripts/review-sheet.mjs'

const sample = [
  { id: '11111111-1111-4111-8111-111111111111', kind: 'fill', text: 'Opens a | picker.', citations: [{ file: 'a.ts', line: 3, quote: 'x => y' }] },
  { id: '22222222-2222-4222-8222-222222222222', kind: 'fill', text: 'Saves.', citations: [{ file: 'b.ts', line: 1, quote: 'a' }, { file: 'b.ts', line: 2, quote: 'b' }] },
]

test('the owner review sheet lists exactly the bundled facts, at their current lines', async () => {
  const facts = await bundledFacts()
  const sheet = await readFile(sheetPath, 'utf8')
  expect(sheet, 'run: node scripts/review-sheet.mjs').toBe(renderSheet(facts, sheet))
})

test('the app, README and provenance note state the bundled fact count', async () => {
  const count = (await bundledFacts()).length
  for (const file of ['web/main.tsx', 'README.md', 'docs/preview-provenance.md'])
    expect((await readFile(file, 'utf8')).match(/(\d+) AI-read facts/)?.[1], file).toBe(String(count))
})

test('rebuilding keeps verdicts, drops blank rows of removed facts and adds new facts last', () => {
  const previous = [
    '| 22222222-2222-4222-8222-222222222222 | fill | old | b.ts:9 | <code>old</code> | Correct |',
    '| 33333333-3333-4333-8333-333333333333 | fill | gone | c.ts:1 | <code>c</code> | |',
  ].join('\n')
  const rows = (renderSheet(sample, previous) as string).split('\n').filter(line => line.startsWith('| 1') || line.startsWith('| 2') || line.startsWith('| 3'))
  expect(rows).toEqual([
    '| 22222222-2222-4222-8222-222222222222 | fill | Saves. | b.ts:1<br>b.ts:2 | <code>a</code><br><code>b</code> | Correct |',
    '| 11111111-1111-4111-8111-111111111111 | fill | Opens a &#124; picker. | a.ts:3 | <code>x =&gt; y</code> | |',
  ])
})

test('a removed fact that already has a verdict stops the rebuild', () => {
  const previous = '| 33333333-3333-4333-8333-333333333333 | fill | gone | c.ts:1 | <code>c</code> | Wrong |'
  expect(() => renderSheet(sample, previous)).toThrow(/33333333/)
})
