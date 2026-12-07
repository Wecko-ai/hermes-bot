import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { propParams } from '../tests/prop-config.mjs'
import {
  GAUGE_MAX, GAUGE_MIN, HERMES_DEFAULT_THRESHOLD, MAX_PROFILES, PROFILE_SLUG, SAFETY_NET_THRESHOLD,
  compressionBody, compressionFrom, gaugeFrom, planProfile, profilesFrom,
} from './compaction.mjs'

const ratio = fc.integer({ min: 1, max: 100 }).map((n) => n / 100)
const tokens = fc.integer({ min: 1, max: 2_000_000 })
// A profile's current values: any mix of set / unset, including the safety net itself.
const pair = fc.record({
  threshold: fc.oneof(ratio, fc.constant(null), fc.constant(SAFETY_NET_THRESHOLD)),
  threshold_tokens: fc.oneof(tokens, fc.constant(null)),
})
const slug = fc.constantFrom('orion', 'iris', 'nova', 'vega', 'sage')
const mode = fc.constantFrom('auto', 'manual')
const previous = fc.oneof(
  fc.constant(null),
  fc.record({
    mode,
    snapshot: fc.dictionary(slug, pair, { maxKeys: 5 }),
  }),
)
const isRatio = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1

describe('compaction plan properties', () => {
  it('never plans a write with a null or undefined threshold', () => {
    // Guards Inv. 32 at the plan level: Hermes crashes on threshold null.
    fc.assert(fc.property(mode, previous, slug, pair, (m, prev, s, current) => {
      const plan = planProfile({ mode: m, previous: prev, slug: s, current })
      if (plan.write) {
        expect(plan.write.threshold).not.toBeNull()
        expect(plan.write.threshold).not.toBeUndefined()
        expect(isRatio(plan.write.threshold)).toBe(true)
      }
    }), propParams())
  })

  it('manual mode always writes the safety net, with no token cap', () => {
    // Guards commits 01907cf, 4a35810: manual keeps Hermes on a safety net while the app enforces the gauge.
    fc.assert(fc.property(previous, slug, pair, (prev, s, current) => {
      const plan = planProfile({ mode: 'manual', previous: prev, slug: s, current })
      expect(plan.write).toEqual({ threshold: SAFETY_NET_THRESHOLD, threshold_tokens: null })
    }), propParams())
  })

  it('manual re-saves keep the first snapshot, never recording the safety net over it', () => {
    // Guards commits 01907cf, 4a35810: the snapshot taken before the first manual write survives later saves.
    fc.assert(fc.property(pair, fc.integer({ min: 1, max: 5 }), slug, (original, saves, s) => {
      let kept = null
      let current = original
      for (let i = 0; i < saves; i += 1) {
        const plan = planProfile({ mode: 'manual', previous: kept ? { mode: 'manual', snapshot: { [s]: kept } } : null, slug: s, current })
        if (plan.snapshot) kept = plan.snapshot
        current = plan.write
      }
      const onNet = original.threshold === SAFETY_NET_THRESHOLD && original.threshold_tokens === null
      if (onNet) expect(kept).toBeNull()
      else expect(kept).toEqual(original)
    }), propParams())
  })

  it('an existing snapshot entry is returned unchanged by a manual save', () => {
    // Guards commits 01907cf, 4a35810.
    fc.assert(fc.property(pair, pair, slug, (entry, current, s) => {
      const plan = planProfile({ mode: 'manual', previous: { mode: 'manual', snapshot: { [s]: entry } }, slug: s, current })
      expect(plan.snapshot).toEqual(entry)
    }), propParams())
  })

  it('auto mode writes nothing without a snapshot or a manual history, and restores the snapshot otherwise', () => {
    // Guards commits 01907cf, 4a35810: auto never writes by itself; it only undoes a manual save.
    fc.assert(fc.property(previous, slug, pair, (prev, s, current) => {
      const plan = planProfile({ mode: 'auto', previous: prev, slug: s, current })
      expect(plan.snapshot).toBeNull()
      const entry = prev?.snapshot?.[s] ?? null
      if (entry) {
        expect(plan.write).toEqual({ threshold: entry.threshold ?? HERMES_DEFAULT_THRESHOLD, threshold_tokens: entry.threshold_tokens })
      } else if (prev?.mode === 'manual') {
        expect(plan.write).toEqual({ threshold: HERMES_DEFAULT_THRESHOLD, threshold_tokens: null })
      } else {
        expect(plan.write).toBeNull()
      }
    }), propParams())
  })
})

