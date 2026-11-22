'use server'

import { db } from '../../lib/db'
import { redirect } from 'next/navigation'

export async function reserveSeat(form: FormData) {
  const email = String(form.get('email') ?? '')
  // We need a contact address to send the booking details.
  if (!email.includes('@')) throw new Error('Enter an email address.')

  const workshopId = String(form.get('workshopId') ?? '')
  // Reserve the seat and make the receipt together so neither is saved on its own.
  await db.$transaction(async tx => {
    const workshop = await tx.workshop.findUniqueOrThrow({ where: { id: workshopId } })
    if (workshop.seats <= 0) throw new Error('There are no seats left.')
    await tx.workshop.update({ where: { id: workshopId }, data: { seats: { decrement: 1 } } })
    const booking = await tx.booking.create({ data: { email, workshopId } })
    await tx.receipt.create({ data: { bookingId: booking.id, amount: 3800 } })
  })

  redirect('/bookings')
}

export async function joinWaitlist(form: FormData) {
  const email = String(form.get('email') ?? '')
  const workshopId = String(form.get('workshopId') ?? '')
  try {
    if (!email.includes('@')) throw new Error('Waitlist email is missing.')
    await db.waitlistEntry.create({ data: { email, workshopId } })
  } catch {
    // Leave a note so the front desk can help resolve a failed signup.
    await db.studioNote.create({ data: { message: 'Waitlist signup failed' } })
  }
}

export async function listInstructors() {
  return db.instructor.findMany({ include: { workshops: true } })
}
