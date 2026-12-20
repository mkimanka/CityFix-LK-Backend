// Automatic routing with PostGIS:
// 1) the category decides the department (unless overridden for power-line hazards),
// 2) the office whose service area contains the point handles it,
// 3) if none contains it, the nearest office of that department is used.

const POWER_LINE_KEYWORDS = [
  'wire', 'wires', 'power', 'cable', 'line', 'lines',
  'electricity', 'electric', 'current', 'pole',
  'වයර්', 'විදුලි', 'කම්බි', 'ලයිට්'
]

export async function routeTicket(client, categoryId, lng, lat, options = {}) {
  const { title = '', description = '', detections = [] } = options

  const { rows: cat } = await client.query(
    'SELECT name, department_id FROM categories WHERE id=$1',
    [categoryId]
  )
  if (!cat.length) return null

  const categoryName = cat[0].name
  let departmentId = cat[0].department_id
  let priorityOverride = null

  // If a Fallen tree touches power lines (via keywords or co-detected Streetlight), route to CEB
  if (categoryName === 'Fallen tree') {
    const text = `${title} ${description}`.toLowerCase()
    const hasPowerKeyword = POWER_LINE_KEYWORDS.some((w) => text.includes(w))
    const hasStreetlight = Array.isArray(detections) &&
      detections.some((d) => d.class_name === 'Streetlight')

    if (hasPowerKeyword || hasStreetlight) {
      departmentId = 'CEB'
      priorityOverride = 'Critical'
    }
  }

  const { rows } = await client.query(
    `SELECT id FROM offices
       WHERE department_id=$1 AND active
       ORDER BY ST_Covers(area, ST_SetSRID(ST_MakePoint($2,$3),4326)::geography) DESC,
                ST_Distance(area, ST_SetSRID(ST_MakePoint($2,$3),4326)::geography)
       LIMIT 1`,
    [departmentId, lng, lat]
  )
  return { departmentId, officeId: rows[0]?.id ?? null, priorityOverride }
}

// Same open issue of the same category within the radius counts as a duplicate.
export async function findDuplicate(client, categoryId, lng, lat, radiusM) {
  const { rows } = await client.query(
    `SELECT id FROM tickets
       WHERE category_id=$1 AND status NOT IN ('Resolved','Rejected')
         AND ST_DWithin(location, ST_SetSRID(ST_MakePoint($2,$3),4326)::geography, $4)
       ORDER BY ST_Distance(location, ST_SetSRID(ST_MakePoint($2,$3),4326)::geography)
       LIMIT 1`,
    [categoryId, lng, lat, radiusM]
  )
  return rows[0]?.id ?? null
}

export async function slaDue(client, categoryId, priority) {
  const { rows } = await client.query(
    "SELECT now() + (hours || ' hours')::interval AS due FROM sla_rules WHERE category_id=$1 AND priority=$2",
    [categoryId, priority]
  )
  return rows[0]?.due ?? new Date(Date.now() + 72 * 3600 * 1000)
}