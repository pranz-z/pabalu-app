import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { reviewProject } from '../src/review/index.js'
import { fixture } from './fixture.js'

test('review flags secret-like names read in client code and exempts a publishable key', async () => {
  const file = 'app/page.tsx'
  const root = fixture({
    'package.json': JSON.stringify({ dependencies: { next: '*' } }),
    [file]: [
      "'use client'",
      'export default function Page() {',
      '  return <p>{[process.env.NEXT_PUBLIC_WIDGET_SECRET, process.env.NEXT_PUBLIC_WIDGET_KEY,',
      '    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY].join(",")}</p>',
      '}',
    ].join('\n'),
  })
  const facts = await scanProject(root)
  expect(facts.infrastructure?.variables.filter(variable => variable.read && variable.public).map(variable => variable.name))
    .toEqual(['NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY','NEXT_PUBLIC_WIDGET_KEY','NEXT_PUBLIC_WIDGET_SECRET'])
  const findings = reviewProject(facts).findings.filter(f => f.check === 'public-variable-looks-secret')
  expect(findings.map(f => f.evidence[0])).toEqual(['NEXT_PUBLIC_WIDGET_KEY','NEXT_PUBLIC_WIDGET_SECRET']
    .map(variable => ({ variable, file, line: 1, fileStart: true })))
})
