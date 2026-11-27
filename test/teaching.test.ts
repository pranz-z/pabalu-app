import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { diagramSummary, featureStory, stepHeadline } from '../src/explain/index.js'
import { mainSteps, teachingFlow } from '../src/explain/steps.js'
import { flowGraph } from '../web/graphs.js'
import { fixture } from './fixture.js'

test('the sample teaches concrete steps and retains each write, stop and unknown', async () => {
  const facts = await scanProject('sample')
  const reserve = flowGraph(facts.features.find(feature => feature.name === 'reserveSeat')!, true, false, new Set())
  const limit = reserve.nodes.find(node => node.data.title.includes('seats is 0 or less'))!
  expect(limit.data.compactTitle).toBe('Workshop.seats ≤ 0?')
  expect(reserve.edges.find(edge => edge.source === limit.id && edge.target.startsWith('exit:'))?.data?.answer).toBe('Yes')
  expect(diagramSummary(facts, 'map').join(' ')).toContain('page renders')
  expect(diagramSummary(facts, 'database').join(' ')).toContain('page renders')
  for (const feature of facts.features) {
    const steps = mainSteps(feature)
    const graph = flowGraph(feature, true, false, new Set())
    expect(graph.nodes.length, feature.name).toBeLessThanOrEqual(14)
    expect(steps.length, feature.name).toBeGreaterThanOrEqual(3)
    expect(graph.nodes.map(node => node.data.title).join(' ')).not.toMatch(/Check a condition|Call code outside this project|supporting steps|Run changes together/i)
    for (const node of feature.nodes.filter(node => ['write', 'stop', 'unknown'].includes(node.kind))) {
      expect(steps.some(step => step.ids.includes(node.id)), node.text).toBe(true)
      if (node.kind !== 'stop') expect(graph.nodes.some(card => card.data.title.includes(stepHeadline(feature, node)))).toBe(true)
    }
  }
  const byName = Object.fromEntries(facts.features.map(feature => [feature.name, featureStory(feature)]))
  expect(byName).toMatchInlineSnapshot(`
    {
      "GET": "This feature runs when the app receives GET /api/workshops. It looks up Workshop rows (with their Instructor rows). It sends a JSON response.",
      "findBooking": "Someone submits Find booking. It finds one Booking by id (with their Receipt rows). It can return to its caller.",
      "joinWaitlist": "Someone submits Join the waitlist. If email does not include an @ sign, it passes "Waitlist email is missing." to the error handler, which creates a StudioNote row. It sometimes creates WaitlistEntry and StudioNote.",
      "listInstructors": "The app calls List instructors. It looks up Instructor rows (with their Workshop rows). It can return to its caller.",
      "render": "The app renders /workshops. It calls List instructors. It looks up Instructor rows (with their Workshop rows).",
      "reserveSeat": "Someone submits Reserve a seat. If email does not include an @ sign, it raises the error "Enter an email address". It finds one Workshop by id and raises the error "There are no seats left" if workshop.seats is 0 or less. In one transaction, it updates Workshop and creates Booking and Receipt and can then go to /bookings.",
      "runStudioReport": "Someone submits Run report. It calls selectStudioReport from studio-reports. The scan reports 2 unknown effects and may be incomplete.",
      "updateContact": "Someone submits Update contact. It updates the Booking row where id matches and changes email.",
    }
  `)
})

test('a helper keeps its concrete rule and location when folded', async () => {
  const root = fixture({
    'app/rooms/actions.ts': [
      "'use server'", "import { PrismaClient } from '@prisma/client'", "import { requireStaff } from '../../lib/staff'",
      'const db = new PrismaClient()', 'export async function closeRoomAction(role: string, id: string) {',
      '  requireStaff(role)', "  return db.room.update({ where: { id }, data: { status: 'CANCELLED', version: { increment: 1 } } })", '}',
    ].join('\n'),
    'lib/staff.ts': "export function requireStaff(role: string) {\n if (role !== 'STAFF') throw new Error('Staff access required.')\n}",
    'prisma/schema.prisma': 'model Room {\n id String @id\n status String\n version Int\n}',
  })
  const [feature] = (await scanProject(root)).features
  const steps = mainSteps(feature)
  const helper = steps.find(step => step.title === 'Require staff')!
  expect(helper.site).toMatchObject({ file: 'lib/staff.ts', line: 1 })
  expect(helper.detail).toContain('Staff access required.')
  expect(steps.map(step => step.title)).toContain('Mark Room as CANCELLED and add 1 to Room.version')
  expect(featureStory(feature)).toMatchInlineSnapshot(`"The app can call Close room, a server action. It calls Require staff and raises the error "Staff access required" if role is not STAFF. It updates the Room row where id matches and changes status to "CANCELLED" and version by adding 1."`)
})


