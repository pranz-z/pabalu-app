import { findBooking, runStudioReport, updateContact } from './actions'

export default function BookingPage() {
  return <main>
    <h1>Studio bookings</h1>
    <form action={findBooking}>
      <input name="bookingId" />
      <input name="email" type="email" />
      <button>Find booking</button>
      <button formAction={updateContact}>Update contact</button>
    </form>
    <form action={runStudioReport}>
      <input name="report" />
      <button>Run report</button>
    </form>
  </main>
}
