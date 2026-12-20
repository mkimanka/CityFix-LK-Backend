import { Router } from 'express'
import { query, tx } from '../db.js'
import { config } from '../config.js'
import { authenticate, requireRole, wrap, HttpError } from '../middleware/auth.js'
import { upload, saveFile } from '../services/storage.js'
import { classifyImage, priorityFromScore } from '../services/ai.js'
import { routeTicket, findDuplicate, slaDue } from '../services/routing.js'
import { TICKET_SELECT, scopeClause, addEvent } from '../services/tickets.js'
import { notifyUser, notifyDepartmentAdmins } from '../services/notify.js'
import { audit } from '../services/audit.js'
import { emitTo } from '../socket.js'

const router = Router()
router.use(authenticate)

const getTicket = async (client, id) => (await client.query(`${TICKET_SELECT} WHERE t.id=$1`, [id])).rows[0]

// Loads a ticket the current user is allowed to touch (accepts numeric id or CF-XXXX code).
async function ownedTicket(client, req, idOrCode) {
  const raw = String(idOrCode ?? '').trim()
  const byCode = /^CF-\d+$/i.test(raw)
  const byId = /^\d+$/.test(raw)
  if (!byCode && !byId) throw new HttpError(404, 'Ticket not found')
  const params = [byCode ? raw.toUpperCase() : Number(raw)]
  const scope = scopeClause(req.user, params)
  const col = byCode ? 't.code' : 't.id'
  const { rows } = await client.query(`${TICKET_SELECT} WHERE ${col}=$1 AND ${scope}`, params)
  if (!rows[0]) throw new HttpError(404, 'Ticket not found')
  return rows[0]
}

// ---------- list (scoped by role / department) ----------
router.get('/', wrap(async (req, res) => {
  const params = []
  const where = [scopeClause(req.user, params)]
  const { status, category, tab } = req.query
  if (status) { params.push(status); where.push(`t.status = $${params.length}`) }
  if (category) { params.push(category); where.push(`c.name = $${params.length}`) }
  if (tab === 'sla') where.push("t.sla_due < now() AND t.status NOT IN ('Resolved','Rejected')")
  if (tab === 'verification') where.push("t.status = 'Awaiting verification'")
  const { rows } = await query(`${TICKET_SELECT} WHERE ${where.join(' AND ')} ORDER BY t.created_at DESC LIMIT 200`, params)
  res.json(rows)
}))

// ---------- nearby open issues (citizen home map) ----------
router.get('/nearby', wrap(async (req, res) => {
  const lat = Number(req.query.lat), lng = Number(req.query.lng), radius = Number(req.query.radius ?? 2000)
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new HttpError(400, 'lat and lng are required')
  const { rows } = await query(
    `SELECT t.id, t.code, t.title, t.description, c.name AS category, t.priority, t.status, t.upvotes,
            t.address, t.department_id, o.name AS office, t.created_at,
            (SELECT url FROM ticket_photos p WHERE p.ticket_id=t.id AND p.kind='report' ORDER BY id LIMIT 1) AS photo,
            ST_Y(t.location::geometry) AS lat, ST_X(t.location::geometry) AS lng,
            ST_Distance(t.location, ST_SetSRID(ST_MakePoint($2,$1),4326)::geography)::int AS distance_m
       FROM tickets t
       JOIN categories c ON c.id=t.category_id
       LEFT JOIN offices o ON o.id=t.office_id
      WHERE t.status NOT IN ('Resolved','Rejected')
        AND ST_DWithin(t.location, ST_SetSRID(ST_MakePoint($2,$1),4326)::geography, $3)
      ORDER BY distance_m LIMIT 100`, [lat, lng, radius])
  res.json(rows)
}))

// ---------- list transfers for office admin (incoming & outgoing) ----------
router.get('/transfers', requireRole('office', 'admin'), wrap(async (req, res) => {
  const dept = req.user.role === 'office' ? req.user.department : req.query.department
  const params = dept ? [dept] : []
  const where = dept ? 'WHERE tr.from_dept=$1 OR tr.to_dept=$1' : ''
  const { rows } = await query(
    `SELECT tr.id, tr.ticket_id, t.code AS ticket_code, t.title, t.address, t.ward,
            tr.from_dept, tr.to_dept, tr.reason, tr.status, tr.created_at, tr.decided_at,
            u.name AS requested_by_name
       FROM transfers tr
       JOIN tickets t ON t.id=tr.ticket_id
       JOIN users u ON u.id=tr.requested_by
       ${where}
      ORDER BY tr.created_at DESC LIMIT 100`, params)
  res.json(rows)
}))

