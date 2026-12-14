# CityFix LK API

Node.js + Express + PostgreSQL/PostGIS + WebSockets (Socket.IO). Matches the project proposal stack.

## Setup (local PostgreSQL, no Docker)

1. PostgreSQL is installed. Add PostGIS with **Stack Builder** (Spatial Extensions, PostGIS) if you have not yet.
2. Create the database in pgAdmin (or `psql -U postgres`):
   ```sql
   CREATE DATABASE cityfix;
   ```
3. Copy `.env.example` to `.env` and put your real postgres password in `DATABASE_URL`.
4. Install and create the tables:
   ```bash
   npm install
   npm run db:setup     # creates all tables (deletes existing data)
   npm run db:seed      # departments, offices, categories, SLA, crews, demo users, sample tickets
   npm run dev          # API on http://localhost:4000
   ```
5. Check it works (API must be running): `npm run test:flow`

Demo accounts (password `Password123`): `admin@cityfix.lk` (super admin), `nimali@example.lk` (citizen),
`fernando@rda.cityfix.lk` (RDA office admin), `sunil@rda.cityfix.lk` (RDA engineer).
Other departments: `wijesinghe@nwsdb`, `bandara@ceb`, `senanayake@cmc` office admins; `ruwan@nwsdb`, `kamal@ceb`, `dinesh@cmc` engineers (`@xxx.cityfix.lk`).

## How the main features work

| Feature | Where | How |
|---|---|---|
| Role comes from the account | `routes/auth.js` | JWT holds id, role, department. The login form has no role field |
| Department filter | `services/tickets.js` `scopeClause` | Every ticket query is filtered on the server by role and department |
| AI classification | `services/ai.js` | Calls `AI_URL/classify` (FastAPI). Fallback when `AI_URL` is empty |
| Duplicate detection | `services/routing.js` `findDuplicate` | `ST_DWithin` 20 m, same category, open ticket, merged as an upvote |
| Auto routing | `services/routing.js` `routeTicket` | Category gives the department, PostGIS picks the office whose area covers the point |
| SLA | `services/routing.js` `slaDue`, `jobs/slaJob.js` | Hours per category and priority, checked every minute. Level 1 alerts the office, level 2 (12 h later) alerts super admins |
| Before/after proof | `routes/tickets.js` | After photo GPS must be within 100 m, office admin approves or rejects |
| Real-time | `socket.js` | Connect with `io(url, { auth: { token } })`. Events: `notification`, `ticket:new`, `ticket:updated`, `ticket:assigned`, `ticket:escalated` |
| Development score | `routes/public.js` | 60% resolution rate + 40% speed score. Change the formula there |

## AI service contract (FastAPI, to be built)

`POST {AI_URL}/classify` with multipart field `file` (image) returns
`{ "category": "Pothole", "confidence": 92.5, "severity": 8 }`.
Categories: Pothole, Water leak, Garbage, Streetlight. Severity is 1 to 10 and sets the priority.

## API for the frontend

Send `Authorization: Bearer <token>` on everything except login, register and `/api/public/*`.

| Method and path | Role | Purpose |
|---|---|---|
| POST `/api/auth/register` | public | Citizen sign up |
| POST `/api/auth/login` | public | `{ identifier, password }` returns `{ token, user }` |
| GET `/api/auth/me` | any | Current user |
| GET `/api/tickets?status=&category=&tab=sla\|verification` | any | Tickets scoped to the user |
| GET `/api/tickets/nearby?lat=&lng=&radius=` | any | Open issues near a point |
| GET `/api/tickets/:id` | any (own scope) | Detail with timeline, photos, proofs, comments |
| POST `/api/tickets` (multipart: photo, lat, lng, category, title, description, address, ward) | citizen | Report an issue |
| POST `/api/tickets/:id/upvote`, `/comments` | citizen / any | Upvote, comment |
| PATCH `/api/tickets/:id/assign` `{ engineerId }` | office | Assign to an engineer |
| PATCH `/api/tickets/:id/status` | engineer | Start work |
| POST `/api/tickets/:id/proof` (multipart: photo, lat, lng, notes) | engineer | Submit after photo |
| POST `/api/tickets/:id/verify` `{ approve, reason }` | office | Approve or reject proof |
| POST `/api/tickets/:id/transfer` `{ toDept, reason }` and `/transfers/:tid/decision` | office | Move to another department |
| GET/POST `/api/crews` | office, admin | Crews with engineers and open task counts |
| GET `/api/notifications`, POST `/read-all` | any | Notifications |
| GET `/api/public/stats`, `/api/public/heatmap?category=` | public | Dashboard data |
| `/api/admin/*` overview, users, offices, categories, audit-logs, escalations, broadcasts | admin | Super admin pages |

## Next steps
- Connect the React frontend: add `src/api/` with a fetch wrapper, replace `AuthContext` login with `/api/auth/login`, then replace the mock data page by page.
- Build the FastAPI AI service and set `AI_URL`.
- Move photos to cloud storage by changing only `saveFile()` in `services/storage.js`.
- Before deploying: set a strong `JWT_SECRET`, add rate limiting and `helmet`.
