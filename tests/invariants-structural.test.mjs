import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import fuses from '../electron/fuses.cjs'
import { ANSWERED_HERE } from '../src/lib/hermes'
import { notificationForRequest } from '../src/lib/notifications'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

describe('structural invariants', () => {
  it('Inv. 15: local-gateway never exports the session token or exposes it on the instance', async () => {
    const mod = await import('../server/local-gateway.mjs')
    const exportedKeys = Object.keys(mod)
    expect(exportedKeys).toEqual(['loopbackPort', 'ownedBy', 'parseIdentify', 'listensOn', 'holdsPeer', 'createLocalGateway'])
    for (const key of exportedKeys) expect(key.toLowerCase()).not.toContain('token')

    const instance = mod.createLocalGateway({ gatewayOrigin: 'http://127.0.0.1:9120', hermesHome: '/tmp/unused' })
    expect(Object.keys(instance).sort()).toEqual(['check', 'connect', 'fetch', 'invalidate', 'socketOrigin'])
    for (const key of Object.keys(instance)) expect(key.toLowerCase()).not.toContain('token')
  })

  it('Inv. 14: every ipcMain.handle in electron/main.cjs verifies fromWindow(event)', () => {
    const source = readFileSync(path.join(root, 'electron/main.cjs'), 'utf8')
    const totalCalls = (source.match(/ipcMain\.handle\(/g) ?? []).length
    const pattern = /ipcMain\.handle\(\s*(['"`])([^'"`]+)\1\s*,\s*(?:async\s*)?\(([^)]*)\)\s*=>\s*([{(])/g
    const handlers = []
    let match
    while ((match = pattern.exec(source)) !== null) {
      const name = match[2]
      const firstParam = match[3].split(',')[0].trim()
      const openChar = match[4]
      const closeChar = openChar === '{' ? '}' : ')'
      let depth = 1
      let pos = pattern.lastIndex
      while (pos < source.length && depth > 0) {
        if (source[pos] === openChar) depth += 1
        else if (source[pos] === closeChar) depth -= 1
        pos += 1
      }
      const body = source.slice(pattern.lastIndex, pos - 1)
      handlers.push({ name, firstParam, body })
    }
    expect(handlers.length).toBe(totalCalls)
    expect(handlers.length).toBeGreaterThanOrEqual(12)
    for (const handler of handlers) {
      expect(handler.firstParam, `${handler.name} must bind event`).toBe('event')
      expect(handler.body, `${handler.name} must check fromWindow(event)`).toMatch(/\bfromWindow\(\s*event\s*\)/)
    }
  })

  it('Inv. 13: Electron fuses disable RunAsNode, NODE_OPTIONS and inspect, and builder wires afterPack', () => {
    const { FuseV1Options, packagedFuseConfig } = fuses
    const config = packagedFuseConfig()
    expect(config[FuseV1Options.RunAsNode]).toBe(false)
    expect(config[FuseV1Options.EnableNodeOptionsEnvironmentVariable]).toBe(false)
    expect(config[FuseV1Options.EnableNodeCliInspectArguments]).toBe(false)
    expect(config.resetAdHocDarwinSignature).toBe(true)

    const builderConfig = readFileSync(path.join(root, 'electron-builder.config.cjs'), 'utf8')
    expect(builderConfig).toContain("require('./electron/fuses.cjs')")
    expect(builderConfig).toContain('afterPackDarwin')
  })

  it('Inv. 30: ANSWERED_HERE is the single source of truth across hermes.ts, notifications.ts, App.tsx and ServerRequestDialog.tsx', () => {
    const hermesSource = readFileSync(path.join(root, 'src/lib/hermes.ts'), 'utf8')
    const appSource = readFileSync(path.join(root, 'src/App.tsx'), 'utf8')
    const dialogSource = readFileSync(path.join(root, 'src/components/ServerRequestDialog.tsx'), 'utf8')

    expect(hermesSource).toContain('if (!ANSWERED_HERE.has(request.method)) return')
    expect(ANSWERED_HERE.size).toBe(5)
    expect(appSource).toContain('serverApprovalPrompt(request')
    expect(appSource).toContain("request.method !== 'approval'")
    expect(dialogSource).toContain("method === 'approval'")
    expect(dialogSource).toContain("method === 'vault.save_login'")
    expect(dialogSource).toContain("method === 'vault.unlock_prompt'")

    for (const method of ANSWERED_HERE) {
      expect(notificationForRequest(method)).toBe(method === 'approval' ? 'approval' : 'question')
    }
    for (const unknown of ['sudo', 'vault.unknown', 'vault.export', 'window.read', '']) {
      expect(notificationForRequest(unknown)).toBeNull()
    }
  })
})
