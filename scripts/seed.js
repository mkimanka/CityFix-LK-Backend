// Fills the database with the 4 departments, offices (service areas), categories, SLA rules,
// crews, demo users and a few sample tickets. Run after db:setup.
import bcrypt from 'bcryptjs'
import { pool } from '../src/db.js'

const PASSWORD = 'Password123'
const box = (w, s, e, n) => `POLYGON((${w} ${s}, ${e} ${s}, ${e} ${n}, ${w} ${n}, ${w} ${s}))`
const q = (text, params) => pool.query(text, params)

await q(`INSERT INTO departments (id, name) VALUES
  ('RDA','Road Development Authority'), ('NWSDB','National Water Supply and Drainage Board'),
  ('CEB','Ceylon Electricity Board'), ('CMC','Municipal and Urban Councils')`)

const offices = [
  ['RDA', 'RDA Western Province', box(79.80, 6.55, 80.25, 7.35)],
  ['NWSDB', 'NWSDB Colombo Region', box(79.80, 6.75, 80.10, 7.05)],
  ['CEB', 'CEB Colombo South', box(79.84, 6.75, 80.00, 6.95)],
  ['CMC', 'Colombo Municipal Council', box(79.82, 6.90, 79.89, 6.99)],
  ['CMC', 'Sri Jayawardenepura Kotte MC', box(79.89, 6.86, 79.95, 6.92)],
  ['CMC', 'Dehiwala-Mount Lavinia MC', box(79.85, 6.80, 79.90, 6.90)],
]
for (const [d, name, wkt] of offices)
  await q('INSERT INTO offices (department_id, name, area) VALUES ($1,$2,ST_GeogFromText($3))', [d, name, `SRID=4326;${wkt}`])

const cats = { Pothole: 'RDA', 'Water leak': 'NWSDB', Streetlight: 'CEB', Garbage: 'CMC' }
const sla = { Pothole: [24, 48, 72, 120], 'Water leak': [12, 24, 48, 72], Streetlight: [24, 48, 96, 144], Garbage: [24, 48, 72, 96] }
for (const [name, dept] of Object.entries(cats)) {
  const { rows } = await q('INSERT INTO categories (name, department_id) VALUES ($1,$2) RETURNING id', [name, dept])
  for (const [i, p] of ['Critical', 'High', 'Medium', 'Low'].entries())
    await q('INSERT INTO sla_rules (category_id, priority, hours) VALUES ($1,$2,$3)', [rows[0].id, p, sla[name][i]])
}

const crews = { RDA: [['R-14', 'Kotte'], ['R-09', 'Colombo']], NWSDB: [['W-07', 'Colombo'], ['W-03', 'Kotte']],
                CEB: [['E-11', 'Colombo South'], ['E-04', 'Dehiwala']], CMC: [['M-03', 'Colombo'], ['M-05', 'Kotte']] }
const crewId = {}
for (const [d, list] of Object.entries(crews))
  for (const [code, region] of list) {
    const { rows } = await q('INSERT INTO crews (department_id, code, region) VALUES ($1,$2,$3) RETURNING id', [d, code, region])
    crewId[`${d}:${code}`] = rows[0].id
  }

const hash = await bcrypt.hash(PASSWORD, 10)
const user = async (name, email, role, dept = null, crew = null) =>
  (await q(`INSERT INTO users (name, email, password_hash, role, department_id, crew_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [name, email, hash, role, dept, crew])).rows[0].id

await user('System Admin', 'admin@cityfix.lk', 'admin')
const citizen = await user('Nimali Perera', 'nimali@example.lk', 'citizen')
const eng = {
  RDA: await user('Sunil Perera', 'sunil@rda.cityfix.lk', 'engineer', 'RDA', crewId['RDA:R-14']),
  NWSDB: await user('Ruwan Silva', 'ruwan@nwsdb.cityfix.lk', 'engineer', 'NWSDB', crewId['NWSDB:W-07']),
  CEB: await user('Kamal Jayasinghe', 'kamal@ceb.cityfix.lk', 'engineer', 'CEB', crewId['CEB:E-11']),
  CMC: await user('Dinesh Fernando', 'dinesh@cmc.cityfix.lk', 'engineer', 'CMC', crewId['CMC:M-03']),
}
await user('M. Fernando', 'fernando@rda.cityfix.lk', 'office', 'RDA')
await user('S. Wijesinghe', 'wijesinghe@nwsdb.cityfix.lk', 'office', 'NWSDB')
await user('A. Bandara', 'bandara@ceb.cityfix.lk', 'office', 'CEB')
await user('N. Senanayake', 'senanayake@cmc.cityfix.lk', 'office', 'CMC')

// Sample tickets so the dashboards are not empty. Some resolved, some open, one past its SLA.
const sample = [
  ['Pothole on Pannipitiya Rd', 'Pothole', 6.8905, 79.9183, 'Critical', 'Pending', '3 hours', null],
  ['Pothole near Kotte junction', 'Pothole', 6.8890, 79.9010, 'High', 'Resolved', '1 day', 'RDA'],
  ['Water leak on Galle Rd', 'Water leak', 6.8650, 79.8600, 'High', 'Assigned', '20 hours', 'NWSDB'],
  ['Broken streetlight, Havelock Rd', 'Streetlight', 6.8900, 79.8700, 'Medium', 'Resolved', '2 days', 'CEB'],
  ['Garbage dump at market', 'Garbage', 6.9300, 79.8550, 'High', 'Pending', '-5 hours', null],
  ['Water leak in Dehiwala', 'Water leak', 6.8510, 79.8650, 'Critical', 'Resolved', '10 hours', 'NWSDB'],
]
for (const [title, cat, lat, lng, prio, status, due, eng_] of sample) {
  const c = (await q('SELECT id, department_id FROM categories WHERE name=$1', [cat])).rows[0]
  const o = (await q(`SELECT id FROM offices WHERE department_id=$1 ORDER BY ST_Distance(area, ST_SetSRID(ST_MakePoint($2,$3),4326)::geography) LIMIT 1`, [c.department_id, lng, lat])).rows[0]
  const resolved = status === 'Resolved'
  await q(
    `INSERT INTO tickets (title, category_id, priority, severity_score, status, location, reported_by, department_id, office_id,
                          assigned_engineer_id, assigned_crew_id, sla_due, created_at, resolved_at, upvotes, ai_detected, ai_confidence)
     VALUES ($1,$2,$3,7,$4,ST_SetSRID(ST_MakePoint($6,$5),4326)::geography,$7,$8,$9,$10,
             (SELECT crew_id FROM users WHERE id=$10), now() + $11::interval,
             now() - interval '3 days', CASE WHEN $12::boolean THEN now() - interval '1 day' END, 3, $13, 90)`,
    [title, c.id, prio, status, lat, lng, citizen, c.department_id, o.id, eng_ ? eng[eng_] : null, due, resolved, cat])
}

console.log(`Seeded. Demo password for every account: ${PASSWORD}`)
console.log('Logins: admin@cityfix.lk | nimali@example.lk (citizen) | fernando@rda.cityfix.lk (office) | sunil@rda.cityfix.lk (engineer)')
await pool.end()
