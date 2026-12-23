# Seat Booking Lite

A small distributed system for booking seats


Week1:
- Booking Service (Node.js, Express) with PostgreSQL
- Register and login with JWT, roles `User` and `Admin` (role-based access control)
- Seats: everybody logged in can list them, only an Admin can add them
- Everything runs in Docker with a private network, secrets come from `.env`


Docker:
cp .env.example .env        # Windows PowerShell: copy .env.example .env
# edit .env and change the passwords and JWT_SECRET
docker compose up --build

Check that it works: open http://localhost:3000/health - status(okay)


API:
GET /health – Public endpoint used to check the service status.
POST /register – Public endpoint that allows users to create an account by providing an email and password.
POST /login – Public endpoint that authenticates users and returns an access token.
GET /seats – Requires authentication and returns a list of seats.
POST /seats – Admin-only endpoint that allows administrators to add a new seat by providing a label, such as A1.

Send the token as `Authorization: Bearer <token>`.

Booking with locking and idempotency (week 2), Payment Service with RabbitMQ, outbox and saga (week 3),
cloud deployment and documentation (week 4).