// ---------- AI preview classify (citizen uploads photo before submitting) ----------
router.post('/classify', upload.single('photo'), wrap(async (req, res) => {
  if (!req.file) throw new HttpError(400, 'A photo is required')
  const ai = await classifyImage(req.file)
  let departmentId = null
  let priorityOverride = null

  if (ai.category) {
    const { rows } = await query('SELECT department_id FROM categories WHERE name=$1', [ai.category])
    departmentId = rows[0]?.department_id ?? null
    if (
      ai.category === 'Fallen tree' &&
      Array.isArray(ai.detections) &&
      ai.detections.some((d) => d.class_name === 'Streetlight')
    ) {
      departmentId = 'CEB'
      priorityOverride = 'Critical'
    }
  }

  const severity = ai.severity ?? 5
  const priority = priorityOverride ?? priorityFromScore(severity)
  res.json({
    category: ai.category ?? null,
    confidence: ai.confidence ?? null,
    severity,
    priority,
    departmentId,
    detections: ai.detections || [],
    fallback: Boolean(ai.fallback || !ai.category),
  })
}))

// ---------- detail with timeline, photos, proofs, comments ----------
router.get('/:id', wrap(async (req, res) => {
  const t = await ownedTicket({ query }, req, req.params.id)
  const [events, photos, proofs, comments] = await Promise.all([
    query('SELECT e.*, u.name AS actor FROM ticket_events e LEFT JOIN users u ON u.id=e.actor_id WHERE ticket_id=$1 ORDER BY e.created_at, e.id', [t.id]),
    query('SELECT id, url, kind, created_at FROM ticket_photos WHERE ticket_id=$1 ORDER BY id', [t.id]),
    query(`SELECT p.id, p.photo_url, p.gps_ok, p.notes, p.status, p.reject_reason, p.created_at, u.name AS engineer
             FROM proofs p JOIN users u ON u.id=p.engineer_id WHERE ticket_id=$1 ORDER BY p.id`, [t.id]),
    query('SELECT c.id, c.body, c.created_at, u.name AS author FROM comments c JOIN users u ON u.id=c.user_id WHERE ticket_id=$1 ORDER BY c.id', [t.id]),
  ])
  res.json({ ...t, timeline: events.rows, photos: photos.rows, proofs: proofs.rows, comments: comments.rows })
}))

// ---------- create (citizen): AI classify, duplicate check, auto-route, SLA ----------
router.post('/', requireRole('citizen'), upload.single('photo'), wrap(async (req, res) => {
  const lat = Number(req.body.lat), lng = Number(req.body.lng)
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180)
    throw new HttpError(400, 'A valid location (lat, lng) is required')
  if (!req.file) throw new HttpError(400, 'A photo is required')

  const ai = await classifyImage(req.file, req.body.category)
  // Respect citizen's explicit category choice if provided (e.g. after correcting a low-confidence AI preview)
  const categoryName = req.body.category || ai.category
  const { rows: cat } = await query('SELECT id, name FROM categories WHERE name=$1', [categoryName])
  if (!cat[0]) throw new HttpError(400, 'Unknown category. Choose one of: Pothole, Water leak, Garbage, Streetlight, Fallen tree')

  const out = await tx(async (client) => {
    // 1) duplicate within the radius: merge as an upvote instead of a new ticket
    const dupId = await findDuplicate(client, cat[0].id, lng, lat, config.duplicateRadiusM)
    if (dupId) {
      const ins = await client.query('INSERT INTO upvotes (ticket_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [dupId, req.user.id])
      await client.query(
        `UPDATE tickets SET duplicates_merged = duplicates_merged + 1, upvotes = upvotes + $2 WHERE id=$1`,
        [dupId, ins.rowCount])
      await addEvent(client, dupId, 'duplicate', 'Duplicate report merged', `Another citizen reported this within ${config.duplicateRadiusM} m`, req.user.id)
      return { duplicate: true, ticket: await getTicket(client, dupId) }
    }

    // 2) priority, routing, SLA
    const route = await routeTicket(client, cat[0].id, lng, lat, {
      title: req.body.title || '',
      description: req.body.description || '',
      detections: ai.detections || [],
    })
    const priority = route.priorityOverride ?? priorityFromScore(ai.severity ?? 5)
    const due = await slaDue(client, cat[0].id, priority)

    const { rows } = await client.query(
      `INSERT INTO tickets (title, description, category_id, priority, severity_score, location, address, ward,
                            reported_by, department_id, office_id, ai_detected, ai_confidence, sla_due)
       VALUES ($1,$2,$3,$4,$5,ST_SetSRID(ST_MakePoint($6,$7),4326)::geography,$8,$9,$10,$11,$12,$13,$14,$15)
       RETURNING id`,
      [req.body.title || `${cat[0].name} reported`, req.body.description || null, cat[0].id, priority,
      ai.severity ?? 5, lng, lat, req.body.address || null, req.body.ward || null, req.user.id,
      route.departmentId, route.officeId, ai.category ?? null, ai.confidence ?? null, due])
    const id = rows[0].id
    await client.query('INSERT INTO ticket_photos (ticket_id, url, kind, uploaded_by) VALUES ($1,$2,$3,$4)',
      [id, await saveFile(req.file), 'report', req.user.id])
    await client.query('INSERT INTO upvotes (ticket_id, user_id) VALUES ($1,$2)', [id, req.user.id])
    await client.query('UPDATE tickets SET upvotes = 1 WHERE id=$1', [id])
    await addEvent(client, id, 'created', 'Pending',
      ai.fallback ? 'Received' : `Received, AI detected ${ai.category} (${ai.confidence}%)`, req.user.id)
    const t = await getTicket(client, id)
    await notifyDepartmentAdmins(client, t.department_id, id, `New ${t.priority} ticket ${t.code}`, t.title)
    return { duplicate: false, ticket: t }
  })

  emitTo(`dept:${out.ticket.department_id}`, 'ticket:new', out.ticket)
  res.status(out.duplicate ? 200 : 201).json(out)
}))

