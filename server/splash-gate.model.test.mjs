import http from 'node:http'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createSplashGate } from './splash-gate.mjs'

function makeControlledUpstream() {
  const active = []
  const server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      active.push({ url: req.url, lane: req.headers['x-splash-priority'] || 'P2', res })
    })
  })
  return {
    active,
    start: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port))),
    finishNext(code = 200) {
      const item = active.shift()
      if (!item) return false
      if (!item.res.writableEnded && !item.res.destroyed) {
        item.res.writeHead(code, { 'content-type': 'application/json' })
        item.res.end(JSON.stringify({ ok: true }))
      }
      return true
    },
    finishAll() {
      while (active.length) this.finishNext()
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  }
}

function waitUntil(predicate, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const start = Date.now()
    const check = () => {
      if (predicate()) return resolve()
      if (Date.now() - start > timeoutMs) return reject(new Error('waitUntil timed out'))
      setTimeout(check, 5)
    }
    check()
  })
}

function sendJob(port, lane, id) {
  let reqRef = null
  const promise = new Promise((resolve) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: `/v1/chat?id=${id}`,
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-splash-priority': lane },
    }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }))
      res.on('error', () => resolve({ status: 'aborted' }))
    })
    req.on('error', () => resolve({ status: 'aborted' }))
    reqRef = req
    req.write(JSON.stringify({ id }))
    req.end()
  })
  return { promise, abort: () => reqRef?.destroy() }
}

describe('splash-gate bounded model (Inv. 37)', () => {
  let upstream
  let upstreamPort
  let gate
  let gatePort

  beforeEach(async () => {
    upstream = makeControlledUpstream()
    upstreamPort = await upstream.start()
  })

  afterEach(async () => {
    upstream.finishAll()
    if (gate) await gate.close()
    await upstream.close()
  })

  it('drops disconnected queued jobs before dispatching across <= 3 concurrent jobs', async () => {
    gate = createSplashGate({
      port: 0,
      host: '127.0.0.1',
      targetHost: '127.0.0.1',
      targetPort: upstreamPort,
      memoryPressureProvider: () => 0.1,
      p0TimeoutMs: 5000,
      backgroundWaitTimeoutMs: 5000,
    })
    await gate.start()
    gatePort = gate.server.address().port

    // Scenario 1: Job 1 (P2) runs; Job 2 (P0) and Job 3 (P1) queue; Job 2 disconnects before dispatch.
    const j1 = sendJob(gatePort, 'P2', 'j1')
    await waitUntil(() => upstream.active.length === 1)
    expect(gate.status().busy).toBe(1)

    const j2 = sendJob(gatePort, 'P0', 'j2')
    const j3 = sendJob(gatePort, 'P1', 'j3')
    await waitUntil(() => gate.status().queueTotal === 2)

    // Client j2 disconnects while queued; dead job must be purged and never dispatched to upstream.
    j2.abort()
    await j2.promise
    await waitUntil(() => gate.status().queueTotal === 1)

    // Finish j1 -> only j3 (live) must reach upstream, never dead j2.
    upstream.finishNext()
    await j1.promise
    await waitUntil(() => upstream.active.length === 1)
    expect(upstream.active[0].url).toBe('/v1/chat?id=j3')
    expect(gate.status().counts.P0).toBe(0)

    upstream.finishNext()
    expect((await j3.promise).status).toBe(200)
    await waitUntil(() => gate.status().busy === 0 && gate.status().queueTotal === 0)
  })

  it('drops timed-out queued jobs before picking the next one', async () => {
    gate = createSplashGate({
      port: 0,
      host: '127.0.0.1',
      targetHost: '127.0.0.1',
      targetPort: upstreamPort,
      memoryPressureProvider: () => 0.1,
      p0TimeoutMs: 40,
      backgroundWaitTimeoutMs: 5000,
    })
    await gate.start()
    gatePort = gate.server.address().port

    const holder = sendJob(gatePort, 'P2', 'hold')
    await waitUntil(() => upstream.active.length === 1)

    const expiredP0 = sendJob(gatePort, 'P0', 'expired-p0')
    const liveP1 = sendJob(gatePort, 'P1', 'live-p1')

    const expiredRes = await expiredP0.promise
    expect(expiredRes.status).toBe(503)
    expect(JSON.parse(expiredRes.body).error).toBe('fail_open_timeout')

    upstream.finishNext()
    await holder.promise
    await waitUntil(() => upstream.active.length === 1)
    expect(upstream.active[0].url).toBe('/v1/chat?id=live-p1')

    upstream.finishNext()
    expect((await liveP1.promise).status).toBe(200)
    await waitUntil(() => gate.status().busy === 0 && gate.status().queueTotal === 0)
  })
})
