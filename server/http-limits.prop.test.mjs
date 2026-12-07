import { Readable, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { propParams } from '../tests/prop-config.mjs'
import {
  contentRangeTotal,
  createByteCap,
  forwardRequestHeaders,
  isApiPath,
  readCappedText,
  relayLimitStatus,
} from './http-limits.mjs'

const chunksArb = fc.array(fc.string({ unit: 'grapheme-ascii', minLength: 1, maxLength: 12 }), { maxLength: 12 })
const capArb = fc.integer({ min: 0, max: 60 })
const total = (chunks) => chunks.reduce((n, c) => n + Buffer.byteLength(c), 0)

describe('byte caps', () => {
  it('createByteCap never lets more than the cap through, and passes everything under it', async () => {
    // Guards Inv. 22 / 610ba09: a stream with no content-length is cut once it passes the cap.
    await fc.assert(
      fc.asyncProperty(chunksArb, capArb, async (chunks, cap) => {
        const passed = []
        const sink = new Writable({ write(chunk, _e, cb) { passed.push(Buffer.from(chunk)); cb() } })
        let error = null
        try {
          await pipeline(Readable.from(chunks.map((c) => Buffer.from(c))), createByteCap(cap), sink)
        } catch (e) {
          error = e
        }
        const sent = Buffer.concat(passed).length
        expect(sent).toBeLessThanOrEqual(cap)
        if (total(chunks) <= cap) {
          expect(error).toBeNull()
          expect(Buffer.concat(passed).toString()).toBe(chunks.join(''))
        } else {
          expect(error).toMatchObject({ code: 'ERR_DOCUMENT_TOO_LARGE' })
        }
      }),
      propParams(),
    )
  })

  it('an infinite cap passes any stream untouched', async () => {
    // Guards Inv. 22: uncapped relays (audio, video, pdf) are not truncated.
    await fc.assert(
      fc.asyncProperty(chunksArb, async (chunks) => {
        const passed = []
        const sink = new Writable({ write(chunk, _e, cb) { passed.push(Buffer.from(chunk)); cb() } })
        await pipeline(Readable.from(chunks.map((c) => Buffer.from(c))), createByteCap(Infinity), sink)
        expect(Buffer.concat(passed).toString()).toBe(chunks.join(''))
      }),
      propParams(),
    )
  })

  it('readCappedText returns the exact text under the cap and throws a 502 over it', async () => {
    // Guards Inv. 22 / 610ba09: an upstream body over the cap never comes back as text.
    await fc.assert(
      fc.asyncProperty(chunksArb, capArb, async (chunks, cap) => {
        const encoder = new TextEncoder()
        const body = new ReadableStream({
          start(controller) {
            for (const c of chunks) controller.enqueue(encoder.encode(c))
            controller.close()
          },
        })
        const upstream = new Response(body)
        if (total(chunks) <= cap) {
          await expect(readCappedText(upstream, cap)).resolves.toBe(chunks.join(''))
        } else {
          await expect(readCappedText(upstream, cap)).rejects.toMatchObject({ message: 'upstream_too_large', status: 502 })
        }
      }),
      propParams(),
    )
  })

  it('a declared length over the cap is refused whatever the body', async () => {
    // Guards Inv. 22 / 610ba09: content-length is checked before reading.
    await fc.assert(
      fc.asyncProperty(capArb, fc.integer({ min: 1, max: 1000 }), async (cap, extra) => {
        const upstream = new Response('x', { headers: { 'content-length': String(cap + extra) } })
        await expect(readCappedText(upstream, cap)).rejects.toMatchObject({ status: 502 })
      }),
      propParams(),
    )
  })

  it('relayLimitStatus answers 413 exactly when a declared length or a 206 total passes the cap', () => {
    // Guards Inv. 22 / 610ba09: a ranged response cannot hide a large file.
    const hdr = (entries) => ({ get: (name) => entries[name.toLowerCase()] ?? null })
    fc.assert(
      fc.property(capArb, fc.integer({ min: 0, max: 120 }), fc.integer({ min: 0, max: 120 }), (cap, length, size) => {
        expect(relayLimitStatus(200, hdr({ 'content-length': String(length) }), cap)).toBe(length > cap ? 413 : 0)
        const status = relayLimitStatus(206, hdr({ 'content-range': `bytes 0-1/${size}` }), cap)
        expect(status).toBe(size > cap ? 413 : 0)
        expect(contentRangeTotal(`bytes 0-1/${size}`)).toBe(size)
        expect(relayLimitStatus(200, hdr({ 'content-length': String(length) }), Infinity)).toBe(0)
      }),
      propParams(),
    )
  })
})

describe('request headers and paths', () => {
  const nameArb = fc.constantFrom(
    'cookie', 'authorization', 'proxy-authorization', 'connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'te',
    'trailer', 'host', 'x-api-key', 'range', 'if-range', 'if-none-match', 'if-modified-since', 'accept-encoding', 'user-agent',
  )
  const valueArb = fc.oneof(fc.string({ maxLength: 20 }), fc.string({ minLength: 190, maxLength: 230 }), fc.constant(undefined))

  it('forwards only conditional (and range on request) headers, never credentials or hop-by-hop headers', () => {
    // Guards Inv. 22 / 610ba09: the whitelist is the only way headers reach the upstream.
    fc.assert(
      fc.property(fc.dictionary(nameArb, valueArb), fc.boolean(), (incoming, forwardRange) => {
        const out = forwardRequestHeaders(incoming, { forwardRange })
        const allowed = new Set(['accept-encoding', 'if-none-match', 'if-modified-since', ...(forwardRange ? ['range', 'if-range'] : [])])
        expect(out['accept-encoding']).toBe('identity')
        for (const [name, value] of Object.entries(out)) {
          expect(allowed.has(name)).toBe(true)
          if (name !== 'accept-encoding') {
            expect(value).toBe(incoming[name])
            expect(value.length).toBeLessThanOrEqual(200)
          }
        }
        for (const banned of ['cookie', 'authorization', 'proxy-authorization', 'connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'te', 'host']) {
          expect(out).not.toHaveProperty(banned)
        }
      }),
      propParams(),
    )
  })

  it('isApiPath is true exactly for /api and anything under /api/', () => {
    // Guards Inv. 22: unknown /api/* paths are API (404 JSON), never the single-page fallback; /apix is not API.
    const segment = fc.constantFrom('', 'a', 'x/y', 'document', '..', '%2e')
    fc.assert(
      fc.property(segment, (s) => {
        expect(isApiPath(`/api/${s}`)).toBe(true)
        expect(isApiPath('/api')).toBe(true)
        expect(isApiPath(`/apix${s}`)).toBe(false)
        expect(isApiPath(`/x/api/${s}`)).toBe(false)
        expect(isApiPath(`/${s}`)).toBe(s === 'api')
      }),
      propParams(),
    )
  })
})
