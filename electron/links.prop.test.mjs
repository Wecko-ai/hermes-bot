import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { propParams } from '../tests/prop-config.mjs'
import links from './links.cjs'

const { externalUrl } = links
const APP = 'http://127.0.0.1:4330'
const ALLOWED = new Set(['http:', 'https:', 'mailto:'])

const schemeArb = fc.constantFrom(
  'http', 'https', 'mailto', 'file', 'javascript', 'data', 'blob', 'vbscript', 'chrome', 'ftp', 'smb', 'myapp', 'x-custom',
  'HTTP', 'HtTpS', 'MailTo', 'JavaScript', 'FILE', 'Data',
)
const pad = fc.constantFrom('', '', ' ', '   ', '\t', '\n')
const restArb = fc.constantFrom(
  '//example.com/a', '//example.org', '//example.com:8080/x?y=1#z', '//127.0.0.1:4321/p', '//localhost:3000',
  'a@example.com', 'alert(1)', 'text/html,hi', '///etc/hosts', '//user:pw@example.com/', '', '/a/b',
)
const handBuilt = fc.tuple(pad, schemeArb, restArb, pad).map(([a, s, r, b]) => `${a}${s}:${r}${b}`)
const anyUrl = fc.oneof(fc.webUrl(), handBuilt, fc.string({ maxLength: 30 }))

describe('externalUrl properties', () => {
  it('only http, https and mailto ever leave the app', () => {
    // Guards Inv. 11 / dc7c53b: no scheme outside the allow-list reaches shell.openExternal.
    fc.assert(
      fc.property(anyUrl, (raw) => {
        const out = externalUrl(raw, APP)
        if (out === null) return
        expect(ALLOWED.has(new URL(out).protocol)).toBe(true)
      }),
      propParams(),
    )
  })

  it('refuses every scheme outside the allow-list, whatever the case or padding', () => {
    // Guards Inv. 11 / dc7c53b: javascript:, file:, data:, custom schemes are always refused.
    const bad = schemeArb.filter((s) => !ALLOWED.has(`${s.toLowerCase()}:`))
    fc.assert(
      fc.property(pad, bad, restArb, (a, s, r) => {
        expect(externalUrl(`${a}${s}:${r}`, APP)).toBeNull()
      }),
      propParams(),
    )
  })

  it('never sends the app origin outside, on any loopback host', () => {
    // Guards Inv. 11 / dc7c53b / B7: pages of the app's own server stay in the window across all loopback forms.
    const hosts = fc.constantFrom(
      '127.0.0.1', '127.0.0.2', '127.255.0.1', 'localhost', 'LOCALHOST', 'localhost.', 'LOCALHOST.',
      '[::1]', '[::]', '0.0.0.0', '[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '[::ffff:7f01:203]',
    )
    const path = fc.constantFrom('', '/', '/api/media?path=x', '/a/b#c')
    fc.assert(
      fc.property(pad, hosts, path, (a, host, p) => {
        expect(externalUrl(`${a}http://${host}:4330${p}`, APP)).toBeNull()
        expect(externalUrl(`${a}http://${host}:4330${p}`, 'http://localhost:4330')).toBeNull()
        expect(externalUrl(`${a}http://${host}:4330${p}`, 'http://[::1]:4330')).toBeNull()
      }),
      propParams(),
    )
  })

  it('non-string input is refused', () => {
    // Guards Inv. 11: a non-string link never reaches the system.
    fc.assert(
      fc.property(fc.anything().filter((v) => typeof v !== 'string'), (v) => {
        expect(externalUrl(v, APP)).toBeNull()
      }),
      propParams(),
    )
  })
})
