import express from 'express'
import cors from 'cors'
import { config } from './config.js'
import { UPLOAD_DIR } from './services/storage.js'
import { errorHandler } from './middleware/auth.js'
import auth from './routes/auth.js'
import tickets from './routes/tickets.js'
import crews from './routes/crews.js'
import notifications from './routes/notifications.js'
import publicRoutes from './routes/public.js'
import admin from './routes/admin.js'

export const app = express()
app.use(cors({ origin: config.clientOrigin }))
app.use(express.json())
app.use('/uploads', express.static(UPLOAD_DIR))

app.get('/api/health', (_req, res) => res.json({ ok: true }))
app.use('/api/auth', auth)
app.use('/api/tickets', tickets)
app.use('/api/crews', crews)
app.use('/api/notifications', notifications)
app.use('/api/public', publicRoutes)
app.use('/api/admin', admin)

app.use((_req, res) => res.status(404).json({ error: 'Not found' }))
app.use(errorHandler)
