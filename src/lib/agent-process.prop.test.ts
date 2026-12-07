import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { propParams } from '../../tests/prop-config.mjs'
import { agentRun, commandKey, runLabel, runSubject } from './agent-process'

// Property tests for what the Activity panel shows of a background agent command: never the raw command line,
// never the secret-looking values passed as flags or environment variables.

const alnum = fc.stringMatching(/^[A-Za-z0-9]{10,16}$/)
// Distinctive fake secret: cannot occur by chance in the other generated words.
const secret = alnum.map((value) => `ZQK${value}`)
const word = fc.constantFrom('review', 'fix', 'plan', 'tests', 'notes', 'build')
const dir = fc.constantFrom('/tmp/x', '/tmp/app', '~/notes', '/tmp/work/site')
const file = fc.tuple(dir, word, fc.constantFrom('md', 'txt', 'log')).map(([folder, name, ext]) => `${folder}/${name}.${ext}`)
const program = fc.constantFrom('claude', 'cck', 'claude-code')
const prefix = fc.constantFrom('', 'nohup ', 'timeout 600 ', 'env ', '~/bin/mq run --name job --owner orion --class cpu -- ')

type Parts = { cmd: string; secrets: string[] }

// A command line with a prompt (inline or from a file), fake secrets as flag values and env assignments, and a log redirect.
const commandArb: fc.Arbitrary<Parts> = fc.record({
  cwd: fc.option(dir, { nil: undefined }),
  pre: prefix,
  program,
  envSecret: fc.option(secret, { nil: undefined }),
  keyFlag: secret,
  tokenFlag: secret,
  style: fc.constantFrom('=', ' '),
  promptFile: fc.option(file, { nil: undefined }),
  promptWords: fc.array(word, { minLength: 1, maxLength: 4 }),
  log: fc.option(file, { nil: undefined }),
}).map((p) => {
  const secrets = [p.keyFlag, p.tokenFlag, ...(p.envSecret ? [p.envSecret] : [])]
  const prompt = p.promptFile ? `"$(cat ${p.promptFile})"` : `"${p.promptWords.join(' ')}"`
  const env = p.envSecret ? `API_KEY=${p.envSecret} ` : ''
  const body = `${env}${p.pre}${p.program} -p ${prompt} --api-key${p.style}${p.keyFlag} --token ${p.tokenFlag}${p.log ? ` > ${p.log} 2>&1` : ''}`
  return { cmd: `${p.cwd ? `cd ${p.cwd} && ` : ''}${body}`, secrets }
})

describe('agent process display properties', () => {
  it('the label and subject never contain the raw command line or a secret-looking argument', () => {
    // Guards 959db54 and Inv. 36: the panel names the tool and its prompt file, never the command.
    fc.assert(fc.property(commandArb, ({ cmd, secrets }) => {
      const run = agentRun(cmd)
      expect(run).not.toBeNull()
      const label = runLabel(run!)
      const subject = runSubject(run!)
      for (const text of [label, subject]) {
        expect(text).not.toContain(cmd)
        for (const value of secrets) expect(text).not.toContain(value)
        expect(text).not.toContain('--api-key')
        expect(text).not.toContain('--token')
      }
    }), propParams())
  })

  it('the parsed run keeps no secret value and no flag text anywhere', () => {
    // Guards 959db54 and Inv. 36: the structured run (what the UI can show) carries no secret-looking argument.
    fc.assert(fc.property(commandArb, ({ cmd, secrets }) => {
      const run = agentRun(cmd)
      expect(run).not.toBeNull()
      const json = JSON.stringify(run)
      for (const value of secrets) expect(json).not.toContain(value)
      expect(json).not.toContain('--api-key')
      expect(run!.key).toBe(commandKey(cmd))
      expect(run!.key).toMatch(/^[0-9a-f]{8}$/)
    }), propParams())
  })

  it('a label built from arbitrary text never echoes the command it came from', () => {
    // Guards 959db54: whatever the command line is, the label is only tool, prompt-file base name and folder base name.
    const dummyValue = 'ZQK' + 'TEST0000'
    const dummyFlag = ['--api-key', dummyValue].join('=')
    const junk = fc.array(fc.constantFrom('claude', '-p', dummyFlag, '"go"', '&&', 'cd', '/tmp/x', '>', '/tmp/o.log', 'a b'), { maxLength: 10 }).map((words) => words.join(' '))
    fc.assert(fc.property(junk, (cmd) => {
      const run = agentRun(cmd)
      if (!run) return
      const label = runLabel(run)
      expect(label).not.toContain(dummyValue)
      expect(label).not.toContain('--api-key')
      expect(label.length).toBeLessThan(Math.max(cmd.length, 40))
    }), propParams())
  })
})
