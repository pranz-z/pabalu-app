import { expect,test } from 'vitest'
import { reviewProject } from '../src/review/index.js'
import { facts } from './review-fixture.js'
import type { InfraVariable, Pipeline } from '../src/shared/index.js'

test('uses schema field evidence for possible links; missing optional facts are harmless',()=>{
  expect(reviewProject(facts()).findings).toEqual([])
  const link={from:'Order',field:'contactId',to:'Contact',file:'schema.prisma',line:7}
  const r=reviewProject({...facts(),possibleRelations:[link]})
  expect(r.findings[0]).toMatchObject({check:'unenforced-link',evidence:[{model:'Order',field:'contactId',file:'schema.prisma',line:7}]})
})
test('variable checks exempt host and public-by-design names and label file starts',()=>{
  const variable=(name:string,listed=false):InfraVariable=>({name,listed,read:true,public:name.startsWith('NEXT_PUBLIC_'),files:['src/server.ts']})
  const variables=[variable('PORT'),variable('NEXT_PUBLIC_SUPABASE_ANON_KEY',true),variable('NEXT_PUBLIC_ACCOUNT_TOKEN',true),variable('APP_URL')]
  const result=reviewProject({...facts(),infrastructure:{variables,services:[],hosting:[],database:[]}})
  expect(result.findings.map(f=>[f.check,f.evidence[0].variable])).toEqual([['public-variable-looks-secret','NEXT_PUBLIC_ACCOUNT_TOKEN'],['variable-not-listed','APP_URL']])
  expect(result.findings[0].evidence[0]).toMatchObject({file:'src/server.ts',line:1,fileStart:true})
})
test('test script without an observed workflow invocation; unread workflows are inconclusive',()=>{
  const pipeline:Pipeline={scripts:[{name:'test',command:'vitest',runBy:[]}],workflows:[],schedules:[],unreadFiles:[]}
  const findings=()=>reviewProject({...facts(),pipeline}).findings
  expect(findings()[0]).toMatchObject({check:'ci-skips-tests',evidence:[{file:'package.json',line:1,fileStart:true,script:'test'}]})
  pipeline.workflows.push({file:'ci.yml',name:'CI',triggers:[],jobs:[],readable:true})
  expect(findings()[0].evidence.map(e=>e.file)).toEqual(['package.json','ci.yml'])
  pipeline.workflows[0].readable=false
  expect(findings()).toEqual([])
  pipeline.workflows[0].readable=true
  pipeline.scripts[0].runBy.push({file:'ci.yml',job:'test',step:0})
  expect(findings()).toEqual([])
})
