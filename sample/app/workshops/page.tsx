import { joinWaitlist, listInstructors, reserveSeat } from './actions'

export default async function WorkshopPage() {
  const instructors = await listInstructors()
  return <main>
    <h1>Clay workshops</h1>
    <p>{instructors.length} instructors</p>
    <form action={reserveSeat}>
      <input name="workshopId" defaultValue="wheel-basics" />
      <input name="email" type="email" />
      <button>Reserve a seat</button>
      <button formAction={joinWaitlist}>Join the waitlist</button>
    </form>
  </main>
}
