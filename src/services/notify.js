import { emitTo } from '../socket.js'

// Saves a notification and pushes it live over WebSocket.
export async function notifyUser(client, userId, ticketId, title, body) {
  const { rows } = await client.query(
    'INSERT INTO notifications (user_id, ticket_id, title, body) VALUES ($1,$2,$3,$4) RETURNING *',
    [userId, ticketId, title, body]
  )
  emitTo(`user:${userId}`, 'notification', rows[0])
}

export async function notifyDepartmentAdmins(client, deptId, ticketId, title, body) {
  const { rows } = await client.query(
    "SELECT id FROM users WHERE role='office' AND department_id=$1 AND active", [deptId])
  for (const r of rows) await notifyUser(client, r.id, ticketId, title, body)
}
