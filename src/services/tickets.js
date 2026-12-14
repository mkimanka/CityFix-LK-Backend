// Shared SELECT used by every ticket endpoint, so the frontend always gets the same shape.
export const TICKET_SELECT = `
  SELECT t.id, t.code, t.title, t.description, c.name AS category, t.priority, t.severity_score,
         t.status, ST_Y(t.location::geometry) AS lat, ST_X(t.location::geometry) AS lng,
         t.address, t.ward, t.department_id, o.name AS office, t.upvotes, t.duplicates_merged,
         t.ai_detected, t.ai_confidence, t.sla_due, t.escalation_level,
         GREATEST(0, EXTRACT(EPOCH FROM (t.sla_due - now())) / 60)::int AS sla_minutes_left,
         (t.sla_due < now() AND t.status NOT IN ('Resolved','Rejected')) AS sla_breached,
         t.created_at, t.assigned_at, t.resolved_at,
         t.assigned_crew_id, cr.code AS crew_code, t.assigned_engineer_id, eng.name AS engineer_name,
         u.name AS reported_by_name, t.reported_by,
         (SELECT url FROM ticket_photos p WHERE p.ticket_id=t.id AND p.kind='report' ORDER BY id LIMIT 1) AS photo
    FROM tickets t
    JOIN categories c ON c.id=t.category_id
    JOIN users u ON u.id=t.reported_by
    LEFT JOIN offices o ON o.id=t.office_id
    LEFT JOIN crews cr ON cr.id=t.assigned_crew_id
    LEFT JOIN users eng ON eng.id=t.assigned_engineer_id`

// Which tickets a user may see. This is the department filter, done on the server.
export function scopeClause(user, params) {
  switch (user.role) {
    case 'citizen': params.push(user.id); return `t.reported_by = $${params.length}`
    case 'engineer': params.push(user.id); return `t.assigned_engineer_id = $${params.length}`
    case 'office': params.push(user.department); return `t.department_id = $${params.length}`
    default: return 'TRUE' // super admin
  }
}

export async function addEvent(client, ticketId, type, title, note, actorId) {
  await client.query(
    'INSERT INTO ticket_events (ticket_id, type, title, note, actor_id) VALUES ($1,$2,$3,$4,$5)',
    [ticketId, type, title, note ?? null, actorId ?? null])
}
