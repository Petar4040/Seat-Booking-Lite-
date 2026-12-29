//// Booking Service
//// Week 2: seat booking with row locking and duplicate request protection

const express = require('express');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');

const { DATABASE_URL, JWT_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
const PORT = process.env.PORT || 3000;

if (!DATABASE_URL || !JWT_SECRET) {
  console.error('Missing DATABASE_URL or JWT_SECRET (check your .env file)');
  process.exit(1);
}

const pool = new Pool({ connectionString: DATABASE_URL });
pool.on('error', (e) => console.error('Postgres pool error:', e.message));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- startup

async function initDb() {
  const schema = fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8');
  for (let i = 1; i <= 30; i++) {
    try {
      await pool.query(schema);
      break;
    } catch (e) {
      console.log(`Postgres not ready (${i}/30): ${e.message}`);
      if (i === 30) throw e;
      await sleep(2000);
    }
  }
  // The admin account comes from environment variables, never from source code.
  if (ADMIN_EMAIL && ADMIN_PASSWORD) {
    const hash = await bcrypt.hash(ADMIN_PASSWORD, 10);
    await pool.query(
      "INSERT INTO users (email, password_hash, role) VALUES ($1, $2, 'Admin') ON CONFLICT (email) DO NOTHING",
      [ADMIN_EMAIL.toLowerCase(), hash]
    );
  }
}

// ---------------------------------------------------------------- HTTP API

const app = express();
app.use(express.json());
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

// Authentication + RBAC. auth() = any logged-in user, auth('Admin') = admins only.
function auth(requiredRole) {
  return (req, res, next) => {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) return res.status(401).json({ error: 'Missing token' });
    try {
      req.user = jwt.verify(token, JWT_SECRET);
    } catch {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
    if (requiredRole && req.user.role !== requiredRole) {
      return res.status(403).json({ error: `${requiredRole} role required` });
    }
    next();
  };
}

app.get('/health', (req, res) => res.json({ status: 'ok' }));

app.post('/register', wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  if (!email.includes('@') || password.length < 6) {
    return res.status(400).json({ error: 'Valid email and password (min 6 chars) required' });
  }
  try {
    const hash = await bcrypt.hash(password, 10);
    const { rows } = await pool.query(
      "INSERT INTO users (email, password_hash, role) VALUES ($1, $2, 'User') RETURNING id, email, role",
      [email, hash]
    );
    res.status(201).json(rows[0]);
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Email already registered' });
    throw e;
  }
}));

app.post('/login', wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const { rows } = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
  const user = rows[0];
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).json({ error: 'Wrong email or password' });
  }
  const token = jwt.sign({ id: user.id, email: user.email, role: user.role }, JWT_SECRET, { expiresIn: '2h' });
  res.json({ token, role: user.role });
}));

app.get('/seats', auth(), wrap(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM seats ORDER BY id');
  res.json(rows);
}));

app.post('/seats', auth('Admin'), wrap(async (req, res) => {
  const label = String(req.body.label || '').trim();
  if (!label) return res.status(400).json({ error: 'label required' });
  try {
    const { rows } = await pool.query('INSERT INTO seats (label) VALUES ($1) RETURNING *', [label]);
    res.status(201).json(rows[0]);
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Seat label already exists' });
    throw e;
  }
}));

app.get('/bookings', auth(), wrap(async (req, res) => {
  const { rows } = req.user.role === 'Admin'
    ? await pool.query('SELECT * FROM bookings ORDER BY id')
    : await pool.query('SELECT * FROM bookings WHERE user_id = $1 ORDER BY id', [req.user.id]);
  res.json(rows);
}));

// Returns the booking already stored for the duplicate request answer
async function duplicateResponse(key, userId, res) {
  const { rows } = await pool.query('SELECT * FROM bookings WHERE idempotency_key = $1', [key]);
  if (!rows[0] || rows[0].user_id !== userId) {
    return res.status(409).json({ error: 'Idempotency-Key already used' });
  }
  return res.status(200).json({ ...rows[0], duplicate: true });
}

// Book a seat
app.post('/book', auth(), wrap(async (req, res) => {
  const key = req.headers['idempotency-key'];
  const seatId = parseInt(req.body.seatId, 10);
  if (!key) return res.status(400).json({ error: 'Idempotency-Key header required' });
  if (!seatId) return res.status(400).json({ error: 'seatId required' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // duplicate request: this request was already processed -> return the same booking, create nothing.
    const existing = await client.query('SELECT 1 FROM bookings WHERE idempotency_key = $1', [key]);
    if (existing.rows.length) {
      await client.query('ROLLBACK');
      return duplicateResponse(key, req.user.id, res);
    }

    // RACE CONDITION PREVENTION: FOR UPDATE locks the seat row. A second request for the
    // same seat waits here until we commit, then sees status RESERVED and gets rejected.
    const seat = await client.query('SELECT * FROM seats WHERE id = $1 FOR UPDATE', [seatId]);
    if (!seat.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Seat not found' });
    }
    if (seat.rows[0].status !== 'AVAILABLE') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: `Seat is ${seat.rows[0].status}` });
    }

    await client.query("UPDATE seats SET status = 'RESERVED' WHERE id = $1", [seatId]);
    const booking = await client.query(
      "INSERT INTO bookings (seat_id, user_id, status, idempotency_key) VALUES ($1, $2, 'PENDING', $3) RETURNING *",
      [seatId, req.user.id, key]
    );

    await client.query('COMMIT');
    res.status(201).json(booking.rows[0]);
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    // Two identical requests at the exact same moment: the UNIQUE key stops the second one.
    if (e.code === '23505') return duplicateResponse(key, req.user.id, res);
    throw e;
  } finally {
    client.release();
  }
}));

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

// ---------------------------------------------------------------- main

(async () => {
  await initDb();
  app.listen(PORT, () => console.log(`Booking Service listening on port ${PORT}`));
})().catch((e) => {
  console.error('Fatal startup error:', e);
  process.exit(1);
});
