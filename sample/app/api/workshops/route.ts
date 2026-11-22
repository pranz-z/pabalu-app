import { db } from '../../../lib/db'

export async function GET() {
  const workshops = await db.workshop.findMany({ include: { instructor: true } })
  return Response.json(workshops)
}
