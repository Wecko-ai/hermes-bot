import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { propParams } from '../tests/prop-config.mjs'
import navigation from './navigation.cjs'

const { allowsNavigation, guardNavigation } = navigation
const ORIGIN = 'http://127.0.0.1:4330'

const schemeArb = fc.constantFrom('http', 'https', 'data', 'blob', 'javascript', 'file', 'ftp', 'chrome', 'myapp', 'vbscript')
const hostArb = fc.constantFrom('example.com', 'example.org', 'localhost', '127.0.0.1', '127.0.0.1:4331', 'localhost:4330', '127.0.0.1:4330.example.com')
const pathArb = fc.constantFrom('', '/', '/a', '/api/document', '/x?y=1', '/#h')
const foreignUrl = fc
  .tuple(schemeArb, hostArb, pathArb)
  .map(([s, h, p]) => `${s}://${h}${p}`)
  .filter((u) => !u.startsWith(`${ORIGIN}/`))
const ownUrl = fc.tuple(pathArb.filter((p) => p !== ''), fc.constantFrom('', '?q=1', '#frag')).map(([p, s]) => `${ORIGIN}${p}${s}`)

describe('navigation properties', () => {
  it('the main frame accepts only pages of the app origin', () => {
    // Guards Inv. 12 / dc7c53b: any other origin or scheme is refused for the main frame.
    fc.assert(
      fc.property(fc.oneof(foreignUrl, fc.string({ maxLength: 40 })), (url) => {
        fc.pre(!url.startsWith(`${ORIGIN}/`))
        expect(allowsNavigation(url, { isMainFrame: true, origin: ORIGIN })).toBe(false)
      }),
      propParams(),
    )
  })

  it('an accepted main-frame URL parses to exactly the app origin', () => {
    // Guards Inv. 12 / dc7c53b: no string accepted for the main frame can resolve to another origin.
    const tail = fc.string({ maxLength: 20 })
    fc.assert(
      fc.property(tail, (t) => {
        const url = `${ORIGIN}/${t}`
        if (allowsNavigation(url, { isMainFrame: true, origin: ORIGIN })) {
          expect(new URL(url).origin).toBe(ORIGIN)
        }
      }),
      propParams(),
    )
  })

  it('app pages are accepted for the main frame', () => {
    // Guards Inv. 12: the app can still navigate inside itself.
    fc.assert(
      fc.property(ownUrl, (url) => {
        expect(allowsNavigation(url, { isMainFrame: true, origin: ORIGIN })).toBe(true)
      }),
      propParams(),
    )
  })

  it('an unknown frame kind or missing origin is always refused', () => {
    // Guards Inv. 12: ambiguous events fail closed.
    fc.assert(
      fc.property(fc.oneof(foreignUrl, ownUrl), fc.constantFrom(undefined, null, 'yes', 1), (url, kind) => {
        expect(allowsNavigation(url, { isMainFrame: kind, origin: ORIGIN })).toBe(false)
        expect(allowsNavigation(url, { isMainFrame: true })).toBe(false)
        expect(allowsNavigation(url, { isMainFrame: true, origin: '' })).toBe(false)
      }),
      propParams(),
    )
  })

  it('subframes never load a foreign origin or a dangerous scheme', () => {
    // Guards Inv. 12 / dc7c53b: data:, blob:, javascript:, file:, custom and foreign pages are cancelled in subframes.
    fc.assert(
      fc.property(foreignUrl, (url) => {
        expect(allowsNavigation(url, { isMainFrame: false, origin: ORIGIN })).toBe(false)
      }),
      propParams(),
    )
  })

  it('guardNavigation cancels every refused navigation and opens outside only from the main frame', () => {
    // Guards Inv. 12 / dc7c53b: preventDefault runs when refused; openOutside only for a refused main frame.
    fc.assert(
      fc.property(fc.oneof(foreignUrl, ownUrl), fc.boolean(), (url, isMainFrame) => {
        let prevented = 0
        const opened = []
        guardNavigation(
          { url, isMainFrame, preventDefault: () => { prevented += 1 } },
          { origin: ORIGIN, openOutside: (u) => opened.push(u) },
        )
        const allowed = allowsNavigation(url, { isMainFrame, origin: ORIGIN })
        expect(prevented).toBe(allowed ? 0 : 1)
        expect(opened).toEqual(!allowed && isMainFrame ? [url] : [])
      }),
      propParams(),
    )
  })
})
