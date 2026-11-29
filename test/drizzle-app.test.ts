import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { reviewProject } from '../src/review/index.js'
import { systemView } from '../src/shared/system.js'
import { workshop } from './drizzle-workshop.js'
import { fixture } from './fixture.js'

// Hand-written before scanning this fixture. Each row lists reads, writes and unknowns.
const key = {
  listSeats: [['bookings','people'],[],[]],
  reserveSeat: [[],['bookings.create','events.create'],[]],
  editRoom: [[],['rooms.update'],[]],
  cancelSeat: [[],['bookings.delete','events.create'],[]],
  existing: [['bookings','rooms'],[],[]],
  raw: [[],[],["Pabalu doesn't follow Drizzle raw SQL"]],
}
test('workshop actions match the complete key and their diagrams link to the project area', async () => {
  const facts = await scanProject(fixture(workshop))
  const actual = Object.fromEntries(facts.features.map(f => [f.name,[
    f.reads.sort(),f.writes.map(w => w.model+'.'+w.op).sort(),f.unknowns.map(u=>u.reason),
  ]]))
  expect(actual).toEqual(key)
  expect(facts.models.map(m=>m.name).sort()).toEqual(['bookings','events','people','rooms'])
  expect(facts.declaredRelations.map(r=>[r.from,r.to]).sort()).toEqual([['bookings','people'],['bookings','rooms']])
  expect(systemView(facts).pageLinks).toContainEqual(expect.objectContaining({page:'app/workshops/page.tsx',table:'bookings',use:expect.objectContaining({saves:true})}))
})

test('review links unresolved Drizzle SQL to the write on its path',async()=>{
  const actions='app/workshops/actions.ts'
  const project=fixture({...workshop,[actions]:workshop[actions]+
    '\nexport async function audited(){await db.insert(events).values({id:1});await db.execute(sql`opaque`)}'})
  const facts=await scanProject(project)
  const finding=reviewProject(facts).findings.find(f=>f.check==='write-with-unknowns' && f.evidence.some(e=>e.feature===actions+'#audited'))
  expect(finding).toBeDefined()
  expect(finding?.confidence).toBeUndefined()
})
