// End-to-end check of the main workflow against a running API (npm run dev in another terminal).
// Flow: citizen reports -> duplicate merged -> admin assigns -> engineer submits proof -> admin verifies.
import { runSlaCheck } from '../src/jobs/slaJob.js'
import { pool } from '../src/db.js'

const API = process.env.API ?? 'http://localhost:4000/api'
// 1x1 pixel PNG used as a test photo
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
let failed = 0
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${extra}`); if (!ok) failed++ }

async function call(method, path, token, body) {
  const isForm = body instanceof FormData
  const res = await fetch(API + path, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body && !isForm ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
  })
  return { status: res.status, data: await res.json().catch(() => null) }
}
const login = async (id) => (await call('POST', '/auth/login', null, { identifier: id, password: 'Password123' })).data
const form = (fields) => {
  const f = new FormData()
  for (const [k, v] of Object.entries(fields)) f.append(k, v)
  f.append('photo', new Blob([PNG], { type: 'image/png' }), 'p.png')
  return f
}

const citizen = await login('nimali@example.lk')
const office = await login('fernando@rda.cityfix.lk')
const officeNw = await login('wijesinghe@nwsdb.cityfix.lk')
const engineer = await login('sunil@rda.cityfix.lk')
const admin = await login('admin@cityfix.lk')
check('logins return role from account', citizen.user.role === 'citizen' && office.user.department === 'RDA' && engineer.user.role === 'engineer')
check('wrong password is rejected', (await call('POST', '/auth/login', null, { identifier: 'nimali@example.lk', password: 'nope' })).status === 401)

// 1) report an issue in a spot with no other ticket
const r1 = await call('POST', '/tickets', citizen.token, form({ category: 'Pothole', lat: 6.9100, lng: 79.9300, title: 'Test pothole', address: 'Test Rd' }))
const t = r1.data.ticket
check('ticket created and routed to RDA', r1.status === 201 && t.department_id === 'RDA', `(${t.code}, ${t.priority}, office: ${t.office})`)

// 2) the same pothole ~10 m away is a duplicate and is merged
const r2 = await call('POST', '/tickets', citizen.token, form({ category: 'Pothole', lat: 6.91005, lng: 79.9300 }))
check('duplicate within 20 m is merged', r2.status === 200 && r2.data.duplicate === true && r2.data.ticket.id === t.id)
const far = await call('POST', '/tickets', citizen.token, form({ category: 'Pothole', lat: 6.9150, lng: 79.9300 }))
check('report 500 m away is a new ticket', far.status === 201 && far.data.ticket.id !== t.id)

// 3) department filter
const nwList = (await call('GET', '/tickets', officeNw.token)).data
check('NWSDB admin sees no RDA tickets', nwList.every((x) => x.department_id === 'NWSDB'))
check('NWSDB admin cannot open RDA ticket', (await call('GET', `/tickets/${t.id}`, officeNw.token)).status === 404)
check('citizen cannot call office endpoints', (await call('PATCH', `/tickets/${t.id}/assign`, citizen.token, {})).status === 403)

// 4) assign
const asg = await call('PATCH', `/tickets/${t.id}/assign`, office.token, { engineerId: engineer.user.id })
check('office admin assigns to engineer', asg.status === 200 && asg.data.status === 'Assigned' && asg.data.engineer_name === 'Sunil Perera')
const mine = (await call('GET', '/tickets', engineer.token)).data
check('engineer sees only assigned tickets', mine.some((x) => x.id === t.id) && mine.every((x) => x.assigned_engineer_id === engineer.user.id))

// 5) engineer starts and submits proof (GPS far away -> check fails, then near)
check('engineer starts work', (await call('PATCH', `/tickets/${t.id}/status`, engineer.token)).data.status === 'In progress')
const p1 = await call('POST', `/tickets/${t.id}/proof`, engineer.token, form({ lat: 7.5, lng: 80.5, notes: 'far away' }))
check('proof submitted, GPS check fails when far', p1.status === 201 && p1.data.gpsOk === false)
const rej = await call('POST', `/tickets/${t.id}/verify`, office.token, { approve: false, reason: 'Location does not match' })
check('office rejects proof, ticket goes back to In progress', rej.data.status === 'In progress')
const p2 = await call('POST', `/tickets/${t.id}/proof`, engineer.token, form({ lat: 6.9100, lng: 79.9300 }))
check('second proof passes GPS check', p2.data.gpsOk === true)
const ok = await call('POST', `/tickets/${t.id}/verify`, office.token, { approve: true })
check('office approves, ticket Resolved', ok.data.status === 'Resolved' && ok.data.resolved_at)

// 6) citizen sees notifications and a full timeline
const notes = (await call('GET', '/notifications', citizen.token)).data
check('citizen got notifications', notes.items.length >= 2, `(${notes.items.map((n) => n.title).join(' | ')})`)
const detail = (await call('GET', `/tickets/${t.id}`, citizen.token)).data
check('timeline has all steps', detail.timeline.length >= 6, `(${detail.timeline.map((e) => e.title).join(' > ')})`)

// 7) public stats and heatmap
const stats = (await call('GET', '/public/stats')).data
check('public stats work without login', stats.totalIssues > 0 && stats.leaderboard.length === 4, `(score ${stats.developmentScore}, rate ${stats.resolutionRate}%)`)
check('heatmap returns points', (await call('GET', '/public/heatmap')).data.length > 0)

// 8) SLA escalation: the seeded garbage ticket is already past its SLA
const esc = await runSlaCheck()
const logged = (await call('GET', '/admin/escalations', admin.token)).data.length
check('SLA job escalates overdue tickets', esc >= 1 || logged >= 1, `(${esc} new, ${logged} total)`)
check('super admin sees escalation and audit log', (await call('GET', '/admin/escalations', admin.token)).data.length >= 1 && (await call('GET', '/admin/audit-logs', admin.token)).data.length >= 2)
check('office admin cannot open admin API', (await call('GET', '/admin/users', office.token)).status === 403)

await pool.end()
console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll checks passed')
process.exit(failed ? 1 : 0)
