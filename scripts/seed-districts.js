// Safely adds Colombo, Gampaha, and Kalutara offices, crews, office admins, and engineers
// to an existing database WITHOUT wiping existing data.
import bcrypt from 'bcryptjs'
import { pool } from '../src/db.js'

const PASSWORD = 'Password123'
const box = (w, s, e, n) => `POLYGON((${w} ${s}, ${e} ${s}, ${e} ${n}, ${w} ${n}, ${w} ${s}))`
const q = (text, params) => pool.query(text, params)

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
let officesAdded = 0
for (const [dept, district, name] of OFFICE_DEFS) {
  const existing = await q('SELECT id FROM offices WHERE department_id=$1 AND name=$2', [dept, name])
  if (existing.rows[0]) {
    officeId[`${dept}:${district}`] = existing.rows[0].id
  } else {
    const { rows } = await q(
      'INSERT INTO offices (department_id, name, area) VALUES ($1,$2,ST_GeogFromText($3)) RETURNING id',
      [dept, name, `SRID=4326;${DISTRICT_BOXES[district]}`]
    )
    officeId[`${dept}:${district}`] = rows[0].id
    officesAdded++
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
let crewsAdded = 0
for (const [dept, district, code] of CREW_DEFS) {
  const existing = await q('SELECT id FROM crews WHERE department_id=$1 AND code=$2', [dept, code])
  if (existing.rows[0]) {
    crewId[`${dept}:${district}`] = existing.rows[0].id
  } else {
    const { rows } = await q(
      'INSERT INTO crews (department_id, office_id, code, region) VALUES ($1,$2,$3,$4) RETURNING id',
      [dept, officeId[`${dept}:${district}`], code, district]
    )
    crewId[`${dept}:${district}`] = rows[0].id
    crewsAdded++
  }
}

const hash = await bcrypt.hash(PASSWORD, 10)
let usersAdded = 0

async function ensureUser(name, email, role, dept, crew, ward) {
  const existing = await q('SELECT id FROM users WHERE email=$1', [email])
  if (existing.rows[0]) return existing.rows[0].id
  const { rows } = await q(
    `INSERT INTO users (name, email, password_hash, role, department_id, crew_id, ward)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [name, email, hash, role, dept, crew, ward]
  )
  usersAdded++
  return rows[0].id
}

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
  await ensureUser(name, email, 'office', dept, null, district)
}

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
for (const [name, email, dept, district] of ENGINEERS) {
  await ensureUser(name, email, 'engineer', dept, crewId[`${dept}:${district}`], district)
}

console.log(`Done! Added ${officesAdded} offices, ${crewsAdded} crews, ${usersAdded} users (existing records preserved).`)
await pool.end()
