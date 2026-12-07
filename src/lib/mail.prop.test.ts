import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import fc from 'fast-check'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { propParams } from '../../tests/prop-config.mjs'
import type { ChatMessage } from '../types'
import { approvedMailDocument, approvedMailIds, approvedMailPrompt, mailDigest, parseMailBlock, validAddresses, type MailDraft } from './mail'

const trimAscii = (value: string) => value.replace(/^[ \t\r\n\f\v]+|[ \t\r\n\f\v]+$/g, '')
const trimBodyEnd = (value: string) => value.replace(/\r\n/g, '\n').replace(/[ \t\r\n\f\v]+$/, '')

// Includes Unicode edge whitespace/separators (U+FEFF, U+2028/2029, U+0085, U+001C-U+001F) for B4 differential checks.
const word = fc.constantFrom('alpha', 'beta', 'Re:', 'Hello', 'a@example.com', '<id@example.org>', 'café', 'été', 'naïve', '\u{1F600}', '\u{1F4E7}', '42', '-', '"q"', 'x;y', "it's", 'a:b', '\ufeff', '\u2028', '\u2029', '\u0085', '\u001c', '\u001f')
const line = fc.array(word, { maxLength: 4 }).map((list) => list.join(' '))
const nonEmptyLine = fc.array(word, { minLength: 1, maxLength: 4 }).map((list) => list.join(' '))
const bodyLine = fc.array(fc.oneof(word, fc.constant('')), { maxLength: 4 }).map((list) => trimBodyEnd(list.join(' ')))
const body = fc.array(bodyLine, { minLength: 1, maxLength: 5 }).map((lines) => lines.join('\n')).filter((text) => trimBodyEnd(text) !== '').map(trimBodyEnd)

const draftArb: fc.Arbitrary<MailDraft> = fc.record({
  id: nonEmptyLine,
  draftId: line,
  from: line,
  to: line,
  cc: line,
  subject: line,
  replyLabel: line,
  inReplyTo: line,
  references: line,
  body,
})

const covered = ['from', 'draftId', 'to', 'cc', 'subject', 'inReplyTo', 'references'] as const
const uncovered = ['id', 'replyLabel'] as const

describe('mail digest', () => {
  it('changes when any covered field changes', async () => {
    // Guards Inv. 33 / a13fb4b: the digest binds every header the script copies, so none can be swapped after approval.
    await fc.assert(fc.asyncProperty(draftArb, fc.constantFrom(...covered), nonEmptyLine, async (draft, field, other) => {
      fc.pre(trimAscii(draft[field]) !== trimAscii(other))
      expect(await mailDigest({ ...draft, [field]: other })).not.toBe(await mailDigest(draft))
    }), propParams())
  })

  it('changes when the body changes, but not for trailing whitespace', async () => {
    // Guards Inv. 33: the body is covered; trailing blanks and CRLF are normalised away.
    await fc.assert(fc.asyncProperty(draftArb, body, fc.constantFrom('', ' ', '\n', '\r\n', ' \n\n'), async (draft, other, tail) => {
      fc.pre(other !== draft.body)
      expect(await mailDigest({ ...draft, body: other })).not.toBe(await mailDigest(draft))
      expect(await mailDigest({ ...draft, body: draft.body + tail })).toBe(await mailDigest(draft))
    }), propParams())
  })

  it('does not change when an uncovered field changes', async () => {
    // Guards Inv. 33: id and reply label are display-only and must not invalidate an approval.
    await fc.assert(fc.asyncProperty(draftArb, fc.constantFrom(...uncovered), line, async (draft, field, other) => {
      expect(await mailDigest({ ...draft, [field]: other })).toBe(await mailDigest(draft))
    }), propParams())
  })

  it('ignores line breaks and edge spaces inside a header', async () => {
    // Guards Inv. 33 / Inv. 34: a header is compared as the single line the document shows.
    await fc.assert(fc.asyncProperty(draftArb, fc.constantFrom(...covered), fc.constantFrom('\n', '\r\n', '\r'), async (draft, field, brk) => {
      const spread = { ...draft, [field]: ` ${draft[field].replace(/ /g, brk)} ` }
      expect(await mailDigest(spread)).toBe(await mailDigest(draft))
    }), propParams())
  })
})

// Anything a model or a user could put in a header, including line breaks and header-looking text.
const hostile = fc.array(fc.constantFrom('a', 'B', ' ', '\n', '\r', '\r\n', ':', '-', 'To: evil@example.com', 'Bcc: x@example.org', '`', '\n\n', '\t'), { maxLength: 8 }).map((list) => list.join(''))
const hostileDraft: fc.Arbitrary<MailDraft> = fc.record({
  id: hostile, draftId: hostile, from: hostile, to: hostile, cc: hostile, subject: hostile, replyLabel: hostile, inReplyTo: hostile, references: hostile, body,
})

