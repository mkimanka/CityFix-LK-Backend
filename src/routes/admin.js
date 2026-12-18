import { Router } from 'express'
import bcrypt from 'bcryptjs'
import { query, tx } from '../db.js'
import { authenticate, requireRole, wrap, HttpError } from '../middleware/auth.js'
import { audit } from '../services/audit.js'

const router = Router()
router.use(authenticate, requireRole('admin'))

router.get('/overview', wrap(async (req, res) => {
  const { rows: [r] } = await query(
    `SELECT (SELECT count(*) FROM tickets) AS tickets,
            (SELECT count(*) FROM tickets WHERE status NOT IN ('Resolved','Rejected')) AS open,
            (SELECT count(*) FROM tickets WHERE status='Resolved') AS resolved,
            (SELECT count(*) FROM tickets WHERE sla_due < now() AND status NOT IN ('Resolved','Rejected')) AS sla_breached,
            (SELECT count(*) FROM users WHERE role='citizen') AS citizens,
            (SELECT count(*) FROM users WHERE role IN ('engineer','office')) AS staff,
            (SELECT count(*) FROM offices WHERE active) AS active_offices,
            (SELECT count(*) FROM offices) AS total_offices`)
  const { rows: byDept } = await query(
    `SELECT d.id AS department, d.name,
            count(t.id) AS total,
            count(t.id) FILTER (WHERE t.status NOT IN ('Resolved','Rejected')) AS open,
            count(t.id) FILTER (WHERE t.status='Resolved') AS resolved,
            COALESCE(avg(EXTRACT(EPOCH FROM (t.resolved_at - t.created_at))/86400) FILTER (WHERE t.status='Resolved'), 0)::float AS avg_days,
            COALESCE(
              round(
                100.0 * count(t.id) FILTER (WHERE (t.status='Resolved' AND t.resolved_at <= t.sla_due) OR (t.status NOT IN ('Resolved','Rejected') AND t.sla_due >= now()))
                / NULLIF(count(t.id), 0)
              ), 100
            )::int AS sla_met_pct
       FROM departments d LEFT JOIN tickets t ON t.department_id=d.id
      GROUP BY d.id, d.name ORDER BY d.id`)
  const { rows: byCategory } = await query(
    `SELECT c.name, count(t.id) AS count
       FROM categories c LEFT JOIN tickets t ON t.category_id=c.id
      GROUP BY c.id, c.name ORDER BY count DESC, c.name`)
  res.json({ ...r, byDepartment: byDept, byCategory })
}))

router.get('/users', wrap(async (req, res) => {
  const { rows } = await query(
    `SELECT id, name, email, phone, role, department_id, crew_id, active, created_at
       FROM users ORDER BY created_at DESC LIMIT 500`)
  res.json(rows)
}))

// Staff accounts are created here (citizens register themselves).
router.post('/users', wrap(async (req, res) => {
  const { name, email, phone, password, role, department, crewId } = req.body
  if (!['engineer', 'office', 'admin'].includes(role)) throw new HttpError(400, 'Role must be engineer, office or admin')
  if (!name || !password || password.length < 8) throw new HttpError(400, 'Name and a password of 8+ characters are required')
  if (role !== 'admin' && !department) throw new HttpError(400, 'Department is required for staff')
  const hash = await bcrypt.hash(password, 10)
  const { rows } = await query(
    `INSERT INTO users (name, email, phone, password_hash, role, department_id, crew_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, name, email, role, department_id`,
    [name, email?.toLowerCase() || null, phone || null, hash, role, role === 'admin' ? null : department, crewId || null])
  await audit(null, req.user.id, 'Create user', rows[0].email ?? name, { role, department })
  res.status(201).json(rows[0])
}))

router.patch('/users/:id', wrap(async (req, res) => {
  const { active, role, department } = req.body
  if (req.params.id === req.user.id && active === false) throw new HttpError(400, 'You cannot deactivate yourself')
  const { rows } = await query(
    `UPDATE users SET active=COALESCE($2,active), role=COALESCE($3::user_role,role), department_id=COALESCE($4,department_id)
      WHERE id=$1 RETURNING id, name, role, department_id, active`, [req.params.id, active, role, department])
  if (!rows[0]) throw new HttpError(404, 'User not found')
  await audit(null, req.user.id, 'Update user', rows[0].name, req.body)
  res.json(rows[0])
}))