test('keeps callbacks and retries compact while exposing their database changes', async () => {
  const root = fixture({
    'app/rooms/actions.ts': [
      "'use server'",
      "import NextAuth from 'next-auth'",
      "import { revalidatePath } from 'next/cache'",
      "import { PrismaClient } from '@prisma/client'",
      'const db = new PrismaClient()',
      'const { auth } = NextAuth({ callbacks: { session() { return db.room.findMany() } } })',
      'async function saveWithRetry(id: string) {',
      '  for (let attempt = 0; ; attempt++) {',
      '    try {',
      "      return await db.room.update({ where: { id }, data: { status: 'CLOSED' } })",
      '    } catch (error) {',
      '      if (attempt >= 2) throw error',
      '    }',
      '  }',
      '}',
      'export async function closeRoomAction(id: string) {',
      '  await auth()',
      "  if (!id) throw new Error('Choose a room.')",
      '  await saveWithRetry(id)',
      "  revalidatePath('/rooms')",
      '}',
      'export async function reopenInline(id: string) {',
      '  for (let attempt = 0; ; attempt++) {',
      "    try { return await db.room.update({ where: { id }, data: { status: 'OPEN' } }) }",
      '    catch (error) { if (attempt >= 2) throw error }',
      '  }',
      '}',
    ].join('\n'),
    'prisma/schema.prisma': 'model Room {\n id String @id\n status String\n}',
  })
  const { features } = await scanProject(root)
  const feature = features.find(item => item.name === 'closeRoomAction')!
  const inline = mainSteps(features.find(item => item.name === 'reopenInline')!)
  expect(inline.map(step => step.title)).toEqual(expect.arrayContaining(['Retry on error', 'Mark Room as OPEN']))
  expect(inline.some(step => step.title.includes('attempt'))).toBe(false)
  expect(feature.unknowns).toEqual([])
  const steps = mainSteps(feature)
  expect(steps.length).toBeLessThanOrEqual(10)
  expect(steps.map(step => step.title)).toEqual(expect.arrayContaining([
    'Get the session with NextAuth', 'Stop if id is missing', 'Save with retry', 'Mark Room as CLOSED', 'Refresh /rooms',
  ]))
  expect(steps.find(step => step.title === 'Get the session with NextAuth')?.detail).toContain('Look up Room rows')
  expect(steps.some(step => step.title.includes('attempt'))).toBe(false)
  for (const node of feature.nodes.filter(node => node.kind === 'write' || node.kind === 'unknown')) {
    expect(steps.find(step => step.ids.includes(node.id))?.kind).toBe(node.kind)
  }
  for (const node of feature.nodes.filter(node => node.kind === 'stop')) {
    expect(steps.some(step => (step.details ?? step.ids).includes(node.id)), node.text).toBe(true)
  }
  expect(featureStory(feature)).toMatchInlineSnapshot(`"The app can call Close room, a server action. It calls Save with retry. It looks up Room rows and raises the error "Choose a room" if id is missing. It updates the Room row where id matches and changes status to "CLOSED"."`)
})


test('a caught error inside a helper does not label the caller continuation as catch', async () => {
  const root = fixture({
    'app/orders/actions.ts': [
      "'use server'",
      "import { revalidatePath } from 'next/cache'",
      "import { PrismaClient } from '@prisma/client'",
      'const db = new PrismaClient()',
      'function readOrder(input: string) {',
      '  try { JSON.parse(input) } catch { return null }',
      '  return db.order.findUniqueOrThrow({ where: { id: input } })',
      '}',
      'export async function refreshOrders(input: string) {',
      '  await readOrder(input)',
      "  revalidatePath('/orders')",
      '}',
    ].join('\n'),
    'prisma/schema.prisma': 'model Order {\n id String @id\n}',
  })
  const [feature] = (await scanProject(root)).features
  expect(feature.edges.some(edge => edge.label === 'catch')).toBe(true)
  const graph = teachingFlow(feature, true, new Set())
  const helper = graph.steps.find(step => step.title === 'Read order')!
  const after = graph.steps.find(step => step.title === 'Refresh /orders')!
  expect(graph.edges.filter(edge => edge.from === helper.id && edge.to === after.id)).toEqual([{ from: helper.id, to: after.id }])
})

test('names local boolean predicates and uses readable dotted comparisons', async () => {
  const root = fixture({
    'app/orders/actions.ts': [
      "'use server'",
      'function validName(name: string): boolean { return name.length >= 3 }',
      'export async function placeOrder(displayName: string, session: { user: { id?: string } }, order: { seats: number }) {',
      "  if (!(!validName(displayName))) { /* continue */ } else throw new Error('Invalid name')",
      "  if (!session.user.id) throw new Error('Sign in')",
      "  if (order.seats <= 0) throw new Error('No seats')",
      '}',
    ].join('\n'),
  })
  const [feature] = (await scanProject(root)).features
  const steps = mainSteps(feature)
  expect(steps.map(step => step.title)).toEqual(expect.arrayContaining([
    'Stop if valid name fails for displayName',
    "Stop if the signed-in user's id is missing",
    'Stop if order.seats is 0 or less',
  ]))
  expect(JSON.stringify(steps)).not.toContain('!(!')
})


test('puts yes on the stop edge when the stop is the original false branch', async () => {
  const root = fixture({
    'app/rooms/actions.ts': [
      "'use server'",
      "import { redirect } from 'next/navigation'",
      "import { PrismaClient } from '@prisma/client'",
      'const db = new PrismaClient()',
      'export async function reopenRoom(id: string) {',
      "  if (id) await db.room.update({ where: { id }, data: { status: 'OPEN' } })",
      "  else redirect('/rooms', 'replace')",
      '}',
    ].join('\n'),
    'prisma/schema.prisma': 'model Room {\n id String @id\n status String\n}',
  })
  const [feature] = (await scanProject(root)).features
  const graph = flowGraph(feature, true, false, new Set())
  const check = graph.nodes.find(node => node.data.title === 'Stop if id is missing')!
  const exit = graph.nodes.find(node => node.data.title === 'Goes to /rooms')!
  const write = graph.nodes.find(node => node.data.title === 'Mark Room as OPEN')!
  expect(graph.edges).toEqual(expect.arrayContaining([
    expect.objectContaining({ source: check.id, target: exit.id, label: 'yes' }),
    expect.objectContaining({ source: check.id, target: write.id, label: 'no' }),
  ]))
  expect(check.data.compactTitle).toBe('Id is present?')
  expect(graph.edges.find(edge => edge.source === check.id && edge.target === exit.id)?.data?.answer).toBe('No')
  expect(graph.edges.find(edge => edge.source === check.id && edge.target === write.id)?.data?.answer).toBe('Yes')
})
