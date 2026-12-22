

CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  email         TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'User'          -- 'User' or 'Admin'
);

CREATE TABLE IF NOT EXISTS seats (
  id     SERIAL PRIMARY KEY,
  label  TEXT UNIQUE NOT NULL,
  status TEXT NOT NULL DEFAULT 'AVAILABLE'            -- AVAILABLE -> RESERVED -> BOOKED
);
