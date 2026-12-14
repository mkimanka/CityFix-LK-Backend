import { Server } from 'socket.io'
import jwt from 'jsonwebtoken'
import { config } from './config.js'

let io

// Each connected user joins: user:<id>, role:<role>, dept:<department> rooms.
export function initSocket(httpServer) {
  io = new Server(httpServer, { cors: { origin: config.clientOrigin } })
  io.use((socket, next) => {
    try {
      const u = jwt.verify(socket.handshake.auth?.token, config.jwtSecret)
      socket.user = u
      next()
    } catch {
      next(new Error('unauthorized'))
    }
  })
  io.on('connection', (socket) => {
    const u = socket.user
    socket.join(`user:${u.id}`)
    socket.join(`role:${u.role}`)
    if (u.department) socket.join(`dept:${u.department}`)
  })
  return io
}

export const emitTo = (room, event, payload) => io?.to(room).emit(event, payload)
