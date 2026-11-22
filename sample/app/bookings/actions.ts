'use server'

import { db } from '../../lib/db'
import { selectStudioReport } from 'studio-reports'

export async function findBooking(form: FormData) {
  const id = String(form.get('bookingId') ?? '')
  return db.booking.findUnique({ where: { id }, include: { receipt: true } })
}

export async function updateContact(form: FormData) {
  const id = String(form.get('bookingId') ?? '')
  const email = String(form.get('email') ?? '')
  return db.booking.update({ where: { id }, data: { email } })
}

export async function runStudioReport(form: FormData) {
  const report = selectStudioReport(String(form.get('report') ?? ''))
  // The reporting package chooses the query at runtime.
  await report(db)
}
