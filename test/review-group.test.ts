import { expect,test } from 'vitest'
import { reviewProject } from '../src/review/index.js'
import { facts,feature,node } from './review-fixture.js'

test('review groups a repeated parser cause in one route area, retaining every feature and location',()=>{
  const save=(id:string,route:string,reason:string)=>feature([
    node('entry',1,{file:'app/'+id+'.ts'}),node('write',8,{file:'lib/save.ts',model:'Order'}),
    node('unknown',12,{file:'lib/provider.ts',text:reason}),
  ],undefined,{id,route,writes:[{model:'Order',op:'update',conditional:false}],unknowns:[{file:'lib/provider.ts',line:12,reason,dataReach:true}]})
  const features=[save('a','/staff/orders','opaque'),save('b','/staff/jobs','opaque'),save('c','/shop','opaque'),save('d','/staff/edit','dynamic')]
  const report=reviewProject(facts(...features))
  const auth=report.findings.filter(f=>f.check==='write-without-auth')
  const gaps=report.findings.filter(f=>f.check==='write-with-unknowns')
  expect(auth).toHaveLength(2)
  expect(gaps).toHaveLength(3)
  expect(new Set(auth.find(f=>f.evidence.length===6)?.evidence.map(e=>e.feature))).toEqual(new Set(['a','b','d']))
  expect(gaps.find(f=>f.evidence.length===2)?.evidence.map(e=>e.feature)).toEqual(['a','b'])
  expect(reviewProject(facts(...features.reverse()))).toEqual(report)
})
