import { Router } from 'express'
import { query } from '../db.js'
import { wrap } from '../middleware/auth.js'

// No login needed: powers the Public Dashboard.
const router = Router()

// Smart City Development Score (0-100) = 60% resolution rate + 40% speed score.
// Speed score = 100 when average resolution takes 0 days, 0 when it takes 10 days or more.
const score = (rate, avgDays) => Math.round(0.6 * rate + 0.4 * Math.max(0, 100 - avgDays * 10))

router.get('/stats', wrap(async (req, res) => {
  const { rows: [s] } = await query(
    `SELECT count(*) AS total,
            count(*) FILTER (WHERE status='Resolved') AS resolved,
            count(*) FILTER (WHERE status NOT IN ('Resolved','Rejected')) AS open,
            COALESCE(avg(EXTRACT(EPOCH FROM (resolved_at - created_at))/86400) FILTER (WHERE status='Resolved'), 0)::float AS avg_days
       FROM tickets`)
  const rate = s.total ? (s.resolved / s.total) * 100 : 0
  const { rows: board } = await query(
    `SELECT d.id AS department, d.name,
            count(t.id) AS total,
            count(t.id) FILTER (WHERE t.status='Resolved') AS resolved,
            count(t.id) FILTER (WHERE t.status NOT IN ('Resolved','Rejected')) AS open,
            COALESCE(avg(EXTRACT(EPOCH FROM (t.resolved_at - t.created_at))/86400) FILTER (WHERE t.status='Resolved'), 0)::float AS avg_days
       FROM departments d LEFT JOIN tickets t ON t.department_id=d.id
      GROUP BY d.id, d.name`)
  const leaderboard = board
    .map((b) => {
      const r = b.total ? (b.resolved / b.total) * 100 : 0
      return {
        department: b.department, name: b.name,
        total: b.total, resolved: b.resolved, open: b.open,
        resolutionRate: Math.round(r), avgDays: Number(b.avg_days.toFixed(1)), score: score(r, b.avg_days),
      }
    })
    .sort((a, b) => b.score - a.score)
    .map((b, i) => ({ rank: i + 1, ...b }))
  res.json({
    totalIssues: s.total, resolved: s.resolved, open: s.open,
    resolutionRate: Math.round(rate), avgResolutionDays: Number(s.avg_days.toFixed(1)),
    developmentScore: score(rate, s.avg_days), leaderboard,
  })
}))

// Points for the GIS heatmap. weight: Critical 4, High 3, Medium 2, Low 1.
router.get('/heatmap', wrap(async (req, res) => {
  const params = []
  let where = "t.status NOT IN ('Resolved','Rejected')"
  if (req.query.category) { params.push(req.query.category); where += ` AND c.name=$${params.length}` }
  const { rows } = await query(
    `SELECT ST_Y(t.location::geometry) AS lat, ST_X(t.location::geometry) AS lng,
            CASE t.priority WHEN 'Critical' THEN 4 WHEN 'High' THEN 3 WHEN 'Medium' THEN 2 ELSE 1 END AS weight,
            c.name AS category
       FROM tickets t JOIN categories c ON c.id=t.category_id WHERE ${where}`, params)
  res.json(rows)
}))

export default router
