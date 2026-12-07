import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { propParams } from '../../tests/prop-config.mjs'
import { BOT_CARD_KEY, REMOVED_KEY, isRemovedProfile, removeBot, restoreBot, type BotManageClient } from './bot-manage'

// Property tests for removing and restoring a bot card, against an in-memory gateway that implements the
// per-key compare-and-swap of `profiles.configure`.

type Json = Record<string, unknown>

function fakeGateway(name: string, uiMeta: Json) {
  const state = { uiMeta: structuredClone(uiMeta), revisions: {} as Record<string, number> }
  const client: BotManageClient = {
    async request(method, params = {}) {
      if (method === 'profiles.list') return { profiles: [{ name, ui_meta: structuredClone(state.uiMeta), ui_meta_revisions: { ...state.revisions } }] }
      if (method === 'profiles.configure') {
        const patch = (params.ui_meta ?? {}) as Json
        const expected = (params.ui_meta_expected_revisions ?? {}) as Record<string, number>
        const conflicts = Object.keys(expected).filter((key) => (state.revisions[key] ?? 0) !== expected[key])
        if (conflicts.length) return { applied: { ui_meta: false, ui_meta_conflicts: Object.fromEntries(conflicts.map((key) => [key, state.revisions[key] ?? 0])) } }
        for (const [key, value] of Object.entries(patch)) {
          if (value === null) delete state.uiMeta[key]
          else state.uiMeta[key] = structuredClone(value)
          state.revisions[key] = (state.revisions[key] ?? 0) + 1
        }
        return { applied: { ui_meta: true, ui_meta_revisions: { ...state.revisions } } }
      }
      throw new Error(`unexpected ${method}`)
    },
  }
  return { client, state }
}

// A non-null card: known fields plus unknown fields of other apps (they must survive too).
const text = fc.constantFrom('Orion', 'Iris', 'Nova', 'notes', '', 'a b')
const card: fc.Arbitrary<Json> = fc.record({
  title: fc.option(text, { nil: undefined }),
  description: fc.option(text, { nil: undefined }),
  sectionId: fc.option(fc.constantFrom('sec-1', 'sec-2', null), { nil: undefined }),
  sectionName: fc.option(fc.constantFrom('Work', 'Home', null), { nil: undefined }),
  shape: fc.option(fc.constantFrom('circle', 'square'), { nil: undefined }),
  color: fc.option(fc.constantFrom('#112233', '#abcdef'), { nil: undefined }),
  hidden: fc.option(fc.boolean(), { nil: undefined }),
  created: fc.option(fc.integer({ min: 0, max: 2_000_000_000_000 }), { nil: undefined }),
  extra: fc.option(fc.record({ n: fc.integer(), list: fc.array(fc.constantFrom('x', 'y'), { maxLength: 3 }) }), { nil: undefined }),
}, { requiredKeys: [] }).map((value) => JSON.parse(JSON.stringify(value)) as Json)

// Other ui_meta keys owned by other apps.
const others = fc.dictionary(fc.constantFrom('theme', 'pinned', 'notes-app'), fc.oneof(fc.string({ maxLength: 5 }), fc.integer(), fc.boolean()), { maxKeys: 3 })
const NOW = new Date('2026-01-01T00:00:00.000Z')

describe('bot removal properties', () => {
  it('remove then restore gives back the original card exactly', async () => {
    // Guards Inv. 31: Delete is reversible.
    await fc.assert(fc.asyncProperty(card, others, async (original, rest) => {
      const { client, state } = fakeGateway('orion', { ...rest, [BOT_CARD_KEY]: original })
      await removeBot(client, 'orion', NOW)
      expect(isRemovedProfile(state.uiMeta)).toBe(true)
      expect((state.uiMeta[BOT_CARD_KEY] as Json).hidden).toBe(true)
      await restoreBot(client, 'orion')
      expect(state.uiMeta[BOT_CARD_KEY]).toEqual(original)
      expect(isRemovedProfile(state.uiMeta)).toBe(false)
      expect(REMOVED_KEY in state.uiMeta).toBe(false)
      // Keys of other apps are untouched.
      for (const [key, value] of Object.entries(rest)) expect(state.uiMeta[key]).toEqual(value)
    }), propParams())
  })

  it('removing twice keeps the first mark, so one restore still returns the original card', async () => {
    // Guards Inv. 31: a second Delete from a stale window must not overwrite the saved card with the hidden one.
    await fc.assert(fc.asyncProperty(card, fc.integer({ min: 2, max: 4 }), async (original, times) => {
      const { client, state } = fakeGateway('orion', { [BOT_CARD_KEY]: original })
      for (let index = 0; index < times; index += 1) await removeBot(client, 'orion', new Date(NOW.getTime() + index * 1000))
      expect((state.uiMeta[REMOVED_KEY] as Json).card).toEqual(original)
      await restoreBot(client, 'orion')
      expect(state.uiMeta[BOT_CARD_KEY]).toEqual(original)
    }), propParams())
  })

  it('restoring twice is harmless: the second restore only un-hides the card', async () => {
    // Guards Inv. 31: with no removal mark left, restore keeps the card and clears `hidden`.
    await fc.assert(fc.asyncProperty(card, async (original) => {
      const { client, state } = fakeGateway('orion', { [BOT_CARD_KEY]: original })
      await removeBot(client, 'orion', NOW)
      await restoreBot(client, 'orion')
      await restoreBot(client, 'orion')
      expect(state.uiMeta[BOT_CARD_KEY]).toEqual({ ...original, hidden: false })
      expect(isRemovedProfile(state.uiMeta)).toBe(false)
    }), propParams())
  })

  it('removing one profile never touches another profile\'s card', async () => {
    // Guards Inv. 31: state does not leak between bots (`orion` vs `iris`).
    await fc.assert(fc.asyncProperty(card, card, async (first, second) => {
      const orion = fakeGateway('orion', { [BOT_CARD_KEY]: first })
      const iris = fakeGateway('iris', { [BOT_CARD_KEY]: second })
      await removeBot(orion.client, 'orion', NOW)
      expect(iris.state.uiMeta[BOT_CARD_KEY]).toEqual(second)
      await restoreBot(orion.client, 'orion')
      expect(iris.state.uiMeta).toEqual({ [BOT_CARD_KEY]: second })
    }), propParams())
  })

  it('B6: restoreBot preserves existing card fields when removal mark has card: null, and still drops empty marks', async () => {
    await fc.assert(fc.asyncProperty(card.filter((c) => Object.keys(c).some((k) => k !== 'hidden')), async (original) => {
      const { client, state } = fakeGateway('orion', {
        [BOT_CARD_KEY]: { ...original, hidden: true },
        [REMOVED_KEY]: { removed_at: NOW.toISOString(), card: null },
      })
      await restoreBot(client, 'orion')
      expect(state.uiMeta[BOT_CARD_KEY]).toEqual({ ...original, hidden: false })
      expect(REMOVED_KEY in state.uiMeta).toBe(false)
    }), propParams())

    const empty = fakeGateway('orion', {
      [BOT_CARD_KEY]: { hidden: true },
      [REMOVED_KEY]: { removed_at: NOW.toISOString(), card: null },
    })
    await restoreBot(empty.client, 'orion')
    expect(empty.state.uiMeta).toEqual({})
  })
})
