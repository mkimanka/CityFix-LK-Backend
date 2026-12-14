import cron from 'node-cron'
import { tx } from '../db.js'
import { notifyUser } from '../services/notify.js'
import { addEvent } from '../services/tickets.js'
import { emitTo } from '../socket.js'

// Level 1: SLA time has passed -> department admins are alerted.
// Level 2: 12 hours past SLA -> every super admin is alerted.
export async function runSlaCheck() {
  return tx(async (client) => {
    const { rows } = await client.query(
      `SELECT id, code, title, department_id, escalation_level,
              CASE WHEN sla_due < now() - interval '12 hours' THEN 2 ELSE 1 END AS new_level
         FROM tickets
        WHERE status NOT IN ('Resolved','Rejected') AND sla_due < now()
          AND escalation_level < CASE WHEN sla_due < now() - interval '12 hours' THEN 2 ELSE 1 END
        FOR UPDATE`)
    for (const t of rows) {
      await client.query('UPDATE tickets SET escalation_level=$2 WHERE id=$1', [t.id, t.new_level])
      await client.query('INSERT INTO escalations (ticket_id, level, reason) VALUES ($1,$2,$3)',
        [t.id, t.new_level, t.new_level === 1 ? 'SLA time passed' : 'SLA passed by 12 hours'])
      await addEvent(client, t.id, 'escalation', `Escalated to Level ${t.new_level}`, 'SLA breached', null)
      const who = await client.query(
        t.new_level === 1
          ? "SELECT id FROM users WHERE role='office' AND department_id=$1 AND active"
          : "SELECT id FROM users WHERE role='admin' AND active", t.new_level === 1 ? [t.department_id] : [])
      for (const u of who.rows) await notifyUser(client, u.id, t.id, `${t.code} escalated to Level ${t.new_level}`, t.title)
      emitTo(t.new_level === 1 ? `dept:${t.department_id}` : 'role:admin', 'ticket:escalated', { id: t.id, code: t.code, level: t.new_level })
    }
    return rows.length
  })
}

export function startSlaJob() {
  cron.schedule('* * * * *', () => runSlaCheck().catch((e) => console.error('SLA job failed', e)))
}
