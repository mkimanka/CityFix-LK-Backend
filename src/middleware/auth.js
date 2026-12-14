import jwt from 'jsonwebtoken'
import { config } from '../config.js'

export function authenticate(req, res, next) {
  const h = req.headers.authorization ?? ''
  const token = h.startsWith('Bearer ') ? h.slice(7) : null
  if (!token) return res.status(401).json({ error: 'Login required' })
  try {
    req.user = jwt.verify(token, config.jwtSecret) // { id, role, department, crewId }
    next()
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' })
  }
}

export const requireRole = (...roles) => (req, res, next) =>
  roles.includes(req.user.role) ? next() : res.status(403).json({ error: 'Not allowed for your role' })

export const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next)

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status }
}

export function errorHandler(err, req, res, _next) {
  if (err.status) return res.status(err.status).json({ error: err.message })
  if (err.code === '23505') return res.status(409).json({ error: 'Already exists' })
  console.error(err)
  res.status(500).json({ error: 'Server error' })
}
