import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { propParams } from '../tests/prop-config.mjs'
import permissions from './permissions.cjs'

const { grantPermission, grantDevicePermission, ALLOWED_PERMISSIONS } = permissions
const APP = 'http://127.0.0.1:4330'

// Electron's permission names (check and request handlers), plus a few unknown ones.
const KNOWN = [
  'clipboard-read', 'clipboard-sanitized-write', 'display-capture', 'fullscreen', 'geolocation', 'idle-detection',
  'media', 'mediaKeySystem', 'midi', 'midiSysex', 'notifications', 'pointerLock', 'keyboardLock', 'openExternal',
  'speaker-selection', 'storage-access', 'top-level-storage-access', 'window-management', 'unknown', 'fileSystem',
  'hid', 'serial', 'usb', 'bluetooth', 'camera', 'microphone', 'clipboard-write', 'background-sync', 'accessibility-events',
  'payment-handler', 'local-fonts', 'sensors', 'screen-wake-lock',
]
const EXPECTED = new Set(['notifications', 'clipboard-sanitized-write', 'fullscreen'])

const urlArb = fc.constantFrom(
  APP, `${APP}/`, `${APP}/a/b`, `${APP}/?q=1`, 'http://127.0.0.1:4331/', 'http://localhost:4330/', 'https://127.0.0.1:4330/',
  'http://127.0.0.1:4330.example.com/', 'http://127.0.0.1:43300/', 'https://example.com/', 'about:blank', 'file:///tmp/x',
  'data:text/html,hi', '', 'http://127.0.0.1:4330@example.com/',
)
const isApp = (url) => url === APP || url.startsWith(`${APP}/`)

describe('grantPermission properties', () => {
  it('every known Electron permission name is refused except the three the page uses, and those only for the app main frame', () => {
    // Guards Inv. 10 / dc7c53b: exhaustive over the finite set of names x frame x origin.
    for (const name of KNOWN) {
      for (const isMainFrame of [true, false, undefined]) {
        for (const requestingUrl of [APP, `${APP}/x`, 'http://localhost:4330/', 'https://example.com/', 'about:blank']) {
          const granted = grantPermission(name, { isMainFrame, requestingUrl, origin: APP })
          const expected = EXPECTED.has(name) && isMainFrame === true && isApp(requestingUrl)
          expect(granted, `${name} ${isMainFrame} ${requestingUrl}`).toBe(expected)
        }
      }
    }
    expect([...ALLOWED_PERMISSIONS].sort()).toEqual([...EXPECTED].sort())
  })

  it('over random names, frames and origins only the three permissions are granted, for the app main frame', () => {
    // Guards Inv. 10 / dc7c53b: nothing but notifications, clipboard sanitized write and fullscreen is ever granted.
    const nameArb = fc.oneof(fc.constantFrom(...KNOWN), fc.string({ maxLength: 15 }))
    fc.assert(
      fc.property(nameArb, fc.constantFrom(true, false, undefined, null, 'true'), urlArb, (name, isMainFrame, requestingUrl) => {
        const granted = grantPermission(name, { isMainFrame, requestingUrl, origin: APP })
        if (granted) {
          expect(EXPECTED.has(name)).toBe(true)
          expect(isMainFrame).toBe(true)
          expect(isApp(requestingUrl)).toBe(true)
        } else {
          expect(EXPECTED.has(name) && isMainFrame === true && isApp(requestingUrl)).toBe(false)
        }
      }),
      propParams(),
    )
  })

  it('media is refused even for the app main frame, and device prompts are always refused', () => {
    // Guards Inv. 10 / dc7c53b: the microphone only opens through the dictation gate.
    fc.assert(
      fc.property(fc.constantFrom('media', 'microphone', 'camera'), urlArb, (name, requestingUrl) => {
        expect(grantPermission(name, { isMainFrame: true, requestingUrl, origin: APP })).toBe(false)
        expect(grantDevicePermission(name, requestingUrl)).toBe(false)
      }),
      propParams(),
    )
  })

  it('missing details refuse everything', () => {
    // Guards Inv. 10: fail closed when the details object is absent or incomplete.
    for (const name of EXPECTED) {
      expect(grantPermission(name)).toBe(false)
      expect(grantPermission(name, {})).toBe(false)
      expect(grantPermission(name, { isMainFrame: true })).toBe(false)
    }
  })
})
