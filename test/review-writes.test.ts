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
test('data-reaching unknowns keep every location and render-only unknowns stay out',()=>{
  const unknowns=[{file:'a.ts',line:10,reason:'opaque',dataReach:true as const},{file:'b.ts',line:20,reason:'dynamic',dataReach:true as const},{file:'view.tsx',line:31,reason:'Unresolved server component may reach additional database effects'}]
  const review=reviewProject(facts(feature([entry,a],undefined,{unknowns,writes:[{model:'A',op:'create',conditional:false}]})))
  expect(review.findings.find(r=>r.check==='write-with-unknowns')?.evidence.map(e=>[e.file,e.line])).toEqual([['a.ts',10],['b.ts',20]])
})

test('a write with only a render gap has no unresolved-write finding',()=>{
  const unknowns=[{file:'view.tsx',line:7,reason:'Unresolved server component may reach additional database effects'}]
  const review=reviewProject(facts(feature([entry,a],undefined,{unknowns,writes:[{model:'A',op:'create',conditional:false}]})))
  expect(review.partiallyRead).toBe(1)
  expect(review.findings.some(r=>r.check==='write-with-unknowns')).toBe(false)
})

test('promote an unresolved data call followed by a write on its path',()=>{
  const gap=node('unknown',3,{text:'Unresolved query'})
  const unknowns=[{file:gap.file,line:gap.line,reason:gap.text,dataReach:true as const}]
  const f=feature([entry,gap,a],[[1,3],[3,2]],{unknowns,writes:[{model:'A',op:'update',conditional:false}]})
  const r=reviewProject(facts(f)).findings.find(r=>r.check==='write-with-unknowns')
  expect(r).toBeDefined()
  expect(r?.confidence).toBeUndefined()
})
test('parallel branches and reference-sweep links cannot promote a data gap',()=>{
  const gap=node('unknown',3,{text:'Unresolved query'})
  const unknowns=[{file:gap.file,line:gap.line,reason:gap.text,dataReach:true as const}]
  for(const links of [[[1,3],[1,2]],[[1,3],[3,2]]] as [number,number][][]){
    const f=feature([entry,gap,a],links,{unknowns,writes:[{model:'A',op:'update',conditional:false}]})
    if(links[1][0]===3)f.edges[0].label='may reach'
    expect(reviewProject(facts(f)).findings.find(r=>r.check==='write-with-unknowns')?.confidence).toBe('low')
  }
})