describe('compaction validation properties', () => {
  it('gaugeFrom is null or a two-decimal number inside the bounds, never NaN', () => {
    // Guards 01907cf: the gauge is kept between 10 % and 100 %.
    const anything = fc.oneof(fc.double({ noNaN: false }), fc.integer(), fc.string(), fc.constant(null), fc.constant(undefined), fc.boolean())
    fc.assert(fc.property(anything, (value) => {
      const out = gaugeFrom(value)
      if (out === null) return
      expect(Number.isNaN(out)).toBe(false)
      expect(out).toBeGreaterThanOrEqual(GAUGE_MIN)
      expect(out).toBeLessThanOrEqual(GAUGE_MAX)
      expect(Math.round(out * 100) / 100).toBe(out)
      expect(gaugeFrom(out)).toBe(out)
    }), propParams())
  })

  it('gaugeFrom accepts every two-decimal value inside the bounds', () => {
    // Guards 01907cf.
    fc.assert(fc.property(fc.integer({ min: 10, max: 100 }), (n) => {
      expect(gaugeFrom(n / 100)).toBe(n / 100)
    }), propParams())
  })

  it('profilesFrom returns unique valid names within the bound', () => {
    // Guards 4a35810: the page only ever names profiles; bad or repeated names are dropped.
    const name = fc.oneof(slug, fc.constantFrom('default', '../x', 'A b', '', 'X'), fc.string({ maxLength: 6 }), fc.integer())
    fc.assert(fc.property(fc.oneof(fc.array(name, { maxLength: 40 }), fc.string(), fc.constant(null)), (input) => {
      const out = profilesFrom(input)
      expect(new Set(out).size).toBe(out.length)
      expect(out.length).toBeLessThanOrEqual(MAX_PROFILES)
      for (const n of out) expect(PROFILE_SLUG.test(n)).toBe(true)
      if (Array.isArray(input)) for (const n of input) if (typeof n === 'string' && PROFILE_SLUG.test(n)) expect(out).toContain(n)
    }), propParams())
  })

  it('compressionFrom round-trips valid ratios and token caps, and nulls the rest', () => {
    // Guards 4a35810: snapshot entries keep valid values exactly.
    fc.assert(fc.property(pair, (value) => {
      const out = compressionFrom(value)
      expect(out).toEqual(value)
      expect(compressionFrom(out)).toEqual(out)
    }), propParams())
    fc.assert(fc.property(fc.anything(), fc.anything(), (threshold, cap) => {
      const out = compressionFrom({ threshold, threshold_tokens: cap })
      expect(out.threshold === null || isRatio(out.threshold)).toBe(true)
      expect(out.threshold_tokens === null || (Number.isInteger(out.threshold_tokens) && out.threshold_tokens > 0)).toBe(true)
    }), propParams())
  })

  it('Inv-32: compressionBody rejects null, non-ratio thresholds and invalid token caps', () => {
    const badThreshold = fc.oneof(
      fc.constant(null), fc.constant(undefined), fc.constant(0), fc.constant(-0.1),
      fc.constant(1.01), fc.constant(NaN), fc.constant(Infinity), fc.string(),
    )
    fc.assert(fc.property(badThreshold, fc.oneof(tokens, fc.constant(null)), (threshold, cap) => {
      expect(() => compressionBody({ threshold, threshold_tokens: cap })).toThrow(RangeError)
    }), propParams())
    const badCap = fc.oneof(fc.constant(undefined), fc.constant(0), fc.constant(-5), fc.constant(1.5), fc.constant(1e9), fc.string())
    fc.assert(fc.property(ratio, badCap, (threshold, cap) => {
      expect(() => compressionBody({ threshold, threshold_tokens: cap })).toThrow(RangeError)
    }), propParams())
  })
})
