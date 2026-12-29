CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  email         TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'User'         
);

CREATE TABLE IF NOT EXISTS seats (
  id     SERIAL PRIMARY KEY,
  label  TEXT UNIQUE NOT NULL,
  status TEXT NOT NULL DEFAULT 'AVAILABLE'            
);

CREATE TABLE IF NOT EXISTS bookings (
  id              SERIAL PRIMARY KEY,
  seat_id         INT NOT NULL REFERENCES seats(id),
  user_id         INT NOT NULL REFERENCES users(id),
  status          TEXT NOT NULL DEFAULT 'PENDING',    
  idempotency_key TEXT UNIQUE NOT NULL,              
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
