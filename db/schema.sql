-- CityFix LK database schema (PostgreSQL + PostGIS)
-- Run with: npm run db:setup   (drops and recreates everything)

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

DROP TABLE IF EXISTS audit_logs, broadcasts, notifications, escalations, transfers, proofs,
  comments, upvotes, ticket_events, ticket_photos, tickets, sla_rules, users, crews, categories,
  offices, departments CASCADE;
DROP TYPE IF EXISTS user_role, ticket_status, ticket_priority, photo_kind, proof_status, transfer_status CASCADE;

CREATE TYPE user_role AS ENUM ('citizen', 'engineer', 'office', 'admin');
CREATE TYPE ticket_status AS ENUM ('Pending', 'Assigned', 'In progress', 'Awaiting verification', 'Resolved', 'Rejected');
CREATE TYPE ticket_priority AS ENUM ('Low', 'Medium', 'High', 'Critical');
CREATE TYPE photo_kind AS ENUM ('report', 'before', 'after');
CREATE TYPE proof_status AS ENUM ('Awaiting verification', 'Approved', 'Rejected');
CREATE TYPE transfer_status AS ENUM ('Pending approval', 'Approved', 'Declined');

-- The four authorities: RDA, NWSDB, CEB, CMC (municipal and urban councils)
CREATE TABLE departments (
  id          text PRIMARY KEY,
  name        text NOT NULL
);

-- Offices own a service area (polygon). Used for automatic routing with PostGIS.
CREATE TABLE offices (
  id            serial PRIMARY KEY,
  department_id text NOT NULL REFERENCES departments(id),
  name          text NOT NULL,
  area          geography(Polygon, 4326) NOT NULL,
  active        boolean NOT NULL DEFAULT true
);
CREATE INDEX offices_area_gix ON offices USING GIST (area);

-- Each category is handled by one department
CREATE TABLE categories (
  id            serial PRIMARY KEY,
  name          text NOT NULL UNIQUE,
  department_id text NOT NULL REFERENCES departments(id)
);

-- SLA hours per category and priority (editable by super admin)
CREATE TABLE sla_rules (
  category_id int NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  priority    ticket_priority NOT NULL,
  hours       int NOT NULL CHECK (hours > 0),
  PRIMARY KEY (category_id, priority)
);

CREATE TABLE crews (
  id            serial PRIMARY KEY,
  department_id text NOT NULL REFERENCES departments(id),
  office_id     int REFERENCES offices(id),
  code          text NOT NULL,
  region        text,
  UNIQUE (department_id, code)
);

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  email         text UNIQUE,
  phone         text,
  password_hash text NOT NULL,
  role          user_role NOT NULL,
  department_id text REFERENCES departments(id),   -- office admins and engineers only
  crew_id       int REFERENCES crews(id),          -- engineers only
  engineer_status text NOT NULL DEFAULT 'Available', -- Available / On task / Off duty
  ward          text,
  language      text NOT NULL DEFAULT 'en',
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (email IS NOT NULL OR phone IS NOT NULL),
  CHECK (role NOT IN ('engineer', 'office') OR department_id IS NOT NULL)
);

CREATE TABLE tickets (
  id                   serial PRIMARY KEY,
  code                 text GENERATED ALWAYS AS ('CF-' || (1000 + id)) STORED,
  title                text NOT NULL,
  description          text,
  category_id          int NOT NULL REFERENCES categories(id),
  priority             ticket_priority NOT NULL,
  severity_score       int CHECK (severity_score BETWEEN 1 AND 10),
  status               ticket_status NOT NULL DEFAULT 'Pending',
  location             geography(Point, 4326) NOT NULL,
  address              text,
  ward                 text,
  reported_by          uuid NOT NULL REFERENCES users(id),
  department_id        text NOT NULL REFERENCES departments(id),
  office_id            int REFERENCES offices(id),
  assigned_crew_id     int REFERENCES crews(id),
  assigned_engineer_id uuid REFERENCES users(id),
  upvotes              int NOT NULL DEFAULT 0,
  duplicates_merged    int NOT NULL DEFAULT 0,
  ai_detected          text,
  ai_confidence        numeric(5,2),
  sla_due              timestamptz NOT NULL,
  escalation_level     int NOT NULL DEFAULT 0,
  created_at           timestamptz NOT NULL DEFAULT now(),
  assigned_at          timestamptz,
  resolved_at          timestamptz
);
CREATE INDEX tickets_location_gix ON tickets USING GIST (location);
CREATE INDEX tickets_dept_status_idx ON tickets (department_id, status);
CREATE INDEX tickets_reporter_idx ON tickets (reported_by);
CREATE INDEX tickets_engineer_idx ON tickets (assigned_engineer_id);

CREATE TABLE ticket_photos (
  id          serial PRIMARY KEY,
  ticket_id   int NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  url         text NOT NULL,
  kind        photo_kind NOT NULL,
  uploaded_by uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Timeline shown on ticket detail (status changes, transfers, escalations, merges)
CREATE TABLE ticket_events (
  id          serial PRIMARY KEY,
  ticket_id   int NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  type        text NOT NULL,
  title       text NOT NULL,
  note        text,
  actor_id    uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ticket_events_ticket_idx ON ticket_events (ticket_id, created_at);

CREATE TABLE upvotes (
  ticket_id int NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  user_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (ticket_id, user_id)
);

CREATE TABLE comments (
  id         serial PRIMARY KEY,
  ticket_id  int NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id),
  body       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- After photo submitted by the engineer, reviewed by the office admin
CREATE TABLE proofs (
  id            serial PRIMARY KEY,
  ticket_id     int NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  engineer_id   uuid NOT NULL REFERENCES users(id),
  photo_url     text NOT NULL,
  location      geography(Point, 4326),
  gps_ok        boolean NOT NULL DEFAULT false,   -- photo taken within 100 m of the issue
  notes         text,
  status        proof_status NOT NULL DEFAULT 'Awaiting verification',
  reviewed_by   uuid REFERENCES users(id),
  reviewed_at   timestamptz,
  reject_reason text,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE transfers (
  id            serial PRIMARY KEY,
  ticket_id     int NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  from_dept     text NOT NULL REFERENCES departments(id),
  to_dept       text NOT NULL REFERENCES departments(id),
  reason        text,
  status        transfer_status NOT NULL DEFAULT 'Pending approval',
  requested_by  uuid NOT NULL REFERENCES users(id),
  decided_by    uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  decided_at    timestamptz
);

CREATE TABLE escalations (
  id         serial PRIMARY KEY,
  ticket_id  int NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  level      int NOT NULL,
  reason     text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notifications (
  id         serial PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ticket_id  int REFERENCES tickets(id) ON DELETE CASCADE,
  title      text NOT NULL,
  body       text,
  read       boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_idx ON notifications (user_id, read, created_at DESC);

CREATE TABLE broadcasts (
  id         serial PRIMARY KEY,
  title      text NOT NULL,
  body       text NOT NULL,
  audience   text NOT NULL DEFAULT 'all',   -- all, citizen, engineer, office
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_logs (
  id         serial PRIMARY KEY,
  actor_id   uuid REFERENCES users(id),
  action     text NOT NULL,
  target     text,
  details    jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_created_idx ON audit_logs (created_at DESC);
