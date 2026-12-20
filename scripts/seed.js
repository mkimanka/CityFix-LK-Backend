// Fills the database with the 4 departments, Colombo / Gampaha / Kalutara offices,
// categories, SLA rules, district crews, office admins, engineers, and sample tickets.
// Run after db:setup.
import bcrypt from 'bcryptjs'
import { pool } from '../src/db.js'

const PASSWORD = 'Password123'
const box = (w, s, e, n) => `POLYGON((${w} ${s}, ${e} ${s}, ${e} ${n}, ${w} ${n}, ${w} ${s}))`
const q = (text, params) => pool.query(text, params)

await q(`INSERT INTO departments (id, name) VALUES
  ('RDA','Road Development Authority'), ('NWSDB','National Water Supply and Drainage Board'),
  ('CEB','Ceylon Electricity Board'), ('CMC','Municipal and Urban Councils')`)

// Western Province district bounding boxes (SRID=4326)
const DISTRICT_BOXES = {
  Colombo: box(79.82, 6.75, 80.22, 6.99),
  Gampaha: box(79.80, 6.99, 80.22, 7.36),
  Kalutara: box(79.88, 6.38, 80.32, 6.75),
}

const OFFICE_DEFS = [
  ['RDA', 'Colombo', 'RDA Colombo Office'],
  ['RDA', 'Gampaha', 'RDA Gampaha Office'],
  ['RDA', 'Kalutara', 'RDA Kalutara Office'],
  ['NWSDB', 'Colombo', 'NWSDB Colombo Office'],
  ['NWSDB', 'Gampaha', 'NWSDB Gampaha Office'],
  ['NWSDB', 'Kalutara', 'NWSDB Kalutara Office'],
  ['CEB', 'Colombo', 'CEB Colombo Office'],
  ['CEB', 'Gampaha', 'CEB Gampaha Office'],
  ['CEB', 'Kalutara', 'CEB Kalutara Office'],
  ['CMC', 'Colombo', 'Colombo Municipal Council'],
  ['CMC', 'Gampaha', 'Gampaha Municipal Council'],
  ['CMC', 'Kalutara', 'Kalutara Urban Council'],
]

const officeId = {}
for (const [dept, district, name] of OFFICE_DEFS) {
  const { rows } = await q(
    'INSERT INTO offices (department_id, name, area) VALUES ($1,$2,ST_GeogFromText($3)) RETURNING id',
    [dept, name, `SRID=4326;${DISTRICT_BOXES[district]}`]
  )
  officeId[`${dept}:${district}`] = rows[0].id
}

const cats = {
  Pothole: 'RDA',
  'Water leak': 'NWSDB',
  Streetlight: 'CEB',
  Garbage: 'CMC',
  'Fallen tree': 'CMC',
}

const sla = {
  Pothole: [24, 48, 72, 120],
  'Water leak': [12, 24, 48, 72],
  Streetlight: [24, 48, 96, 144],
  Garbage: [24, 48, 72, 96],
  'Fallen tree': [6, 12, 24, 48], // Critical: 6h, High: 12h, Medium: 24h, Low: 48h
}

for (const [name, dept] of Object.entries(cats)) {
  const { rows } = await q(
    'INSERT INTO categories (name, department_id) VALUES ($1,$2) RETURNING id',
    [name, dept]
  )
  for (const [i, p] of ['Critical', 'High', 'Medium', 'Low'].entries()) {
    await q(
      'INSERT INTO sla_rules (category_id, priority, hours) VALUES ($1,$2,$3)',
      [rows[0].id, p, sla[name][i]]
    )
  }
}

const CREW_DEFS = [
  ['RDA', 'Colombo', 'R-CMB'],
  ['RDA', 'Gampaha', 'R-GAM'],
  ['RDA', 'Kalutara', 'R-KLT'],
  ['NWSDB', 'Colombo', 'W-CMB'],
  ['NWSDB', 'Gampaha', 'W-GAM'],
  ['NWSDB', 'Kalutara', 'W-KLT'],
  ['CEB', 'Colombo', 'E-CMB'],
  ['CEB', 'Gampaha', 'E-GAM'],
  ['CEB', 'Kalutara', 'E-KLT'],
  ['CMC', 'Colombo', 'M-CMB'],
  ['CMC', 'Gampaha', 'M-GAM'],
  ['CMC', 'Kalutara', 'M-KLT'],
]

