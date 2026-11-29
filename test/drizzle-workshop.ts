export const workshop = {
  'package.json':'{"dependencies":{"next":"1","drizzle-orm":"1"}}',
  'drizzle.config.ts':"export default { schema:'./db/schema.ts', dialect:'postgresql' }",
  'db/schema.ts':`import { pgTable, integer } from 'drizzle-orm/pg-core'
import {relations} from 'drizzle-orm'
export const people = pgTable('people',{id:integer().primaryKey()})
export const rooms = pgTable('rooms',{id:integer().primaryKey()})
export const events = pgTable('events',{id:integer().primaryKey()})
export const bookings = pgTable('bookings',{userId:integer().references(()=>people.id),roomId:integer().references(()=>rooms.id)})
export const links = relations(bookings,({one})=>({person:one(people)}))`,
  'lib/db.ts':"import {drizzle} from 'drizzle-orm/node-postgres'; import * as schema from '../db/schema'; export const db=drizzle('url',{schema})",
  'app/workshops/actions.ts':`'use server'
import {db} from '../../lib/db'
import {bookings,events,rooms} from '../../db/schema'
import {eq,sql} from 'drizzle-orm'
export async function listSeats(){return db.query.bookings.findMany({with:{person:true}})}
export async function reserveSeat(){return db.transaction(async tx=>{await tx.insert(bookings).values({roomId:1}); await tx.insert(events).values({id:2})})}
export async function editRoom(){return db.update(rooms).set({id:2}).returning()}
export async function cancelSeat(){return db.batch([db.delete(bookings),db.insert(events).values({id:3})])}
export async function existing(){return db.select().from(bookings).innerJoin(rooms,eq(rooms.id,bookings.roomId))}
export async function raw(){await db.execute(sql\`opaque\`)}`,
  'app/workshops/page.tsx':"import {reserveSeat} from './actions'; export default function Page(){ return <form action={reserveSeat}/> }",
}
