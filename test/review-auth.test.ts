import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { reviewProject } from '../src/review/index.js'
import { facts, feature, node } from './review-fixture.js'

const entry = node('entry',1), write = node('write',4,{ model:'Order', op:'create' })
const auth = node('external',3,{frameIds:[0,1]})
const frames = [{name:'helper',key:'helper',file:'helper.ts',line:1},{name:'auth',key:'auth',boundary:'auth' as const,file:'auth.ts',line:2}]
const findings = (f: ReturnType<typeof feature>) => reviewProject(facts(f)).findings.filter(r => r.check === 'write-without-auth')

test('auth frames alone cannot establish that a session was required', () => {
  for(const frameIds of [[1],[0,1],[1,0]]) expect(findings(feature([entry,{...auth,frameIds},write],undefined,{frameTable:frames}))).toHaveLength(1)
})
test('unprotected write has the write and entry evidence, including through a branch merge', () => {
  for(const f of [feature([entry,write]),feature([entry,node('check',2),auth,write],[[1,2],[2,3],[3,4],[2,4]],{frameTable:frames})]) {
    const result=findings(f)
    expect(result).toHaveLength(1)
    expect(result[0].evidence.map(e=>e.node)).toEqual(['4','1'])
  }
})
test('read-only features and page renders are excluded; route handlers qualify', () => {
  expect(findings(feature([entry,node('read',2)]))).toEqual([])
  expect(findings(feature([entry,write],undefined,{kind:'page-render'}))).toEqual([])
  expect(findings(feature([entry,write],undefined,{method:'POST',triggers:[]}))).toHaveLength(1)
})
test('recognizes only recorded Supabase auth reads; names middleware and access rules', () => {
  const f=feature([entry,{...write,attempt:true}])
  const r=reviewProject({...facts(f),schemaFiles:['src/middleware.ts']})
  expect(r.findings[0].mightBeFine).toMatch(/middleware/i)
  expect(r.findings[0].mightBeFine).toMatch(/access rules/i)
  for(const name of ['getUser','getClaims','getSession'])
    expect(findings(feature([entry,node('external',2,{call:{module:'supabase',name:'auth.'+name}}),write]))).toHaveLength(1)
  expect(findings(feature([entry,node('external',2,{call:{module:'other',name:'auth.getUser'}}),write]))).toHaveLength(1)
})
test('Supabase session operations alone do not prompt a table-write sign-in review',()=>{
  expect(findings(feature([entry,node('write',2,{model:'Supabase Auth',op:'auth',attempt:true})]))).toEqual([])
})
test('workshop sample matches the hand-read sign-in check list', async () => {
  const review=reviewProject(await scanProject('sample'))
  expect(review.findings.filter(f=>f.check==='write-without-auth').map(f=>f.evidence[0].feature)).toEqual([
    'app/bookings/actions.ts#updateContact','app/workshops/actions.ts#reserveSeat','app/workshops/actions.ts#joinWaitlist',
  ])
})
