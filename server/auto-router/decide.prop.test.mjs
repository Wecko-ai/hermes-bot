import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import fc from 'fast-check'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PROP_RUNS, propParams } from '../../tests/prop-config.mjs'
import { createAutoRouter } from './decide.mjs'

// Each run writes a temp table and log, so these suites use a twenty-fifth of the shared run count (40 in CI).
const params = () => propParams({ numRuns: Math.max(40, Math.floor(PROP_RUNS / 25)) })

const PROVIDERS = [
  { provider: 'cursor', model: 'cursor/grok-4.7' },
  { provider: 'gemini', model: 'gemini-3.8-flash' },
  { provider: 'sambanova', model: 'gemma-4-31B-it' },
  { provider: 'kimi-coding', model: 'k3.1-pro' },
]
const table = { models: Object.fromEntries(PROVIDERS.map((p, i) => [
  p.provider === 'cursor' ? 'cursor/cursor/grok-4.7' : `${p.provider}/${p.model}`,
  { quality: { coding: 0.9 - i * 0.05, quick: 0.9 - i * 0.05, writing: 0.8, other: 0.8, research: 0.8 }, costPerMToken: { in: 0, out: 0 }, baselineLatencyMs: 1000 + i * 100 },
])) }

// Provider states: healthy and unknown leave the store untouched, the others record an upstream error.
const HINTS = {
  'rate-limited': (p) => ({ provider: p.provider, model: p.model, status: 429, message: 'rate limit', headers: { 'Retry-After': '3000' } }),
  exhausted: (p) => ({ provider: p.provider, model: p.model, status: 402, message: 'quota exceeded' }),
}
const state = fc.constantFrom('healthy', 'unknown', 'rate-limited', 'exhausted')
const states = fc.array(state, { minLength: PROVIDERS.length, maxLength: PROVIDERS.length })
const message = fc.oneof(
  fc.constantFrom('hi', 'Fix the bug in server/index.mjs', 'Summarize this note', 'Write a short poem'),
  fc.string({ maxLength: 40 }),
)
const bot = fc.constantFrom('', 'orion', 'iris', 'nova')
const dailyTokens = fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 5_000_000 }))

const roots = []
let tablePath
beforeAll(async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'auto-decide-prop-'))
  roots.push(dir)
  tablePath = path.join(dir, 'table.json')
  await fs.writeFile(tablePath, JSON.stringify(table))
})
afterAll(async () => {
  await Promise.all(roots.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

async function setup(list) {
  const logDir = await fs.mkdtemp(path.join(os.tmpdir(), 'auto-decide-prop-run-'))
  roots.push(logDir)
  const router = createAutoRouter({ tablePath, logDir, subscriptions: PROVIDERS.map((p) => p.provider) })
  const hints = list.flatMap((s, i) => (HINTS[s] ? [HINTS[s](PROVIDERS[i])] : []))
  if (hints.length) await router.recordLoggedUsage({ mode: 'auto', chosen: 'x/y', fallbacks: [] }, hints)
  return router
}

describe('auto-router decide properties', () => {
  it('always answers with a model or an explicit error, never throws', async () => {
    // Guards e12363e, 38757c7, a75cbbc: a send is never dropped; the decision is a model or a named error.
    await fc.assert(fc.asyncProperty(states, message, bot, dailyTokens, fc.boolean(), async (list, text, botId, daily, interactive) => {
      const router = await setup(list)
      const result = await router.decide({ text, bot: botId, dailyTokens: daily, interactive, models: PROVIDERS })
      expect(result && typeof result).toBe('object')
      if (result.ok) {
        expect(typeof result.chosen).toBe('string')
        expect(result.chosen.length).toBeGreaterThan(0)
        expect(typeof result.provider).toBe('string')
        expect(typeof result.model).toBe('string')
      } else {
        expect(typeof result.error).toBe('string')
        expect(result.error.length).toBeGreaterThan(0)
      }
    }), params())
  })

  it('never picks an exhausted or rate-limited provider when a usable one exists', async () => {
    // Guards e12363e, 38757c7, a75cbbc: skipped providers stay skipped; with a usable alternative the send goes through.
    await fc.assert(fc.asyncProperty(states, message, async (list, text) => {
      const router = await setup(list)
      const result = await router.decide({ text, models: PROVIDERS })
      const usable = PROVIDERS.filter((_, i) => list[i] === 'healthy' || list[i] === 'unknown')
      if (usable.length) {
        expect(result.ok).toBe(true)
        expect(usable.map((p) => p.provider)).toContain(result.provider)
      } else {
        expect(result.ok).toBe(false)
        expect(result.error).toBe('quota_exhausted')
      }
    }), params())
  })

  it('a transient exclusion list is honoured while another provider stays available', async () => {
    // Guards 38757c7: excluded providers are skipped for the turn only.
    await fc.assert(fc.asyncProperty(fc.subarray(PROVIDERS.map((p) => p.provider), { maxLength: PROVIDERS.length - 1 }), message, async (excluded, text) => {
      const router = await setup(PROVIDERS.map(() => 'healthy'))
      const result = await router.decide({ text, models: PROVIDERS, excludeProviders: excluded })
      expect(result.ok).toBe(true)
      expect(excluded).not.toContain(result.provider)
    }), params())
  })
})
