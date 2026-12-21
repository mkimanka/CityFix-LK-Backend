import crypto from 'node:crypto'
import { Router } from 'express'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { query } from '../db.js'
import { config } from '../config.js'
import { authenticate, wrap, HttpError } from '../middleware/auth.js'
import { audit } from '../services/audit.js'

const router = Router()

// Short-lived password reset codes (userId -> { code, expiresAt, attempts })
const resetCodes = new Map()
const RESET_TTL_MS = 10 * 60 * 1000

function maskIdentifier(email, phone) {
  if (email) {
    const [local, domain] = email.split('@')
    if (!domain) return email
    const shown = local.length <= 2 ? local[0] : `${local.slice(0, 2)}***`
    return `${shown}@${domain}`
  }
  if (phone) {
    const clean = String(phone)
    return clean.length > 4 ? `${clean.slice(0, 3)}****${clean.slice(-3)}` : clean
  }
  return 'your account'
}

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

router.post('/forgot-password', wrap(async (req, res) => {
  const identifier = String(req.body.identifier ?? '').trim()
  if (!identifier) throw new HttpError(400, 'Email or phone is required')

  const { rows } = await query(
    'SELECT id, name, email, phone FROM users WHERE (lower(email)=lower($1) OR phone=$1) AND active',
    [identifier]
  )
  const u = rows[0]
  if (!u) throw new HttpError(404, 'No active account found with that email or phone')

  const code = String(crypto.randomInt(100000, 1000000))
  resetCodes.set(u.id, {
    code,
    expiresAt: Date.now() + RESET_TTL_MS,
    attempts: 0,
  })

  console.log(`[Password Reset] Code for ${u.email || u.phone}: ${code} (valid 10 min)`)

  res.json({
    ok: true,
    maskedTarget: maskIdentifier(u.email, u.phone),
    expiresInMinutes: 10,
    ...(process.env.NODE_ENV !== 'production' ? { devCode: code } : {}),
  })
}))

router.post('/reset-password', wrap(async (req, res) => {
  const identifier = String(req.body.identifier ?? '').trim()
  const code = String(req.body.code ?? '').trim()
  const newPassword = String(req.body.newPassword ?? '')

  if (!identifier || !code || !newPassword) {
    throw new HttpError(400, 'Email/phone, verification code, and new password are required')
  }
  if (newPassword.length < 8) {
    throw new HttpError(400, 'New password must be at least 8 characters')
  }

  const { rows } = await query(
    'SELECT id, name, email FROM users WHERE (lower(email)=lower($1) OR phone=$1) AND active',
    [identifier]
  )
  const u = rows[0]
  if (!u) throw new HttpError(404, 'Account not found')

  const entry = resetCodes.get(u.id)
  if (!entry || entry.expiresAt < Date.now()) {
    resetCodes.delete(u.id)
    throw new HttpError(400, 'Reset code has expired. Please request a new code.')
  }
  if (entry.attempts >= 5) {
    resetCodes.delete(u.id)
    throw new HttpError(429, 'Too many wrong attempts. Please request a new code.')
  }
  if (entry.code !== code) {
    entry.attempts += 1
    throw new HttpError(400, 'Invalid verification code. Please check and try again.')
  }

  const hash = await bcrypt.hash(newPassword, 10)
  await query('UPDATE users SET password_hash=$2 WHERE id=$1', [u.id, hash])
  resetCodes.delete(u.id)
  await audit(null, u.id, 'Password reset', u.email || u.name, { method: 'code' })

  res.json({ ok: true })
}))

export default router
