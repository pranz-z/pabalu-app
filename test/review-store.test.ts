import { expect,test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { reviewProject } from '../src/review/index.js'
import { reviewStore } from '../src/store/review.js'
import { fixture } from './fixture.js'

test('accepted findings follow a user and project across fresh scans',async()=>{
  const prefs=fixture({})+'/preferences.json'
  const id='1'.repeat(64), other='2'.repeat(64)
  const scan=async()=>reviewProject(await scanProject('sample')).findings[0].id
  const first=await scan()
  await reviewStore(prefs,id).accept(first,'Checked with the owner')
  expect(await reviewStore(prefs,id).accepted([await scan()])).toEqual({[first]:'Checked with the owner'})
  expect(await reviewStore(prefs,other).accepted([first])).toEqual({})
  expect(await reviewStore(prefs,id).accepted(['moved'])).toEqual({})
})
