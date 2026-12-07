import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { propParams } from '../tests/prop-config.mjs'
import { DOCUMENT_POLICIES, DOCUMENT_TYPES, MEDIA_TYPES, documentRequest, fileRequest, locateTypes, mediaRequest } from './media-paths.mjs'
import { documentFormat, mediaRef, openableDocument } from '../src/lib/media.ts'

const request = (profile, file) => {
  const url = new URL('http://127.0.0.1/api/media')
  if (profile !== undefined) url.searchParams.set('profile', profile)
  if (file !== undefined) url.searchParams.set('path', file)
  return url
}

const PROFILES = ['orion', 'iris', 'nova', 'vega', 'sage']
const profile = fc.constantFrom(...PROFILES)
// Extensions the server knows, a few it must refuse (SVG can run scripts), and random ones.
const KNOWN = [...new Set([...Object.keys(MEDIA_TYPES), ...Object.keys(DOCUMENT_TYPES)])]
const REFUSED = ['svg', 'svgz', 'tiff', 'avi', 'mkv', '3gp', 'exe', 'sh', 'js', 'zip', 'docx', 'json', '']
const extension = fc.oneof(
  fc.constantFrom(...KNOWN, ...REFUSED),
  fc.constantFrom(...KNOWN).map((ext) => ext.toUpperCase()),
  fc.stringMatching(/^[a-z0-9]{1,5}$/),
)
const segment = fc.oneof(
  { weight: 4, arbitrary: fc.stringMatching(/^[A-Za-z0-9_ -]{1,8}$/) },
  { weight: 1, arbitrary: fc.constantFrom('.', '..', '...', '.hidden', 'a..b', '', '~') },
)
const filePath = fc.tuple(
  fc.constantFrom('/', '/', '/', '~/', '', './', '//', '\\', 'C:\\'),
  fc.array(segment, { maxLength: 5 }),
  fc.constantFrom('/', '/', '/', '/', '\\', '//', '/./', '/../'),
  fc.stringMatching(/^[A-Za-z0-9_-]{1,8}$/),
  extension,
  fc.constantFrom('', '', '', '/', '\u0000', '\n', '\u007f', '\u001f'),
).map(([start, parts, join, base, ext, tail]) => `${start}${[...parts, `${base}${ext ? `.${ext}` : ''}`].join(join)}${tail}`)

const hasDotSegment = (file) => file.split('/').some((part) => part === '.' || part === '..')
const hasControl = (file) => /[\u0000-\u001f\u007f]/.test(file)

describe('fileRequest path rules', () => {
  it('accepts a path only when every structural rule holds', () => {
    // Guards Inv. 20 and Inv. 21 (`dc7c53b`): no `.`/`..` segment, no backslash, no host, no folder,
    // no control character; documents need an absolute path, media may be relative.
    fc.assert(fc.property(profile, filePath, fc.boolean(), (name, file, allowRelative) => {
      const result = fileRequest(request(name, file), { allowRelative })
      const absolute = file.startsWith('/') || file.startsWith('~/')
      const valid = file.length > 0 && file.length <= 4096 && !hasControl(file)
        && !file.startsWith('//') && !file.endsWith('/') && !file.includes('\\')
        && !hasDotSegment(file) && (absolute || allowRelative)
      if (!valid) {
        expect(result).toEqual({ status: 400, error: 'invalid_path' })
        return
      }
      expect(result.error).toBeUndefined()
      // The accepted path is the one the bot wrote: no normalisation that could move it elsewhere.
      expect(result.file).toBe(file)
      expect(result.profile).toBe(name)
      expect(result.extension).toBe(result.extension.toLowerCase())
    }), propParams())
  })

  it('refuses a bad profile before looking at the path', () => {
    // Guards Inv. 20: the profile becomes part of the gateway request, so it is checked first.
    const badProfile = fc.oneof(
      fc.constant(''),
      fc.stringMatching(/^[._-][A-Za-z0-9]{0,4}$/),
      fc.string({ minLength: 1, maxLength: 6 }).map((text) => `a/${text}`),
      fc.string({ minLength: 65, maxLength: 80, unit: fc.constantFrom('a', 'b', '1') }),
      fc.constantFrom('..', 'a b', 'a\nb', 'orion%2f', 'iris/..'),
    )
    fc.assert(fc.property(badProfile, filePath, (name, file) => {
      expect(fileRequest(request(name, file), { allowRelative: true })).toEqual({ status: 400, error: 'invalid_profile' })
    }), propParams())
  })

  it('refuses paths over 4096 characters', () => {
    // Guards Inv. 20: bounded input before any further work.
    fc.assert(fc.property(profile, fc.integer({ min: 4097, max: 6000 }), (name, length) => {
      const file = `/${'a'.repeat(length - 5)}.png`
      expect(file.length).toBe(length)
      expect(fileRequest(request(name, file))).toEqual({ status: 400, error: 'invalid_path' })
    }), propParams({ numRuns: Math.min(50, propParams().numRuns) }))
  })
})