describe('approved document', () => {
  it('keeps every header on one line whatever the fields contain', async () => {
    // Guards Inv. 34 / dc7c53b: no CR/LF in a field can start a new header or end the header section early.
    await fc.assert(fc.asyncProperty(hostileDraft, async (draft) => {
      const doc = await approvedMailDocument(draft)
      const split = doc.indexOf('\n\n')
      const head = doc.slice(0, split).split('\n')
      expect(doc.slice(0, split)).not.toContain('\r')
      const names = head.map((entry) => /^([A-Za-z-]+):(?: |$)/.exec(entry)?.[1])
      expect(names.every(Boolean)).toBe(true)
      const order = ['Id', 'Draft-Id', 'From', 'To', 'Cc', 'Subject', 'In-Reply-To', 'References', 'Approved-Digest']
      const positions = names.map((name) => order.indexOf(name as string))
      expect(positions.every((p) => p >= 0)).toBe(true)
      expect([...positions].sort((a, b) => a - b)).toEqual(positions)
      expect(new Set(positions).size).toBe(positions.length)
      expect(names[names.length - 1]).toBe('Approved-Digest')
      for (const required of ['Id', 'From', 'To', 'Cc', 'Subject']) expect(names).toContain(required)
      expect(doc.slice(split + 2)).toBe(trimBodyEnd(draft.body))
    }), propParams())
  })

  it('parses back to the same one-line fields, and the digest recomputed from them matches', async () => {
    // Guards Inv. 33 / Inv. 34: what the script reads is exactly what was approved, hostile fields included.
    await fc.assert(fc.asyncProperty(hostileDraft, async (draft) => {
      const oneLine = (value: string) => trimAscii(value.replace(/[\r\n]+/g, ' '))
      fc.pre(oneLine(draft.id) !== '')
      const doc = await approvedMailDocument(draft)
      const parsed = parseMailBlock(doc)
      expect(parsed).not.toBeNull()
      expect(parsed).toMatchObject({
        id: oneLine(draft.id), draftId: oneLine(draft.draftId), from: oneLine(draft.from), to: oneLine(draft.to), cc: oneLine(draft.cc),
        subject: oneLine(draft.subject), inReplyTo: oneLine(draft.inReplyTo), references: oneLine(draft.references), replyLabel: '',
      })
      expect(parsed?.body).toBe(trimBodyEnd(draft.body))
      expect(doc).toContain(`Approved-Digest: ${await mailDigest(parsed as MailDraft)}\n`)
    }), propParams())
  })
})

const runs = fc.array(fc.oneof(
  fc.integer({ min: 1, max: 9 }).map((n) => '`'.repeat(n)),
  fc.constantFrom('text', ' ', '\n', '\n\n', 'code', '```js\n', '~~~'),
), { maxLength: 10 }).map((list) => list.join('')).filter((text) => trimBodyEnd(text) !== '').map(trimBodyEnd)

