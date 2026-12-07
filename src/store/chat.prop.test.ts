import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { ChatMessage } from '../types'
import type { ActiveChat } from '../lib/hermes'
import { propParams } from '../../tests/prop-config.mjs'
import { resolveSyncedMessages, withoutEchoedRows, type ChatCacheEntry } from './chat'

const T0 = Date.parse('2026-11-27T06:00:00.000Z')
const iso = (offsetSeconds: number) => new Date(T0 + offsetSeconds * 1000).toISOString()
const entry = (messages: ChatMessage[]): ChatCacheEntry => ({
  chat: { profile: 'orion', sessionId: 's', revision: 1, executionGeneration: 1, running: false, socketGeneration: 1 } as ActiveChat,
  messages,
  routines: [],
})

type Kind = 'persisted' | 'local' | 'background'
interface Spec { kind: Kind; role: 'user' | 'assistant'; text: string; offset: number | null }

const specArb: fc.Arbitrary<Spec> = fc.record({
  kind: fc.constantFrom<Kind>('persisted', 'local', 'background'),
  role: fc.constantFrom<'user' | 'assistant'>('user', 'assistant'),
  text: fc.constantFrom('ok', 'yes', ' ok ', 'a  b', 'a b'),
  // Offsets spread over more than the echo window so that some pairs match and some do not.
  offset: fc.option(fc.integer({ min: -3600, max: 3600 }), { nil: null }),
})

/** Rows with unique ids: numeric for persisted rows, `local-N` / `background-N` for optimistic ones. */
function build(specs: Spec[]): ChatMessage[] {
  return specs.map((spec, index) => ({
    id: spec.kind === 'persisted' ? String(1000 + index) : `${spec.kind}-${index}`,
    role: spec.role,
    content: spec.text,
    createdAt: spec.offset === null ? null : iso(spec.offset),
  }))
}

const isTransient = (row: ChatMessage) => /^(local|background)-/.test(row.id)
const norm = (text: string) => text.replace(/\s+/g, ' ').trim()
const key = (row: ChatMessage) => `${row.role}|${norm(row.content)}`

describe('withoutEchoedRows (properties)', () => {
  it('never loses a persisted row and keeps the order of what remains', () => {
    // Guards 4b65840 / Inv. 23: only optimistic rows may be dropped; the gateway transcript is never touched.
    // Known counterexample B1 (Phase 6) excluded: no `failed` rows and no pending duplicate in the window are generated.
    fc.assert(fc.property(fc.array(specArb, { maxLength: 30 }), (specs) => {
      const rows = build(specs)
      const out = withoutEchoedRows(rows)
      expect(out.filter((r) => !isTransient(r))).toEqual(rows.filter((r) => !isTransient(r)))
      const ids = rows.map((r) => r.id)
      let cursor = 0
      for (const r of out) {
        cursor = ids.indexOf(r.id, cursor)
        expect(cursor).toBeGreaterThanOrEqual(0)
        cursor += 1
      }
    }), propParams())
  })

  it('each persisted row absorbs at most one optimistic row', () => {
    // Guards 4b65840 / Inv. 23: a message really sent twice stays twice.
    fc.assert(fc.property(fc.array(specArb, { maxLength: 30 }), (specs) => {
      const rows = build(specs)
      const out = new Set(withoutEchoedRows(rows).map((r) => r.id))
      const droppedByKey = new Map<string, number>()
      for (const r of rows) {
        if (isTransient(r) && !out.has(r.id)) droppedByKey.set(key(r), (droppedByKey.get(key(r)) ?? 0) + 1)
      }
      for (const [k, count] of droppedByKey) {
        const persistedCount = rows.filter((r) => !isTransient(r) && key(r) === k).length
        expect(count).toBeLessThanOrEqual(persistedCount)
      }
    }), propParams())
  })

  it('applying it twice equals applying it once when optimistic texts are distinct', () => {
    // Guards Inv. 23: a sync result that is cached and re-synced stays stable.
    // Restricted: two optimistic rows with the same role and text are excluded, because the second pass
    // lets the survivor claim the persisted row freed by the dropped one (reported as a new finding).
    const distinct = (specs: Spec[]) => {
      const seen = new Set<string>()
      return specs.every((s) => {
        if (s.kind === 'persisted') return true
        const k = `${s.role}|${norm(s.text)}`
        if (seen.has(k)) return false
        seen.add(k)
        return true
      })
    }
    fc.assert(fc.property(fc.array(specArb, { maxLength: 30 }).filter(distinct), (specs) => {
      const once = withoutEchoedRows(build(specs))
      expect(withoutEchoedRows(once)).toEqual(once)
    }), propParams())
  })
})

