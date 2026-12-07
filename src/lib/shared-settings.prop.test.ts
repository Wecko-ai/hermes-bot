import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { propParams } from '../../tests/prop-config.mjs'
import { mergeHiddenModels } from './shared-settings'

const keys = ['a/m1', 'a/m2', 'a/m3', 'b/m1', 'b/m2', 'c/m1', 'c/m2', 'd/m1']
const subset = fc.uniqueArray(fc.constantFrom(...keys), { maxLength: keys.length })

/** base = list the editor started from; theirs = another window's change; ours = this window's change. */
const scenario = fc.record({
  base: subset,
  theirRemovals: subset,
  theirAdds: subset,
  ourRemovals: subset,
  ourAdds: subset,
}).map((s) => {
  const base = s.base
  const inBase = new Set(base)
  const theirRemoved = new Set(s.theirRemovals.filter((k) => inBase.has(k)))
  const theirAdded = s.theirAdds.filter((k) => !inBase.has(k))
  const ourRemoved = new Set(s.ourRemovals.filter((k) => inBase.has(k)))
  const ourAdded = s.ourAdds.filter((k) => !inBase.has(k))
  const remote = [...base.filter((k) => !theirRemoved.has(k)), ...theirAdded]
  const draft = [...base.filter((k) => !ourRemoved.has(k)), ...ourAdded]
  return { base, remote, draft, theirRemoved, theirAdded, ourRemoved, ourAdded }
})

describe('mergeHiddenModels (properties)', () => {
  it('keeps what another window added or removed, and applies this window\'s own changes', () => {
    // Guards d469bc2 / Inv. 25: a save never overwrites a change made elsewhere since the editor opened.
    fc.assert(fc.property(scenario, (s) => {
      const result = new Set(mergeHiddenModels(s.remote, s.base, s.draft))
      const expected = new Set([...s.remote.filter((k) => !s.ourRemoved.has(k)), ...s.ourAdded])
      expect(result).toEqual(expected)
      for (const k of s.theirAdded) if (!s.ourRemoved.has(k)) expect(result.has(k)).toBe(true)
      for (const k of s.theirRemoved) expect(result.has(k)).toBe(false)
      for (const k of s.ourAdded) expect(result.has(k)).toBe(true)
      for (const k of s.ourRemoved) expect(result.has(k)).toBe(false)
    }), propParams())
  })

  it('never returns duplicates', () => {
    // Guards d469bc2 / Inv. 25: a key added by both windows appears once.
    fc.assert(fc.property(scenario, (s) => {
      const out = mergeHiddenModels(s.remote, s.base, s.draft)
      expect(new Set(out).size).toBe(out.length)
    }), propParams())
  })

  it('is the identity on the remote list when this window changed nothing', () => {
    // Guards Inv. 25: an untouched editor never rewrites the shared list.
    fc.assert(fc.property(scenario, (s) => {
      expect(mergeHiddenModels(s.remote, s.base, s.base)).toEqual(s.remote)
    }), propParams())
  })
})
