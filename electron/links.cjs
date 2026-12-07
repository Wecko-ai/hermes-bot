// Which links may leave the app for the system's default browser or mail app.
//
// shell.openExternal hands a URL to macOS, which opens whatever app claims its scheme: a custom scheme can start
// any installed app with arguments chosen by whoever wrote the link (a bot, a web page, a document). So only
// web pages and mail drafts go out. Never file: (it can open or run a local file), javascript:, data: or a
// custom scheme. The app's own server never goes out either: its pages belong in the app's window, and a
// browser holding one of its URLs is a needless copy of a local, signed-in address.

const EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])
const OCTET = '(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)'
const IPV4_LOOPBACK = new RegExp(`^127\\.${OCTET}\\.${OCTET}\\.${OCTET}$`)
const MAPPED_LOOPBACK = new RegExp(`^\\[::ffff:(?:7f[0-9a-f]{2}:[0-9a-f]{1,4}|127\\.${OCTET}\\.${OCTET}\\.${OCTET})\\]$`)

function isLoopbackHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.+$/, '')
  if (host === 'localhost' || host === '[::1]' || host === '[::]' || host === '0.0.0.0') return true
  return IPV4_LOOPBACK.test(host) || MAPPED_LOOPBACK.test(host)
}

/** True for a URL served by the app's own local server, whatever loopback name it uses. */
function isAppUrl(url, appOrigin) {
  const app = new URL(appOrigin)
  if (url.origin === app.origin) return true
  const port = (value) => value.port || (value.protocol === 'https:' ? '443' : '80')
  return isLoopbackHost(url.hostname) && isLoopbackHost(app.hostname) && port(url) === port(app)
}

/** The URL to give to shell.openExternal, or null when the link must not leave the app. */
function externalUrl(raw, appOrigin) {
  if (typeof raw !== 'string') return null
  let url
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (!EXTERNAL_PROTOCOLS.has(url.protocol)) return null
  if (url.protocol === 'mailto:') return url.pathname ? url.href : null
  if (!url.hostname || isAppUrl(url, appOrigin)) return null
  return url.href
}

module.exports = { externalUrl }