describe('resolveSyncedMessages (properties)', () => {
  const serverArb = fc.array(
    fc.record({ role: fc.constantFrom<'user' | 'assistant'>('user', 'assistant'), text: fc.constantFrom('a', 'b', 'c', 'd e') }),
    { maxLength: 20 },
  ).map((items): ChatMessage[] => items.map((item, index) => ({ id: String(100 + index), role: item.role, content: item.text, createdAt: iso(index) })))

  it('keeps every server row, with or without a cache', () => {
    // Guards 4b65840 / Inv. 24: the server transcript comes first, no persisted row is lost.
    fc.assert(fc.property(
      serverArb,
      fc.array(fc.boolean(), { maxLength: 20 }),
      fc.boolean(),
      (server, keep, preserveLive) => {
        const cached = entry(server.filter((_, i) => keep[i]))
        const out = resolveSyncedMessages(cached, server, preserveLive)
        const ids = new Set(out.map((r) => r.id))
        for (const r of server) expect(ids.has(r.id)).toBe(true)
        const bare = resolveSyncedMessages(undefined, server, preserveLive)
        expect(bare).toEqual(server)
      },
    ), propParams())
  })

  it('preserves the live tail (unpersisted rows after the last matched row) in order', () => {
    // Guards Inv. 24: a turn on screen (optimistic, pending or streaming) survives a re-read.
    fc.assert(fc.property(
      serverArb.filter((s) => s.length > 0),
      fc.array(fc.constantFrom('local', 'background', 'stream'), { minLength: 1, maxLength: 5 }),
      fc.boolean(),
      (server, kinds, preserveLive) => {
        const tail: ChatMessage[] = kinds.map((kind, i) => ({
          id: `${kind}-${i}`,
          role: 'assistant',
          content: `tail ${i} only here`,
          createdAt: iso(500 + i),
          streaming: kind === 'stream' || undefined,
        }))
        const out = resolveSyncedMessages(entry([...server, ...tail]), server, preserveLive)
        expect(out.slice(-tail.length)).toEqual(tail)
        expect(out.slice(0, server.length).map((r) => r.id)).toEqual(server.map((r) => r.id))
      },
    ), propParams())
  })

  it('same id with a different body keeps the cached body', () => {
    // Guards Inv. 24 and B2 (current behaviour, asserted): the cache body wins for a shared id.
    fc.assert(fc.property(
      serverArb.filter((s) => s.length > 0),
      fc.array(fc.boolean(), { maxLength: 20 }),
      fc.boolean(),
      (server, edit, preserveLive) => {
        const cachedRows = server.map((r, i) => (edit[i] ? { ...r, content: `${r.content} edited` } : r))
        const out = resolveSyncedMessages(entry(cachedRows), server, preserveLive)
        cachedRows.forEach((r, i) => {
          if (edit[i]) expect(out.find((o) => o.id === r.id)?.content).toBe(r.content)
        })
      },
    ), propParams())
  })

  it('stays fast on a long history', () => {
    // Guards adcbea8: linear time. Worst case for text matching (one repeated text, no ids); a generous bound
    // keeps it robust, a quadratic implementation on this size takes far longer.
    const n = 20000
    const server: ChatMessage[] = Array.from({ length: n }, (_, i) => ({ id: String(i + 1), role: 'user', content: 'same', createdAt: iso(i) }))
    const cachedRows: ChatMessage[] = server.map((r) => ({ ...r, id: '' }))
    const started = performance.now()
    const out = resolveSyncedMessages(entry(cachedRows), server, false)
    expect(out.length).toBe(n)
    expect(performance.now() - started).toBeLessThan(5000)
  })
})
