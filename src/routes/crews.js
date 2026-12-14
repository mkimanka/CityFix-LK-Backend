import { Router } from 'express'
import { query } from '../db.js'
import { authenticate, requireRole, wrap, HttpError } from '../middleware/auth.js'
import { audit } from '../services/audit.js'

const router = Router()
router.use(authenticate, requireRole('office', 'admin'))

// Crews and engineers of the admin's own department (super admin: ?department=RDA)
router.get('/', wrap(async (req, res) => {
  const dept = req.user.role === 'office' ? req.user.department : req.query.department
  const params = dept ? [dept] : []
  const { rows } = await query(
    `SELECT c.id, c.code, c.region, c.department_id,
            COALESCE(json_agg(json_build_object(
              'id', u.id, 'name', u.name, 'phone', u.phone, 'status', u.engineer_status,
              'openTasks', (SELECT count(*) FROM tickets t WHERE t.assigned_engineer_id=u.id AND t.status IN ('Assigned','In progress','Awaiting verification'))
            )) FILTER (WHERE u.id IS NOT NULL), '[]') AS engineers
       FROM crews c LEFT JOIN users u ON u.crew_id=c.id AND u.role='engineer' AND u.active
      ${dept ? 'WHERE c.department_id=$1' : ''}
      GROUP BY c.id ORDER BY c.code`, params)
  res.json(rows)
}))

router.post('/', requireRole('office'), wrap(async (req, res) => {
  const { code, region } = req.body
  if (!code) throw new HttpError(400, 'Crew code is required')
  const { rows } = await query(
    'INSERT INTO crews (department_id, code, region) VALUES ($1,$2,$3) RETURNING *', [req.user.department, code, region || null])
  await audit(null, req.user.id, 'Create crew', code)
  res.status(201).json(rows[0])
}))

export default router
