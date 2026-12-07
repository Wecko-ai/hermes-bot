import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import fc from 'fast-check'
import { afterAll, describe, expect, it } from 'vitest'
import { PROP_RUNS, propParams } from '../../tests/prop-config.mjs'
import { createProviderQuotaStore } from './provider-quota.mjs'

// Each run writes a temp table and log, so these suites use a twenty-fifth of the shared run count (40 in CI).
const params = () => propParams({ numRuns: Math.max(40, Math.floor(PROP_RUNS / 25)) })

const roots = []
afterAll(async () => {
  await Promise.all(roots.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

const START = Date.parse('2026-11-23T12:00:00.000Z')
// Providers with different shapes: no limit, daily cap (20), per-minute cap (40), weekly window.
const OPTIONS = [
  { provider: 'cursor', model: 'gpt' },
  { provider: 'sambanova', model: 'gemma' },
  { provider: 'nvidia', model: 'small' },
  { provider: 'kimi-coding', model: 'k3.1-pro' },
]
const pickOpts = (o) => ({ table: {}, provider: o.provider, model: o.model, fullId: `${o.provider}/${o.model}`, mode: 'auto', label: '', reason: 'test', tokensIn: 0, tokensOut: 0, fallbackFrom: null })

const idx = fc.integer({ min: 0, max: OPTIONS.length - 1 })
const event = fc.oneof(
  fc.record({ kind: fc.constant('reserve'), i: idx }),
  fc.record({ kind: fc.constant('use'), i: idx }),
  fc.record({ kind: fc.constant('limit'), i: idx, retry: fc.integer({ min: 5, max: 7200 }) }),
  fc.record({ kind: fc.constant('wait'), seconds: fc.integer({ min: 1, max: 3 * 86400 }) }),
)
const events = fc.array(event, { minLength: 1, maxLength: 12 })

async function freshStore() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'quota-prop-'))
  roots.push(dir)
  const clock = { now: START }
  const store = createProviderQuotaStore(dir, { now: () => new Date(clock.now), host: 'host-a' })
  return { store, clock, dir }
}

describe('provider quota properties', () => {
  it('counters are never negative after any event sequence', async () => {
    // Guards e12363e, 38757c7, a75cbbc: remaining quota must never go below zero.
    await fc.assert(fc.asyncProperty(events, async (list) => {
      const { store, clock } = await freshStore()
      for (const ev of list) {
        if (ev.kind === 'wait') clock.now += ev.seconds * 1000
        else if (ev.kind === 'reserve') await store.reserve(pickOpts(OPTIONS[ev.i]))
        else if (ev.kind === 'use') await store.recordUse({ ...pickOpts(OPTIONS[ev.i]), fullId: `${OPTIONS[ev.i].provider}/${OPTIONS[ev.i].model}-${clock.now}` })
        else await store.noteErrors({ table: {}, errors: [{ ...OPTIONS[ev.i], status: 429, message: 'rate limit', headers: { 'retry-after': String(ev.retry) } }] })
      }
      const file = JSON.parse(await fs.readFile(store.file, 'utf8').catch(() => '{"providers":{}}'))
      for (const record of Object.values(file.providers)) {
        for (const key of ['used', 'dayUsed', 'requestsTotal']) {
          if (typeof record[key] === 'number') expect(record[key]).toBeGreaterThanOrEqual(0)
        }
      }
    }), params())
  })

  it('a provider that reported a 429 stays blocked until its reset time, and is available after it', async () => {
    // Guards e12363e, 38757c7, a75cbbc: an exhausted provider comes back only after its reset.
    await fc.assert(fc.asyncProperty(idx, fc.integer({ min: 5, max: 7200 }), fc.integer({ min: 0, max: 7200 }), async (i, retry, elapsed) => {
      const { store, clock } = await freshStore()
      const option = OPTIONS[i]
      await store.noteErrors({ table: {}, errors: [{ ...option, status: 429, message: 'rate limit', headers: { 'retry-after': String(retry) } }] })
      clock.now = START + elapsed * 1000
      const view = await store.snapshot()
      const blocked = store.blocked(view, {}, option, 0)
      if (elapsed < retry) expect(blocked).toBe(true)
      // After the reset only provider-level windows (per-minute, daily, weekly) may still block; an unlimited provider is free again.
      if (elapsed > retry && option.provider === 'cursor') expect(blocked).toBe(false)
    }), params())
  })

  it('a blocked provider cannot be reserved, and a reservation never succeeds while blocked', async () => {
    // Guards e12363e, 38757c7, a75cbbc: choosing never returns an exhausted provider.
    await fc.assert(fc.asyncProperty(events, idx, async (list, probe) => {
      const { store, clock } = await freshStore()
      for (const ev of list) {
        if (ev.kind === 'wait') clock.now += ev.seconds * 1000
        else if (ev.kind === 'reserve') await store.reserve(pickOpts(OPTIONS[ev.i]))
        else if (ev.kind === 'use') await store.recordUse(pickOpts(OPTIONS[ev.i]))
        else await store.noteErrors({ table: {}, errors: [{ ...OPTIONS[ev.i], status: 429, message: 'rate limit', headers: { 'retry-after': String(ev.retry) } }] })
      }
      const option = OPTIONS[probe]
      const view = await store.snapshot()
      const blocked = store.blocked(view, {}, option, 0)
      const reserved = await store.reserve(pickOpts(option))
      if (blocked) expect(reserved).toBe(false)
    }), params())
  })

  it('an unlimited provider stays available while a limited one is exhausted', async () => {
    // Guards a75cbbc: one exhausted provider never blocks a healthy alternative.
    await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 3 }), async (i) => {
      const { store } = await freshStore()
      await store.noteErrors({ table: {}, errors: [{ ...OPTIONS[i], status: 402, message: 'quota exceeded' }] })
      const view = await store.snapshot()
      expect(store.blocked(view, {}, OPTIONS[i], 0)).toBe(true)
      expect(store.blocked(view, {}, OPTIONS[0], 0)).toBe(false)
    }), params())
  })
})
