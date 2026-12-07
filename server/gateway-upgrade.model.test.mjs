import { randomBytes } from 'node:crypto'
import http from 'node:http'
import net from 'node:net'
import { describe, expect, it } from 'vitest'
import { WebSocketServer } from 'ws'
import { attachGatewayUpgrade, sameUpgradeSession } from './gateway-upgrade.mjs'

const SESSIONS = [
  null,
  { id: 's1', kind: 'local' },
  { id: 's2', kind: 'local' },
  { id: 's1', kind: 'cookie' },
]

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
}

function close(server) {
  return new Promise((resolve) => server.close(() => resolve()))
}

describe('gateway-upgrade async session model (Inv. 19)', () => {
  it('exhausts sameUpgradeSession across all pairs of session records', () => {
    for (const a of SESSIONS) {
      for (const b of SESSIONS) {
        const expected = (!a && !b) || Boolean(a && b && a.id === b.id && a.kind === b.kind)
        expect(sameUpgradeSession(a, b)).toBe(expected)
      }
    }
  })

  it('refuses upgrade across every await boundary if session changes or drops', async () => {
    // 3 async boundaries in attachGatewayUpgrade: hermesFetch -> mintSocketTicket -> localGateway.connect
    for (const changeAt of ['hermesFetch', 'mintSocketTicket', 'localConnect']) {
      for (const nextSession of SESSIONS) {
        const initial = { id: 's1', kind: 'local' }
        if (nextSession && nextSession.id === initial.id && nextSession.kind === initial.kind) continue

        let currentSession = initial
        let upgraded = false
        let upstreamConnects = 0
        let checkedSockets = []

        const gateway = http.createServer()
        gateway.on('upgrade', (_req, socket) => {
          upstreamConnects += 1
          socket.destroy()
        })
        const gwPort = await listen(gateway)
        const app = http.createServer()
        const wss = new WebSocketServer({ noServer: true, handleProtocols: () => 'hermes-gateway-v1' })
        const appPort = await listen(app)
        const origin = `http://127.0.0.1:${appPort}`

        attachGatewayUpgrade(app, wss, {
          host: '127.0.0.1',
          port: appPort,
          accept: (req) => req.headers.host === `127.0.0.1:${appPort}` && req.headers.origin === origin,
          browserSession: () => currentSession,
          hermesFetch: async () => {
            if (changeAt === 'hermesFetch') currentSession = nextSession
            return { ok: true, status: 200, body: { cancel: async () => {} } }
          },
          mintSocketTicket: async () => {
            if (changeAt === 'mintSocketTicket') currentSession = nextSession
            return 'ticket-1'
          },
          localGateway: {
            socketOrigin: `ws://127.0.0.1:${gwPort}`,
            connect: async () => {
              if (changeAt === 'localConnect') currentSession = nextSession
              const sock = net.connect({ host: '127.0.0.1', port: gwPort })
              checkedSockets.push(sock)
              await new Promise((resolve) => sock.once('connect', resolve))
              return sock
            },
          },
          hermesWsOrigin: `ws://127.0.0.1:${gwPort}`,
          browserOrigin: origin,
          maxPayload: 1024 * 1024,
          onRelay: () => { upgraded = true },
        })

        const client = net.connect({ host: '127.0.0.1', port: appPort })
        const response = await new Promise((resolve) => {
          let buf = ''
          client.on('data', (chunk) => { buf += chunk.toString('utf8') })
          client.on('close', () => resolve(buf))
          client.on('connect', () => {
            client.write([
              'GET /api/ws?profile=default HTTP/1.1',
              `Host: 127.0.0.1:${appPort}`,
              `Origin: ${origin}`,
              'Upgrade: websocket',
              'Connection: Upgrade',
              `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}`,
              'Sec-WebSocket-Version: 13',
              'Sec-WebSocket-Protocol: hermes-gateway-v1',
              '',
              '',
            ].join('\r\n'))
          })
        })

        expect(response.startsWith('HTTP/1.1 401 Unauthorized')).toBe(true)
        expect(upgraded).toBe(false)
        expect(upstreamConnects).toBe(0)
        for (const sock of checkedSockets) expect(sock.destroyed).toBe(true)

        client.destroy()
        wss.close()
        await close(app)
        await close(gateway)
      }
    }
  })
})
