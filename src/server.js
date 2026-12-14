import http from 'node:http'
import { app } from './app.js'
import { config } from './config.js'
import { initSocket } from './socket.js'
import { startSlaJob } from './jobs/slaJob.js'

const server = http.createServer(app)
initSocket(server)
startSlaJob()
server.listen(config.port, () => console.log(`CityFix API on http://localhost:${config.port}`))
