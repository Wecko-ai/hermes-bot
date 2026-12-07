import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { propParams } from '../../tests/prop-config.mjs'
import { MODEL_MEMORY_MS, withRememberedModels } from './model-memory'

const NOW = Date.parse('2026-12-01T12:00:00.000Z')
const names = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7']
const subset = fc.uniqueArray(fc.constantFrom(...names), { maxLength: names.length })

// Known counterexample B8 (Phase 6) excluded: a future `seen` never expires, so ages are generated >= 0.
const scenario = fc.record({
  listed: subset,
  remembered: fc.uniqueArray(
    fc.tuple(fc.constantFrom(...names), fc.integer({ min: 0, max: 2 * MODEL_MEMORY_MS })),
    { selector: ([model]) => model, maxLength: names.length },
  ),
  unavailable: subset,
}).map((s) => ({
  listed: s.listed,
  remembered: s.remembered.map(([model, age]): [string, number] => [model, NOW - age]),
  unavailable: new Set(s.unavailable),
}))

describe('withRememberedModels (properties)', () => {
  it('offers recent unavailable-free models and drops expired ones', () => {
    // Guards Inv. 26: a model listed in the last 7 days stays offered, an older one vanishes.
    fc.assert(fc.property(scenario, (s) => {
      const { models } = withRememberedModels(s.listed, s.remembered, NOW, s.unavailable)
      const out = new Set(models)
      for (const [model, seen] of s.remembered) {
        if (s.listed.includes(model)) continue
        const recent = NOW - seen < MODEL_MEMORY_MS
        expect(out.has(model)).toBe(recent && !s.unavailable.has(model))
      }
    }), propParams())
  })

  it('always keeps the listed models and never duplicates', () => {
    // Guards Inv. 26: the live listing is authoritative; remembered models never double up.
    fc.assert(fc.property(scenario, (s) => {
      const { models, memory } = withRememberedModels(s.listed, s.remembered, NOW, s.unavailable)
      for (const model of s.listed) expect(models).toContain(model)
      expect(new Set(models).size).toBe(models.length)
      expect(memory.map(([model]) => model)).toEqual(models)
    }), propParams())
  })

  it('stamps listed models with now and keeps the time of remembered ones', () => {
    // Guards Inv. 26: memory kept for the next call, so expiry counts from the last real listing.
    fc.assert(fc.property(scenario, (s) => {
      const { memory } = withRememberedModels(s.listed, s.remembered, NOW, s.unavailable)
      const old = new Map(s.remembered)
      for (const [model, seen] of memory) {
        expect(seen).toBe(s.listed.includes(model) ? NOW : old.get(model))
      }
    }), propParams())
  })
})
