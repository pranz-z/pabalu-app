// Rebuilds docs/sample-ai-facts-review.md from the bundled sample's AI-read facts.
// Rows follow the facts as they are now (claim, every cited line and quote); the owner's
// verdicts are kept by fact ID. Facts no longer bundled lose their row (only a blank verdict
// can be dropped; a filled one stops the rewrite). Run: node scripts/review-sheet.mjs
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

export const sheetPath = fileURLToPath(new URL('../docs/sample-ai-facts-review.md', import.meta.url))
const factsDir = fileURLToPath(new URL('../sample-data/ai-facts/', import.meta.url))

export async function bundledFacts() {
  const facts = []
  for (const name of (await readdir(factsDir)).filter(name => name.endsWith('.json')).sort())
    facts.push(...JSON.parse(await readFile(factsDir + name, 'utf8')).facts)
  return facts
}

const cell = text => String(text).replace(/\|/g, '&#124;').replace(/\r?\n/g, ' ')
const code = text => '<code>' + String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\|/g, '&#124;') + '</code>'
const rowPattern = /^\| ([0-9a-f]{8}-[0-9a-f-]{27}) \|/

export function renderSheet(facts, previous) {
  const verdicts = new Map()
  const order = []
  for (const line of previous.split('\n')) {
    const match = rowPattern.exec(line)
    if (!match) continue
    order.push(match[1])
    verdicts.set(match[1], line.slice(0, line.lastIndexOf('|')).split('|').pop().trim())
  }
  const byId = new Map(facts.map(fact => [fact.id, fact]))
  const dropped = order.filter(id => !byId.has(id) && verdicts.get(id))
  if (dropped.length) throw new Error('Facts with an owner verdict are no longer bundled: ' + dropped.join(', '))
  const ids = [...order.filter(id => byId.has(id)), ...facts.map(fact => fact.id).filter(id => !order.includes(id))]
  const rows = ids.map(id => {
    const fact = byId.get(id)
    const source = fact.citations.map(citation => cell(citation.file + ':' + citation.line)).join('<br>')
    const quote = fact.citations.map(citation => code(citation.quote)).join('<br>')
    const verdict = verdicts.get(id)
    return `| ${id} | ${cell(fact.kind)} | ${cell(fact.text)} | ${source} | ${quote} | ${verdict ? verdict + ' ' : ''}|`
  })
  return [
    '# Owner review of bundled sample facts',
    '',
    `${facts.length} AI-read facts, cited and checked for existence, not reviewed. Enter your verdict after comparing each claim with the surrounding source. The same fact can appear on several feature paths. Rebuild this sheet with \`node scripts/review-sheet.mjs\` after the sample changes; verdicts are kept.`,
    '',
    '| Fact ID | Kind | Claim | Source | Exact quote | Owner verdict |',
    '|---|---|---|---|---|---|',
    ...rows,
    '',
  ].join('\n')
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const facts = await bundledFacts()
  await writeFile(sheetPath, renderSheet(facts, await readFile(sheetPath, 'utf8')))
  console.log('Review sheet: %d facts.', facts.length)
}