describe('mediaRequest and documentRequest', () => {
  it('serves media only for allowed extensions, with the type taken from the extension', () => {
    // Guards Inv. 20 (`dc7c53b`, `aeb3d64`): allowed extensions only, type from the table, never SVG.
    fc.assert(fc.property(profile, filePath, (name, file) => {
      const result = mediaRequest(request(name, file))
      const base = fileRequest(request(name, file), { allowRelative: true })
      if (base.error) {
        expect(result).toEqual(base)
        return
      }
      const type = MEDIA_TYPES[base.extension]
      if (!type) {
        expect(result).toEqual({ status: 415, error: 'unsupported_media' })
        return
      }
      expect(result).toEqual({ profile: name, file, kind: type[0], contentType: type[1] })
      expect(['image', 'video', 'audio']).toContain(result.kind)
      expect(result.contentType).not.toMatch(/svg/i)
    }), propParams())
  })

  it('serves documents only for fixed extensions on absolute paths, with a known policy', () => {
    // Guards Inv. 21 (`e4697d4`, `1414f28`): fixed extensions, safe path, a CSP for every format.
    fc.assert(fc.property(profile, filePath, (name, file) => {
      const result = documentRequest(request(name, file))
      const base = fileRequest(request(name, file))
      if (base.error) {
        expect(result).toEqual(base)
        return
      }
      const contentType = DOCUMENT_TYPES[base.extension]
      if (!contentType) {
        expect(result).toEqual({ status: 415, error: 'unsupported_media' })
        return
      }
      expect(result.contentType).toBe(contentType)
      expect(file.startsWith('/') || file.startsWith('~/')).toBe(true)
      expect(DOCUMENT_POLICIES[result.format]).toEqual(expect.any(String))
      expect(result.contentType).not.toMatch(/svg/i)
    }), propParams())
  })

  it('never lists SVG among served types', () => {
    // Guards Inv. 20: SVG can carry scripts, so it is neither media nor document nor a locate type.
    for (const table of [MEDIA_TYPES, DOCUMENT_TYPES, locateTypes()]) {
      for (const [ext, value] of Object.entries(table)) {
        expect(ext).not.toMatch(/svg/i)
        expect(JSON.stringify(value)).not.toMatch(/svg/i)
      }
    }
  })
})

describe('server and client lists agree (B10)', () => {
  // B10: `src/lib/media.ts` and the server tables were only kept in sync by a comment. These checks
  // compare what each side does for every extension, through the client's public functions.
  const universe = [...new Set([...KNOWN, ...REFUSED.filter(Boolean), 'txt', 'log', 'md', 'markdown', 'tif', 'jfif', 'aac', 'mpeg'])]

  it('media kinds are identical on both sides', () => {
    for (const ext of universe) {
      const server = MEDIA_TYPES[ext]?.[0]
      const client = mediaRef(`/tmp/x.${ext}`).kind
      const clientMedia = ['image', 'video', 'audio'].includes(client) ? client : undefined
      expect([ext, clientMedia]).toEqual([ext, server])
    }
  })

  it('document formats are identical on both sides', () => {
    for (const ext of universe) {
      const file = `/tmp/x.${ext}`
      const server = documentRequest(request('orion', file))
      expect([ext, openableDocument(file)]).toEqual([ext, !server.error])
      if (!server.error) expect([ext, documentFormat(file)]).toEqual([ext, server.format])
    }
  })

  it('agree on random extensions too', () => {
    fc.assert(fc.property(extension, (ext) => {
      const file = `/tmp/x.${ext}`
      const media = mediaRequest(request('orion', file))
      const client = mediaRef(file).kind
      expect(media.error ? undefined : media.kind).toEqual(['image', 'video', 'audio'].includes(client) ? client : undefined)
      expect(openableDocument(file)).toBe(!documentRequest(request('orion', file)).error)
    }), propParams())
  })
})
