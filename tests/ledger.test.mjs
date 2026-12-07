import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// The ledger lists every fixed bug, invariant and known counterexample with the test that guards it.
// This test keeps it honest: a "covered" entry must point at a test file that exists.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ledger = JSON.parse(readFileSync(path.join(root, 'tests/ledger.json'), 'utf8'))
const entries = ledger.entries

const CATEGORIES = new Set(['invariant', 'bug', 'counterexample'])
const KINDS = new Set(['proof', 'model', 'property', 'structural', 'example', 'e2e'])
const STATUSES = new Set(['covered', 'planned-phase-6', 'accepted-design'])
const FIELDS = new Set(['id', 'category', 'statement', 'commit', 'sourceFile', 'testFile', 'kind', 'status'])
const TEST_FILE = /(\.test\.(?:[cm]?js|tsx?)|\/e2e\.mjs|Tests\.swift)$/
const KNOWN_COUNTEREXAMPLES = ['A1', 'A2', 'A3', 'B1', 'B2', 'B4', 'B5', 'B6', 'B7', 'B8', 'B9', 'B10', 'B11', 'Inv-32']

const onDisk = (file) => typeof file === 'string' && file.length > 0 && !path.isAbsolute(file) && !file.split('/').includes('..') && existsSync(path.join(root, file))

describe('tests/ledger.json', () => {
  it('is a list of entries with known fields', () => {
    expect(Array.isArray(entries)).toBe(true)
    expect(entries.length).toBeGreaterThan(0)
    for (const entry of entries) {
      expect(Object.keys(entry).filter((key) => !FIELDS.has(key)), entry.id).toEqual([])
      expect(typeof entry.id === 'string' && entry.id.length > 0, JSON.stringify(entry)).toBe(true)
      expect(typeof entry.statement === 'string' && entry.statement.trim().length > 0, entry.id).toBe(true)
      expect(typeof entry.testFile, entry.id).toBe('string')
      if (entry.commit !== undefined) expect(entry.commit, entry.id).toMatch(/^[0-9a-f]{7,40}$/)
    }
  })

  it('has no duplicate id', () => {
    const seen = new Set()
    const duplicates = entries.filter((entry) => (seen.has(entry.id) ? true : (seen.add(entry.id), false))).map((entry) => entry.id)
    expect(duplicates).toEqual([])
  })

  it('uses only valid categories, kinds and statuses', () => {
    const bad = entries.filter((entry) => !CATEGORIES.has(entry.category) || !KINDS.has(entry.kind) || !STATUSES.has(entry.status))
    expect(bad.map((entry) => entry.id)).toEqual([])
  })

  it('points every entry at a source file that exists', () => {
    expect(entries.filter((entry) => !onDisk(entry.sourceFile)).map((entry) => `${entry.id}: ${entry.sourceFile}`)).toEqual([])
  })

  it('gives every covered entry an existing test file', () => {
    const missing = entries
      .filter((entry) => entry.status === 'covered')
      .filter((entry) => !onDisk(entry.testFile) || !TEST_FILE.test(entry.testFile))
      .map((entry) => `${entry.id}: ${entry.testFile || '(none)'}`)
    expect(missing).toEqual([])
  })

  it('never names a test file that does not exist, whatever the status', () => {
    const dangling = entries.filter((entry) => entry.testFile && !onDisk(entry.testFile)).map((entry) => `${entry.id}: ${entry.testFile}`)
    expect(dangling).toEqual([])
  })

  it('lists the 37 invariants and the known counterexamples', () => {
    const ids = new Set(entries.map((entry) => entry.id))
    const invariants = Array.from({ length: 37 }, (_, index) => `inv-${String(index + 1).padStart(2, '0')}`)
    expect(invariants.filter((id) => !ids.has(id))).toEqual([])
    expect(KNOWN_COUNTEREXAMPLES.filter((id) => !ids.has(id))).toEqual([])
    for (const entry of entries) {
      if (entry.id.startsWith('inv-')) expect(entry.category, entry.id).toBe('invariant')
      if (KNOWN_COUNTEREXAMPLES.includes(entry.id)) expect(entry.category, entry.id).toBe('counterexample')
    }
  })

  it('references every property suite in the repository', () => {
    const suites = ['src', 'server', 'electron']
      .flatMap((dir) => readdirSync(path.join(root, dir), { recursive: true }).map((file) => path.join(dir, String(file))))
      .filter((file) => /\.prop\.test\.(?:mjs|ts)$/.test(file) && !file.includes('node_modules'))
      .map((file) => file.split(path.sep).join('/'))
    const referenced = new Set(entries.map((entry) => entry.testFile))
    expect(suites.length).toBeGreaterThan(0)
    expect(suites.filter((file) => !referenced.has(file))).toEqual([])
  })
})
