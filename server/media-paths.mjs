// Pure request parsing for `/api/media` and `/api/document`: allowed extensions, content types and
// path checks. No IO, so the rules can be tested on their own.
import path from 'node:path'

// Bot `MEDIA:/path` media. The files are on the gateway's machine: it reads them, with the
// Hermes session kept here. Must stay identical to PLAYABLE in src/lib/media.ts.
export const MEDIA_TYPES = {
  png: ['image', 'image/png'], jpg: ['image', 'image/jpeg'], jpeg: ['image', 'image/jpeg'],
  gif: ['image', 'image/gif'], webp: ['image', 'image/webp'], bmp: ['image', 'image/bmp'], heic: ['image', 'image/heic'], heif: ['image', 'image/heif'],
  mp4: ['video', 'video/mp4'], m4v: ['video', 'video/x-m4v'], mov: ['video', 'video/quicktime'], webm: ['video', 'video/webm'],
  mp3: ['audio', 'audio/mpeg'], m4a: ['audio', 'audio/mp4'], wav: ['audio', 'audio/wav'],
  ogg: ['audio', 'audio/ogg'], opus: ['audio', 'audio/ogg'], flac: ['audio', 'audio/flac'],
}
export const MEDIA_PROFILE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/

export function fileRequest(url, { allowRelative = false } = {}) {
  const profile = url.searchParams.get('profile') || ''
  const file = url.searchParams.get('path') || ''
  if (!MEDIA_PROFILE.test(profile)) return { status: 400, error: 'invalid_profile' }
  if (!file || file.length > 4096 || /[\u0000-\u001f\u007f]/.test(file)) return { status: 400, error: 'invalid_path' }
  // No folder (`x.png/`), no host (`//host/x.png`), no `.` or `..`. A relative path is only
  // accepted for media, and only so the server can resolve it inside the allowlist.
  if (file.startsWith('//') || file.endsWith('/') || file.includes('\\')) return { status: 400, error: 'invalid_path' }
  if (file.split('/').some((part) => part === '.' || part === '..')) return { status: 400, error: 'invalid_path' }
  const absolute = file.startsWith('/') || file.startsWith('~/')
  if (!absolute && !allowRelative) return { status: 400, error: 'invalid_path' }
  return { profile, file, extension: path.extname(file).slice(1).toLowerCase() }
}

export function contentTypes(kind) {
  return Object.fromEntries(Object.entries(MEDIA_TYPES).filter(([, value]) => value[0] === kind).map(([ext, value]) => [ext, value[1]]))
}

export function locateTypes() {
  return { ...contentTypes('image'), ...contentTypes('video'), ...contentTypes('audio'), pdf: 'application/pdf' }
}

export function mediaRequest(url) {
  const target = fileRequest(url, { allowRelative: true })
  if (target.error) return target
  const type = MEDIA_TYPES[target.extension]
  if (!type) return { status: 415, error: 'unsupported_media' }
  return { profile: target.profile, file: target.file, kind: type[0], contentType: type[1] }
}

// Documents opened in a tab next to the chat. Must stay identical to the formats in `src/lib/media.ts`.
// Plain text (`txt`, `log`): a coding agent's prompt or log, opened from the Subagents panel, shown as text.
export const DOCUMENT_TYPES = {
  pdf: 'application/pdf',
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8',
  md: 'text/markdown; charset=utf-8', markdown: 'text/markdown; charset=utf-8',
  txt: 'text/plain; charset=utf-8', log: 'text/plain; charset=utf-8',
}
// A page written by a bot may come from hostile content: opaque origin, local scripts only,
// and no network access. Remote images, fonts and scripts do not load.
export const DOCUMENT_POLICIES = {
  pdf: "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; frame-ancestors 'self'",
  html: "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'",
  markdown: "default-src 'none'; sandbox; frame-ancestors 'none'",
  text: "default-src 'none'; sandbox; frame-ancestors 'none'",
}

export function documentRequest(url) {
  const target = fileRequest(url)
  if (target.error) return target
  const contentType = DOCUMENT_TYPES[target.extension]
  if (!contentType) return { status: 415, error: 'unsupported_media' }
  const format = target.extension === 'pdf' ? 'pdf' : contentType.startsWith('text/html') ? 'html' : contentType.startsWith('text/plain') ? 'text' : 'markdown'
  return { profile: target.profile, file: target.file, format, contentType }
}
