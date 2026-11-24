import { expect, test } from 'vitest'
import { readPipeline } from '../src/engine/pipeline/index.js'

const ci = '.github/workflows/ci.yml'
const read = (workflows: Record<string, string> = {}, sources: Record<string, string> = {}, config: Record<string, string> = {}) =>
  readPipeline(new Map(Object.entries(sources)), new Map([...Object.entries(workflows).map(([name, text]) => ['.github/workflows/' + name, text] as const), ...Object.entries(config)]))

test('triggers are read from a list and from a map, and on is not a boolean', () => {
  const list = read({ 'a.yml': 'name: A\non: [push, pull_request]\njobs: {}\n' }).workflows[0]
  expect(list.triggers.map(item => [item.kind, item.label])).toEqual([['push', 'push'], ['pull_request', 'pull request']])
  const map = read({ 'b.yml': "on:\n  push:\n    branches: [main]\n  schedule:\n    - cron: '0 3 * * *'\n  workflow_dispatch:\n  release:\n  issues:\njobs: {}\n" }).workflows[0]
  expect(map.triggers.map(item => [item.kind, item.label, item.detail])).toEqual([
    ['push', 'push to main', 'main'], ['schedule', 'every day at 03:00 UTC', '0 3 * * *'], ['manual', 'run by hand', undefined], ['release', 'release', undefined], ['other', 'issues', undefined],
  ])
  expect(read({ 'c.yml': 'on: push\njobs: {}\n' }).workflows[0].triggers.map(item => item.kind)).toEqual(['push'])
})

const workflow = `name: CI
on: push
jobs:
  verify:
    name: Verify
    runs-on: ubuntu-latest
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@v4
      - name: Lint
        run: npm run lint
      - run: |
          npm ci
          npm run build
  e2e:
    runs-on: \${{ matrix.os }}
    needs: verify
    strategy:
      matrix:
        os: [ubuntu-latest]
    steps:
      - run: npm run missing
`
const manifest = JSON.stringify({ scripts: { lint: 'eslint .', build: 'next build', dev: 'next dev' } })

test('jobs, steps and the scripts they run', () => {
  const result = read({ 'ci.yml': workflow }, { 'package.json': manifest })
  const [verify, e2e] = result.workflows[0].jobs
  expect(result.workflows[0]).toMatchObject({ file: ci, name: 'CI', readable: true })
  expect(verify).toMatchObject({ id: 'verify', name: 'Verify', runsOn: ['ubuntu-latest'], timeoutMinutes: 20, needs: [], matrix: false })
  expect(verify.steps).toHaveLength(3)
  expect(verify.steps[0]).toMatchObject({ uses: 'actions/checkout@v4', scripts: [] })
  expect(verify.steps[1]).toMatchObject({ name: 'Lint', run: 'npm run lint', scripts: ['lint'] })
  expect(verify.steps[2]).toMatchObject({ run: 'npm ci', scripts: ['build'] })
  expect(e2e).toMatchObject({ id: 'e2e', name: 'e2e', runsOn: ['(expression)'], needs: ['verify'], matrix: true })
  expect(e2e.steps[0].scripts).toEqual(['missing'])
  expect(result.scripts.map(item => [item.name, item.runBy])).toEqual([
    ['lint', [{ file: ci, job: 'verify', step: 1 }]], ['build', [{ file: ci, job: 'verify', step: 2 }]], ['dev', []],
  ])
  expect(result.scripts.some(item => item.name === 'missing')).toBe(false)
})

test('a comment and a step name are not scripts', () => {
  const result = read({ 'ci.yml': 'on: push\njobs:\n  a:\n    runs-on: x\n    steps:\n      # npm run lint\n      - name: Run npm run build\n        run: echo hi\n' }, { 'package.json': manifest })
  expect(result.workflows[0].jobs[0].steps.map(step => step.scripts)).toEqual([[]])
  expect(result.scripts.every(item => item.runBy.length === 0)).toBe(true)
})

test('secrets are names only and no value is kept', () => {
  const text = `on: push
jobs:
  a:
    runs-on: x
    steps:
      - env:
          TOKEN: \${{ secrets.A }}
          KEY: sk_live_abcdefghijkl123456
        with:
          key: \${{ secrets.B }}
        run: echo \${{ secrets.C }}
      - run: 'curl -H "Authorization: Bearer abcdefghijklmnop1234" https://example.com'
`
  const result = read({ 'ci.yml': text })
  const [first, second] = result.workflows[0].jobs[0].steps
  expect(first.secrets).toEqual(['A', 'B', 'C'])
  expect(second.run).toBe('[redacted]')
  const serialised = JSON.stringify(result)
  expect(serialised).not.toContain('abcdefghijklmnop1234')
  expect(serialised).not.toContain('sk_live_')
})

test('a workflow that cannot be read is listed, not drawn as empty', () => {
  const result = read({ 'bad.yml': 'jobs: [unclosed\n  - a: b: c' })
  expect(result.workflows).toEqual([{ file: '.github/workflows/bad.yml', name: 'bad.yml', triggers: [], jobs: [], readable: false }])
  expect(result.unreadFiles).toEqual(['.github/workflows/bad.yml'])
})

test('schedules come from workflows and from config files', () => {
  const result = read({ 'cron.yml': "on:\n  schedule:\n    - cron: '30 14 * * 1'\njobs: {}\n" }, {}, { 'vercel.json': JSON.stringify({ crons: [{ path: '/api/x', schedule: '0 1 * * *' }] }) })
  expect(result.schedules.map(item => [item.source, item.cron, item.label, item.target])).toEqual([
    ['workflow', '30 14 * * 1', 'every Monday at 14:30 UTC', undefined], ['vercel', '0 1 * * *', 'every day at 01:00 UTC', '/api/x'],
  ])
})

test('nothing found gives an empty pipeline', () => {
  expect(read()).toEqual({ workflows: [], scripts: [], schedules: [], unreadFiles: [] })
})
