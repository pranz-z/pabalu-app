import { expect,test } from 'vitest'
import { parseArgs } from '../src/cli/args.js'
import { reviewMarkdown } from '../src/review/markdown.js'
import { reviewProject } from '../src/review/index.js'
import { facts } from './review-fixture.js'

test('review accepts a URL or folder, output, JSON and a known gate',()=>{
  expect(parseArgs(['review','github.com/team/app','--json','-o','r.json','--fail-on','ci-skips-tests'])).toEqual({
    command:'review',path:'github.com/team/app',json:true,output:'r.json',failOn:'ci-skips-tests'})
  expect(()=>parseArgs(['review','--fail-on','other'])).toThrow(/check/i)
})
test('Markdown describes scope and incomplete features',()=>{
  expect(reviewMarkdown(reviewProject(facts()))).toBe('# Structure check\n\nOutside scope: security scanning, logic, UI, tests.\nPartially read features: 0.\n\nNo findings.\n')
})
