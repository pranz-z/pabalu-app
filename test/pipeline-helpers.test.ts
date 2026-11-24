import { expect, test } from 'vitest'
import { cronLabel, invokedScripts, redacted, schedulesFromConfig, secretNames } from '../src/engine/pipeline/helpers.js'

test('cron labels use plain words only for two exact shapes', () => {
  expect(cronLabel('0 3 * * *')).toBe('every day at 03:00 UTC')
  expect(cronLabel('30 14 * * 1')).toBe('every Monday at 14:30 UTC')
  for (const other of ['0 3 * * 7', '*/5 * * * *', '0 3 1 * *', '61 3 * * *']) expect(cronLabel(other)).toBe('cron ' + other)
})

test('invokedScripts reads each way a package script is run', () => {
  const none = new Set<string>()
  expect(invokedScripts('npm run lint', none)).toEqual(['lint'])
  expect(invokedScripts('npm run-script build', none)).toEqual(['build'])
  expect(invokedScripts('pnpm run db:seed', none)).toEqual(['db:seed'])
  expect(invokedScripts('yarn run e2e', none)).toEqual(['e2e'])
  expect(invokedScripts('bun run dev', none)).toEqual(['dev'])
  expect(invokedScripts('npm test', none)).toEqual(['test'])
  expect(invokedScripts('npm start', none)).toEqual(['start'])
  expect(invokedScripts('npm ci && npm run lint; npm run build', none)).toEqual(['lint', 'build'])
  expect(invokedScripts('CI=1 npm run test', none)).toEqual(['test'])
  expect(invokedScripts('npm run a\nnpm run a\nnpm run b', none)).toEqual(['a', 'b'])
  expect(invokedScripts('npm install', none)).toEqual([])
  expect(invokedScripts('pnpm install', none)).toEqual([])
  expect(invokedScripts('echo npm run lint', none)).toEqual([])
})

test('bare pnpm and yarn names count only when the script is known', () => {
  expect(invokedScripts('pnpm lint', new Set(['lint']))).toEqual(['lint'])
  expect(invokedScripts('pnpm install', new Set())).toEqual([])
  expect(invokedScripts('yarn dedupe', new Set(['lint']))).toEqual([])
  expect(invokedScripts('yarn test', new Set())).toEqual(['test'])
})

test('secretNames lists distinct secret names and ignores other contexts', () => {
  expect(secretNames('${{ secrets.B }} and ${{secrets.A}} ${{ vars.C }} ${{ secrets.A }}')).toEqual(['A', 'B'])
})

test('redacted keeps the first line, cuts it and hides anything token-shaped', () => {
  expect(redacted('curl -H "Authorization: Bearer abcdefghijklmnop1234" https://x')).toBe('[redacted]')
  expect(redacted('line one\nline two')).toBe('line one')
  expect(redacted('x'.repeat(300))).toHaveLength(200)
})

test('schedulesFromConfig reads vercel, wrangler json and toml, and lists what it cannot read', () => {
  const found = schedulesFromConfig(new Map([
    ['vercel.json', JSON.stringify({ crons: [{ path: '/api/a', schedule: '0 3 * * *' }] }, null, 2)],
    ['wrangler.jsonc', '{\n  // nightly\n  "triggers": { "crons": ["*/5 * * * *"] } /* end */\n}'],
    ['web/wrangler.toml', '[triggers]\ncrons = ["0 1 * * *"]\n'],
  ]))
  expect(found.unread).toEqual([])
  expect(found.schedules.map(item => [item.source, item.file, item.cron, item.label, item.target])).toEqual([
    ['vercel', 'vercel.json', '0 3 * * *', 'every day at 03:00 UTC', '/api/a'],
    ['wrangler', 'web/wrangler.toml', '0 1 * * *', 'every day at 01:00 UTC', undefined],
    ['wrangler', 'wrangler.jsonc', '*/5 * * * *', 'cron */5 * * * *', undefined],
  ])
  const broken = schedulesFromConfig(new Map([['vercel.json', '{ not json']]))
  expect(broken).toEqual({ schedules: [], unread: ['vercel.json'] })
})
