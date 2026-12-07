import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { propParams } from '../tests/prop-config.mjs'
import { createSessionStore, credentialsForRestore } from './sessions.mjs'

const NOW = 1_700_000_000_000

function memoryPersistence(initial = '[]') {
  const p = { text: initial, saves: 0 }
  p.load = () => p.text
  p.save = (text) => { p.text = text; p.saves += 1 }
  return p
}

const word = fc.constantFrom('a', 'b', 'c', 'tok1', 'tok2', 'k=v')
const expiryArb = fc.integer({ min: -5000, max: 5000 }).map((d) => NOW + d)
const sessionArb = fc
  .record({
    id: fc.constantFrom('s1', 's2', 's3', 's4', 's5', 's6'),
    kind: fc.constantFrom('local', 'cookie'),
    cookies: fc.dictionary(word, word, { maxKeys: 3 }),
    expiresAt: expiryArb,
  })
  .map((s) =>
    s.kind === 'local'
      ? { id: s.id, kind: 'local', cookies: new Map(), cookieHeader: '', expiresAt: s.expiresAt }
      : {
          id: s.id,
          kind: 'cookie',
          cookies: new Map(Object.entries(s.cookies)),
          cookieHeader: Object.entries(s.cookies).map(([k, v]) => `${k}=${v}`).join('; '),
          expiresAt: s.expiresAt,
        },
  )
const snapshot = (map) =>
  [...map.values()].map((s) => ({ ...s, cookies: Object.fromEntries(s.cookies) })).sort((a, b) => a.id.localeCompare(b.id))

describe('session store properties', () => {
  it('what is restored equals what was stored for live sessions, and expired sessions are never restored', () => {
    // Guards Inv. 18 / a46280b / 6829455: persisted sessions survive a restart unchanged; expired ones do not.
    fc.assert(
      fc.property(fc.array(sessionArb, { maxLength: 8 }), (list) => {
        const persistence = memoryPersistence()
        const first = createSessionStore(persistence, { now: () => NOW })
        for (const s of list) first.sessions.set(s.id, s)
        expect(first.persist()).toBe(true)
        const live = new Map([...first.sessions].filter(([, s]) => s.expiresAt > NOW))
        first.stop()
        const second = createSessionStore(persistence, { now: () => NOW })
        second.stop()
        expect(snapshot(second.sessions)).toEqual(snapshot(live))
        for (const s of second.sessions.values()) expect(s.expiresAt).toBeGreaterThan(NOW)
        // The last stored value wins per id, and nothing expired survives.
        for (const s of list) if (s.expiresAt <= NOW && second.sessions.get(s.id)) {
          expect(second.sessions.get(s.id).expiresAt).toBeGreaterThan(NOW)
        }
      }),
      propParams(),
    )
  })

  it('invalid persisted records are skipped and never become sessions', () => {
    // Guards Inv. 18 / 6829455: garbage, expired and non-finite records are ignored, valid ones kept.
    const bad = fc.oneof(
      fc.constant(null), fc.constant(7), fc.constant('x'), fc.constant([]),
      fc.record({ id: fc.constant(5), kind: fc.constant('local'), expiresAt: fc.constant(NOW + 100) }),
      fc.record({ id: fc.constant('bad1'), kind: fc.constant('cookie'), expiresAt: fc.constant(NOW + 100) }),
      fc.record({ id: fc.constant('bad2'), kind: fc.constant('local'), expiresAt: fc.constant(NOW) }),
      fc.record({ id: fc.constant('bad3'), kind: fc.constant('local'), expiresAt: fc.constant('soon') }),
      fc.record({ id: fc.constant('bad4'), kind: fc.constant('cookie'), cookieHeader: fc.constant('a=b'), expiresAt: fc.constant(NOW - 1) }),
    )
    const good = fc.constantFrom('g1', 'g2', 'g3').map((id) => ({ id, kind: 'cookie', cookies: { a: 'b' }, cookieHeader: 'a=b', expiresAt: NOW + 1000 }))
    fc.assert(
      fc.property(fc.array(fc.oneof(bad, good), { maxLength: 10 }), (records) => {
        const store = createSessionStore(memoryPersistence(JSON.stringify(records)), { now: () => NOW })
        store.stop()
        for (const id of store.sessions.keys()) expect(id).toMatch(/^g\d$/)
        const expected = new Set(records.filter((r) => r && typeof r === 'object' && /^g\d$/.test(String(r.id))).map((r) => r.id))
        expect(new Set(store.sessions.keys())).toEqual(expected)
      }),
      propParams(),
    )
  })

  it('a local session never restores cookies or a cookie header', () => {
    // Guards Inv. 18 / a46280b: a local session carries no cookie secret, even if the file holds one.
    fc.assert(
      fc.property(word, word, (name, value) => {
        const record = { id: 'l1', kind: 'local', cookies: { [name]: value }, cookieHeader: `${name}=${value}`, expiresAt: NOW + 10 }
        const store = createSessionStore(memoryPersistence(JSON.stringify([record])), { now: () => NOW })
        store.stop()
        const restored = store.sessions.get('l1')
        expect(restored.cookies.size).toBe(0)
        expect(restored.cookieHeader).toBe('')
      }),
      propParams(),
    )
  })

  it('an unreadable file leaves the store empty and is never written over', () => {
    // Guards Inv. 18 / 6829455: a failing load must not be followed by a save that destroys the file.
    fc.assert(
      fc.property(fc.array(sessionArb, { minLength: 1, maxLength: 4 }), (list) => {
        let saves = 0
        const store = createSessionStore(
          { load: () => { throw new Error('locked') }, save: () => { saves += 1 } },
          { now: () => NOW, log: () => {} },
        )
        store.stop()
        for (const s of list) store.sessions.set(s.id, s)
        expect(store.sessions.size).toBeGreaterThan(0)
        expect(store.persist()).toBe(false)
        expect(saves).toBe(0)
        expect(store.unreadable()).toBe(true)
      }),
      propParams(),
    )
  })
})

describe('credentialsForRestore properties', () => {
  it('returns saved credentials only when username and password are both strings', () => {
    // Guards Inv. 18 / 6829455: anything else is "nothing saved", never a partial credential.
    const field = fc.oneof(fc.string({ maxLength: 8 }), fc.integer(), fc.constant(null), fc.constant(undefined))
    fc.assert(
      fc.property(field, field, (username, password) => {
        const text = JSON.stringify({ username, password })
        const out = credentialsForRestore({ load: () => text })
        const valid = typeof username === 'string' && typeof password === 'string'
        expect(out.unreadable).toBe(false)
        expect(out.credentials).toEqual(valid ? { username, password } : null)
      }),
      propParams(),
    )
  })

  it('a throwing load is unreadable with no credentials; a missing store is neither', () => {
    // Guards Inv. 18 / 6829455: a failed read is reported so the caller does not overwrite the file.
    fc.assert(
      fc.property(fc.string({ maxLength: 10 }), (message) => {
        expect(credentialsForRestore({ load: () => { throw new Error(message) } })).toEqual({ credentials: null, unreadable: true })
        expect(credentialsForRestore(null)).toEqual({ credentials: null, unreadable: false })
        expect(credentialsForRestore({ load: () => '' })).toEqual({ credentials: null, unreadable: false })
      }),
      propParams(),
    )
  })
})