describe('approved prompt fence', () => {
  const fenceOf = (prompt: string) => /^(`+)hermes-mail-approved$/m.exec(prompt)?.[1] ?? ''
  const longestRun = (text: string) => Math.max(0, ...[...text.matchAll(/`+/g)].map((match) => match[0].length))

  it('uses a fence strictly longer than any backtick run in the body', async () => {
    // Guards Inv. 34 / dc7c53b: a body full of backticks can never close the approved block early.
    await fc.assert(fc.asyncProperty(draftArb, runs, async (draft, text) => {
      const prompt = await approvedMailPrompt({ ...draft, body: text })
      const fence = fenceOf(prompt)
      expect(fence.length).toBeGreaterThanOrEqual(4)
      expect(fence.length).toBeGreaterThan(longestRun(text))
      expect(prompt.endsWith(`\n${fence}`)).toBe(true)
      const lines = prompt.split('\n')
      const inner = lines.slice(lines.indexOf(`${fence}hermes-mail-approved`) + 1, -1)
      expect(inner.some((entry) => /^ {0,3}`{3,}[ \t]*$/.test(entry) && entry.trim().length >= fence.length)).toBe(false)
    }), propParams())
  })

  it('is found again in the thread with the id it carried', async () => {
    // Guards Inv. 33: an approved draft survives a reload, even with fences in its body.
    await fc.assert(fc.asyncProperty(draftArb, runs, async (draft, text) => {
      const prompt = await approvedMailPrompt({ ...draft, body: text })
      const message: ChatMessage = { id: 'u1', role: 'user', content: prompt, createdAt: null }
      expect(approvedMailIds([message]).has(trimAscii(draft.id))).toBe(true)
    }), propParams())
  })
})

// Differential: the same canonical digest must come out of TS and of the sending script.
const script = fileURLToPath(new URL('../../skills/mail-approval/scripts/prepare_approved.py', import.meta.url))
const hasPython = spawnSync('python3', ['--version']).status === 0
const driver = [
  'import importlib.util, json, sys',
  'sys.stdin.reconfigure(encoding="utf-8")',
  'sys.stdout.reconfigure(encoding="utf-8")',
  `spec = importlib.util.spec_from_file_location("prepare_approved", ${JSON.stringify(script)})`,
  'mod = importlib.util.module_from_spec(spec)',
  'spec.loader.exec_module(mod)',
  'for raw in sys.stdin:',
  '    job = json.loads(raw)',
  '    if job["op"] == "digest":',
  '        out = {"digest": mod.digest(job["headers"], job["body"])}',
  '    else:',
  '        headers, body = mod.parse_approved(job["text"])',
  '        out = {"digest": mod.digest(headers, body), "declared": headers.get("approved-digest", ""), "body": body}',
  '    sys.stdout.write(json.dumps(out) + "\\n")',
  '    sys.stdout.flush()',
].join('\n')

describe.skipIf(!hasPython)('TS and Python agree', () => {
  let child: ChildProcessWithoutNullStreams
  let pending: ((value: Record<string, string>) => void)[] = []
  const ask = (job: unknown) => new Promise<Record<string, string>>((resolve) => {
    pending.push(resolve)
    child.stdin.write(`${JSON.stringify(job)}\n`)
  })

  beforeAll(() => {
    child = spawn('python3', ['-I', '-u', '-c', driver], { stdio: 'pipe' })
    createInterface({ input: child.stdout }).on('line', (text) => pending.shift()?.(JSON.parse(text)))
  })
  afterAll(() => { child.kill() })

  it('computes the same digest from the same fields and body', async () => {
    // Guards Inv. 33 / a13fb4b: mailDigest (app) and digest (script) share one canonical form.
    await fc.assert(fc.asyncProperty(draftArb, async (draft) => {
      const headers = { from: draft.from, 'draft-id': draft.draftId, to: draft.to, cc: draft.cc, subject: draft.subject, 'in-reply-to': draft.inReplyTo, references: draft.references }
      const result = await ask({ op: 'digest', headers, body: draft.body })
      expect(result.digest).toBe(await mailDigest(draft))
    }), propParams())
  })

  it('reads an approved document and finds the digest the app declared', async () => {
    // Guards Inv. 33 / a13fb4b: the script accepts exactly the documents the app writes.
    await fc.assert(fc.asyncProperty(draftArb, async (draft) => {
      const doc = await approvedMailDocument(draft)
      const result = await ask({ op: 'parse', text: doc })
      expect(result.declared).toBe(await mailDigest(draft))
      expect(result.digest).toBe(result.declared)
      expect(result.body).toBe(draft.body)
    }), propParams())
  })

  it('B4: agrees between TS and Python on U+FEFF, U+2028/2029, U+0085 and U+001C-U+001F whitespace edges', async () => {
    for (const marker of ['\ufeff', '\u2028', '\u2029', '\u0085', '\u001c', '\u001d', '\u001e', '\u001f']) {
      const edgeDraft: MailDraft = {
        id: `m-${marker}`,
        draftId: `42${marker}`,
        from: `${marker}sender@example.com${marker}`,
        to: `to@example.com${marker}`,
        cc: '',
        subject: `Subject ${marker}`,
        replyLabel: '',
        inReplyTo: `<id@example.com>${marker}`,
        references: '',
        body: `Body line\n\n${marker}`,
      }
      const doc = await approvedMailDocument(edgeDraft)
      const parsed = await ask({ op: 'parse', text: doc })
      expect(parsed.declared).toBe(await mailDigest(edgeDraft))
      expect(parsed.digest).toBe(parsed.declared)
      expect(parsed.body).toBe(`Body line\n\n${marker}`)
    }
  })
})

describe('validAddresses properties (B9)', () => {
  const localPart = fc.constantFrom('a', 'alice', 'bot-1')
  const domainPart = fc.constantFrom('example.com', 'sub.example.org')
  const validBare = fc.tuple(localPart, domainPart).map(([l, d]) => `${l}@${d}`)
  const validDisplay = fc.tuple(fc.constantFrom('Alice', 'Team Lead'), validBare).map(([name, addr]) => `${name} <${addr}>`)

  it('accepts valid bare or named addresses and rejects spoofed or unclosed forms', () => {
    fc.assert(fc.property(fc.oneof(validBare, validDisplay), (addr) => {
      expect(validAddresses(addr)).toBe(true)
    }), propParams())
    const bad = fc.oneof(
      fc.tuple(validBare, validBare).map(([a, b]) => `${a}<${b}>`),
      fc.tuple(validBare, validBare).map(([a, b]) => `${a} <${b}>`),
      validBare.map((a) => `foo <${a}`),
      validBare.map((a) => `foo <${a}> extra`),
      validBare.map((a) => `<${a}`),
    )
    fc.assert(fc.property(bad, (addr) => {
      expect(validAddresses(addr)).toBe(false)
    }), propParams())
  })
})