// ---------- upvote / comment ----------
router.post('/:id/upvote', requireRole('citizen'), wrap(async (req, res) => {
  const raw = String(req.params.id ?? '').trim()
  const byCode = /^CF-\d+$/i.test(raw)
  const byId = /^\d+$/.test(raw)
  if (!byCode && !byId) throw new HttpError(404, 'Ticket not found')
  const { rows: found } = await query(
    `SELECT id FROM tickets WHERE ${byCode ? 'code' : 'id'}=$1`,
    [byCode ? raw.toUpperCase() : Number(raw)]
  )
  if (!found[0]) throw new HttpError(404, 'Ticket not found')
  const tid = found[0].id
  const r = await query('INSERT INTO upvotes (ticket_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [tid, req.user.id])
  if (r.rowCount) await query('UPDATE tickets SET upvotes = upvotes + 1 WHERE id=$1', [tid])
  const { rows } = await query('SELECT upvotes FROM tickets WHERE id=$1', [tid])
  res.json({ upvotes: rows[0].upvotes, added: r.rowCount === 1 })
}))

router.post('/:id/comments', wrap(async (req, res) => {
  const body = req.body.body?.trim()
  if (!body) throw new HttpError(400, 'Comment is empty')
  const raw = String(req.params.id ?? '').trim()
  const byCode = /^CF-\d+$/i.test(raw)
  const byId = /^\d+$/.test(raw)
  if (!byCode && !byId) throw new HttpError(404, 'Ticket not found')
  const { rows: found } = await query(
    `SELECT id FROM tickets WHERE ${byCode ? 'code' : 'id'}=$1`,
    [byCode ? raw.toUpperCase() : Number(raw)]
  )
  if (!found[0]) throw new HttpError(404, 'Ticket not found')
  const { rows } = await query(
    `WITH ins AS (
       INSERT INTO comments (ticket_id, user_id, body) VALUES ($1,$2,$3) RETURNING *
     )
     SELECT ins.*, u.name AS author FROM ins JOIN users u ON u.id=ins.user_id`,
    [found[0].id, req.user.id, body]
  )
  res.status(201).json(rows[0])
}))

// ---------- assign to a crew and engineer (office admin) ----------
router.patch('/:id/assign', requireRole('office'), wrap(async (req, res) => {
  const { crewId, engineerId } = req.body
  const out = await tx(async (client) => {
    const t = await ownedTicket(client, req, req.params.id)
    if (['Resolved', 'Rejected'].includes(t.status)) throw new HttpError(409, 'Ticket is closed')
    const { rows: eng } = await client.query(
      "SELECT id, name, crew_id FROM users WHERE id=$1 AND role='engineer' AND department_id=$2 AND active", [engineerId, req.user.department])
    if (!eng[0]) throw new HttpError(400, 'Engineer not found in your department')
    const crew = crewId ?? eng[0].crew_id
    await client.query(
      `UPDATE tickets SET assigned_crew_id=$2, assigned_engineer_id=$3, status='Assigned', assigned_at=now() WHERE id=$1`,
      [t.id, crew, eng[0].id])
    await client.query("UPDATE users SET engineer_status='On task' WHERE id=$1", [eng[0].id])
    await addEvent(client, t.id, 'assigned', 'Assigned', `Assigned to ${eng[0].name}`, req.user.id)
    await notifyUser(client, eng[0].id, t.id, `New task ${t.code}`, t.title)
    await notifyUser(client, t.reported_by, t.id, `Ticket ${t.code} assigned`, 'A crew has been dispatched')
    await audit(client, req.user.id, 'Assign', t.code, { engineer: eng[0].name })
    return getTicket(client, t.id)
  })
  emitTo(`user:${out.assigned_engineer_id}`, 'ticket:assigned', out)
  emitTo(`user:${out.reported_by}`, 'ticket:updated', out)
  res.json(out)
}))

// ---------- engineer starts work ----------
router.patch('/:id/status', requireRole('engineer'), wrap(async (req, res) => {
  const out = await tx(async (client) => {
    const t = await ownedTicket(client, req, req.params.id)
    if (t.status !== 'Assigned') throw new HttpError(409, `Cannot start a ticket that is ${t.status}`)
    await client.query("UPDATE tickets SET status='In progress' WHERE id=$1", [t.id])
    await addEvent(client, t.id, 'status', 'In progress', 'Crew started work', req.user.id)
    await notifyUser(client, t.reported_by, t.id, `Work started on ${t.code}`, t.title)
    return getTicket(client, t.id)
  })
  emitTo(`user:${out.reported_by}`, 'ticket:updated', out)
  res.json(out)
}))

// ---------- engineer uploads the after photo (GPS checked) ----------
router.post('/:id/proof', requireRole('engineer'), upload.single('photo'), wrap(async (req, res) => {
  if (!req.file) throw new HttpError(400, 'After photo is required')
  const lat = Number(req.body.lat), lng = Number(req.body.lng)
  const out = await tx(async (client) => {
    const t = await ownedTicket(client, req, req.params.id)
    if (!['Assigned', 'In progress'].includes(t.status)) throw new HttpError(409, `Cannot submit proof for a ticket that is ${t.status}`)
    const url = await saveFile(req.file)
    const hasGps = Number.isFinite(lat) && Number.isFinite(lng)
    const { rows } = await client.query(
      `INSERT INTO proofs (ticket_id, engineer_id, photo_url, notes, location, gps_ok)
       VALUES ($1,$2,$3,$4,
         CASE WHEN $5::boolean THEN ST_SetSRID(ST_MakePoint($7,$6),4326)::geography END,
         CASE WHEN $5::boolean THEN ST_DWithin((SELECT location FROM tickets WHERE id=$1), ST_SetSRID(ST_MakePoint($7,$6),4326)::geography, $8) ELSE false END)
       RETURNING gps_ok`,
      [t.id, req.user.id, url, req.body.notes || null, hasGps, hasGps ? lat : 0, hasGps ? lng : 0, config.proofRadiusM])
    await client.query('INSERT INTO ticket_photos (ticket_id, url, kind, uploaded_by) VALUES ($1,$2,$3,$4)', [t.id, url, 'after', req.user.id])
    await client.query("UPDATE tickets SET status='Awaiting verification' WHERE id=$1", [t.id])
    await addEvent(client, t.id, 'proof', 'Awaiting verification',
      `After photo uploaded, GPS check ${rows[0].gps_ok ? 'passed' : 'failed'}`, req.user.id)
    await notifyDepartmentAdmins(client, t.department_id, t.id, `Proof submitted for ${t.code}`, 'Waiting for verification')
    return { ticket: await getTicket(client, t.id), gpsOk: rows[0].gps_ok }
  })
  emitTo(`dept:${out.ticket.department_id}`, 'ticket:updated', out.ticket)
  res.status(201).json(out)
}))

// ---------- office admin verifies the proof ----------
router.post('/:id/verify', requireRole('office'), wrap(async (req, res) => {
  const approve = req.body.approve === true
  if (!approve && !req.body.reason?.trim()) throw new HttpError(400, 'A reason is required to reject proof')
  const out = await tx(async (client) => {
    const t = await ownedTicket(client, req, req.params.id)
    if (t.status !== 'Awaiting verification') throw new HttpError(409, 'No proof waiting for verification')
    await client.query(
      `UPDATE proofs SET status=$2, reviewed_by=$3, reviewed_at=now(), reject_reason=$4
        WHERE id=(SELECT max(id) FROM proofs WHERE ticket_id=$1)`,
      [t.id, approve ? 'Approved' : 'Rejected', req.user.id, approve ? null : req.body.reason])
    if (approve) {
      await client.query("UPDATE tickets SET status='Resolved', resolved_at=now() WHERE id=$1", [t.id])
      await client.query("UPDATE users SET engineer_status='Available' WHERE id=$1", [t.assigned_engineer_id])
      await addEvent(client, t.id, 'resolved', 'Resolved', 'After photo approved', req.user.id)
      await notifyUser(client, t.reported_by, t.id, `${t.code} is resolved`, 'Thank you for reporting')
    } else {
      await client.query("UPDATE tickets SET status='In progress' WHERE id=$1", [t.id])
      await addEvent(client, t.id, 'proof-rejected', 'Proof rejected', req.body.reason, req.user.id)
      await notifyUser(client, t.assigned_engineer_id, t.id, `Proof rejected for ${t.code}`, req.body.reason)
    }
    await audit(client, req.user.id, approve ? 'Verify' : 'Reject proof', t.code, { reason: req.body.reason })
    return getTicket(client, t.id)
  })
  emitTo(`user:${out.reported_by}`, 'ticket:updated', out)
  emitTo(`user:${out.assigned_engineer_id}`, 'ticket:updated', out)
  res.json(out)
}))

// ---------- transfer to another department ----------
router.post('/:id/transfer', requireRole('office'), wrap(async (req, res) => {
  const { toDept, reason } = req.body
  if (!toDept || toDept === req.user.department) throw new HttpError(400, 'Choose a different department')
  const out = await tx(async (client) => {
    const t = await ownedTicket(client, req, req.params.id)
    if (['Resolved', 'Rejected'].includes(t.status)) throw new HttpError(409, 'Ticket is closed')
    const { rows } = await client.query(
      `INSERT INTO transfers (ticket_id, from_dept, to_dept, reason, requested_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [t.id, req.user.department, toDept, reason || null, req.user.id])
    await addEvent(client, t.id, 'transfer', `Transfer to ${toDept} requested`, reason, req.user.id)
    await notifyDepartmentAdmins(client, toDept, t.id, `Transfer request for ${t.code}`, reason ?? '')
    return { transferId: rows[0].id }
  })
  res.status(201).json(out)
}))

router.post('/transfers/:tid/decision', requireRole('office'), wrap(async (req, res) => {
  const approve = req.body.approve === true
  const out = await tx(async (client) => {
    const { rows } = await client.query(
      "SELECT * FROM transfers WHERE id=$1 AND to_dept=$2 AND status='Pending approval'", [req.params.tid, req.user.department])
    const tr = rows[0]
    if (!tr) throw new HttpError(404, 'Transfer request not found')
    await client.query('UPDATE transfers SET status=$2, decided_by=$3, decided_at=now() WHERE id=$1',
      [tr.id, approve ? 'Approved' : 'Declined', req.user.id])
    if (approve) {
      const { rows: o } = await client.query(
        `SELECT o.id FROM offices o, tickets t WHERE o.department_id=$2 AND o.active AND t.id=$1
          ORDER BY ST_Distance(o.area, t.location) LIMIT 1`, [tr.ticket_id, tr.to_dept])
      await client.query(
        `UPDATE tickets SET department_id=$2, office_id=$3, status='Pending', assigned_crew_id=NULL, assigned_engineer_id=NULL WHERE id=$1`,
        [tr.ticket_id, tr.to_dept, o[0]?.id ?? null])
    }
    await addEvent(client, tr.ticket_id, 'transfer', approve ? `Transferred from ${tr.from_dept} to ${tr.to_dept}` : 'Transfer declined', tr.reason, req.user.id)
    await audit(client, req.user.id, 'Transfer', String(tr.ticket_id), { approve, from: tr.from_dept, to: tr.to_dept })
    return { approved: approve }
  })
  res.json(out)
}))

export default router