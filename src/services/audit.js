import { query } from '../db.js'

export const audit = (client, actorId, action, target, details = null) =>
  (client ?? { query }).query(
    'INSERT INTO audit_logs (actor_id, action, target, details) VALUES ($1,$2,$3,$4)',
    [actorId, action, target, details]
  )