const crewId = {}
for (const [dept, district, code] of CREW_DEFS) {
  const { rows } = await q(
    'INSERT INTO crews (department_id, office_id, code, region) VALUES ($1,$2,$3,$4) RETURNING id',
    [dept, officeId[`${dept}:${district}`], code, district]
  )
  crewId[`${dept}:${district}`] = rows[0].id
}

const hash = await bcrypt.hash(PASSWORD, 10)
const user = async (name, email, role, dept = null, crew = null, ward = null) =>
  (
    await q(
      `INSERT INTO users (name, email, password_hash, role, department_id, crew_id, ward)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [name, email, hash, role, dept, crew, ward]
    )
  ).rows[0].id

// Super Admin & Demo Citizen
await user('System Admin', 'admin@cityfix.lk', 'admin')
const citizen = await user('Nimali Perera', 'nimali@example.lk', 'citizen', null, null, 'Colombo')

// District Office Admins (Colombo, Gampaha, Kalutara)
const OFFICE_ADMINS = [
  ['RDA Colombo Admin', 'admin.colombo@rda.cityfix.lk', 'RDA', 'Colombo'],
  ['RDA Gampaha Admin', 'admin.gampaha@rda.cityfix.lk', 'RDA', 'Gampaha'],
  ['RDA Kalutara Admin', 'admin.kalutara@rda.cityfix.lk', 'RDA', 'Kalutara'],
  ['NWSDB Colombo Admin', 'admin.colombo@nwsdb.cityfix.lk', 'NWSDB', 'Colombo'],
  ['NWSDB Gampaha Admin', 'admin.gampaha@nwsdb.cityfix.lk', 'NWSDB', 'Gampaha'],
  ['NWSDB Kalutara Admin', 'admin.kalutara@nwsdb.cityfix.lk', 'NWSDB', 'Kalutara'],
  ['CEB Colombo Admin', 'admin.colombo@ceb.cityfix.lk', 'CEB', 'Colombo'],
  ['CEB Gampaha Admin', 'admin.gampaha@ceb.cityfix.lk', 'CEB', 'Gampaha'],
  ['CEB Kalutara Admin', 'admin.kalutara@ceb.cityfix.lk', 'CEB', 'Kalutara'],
  ['CMC Colombo Admin', 'admin.colombo@cmc.cityfix.lk', 'CMC', 'Colombo'],
  ['CMC Gampaha Admin', 'admin.gampaha@cmc.cityfix.lk', 'CMC', 'Gampaha'],
  ['CMC Kalutara Admin', 'admin.kalutara@cmc.cityfix.lk', 'CMC', 'Kalutara'],
]
for (const [name, email, dept, district] of OFFICE_ADMINS) {
  await user(name, email, 'office', dept, null, district)
}

// District Field Engineers (Colombo, Gampaha, Kalutara)
const ENGINEERS = [
  ['Sunil Perera (RDA Colombo)', 'eng.colombo@rda.cityfix.lk', 'RDA', 'Colombo'],
  ['Kasun Bandara (RDA Gampaha)', 'eng.gampaha@rda.cityfix.lk', 'RDA', 'Gampaha'],
  ['Nuwan Jayalath (RDA Kalutara)', 'eng.kalutara@rda.cityfix.lk', 'RDA', 'Kalutara'],
  ['Ruwan Silva (NWSDB Colombo)', 'eng.colombo@nwsdb.cityfix.lk', 'NWSDB', 'Colombo'],
  ['Chathura Dias (NWSDB Gampaha)', 'eng.gampaha@nwsdb.cityfix.lk', 'NWSDB', 'Gampaha'],
  ['Pradeep Kumara (NWSDB Kalutara)', 'eng.kalutara@nwsdb.cityfix.lk', 'NWSDB', 'Kalutara'],
  ['Kamal Jayasinghe (CEB Colombo)', 'eng.colombo@ceb.cityfix.lk', 'CEB', 'Colombo'],
  ['Tharindu Gamage (CEB Gampaha)', 'eng.gampaha@ceb.cityfix.lk', 'CEB', 'Gampaha'],
  ['Sajith Wickrama (CEB Kalutara)', 'eng.kalutara@ceb.cityfix.lk', 'CEB', 'Kalutara'],
  ['Dinesh Fernando (CMC Colombo)', 'eng.colombo@cmc.cityfix.lk', 'CMC', 'Colombo'],
  ['Malith Senanayake (CMC Gampaha)', 'eng.gampaha@cmc.cityfix.lk', 'CMC', 'Gampaha'],
  ['Hasitha Perera (CMC Kalutara)', 'eng.kalutara@cmc.cityfix.lk', 'CMC', 'Kalutara'],
]
const eng = {}
for (const [name, email, dept, district] of ENGINEERS) {
  eng[`${dept}:${district}`] = await user(
    name,
    email,
    'engineer',
    dept,
    crewId[`${dept}:${district}`],
    district
  )
}

// Sample tickets across Colombo, Gampaha, and Kalutara
const sample = [
  ['Pothole on Pannipitiya Rd', 'Pothole', 6.8905, 79.9183, 'Critical', 'Pending', '3 hours', null, 'Colombo'],
  ['Pothole near Gampaha Town', 'Pothole', 7.0917, 79.9999, 'High', 'Resolved', '1 day', 'RDA:Gampaha', 'Gampaha'],
  ['Water leak on Galle Rd, Kalutara', 'Water leak', 6.5854, 79.9607, 'High', 'Assigned', '20 hours', 'NWSDB:Kalutara', 'Kalutara'],
  ['Broken streetlight, Havelock Rd', 'Streetlight', 6.8900, 79.8700, 'Medium', 'Resolved', '2 days', 'CEB:Colombo', 'Colombo'],
  ['Garbage dump at Negombo market', 'Garbage', 7.2083, 79.8358, 'High', 'Pending', '-5 hours', null, 'Gampaha'],
  ['Water leak in Dehiwala', 'Water leak', 6.8510, 79.8650, 'Critical', 'Resolved', '10 hours', 'NWSDB:Colombo', 'Colombo'],
  ['Fallen tree blocking Galle Rd', 'Fallen tree', 6.9061, 79.8548, 'Critical', 'Pending', '4 hours', null, 'Colombo'],
]
for (const [title, cat, lat, lng, prio, status, due, engKey, ward] of sample) {
  const c = (await q('SELECT id, department_id FROM categories WHERE name=$1', [cat])).rows[0]
  const o = (
    await q(
      `SELECT id FROM offices WHERE department_id=$1
       ORDER BY ST_Distance(area, ST_SetSRID(ST_MakePoint($2,$3),4326)::geography) LIMIT 1`,
      [c.department_id, lng, lat]
    )
  ).rows[0]
  const resolved = status === 'Resolved'
  await q(
    `INSERT INTO tickets (title, category_id, priority, severity_score, status, location, ward, reported_by, department_id, office_id,
                          assigned_engineer_id, assigned_crew_id, sla_due, created_at, resolved_at, upvotes, ai_detected, ai_confidence)
     VALUES ($1,$2,$3,7,$4,ST_SetSRID(ST_MakePoint($6,$5),4326)::geography,$14,$7,$8,$9,$10,
             (SELECT crew_id FROM users WHERE id=$10), now() + $11::interval,
             now() - interval '3 days', CASE WHEN $12::boolean THEN now() - interval '1 day' END, 3, $13, 90)`,
    [title, c.id, prio, status, lat, lng, citizen, c.department_id, o.id, engKey ? eng[engKey] : null, due, resolved, cat, ward]
  )
}

console.log(`Seeded Colombo, Gampaha, and Kalutara offices, crews, admins & engineers. Password: ${PASSWORD}`)
await pool.end()