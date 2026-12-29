// Demo / test script. Run from the project folder with:  node scripts/demo.js
//
// It proves, in order:
//   1. A normal user cannot create seats (403)
//   2. Race condition 10 users book the SAME seat at the same moment, only one gets it(201)
//   3. Idempotency repeating the winner's request with the same key creates no second booking
//   4. Saga after a few seconds the booking becomes CONFIRMED or FAILED and the seat is either BOOKED or AVAILABLE again

const fs = require('fs');
const path = require('path');

// Read the .env file so we know the admin login 
try {
  for (const line of fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].trim();
  }
} catch { /* no .env file, defaults below are used */ }

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@example.com';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'ChangeMe123';
const WAIT_MS = parseInt(process.env.PAYMENT_DELAY_MS || '2000', 10) + 4000;
const RUN = Date.now();
const USERS = 10;

async function api(p, { method = 'GET', token, body, headers = {} } = {}) {
  const res = await fetch(BASE + p, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  return { status: res.status, data };
}

async function newUser(i) {
  const email = `user${i}-${RUN}@test.com`;
  await api('/register', { method: 'POST', body: { email, password: 'secret123' } });
  const login = await api('/login', { method: 'POST', body: { email, password: 'secret123' } });
  return login.data.token;
}

(async () => {
  const health = await api('/health');
  if (health.status !== 200) throw new Error(`Booking Service not reachable at ${BASE}`);

  const adminLogin = await api('/login', { method: 'POST', body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } });
  if (!adminLogin.data?.token) throw new Error('Admin login failed - check ADMIN_EMAIL / ADMIN_PASSWORD in .env');
  const admin = adminLogin.data.token;

  console.log('\n=== 1. RBAC: normal user tries to create a seat ===');
  const tokens = await Promise.all(Array.from({ length: USERS }, (_, i) => newUser(i)));
  const denied = await api('/seats', { method: 'POST', token: tokens[0], body: { label: 'HACK' } });
  console.log(`User -> POST /seats : ${denied.status} (expected 403)`);
  const seat = await api('/seats', { method: 'POST', token: admin, body: { label: `SEAT-${RUN}` } });
  console.log(`Admin -> POST /seats : ${seat.status} (expected 201), seat id ${seat.data.id}`);

  console.log(`\n=== 2. Race condition: ${USERS} users book seat ${seat.data.id} at the same time ===`);
  const keys = tokens.map((_, i) => `race-${RUN}-${i}`);
  const results = await Promise.all(
    tokens.map((t, i) =>
      api('/book', { method: 'POST', token: t, headers: { 'Idempotency-Key': keys[i] }, body: { seatId: seat.data.id } })
    )
  );
  const winners = results.map((r, i) => ({ r, i })).filter((x) => x.r.status === 201);
  const rejected = results.filter((r) => r.status === 409).length;
  console.log(`Accepted (201): ${winners.length}   Rejected (409): ${rejected}   (expected 1 and ${USERS - 1})`);
  if (winners.length !== 1) { console.log('Something is wrong: expected exactly one winner.'); return; }

  console.log('\n=== 3. Idempotency: winner sends the same request again with the same key ===');
  const w = winners[0];
  const again = await api('/book', {
    method: 'POST', token: tokens[w.i], headers: { 'Idempotency-Key': keys[w.i] }, body: { seatId: seat.data.id },
  });
  console.log(`Repeat -> ${again.status} duplicate=${again.data.duplicate}, same booking id: ${again.data.id === w.r.data.id}`);

  console.log(`\n=== 4. Saga: waiting ${WAIT_MS / 1000}s for the payment result ===`);
  await new Promise((r) => setTimeout(r, WAIT_MS));
  const bookings = await api('/bookings', { token: admin });
  const mine = bookings.data.filter((b) => b.seat_id === seat.data.id);
  const seats = await api('/seats', { token: admin });
  const finalSeat = seats.data.find((s) => s.id === seat.data.id);
  console.log(`Bookings for this seat: ${mine.length} (expected 1), status: ${mine[0].status}`);
  console.log(`Seat status: ${finalSeat.status}  (BOOKED if payment succeeded, AVAILABLE if it failed and the seat was released)`);
  console.log('\nDone.\n');
})().catch((e) => { console.error('\nDemo failed:', e.message); process.exit(1); });
