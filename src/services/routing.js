// Automatic routing with PostGIS:
// 1) the category decides the department, 2) the office whose service area contains the point
// handles it, 3) if none contains it, the nearest office of that department is used.
export async function routeTicket(client, categoryId, lng, lat) {
  const { rows: cat } = await client.query('SELECT department_id FROM categories WHERE id=$1', [categoryId])
  if (!cat.length) return null
  const departmentId = cat[0].department_id
  const { rows } = await client.query(
    `SELECT id FROM offices
       WHERE department_id=$1 AND active
       ORDER BY ST_Covers(area, ST_SetSRID(ST_MakePoint($2,$3),4326)::geography) DESC,
                ST_Distance(area, ST_SetSRID(ST_MakePoint($2,$3),4326)::geography)
       LIMIT 1`,
    [departmentId, lng, lat])
  return { departmentId, officeId: rows[0]?.id ?? null }
}

// Same open issue of the same category within the radius counts as a duplicate.
export async function findDuplicate(client, categoryId, lng, lat, radiusM) {
  const { rows } = await client.query(
    `SELECT id FROM tickets
       WHERE category_id=$1 AND status NOT IN ('Resolved','Rejected')
         AND ST_DWithin(location, ST_SetSRID(ST_MakePoint($2,$3),4326)::geography, $4)
       ORDER BY ST_Distance(location, ST_SetSRID(ST_MakePoint($2,$3),4326)::geography)
       LIMIT 1`,
    [categoryId, lng, lat, radiusM])
  return rows[0]?.id ?? null
}

export async function slaDue(client, categoryId, priority) {
  const { rows } = await client.query(
    "SELECT now() + (hours || ' hours')::interval AS due FROM sla_rules WHERE category_id=$1 AND priority=$2",
    [categoryId, priority])
  return rows[0]?.due ?? new Date(Date.now() + 72 * 3600 * 1000)
}
