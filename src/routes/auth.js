import { Router } from 'express'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { query } from '../db.js'
import { config } from '../config.js'
import { authenticate, wrap, HttpError } from '../middleware/auth.js'

const router = Router()

const publicUser = (u) => ({
  id: u.id, name: u.name, email: u.email, phone: u.phone, role: u.role,
  department: u.department_id, crewId: u.crew_id, ward: u.ward, language: u.language,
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
    'SELECT * FROM users WHERE (lower(email)=lower($1) OR phone=$1) AND active', [identifier])
  const u = rows[0]
  if (!u || !(await bcrypt.compare(password, u.password_hash))) throw new HttpError(401, 'Wrong email/phone or password')
  res.json({ token: sign(u), user: publicUser(u) })
}))

router.get('/me', authenticate, wrap(async (req, res) => {
  const { rows } = await query('SELECT * FROM users WHERE id=$1 AND active', [req.user.id])
  if (!rows[0]) throw new HttpError(401, 'Account not found')
  res.json({ user: publicUser(rows[0]) })
}))

export default router
