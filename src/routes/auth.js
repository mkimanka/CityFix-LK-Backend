import { Router } from 'express'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { query } from '../db.js'
import { config } from '../config.js'
import { authenticate, wrap, HttpError } from '../middleware/auth.js'

const router = Router()

const USER_WITH_OFFICE_SQL = `
  SELECT u.*,
         c.code AS crew_code,
         COALESCE(oc.id, ow.id) AS office_id,
         COALESCE(oc.name, ow.name) AS office_name
    FROM users u
    LEFT JOIN crews c ON c.id = u.crew_id
    LEFT JOIN offices oc ON oc.id = c.office_id
    LEFT JOIN LATERAL (
      SELECT id, name FROM offices
       WHERE department_id = u.department_id
         AND u.ward IS NOT NULL
         AND name ILIKE '%' || u.ward || '%'
       ORDER BY id LIMIT 1
    ) ow ON true`

const publicUser = (u) => ({
  id: u.id, name: u.name, email: u.email, phone: u.phone, role: u.role,
  department: u.department_id, crewId: u.crew_id, crewCode: u.crew_code || null,
  officeId: u.office_id || null, office: u.office_name || null,
  ward: u.ward, language: u.language,
})
const sign = (u) =>
  jwt.sign({ id: u.id, role: u.role, department: u.department_id, crewId: u.crew_id }, config.jwtSecret, { expiresIn: '7d' })

// Citizens register themselves. Staff accounts are created by a super admin.
router.post('/register', wrap(async (req, res) => {
  const { name, email, phone, password, ward, language } = req.body
  if (!name || !password || (!email && !phone)) throw new HttpError(400, 'Name, password and email or phone are required')
  if (password.length < 8) throw new HttpError(400, 'Password must be at least 8 characters')
  const hash = await bcrypt.hash(password, 10)
  const { rows } = await query(
    `INSERT INTO users (name, email, phone, password_hash, role, ward, language)
     VALUES ($1,$2,$3,$4,'citizen',$5,COALESCE($6,'en')) RETURNING *`,
    [name, email?.toLowerCase() || null, phone || null, hash, ward || null, language])
  res.status(201).json({ token: sign(rows[0]), user: publicUser(rows[0]) })
}))

// The role comes from the account, not from the login form.
router.post('/login', wrap(async (req, res) => {
  const { identifier, password } = req.body
  if (!identifier || !password) throw new HttpError(400, 'Email or phone and password are required')
  const { rows } = await query(
    `${USER_WITH_OFFICE_SQL} WHERE (lower(u.email)=lower($1) OR u.phone=$1) AND u.active`, [identifier])
  const u = rows[0]
  if (!u || !(await bcrypt.compare(password, u.password_hash))) throw new HttpError(401, 'Wrong email/phone or password')
  res.json({ token: sign(u), user: publicUser(u) })
}))

router.get('/me', authenticate, wrap(async (req, res) => {
  const { rows } = await query(`${USER_WITH_OFFICE_SQL} WHERE u.id=$1 AND u.active`, [req.user.id])
  if (!rows[0]) throw new HttpError(401, 'Account not found')
  res.json({ user: publicUser(rows[0]) })
}))

export default router
