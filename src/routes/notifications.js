import { Router } from 'express'
import { query } from '../db.js'
import { authenticate, wrap } from '../middleware/auth.js'

const router = Router()
router.use(authenticate)

router.get('/', wrap(async (req, res) => {
  const { rows } = await query(
    'SELECT * FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50', [req.user.id])
  res.json({ unread: rows.filter((n) => !n.read).length, items: rows })
}))

router.post('/read-all', wrap(async (req, res) => {
  await query('UPDATE notifications SET read=true WHERE user_id=$1 AND NOT read', [req.user.id])
  res.json({ ok: true })
}))

export default router