router.get('/offices', wrap(async (req, res) => {
  const { rows } = await query(
    `SELECT o.id, o.name, o.department_id, o.active,
            (SELECT count(*) FROM tickets t WHERE t.office_id=o.id AND t.status NOT IN ('Resolved','Rejected')) AS open_tickets,
            (SELECT count(*) FROM users u WHERE u.department_id=o.department_id AND u.role='office') AS admins
       FROM offices o ORDER BY o.department_id, o.name`)
  res.json(rows)
}))

router.patch('/offices/:id', wrap(async (req, res) => {
  const { rows } = await query('UPDATE offices SET active=$2 WHERE id=$1 RETURNING id, name, active', [req.params.id, req.body.active === true])
  if (!rows[0]) throw new HttpError(404, 'Office not found')
  await audit(null, req.user.id, 'Settings change', `Office: ${rows[0].name}`, { active: rows[0].active })
  res.json(rows[0])
}))

// Categories with their SLA hours per priority
router.get('/categories', wrap(async (req, res) => {
  const { rows } = await query(
    `SELECT c.id, c.name, c.department_id,
            json_object_agg(s.priority, s.hours) FILTER (WHERE s.priority IS NOT NULL) AS sla
       FROM categories c LEFT JOIN sla_rules s ON s.category_id=c.id GROUP BY c.id ORDER BY c.id`)
  res.json(rows)
}))

router.put('/categories/:id/sla', wrap(async (req, res) => {
  const { priority, hours } = req.body
  if (!['Low', 'Medium', 'High', 'Critical'].includes(priority) || !(hours > 0)) throw new HttpError(400, 'priority and hours are required')
  await tx(async (client) => {
    const old = await client.query('SELECT hours FROM sla_rules WHERE category_id=$1 AND priority=$2', [req.params.id, priority])
    await client.query(
      `INSERT INTO sla_rules (category_id, priority, hours) VALUES ($1,$2,$3)
       ON CONFLICT (category_id, priority) DO UPDATE SET hours=EXCLUDED.hours`, [req.params.id, priority, hours])
    await audit(client, req.user.id, 'Settings change', `Category ${req.params.id}`, { priority, from: old.rows[0]?.hours, to: hours })
  })
  res.json({ ok: true })
}))

router.get('/audit-logs', wrap(async (req, res) => {
  const { rows } = await query(
    `SELECT a.id, a.created_at, u.name AS actor, u.role, a.action, a.target, a.details
       FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_id ORDER BY a.created_at DESC, a.id DESC LIMIT 200`)
  res.json(rows)
}))

router.get('/escalations', wrap(async (req, res) => {
  const { rows } = await query(
    `SELECT e.id, e.level, e.reason, e.created_at,
            t.code, t.title, t.department_id, t.priority, t.sla_due, t.status AS ticket_status,
            o.name AS office_name
       FROM escalations e
       JOIN tickets t ON t.id=e.ticket_id
       LEFT JOIN offices o ON o.id=t.office_id
      ORDER BY e.created_at DESC LIMIT 200`)
  res.json(rows)
}))

router.get('/broadcasts', wrap(async (req, res) => {
  const { rows } = await query('SELECT * FROM broadcasts ORDER BY created_at DESC LIMIT 50')
  res.json(rows)
}))

router.post('/broadcasts', wrap(async (req, res) => {
  const { title, body, audience = 'all' } = req.body
  if (!title || !body) throw new HttpError(400, 'Title and message are required')
  const out = await tx(async (client) => {
    const { rows } = await client.query(
      'INSERT INTO broadcasts (title, body, audience, created_by) VALUES ($1,$2,$3,$4) RETURNING *', [title, body, audience, req.user.id])
    await client.query(
      `INSERT INTO notifications (user_id, title, body)
       SELECT id, $1, $2 FROM users WHERE active AND ($3='all' OR role::text=$3)`, [title, body, audience])
    await audit(client, req.user.id, 'Broadcast', title, { audience })
    return rows[0]
  })
  res.status(201).json(out)
}))

export default router
