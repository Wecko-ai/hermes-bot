/** Shared pure and filesystem helpers used across server modules. */

import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const SECRET_OUTPUT_MAX_BYTES = 4096
const DEFAULT_SECRET_COMMAND_TIMEOUT_MS = 15_000

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

export function expandHome(value, home = os.homedir()) {
  if (typeof value !== 'string' || !value) return value
  if (value === '~') return home
  return value.startsWith('~/') ? path.join(home, value.slice(2)) : value
}

export function readJsonSync(file, fallback = null, { objectOnly = false } = {}) {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8'))
    return objectOnly && !isPlainObject(value) ? fallback : value
  } catch {
    return fallback
  }
}

export async function readJsonAsync(file, fallback = null, { objectOnly = false } = {}) {
  try {
    const value = JSON.parse(await readFile(file, 'utf8'))
    return objectOnly && !isPlainObject(value) ? fallback : value
  } catch {
    return fallback
  }
}

export function validCommand(value) {
  return Array.isArray(value) && value.length > 0 && value.length <= 32
    && value.every((argument) => typeof argument === 'string' && argument.trim().length > 0 && argument.length <= 128)
    && path.isAbsolute(value[0]) ? value : null
}

export function execSecret(command, timeout = DEFAULT_SECRET_COMMAND_TIMEOUT_MS) {
  return new Promise((resolve) => {
    execFile(command[0], command.slice(1), {
      timeout,
      maxBuffer: SECRET_OUTPUT_MAX_BYTES,
      windowsHide: true,
      shell: false,
    }, (error, stdout) => resolve(error ? '' : String(stdout || '').trim()))
  })
}

export function isLoopbackHost(hostname) {
  return ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(hostname)
}

/** `ws:` on a loopback host, and only on the expected CDP port. */
export function allowedDebuggerSocket(raw, expectedPort) {
  let url
  try { url = new URL(String(raw || '')) } catch { return false }
  if (url.protocol !== 'ws:' || !isLoopbackHost(url.hostname) || url.username || url.password) return false
  return (url.port || '80') === expectedPort
}
