import { expect, test } from 'vitest'
import { reviewProject } from '../src/review/index.js'
import { facts, feature, node } from './review-fixture.js'

const entry=node('entry',1), a=node('write',2,{model:'A'}), b=node('write',3,{model:'B',attempt:true})
const rows=(f: ReturnType<typeof feature>)=>reviewProject(facts(f)).findings.filter(r=>r.check==='writes-outside-transaction')
test('only direct writes to distinct tables on the same path qualify',()=>{
  expect(rows(feature([entry,a,b]))[0].evidence.map(e=>e.model)).toEqual(['A','B'])
  expect(rows(feature([entry,a,{...b,model:'A'}]))).toEqual([])
  expect(rows(feature([entry,a,b],[[1,2],[1,3]]))).toEqual([])
  expect(rows(feature([entry,a,{...b,via:'cascade'}]))).toEqual([])
})
test('transaction groups and failed writes do not contribute',()=>{
  expect(rows(feature([entry,a,{...b,transactionKey:'t'}]))).toEqual([])
  expect(rows(feature([entry,a,{...b,frameIds:[0]}],undefined,{frameTable:[{file:'f.ts',line:1,key:'t',name:'tx',boundary:'transaction'}]}))).toEqual([])
  const caught=feature([entry,a,b])
  caught.edges[1].label='catch'
  expect(rows(caught)).toEqual([])
})
test('exclude ambiguous SQL transaction membership and optional side effects',()=>{
  expect(rows(feature([entry,{...a,postgres:true},{...b,postgres:true}]))).toEqual([])
  const writes=[{model:'A',op:'update',conditional:true},{model:'B',op:'create',conditional:false}]
  expect(rows(feature([entry,{...a,op:'update'},{...b,op:'create'}],undefined,{writes}))).toEqual([])
})
test('all unknown locations are included when the feature writes',()=>{
  const unknowns=[{file:'a.ts',line:10,reason:'opaque'},{file:'b.ts',line:20,reason:'dynamic'}]
  const review=reviewProject(facts(feature([entry,a],undefined,{unknowns,writes:[{model:'A',op:'create',conditional:false}]})))
  expect(review.findings.find(r=>r.check==='write-with-unknowns')?.evidence.map(e=>[e.file,e.line])).toEqual([['a.ts',10],['b.ts',20]])
})
