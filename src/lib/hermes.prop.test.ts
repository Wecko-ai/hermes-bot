import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { propParams } from '../../tests/prop-config.mjs'
import { fetchHistoryPage, isGatewayMessage, isSilentMessage, mayBecomeSilent, withoutSilentMarkers, type HermesClient } from './hermes'

// The real marker list of src/lib/hermes.ts (SILENCE_MARKERS), spelled out so a silent removal is noticed.
const MARKERS = [
  'SILENT', '[SILENT]', 'NO_REPLY', 'NO REPLY', 'NOREPLY', '[NOREPLY]', '[NO_REPLY]',
  'NO RESPONSE', '[NO RESPONSE]', '[静默]', '静默', '[沉默]', '沉默',
]
const marker = fc.constantFrom(...MARKERS)
const caseMix = (text: string, flips: boolean[]) => [...text].map((char, i) => (flips[i % flips.length] ? char.toLowerCase() : char)).join('')
const words = fc.array(fc.constantFrom('alpha', 'beta', 'gamma', 'delta', 'ok', 'done', 'Report', '42', 'x'), { minLength: 1, maxLength: 6 }).map((list) => list.join(' '))
const edge = fc.constantFrom('', '*', '**', '_', '"', '.', '*_')

describe('silence markers', () => {
  it('a marker is silent in any case, with surrounding whitespace and edge punctuation', () => {
    // Guards Inv. 27 / 5bb82b8: the app and the gateway agree on what a silent reply is.
    fc.assert(fc.property(marker, fc.array(fc.boolean(), { minLength: 1, maxLength: 4 }), edge, fc.constantFrom('', ' ', '\n', '\t '), (m, flips, punct, pad) => {
      const text = `${pad}${punct}${caseMix(m, flips)}${punct}${pad}`
      expect(isSilentMessage(text)).toBe(true)
    }), propParams())
  })

  it('a reply of plain words is never silent', () => {
    // Guards Inv. 27: an ordinary reply must never be swallowed as silence.
    fc.assert(fc.property(words, (text) => {
      expect(isSilentMessage(text)).toBe(false)
    }), propParams())
  })

  it('a bare marker stays as it is, so the caller can file the whole reply as silence', () => {
    // Guards Inv. 27: withoutSilentMarkers never empties a reply that is only a marker.
    fc.assert(fc.property(marker, fc.constantFrom('', ' ', '\n'), (m, pad) => {
      expect(withoutSilentMarkers(`${pad}${m}${pad}`)).toBe(m)
    }), propParams())
  })

  it('a marker line appended to a real reply is dropped, whatever repeats', () => {
    // Guards 5bb82b8: "Done\n\nNO_REPLY" leaves only "Done".
    fc.assert(fc.property(words, fc.array(marker, { minLength: 1, maxLength: 3 }), fc.constantFrom('\n', '\n\n', '\n \n'), (text, markers, gap) => {
      expect(withoutSilentMarkers(text + gap + markers.join(gap))).toBe(text)
    }), propParams())
  })

  it('withoutSilentMarkers is idempotent and leaves no trailing marker line behind real text', () => {
    // Guards Inv. 27: stripping once is enough, and no marker line remains after real content.
    const piece = fc.oneof(words, marker, fc.constant(''))
    fc.assert(fc.property(fc.array(piece, { maxLength: 6 }), fc.constantFrom('\n', '\n\n'), (pieces, gap) => {
      const once = withoutSilentMarkers(pieces.join(gap))
      expect(withoutSilentMarkers(once)).toBe(once)
      const lines = once.split('\n')
      const last = lines[lines.length - 1]
      if (isSilentMessage(last)) expect(lines.slice(0, -1).join('\n').trim()).toBe('')
    }), propParams())
  })

  it('mayBecomeSilent holds for every prefix of a marker while it streams, in any case', () => {
    // Guards 1cde2bb: a streaming "NO_" must not flash as a real reply before the marker completes.
    fc.assert(fc.property(marker, fc.nat(), fc.boolean(), (m, cut, lower) => {
      const chars = [...m]
      const prefix = chars.slice(0, cut % (chars.length + 1)).join('')
      expect(mayBecomeSilent(lower ? prefix.toLowerCase() : prefix)).toBe(true)
    }), propParams())
  })

  it('mayBecomeSilent is false once the text has clearly started a real reply', () => {
    // Guards 1cde2bb: text that cannot become a marker is shown at once.
    fc.assert(fc.property(fc.constantFrom('Hello', 'Done', 'Report', 'Yes', 'The'), words, (head, tail) => {
      expect(mayBecomeSilent(`${head} ${tail} and more words to pad the line out past any marker`)).toBe(false)
    }), propParams())
  })
})

describe('gateway messages', () => {
  const prefixes = [
    '[IMPORTANT: Background process', '[IMPORTANT: 3 background process', '[IMPORTANT: You are running as a scheduled cron job',
    '[ASYNC DELEGATION', '[ASYNC BATCH', '[ASYNC COMPLETE', '[CONTEXT COMPACTION', '[CONTEXT SUMMARY', '[PRIOR CONTEXT', '[END OF PRIOR CONTEXT',
    '[Cronjob "', 'Cronjob Response:', '[System:', '[System note:', '[Runtime note:', '[Your active task list', '[Planning state preserved',
    '[OUT-OF-BAND USER MESSAGE', "Message from agent '",
  ]
  const kinds = ['hidden', 'internal_notification', 'process_complete', 'async_delegation_complete', 'model_switch', 'auto_continue', 'personality_switch']

  it('a known gateway prefix is recognised, with leading whitespace and any tail', () => {
    // Guards Inv. 29: gateway deposits never show up as the user's own bubble.
    fc.assert(fc.property(fc.constantFrom(...prefixes), fc.constantFrom('', ' ', '\n', '\t'), fc.string({ maxLength: 40 }), (prefix, pad, tail) => {
      expect(isGatewayMessage(`${pad}${prefix}${tail}`)).toBe(true)
    }), propParams())
  })

  it('a known display kind marks a message as gateway whatever its text', () => {
    // Guards Inv. 29: display_kind alone is enough.
    fc.assert(fc.property(fc.constantFrom(...kinds), words, (kind, text) => {
      expect(isGatewayMessage(text, kind)).toBe(true)
    }), propParams())
  })

  it('the internal notification footer is recognised anywhere in the text', () => {
    // Guards Inv. 29: the footer identifies older rows without display_kind.
    fc.assert(fc.property(words, words, (before, after) => {
      expect(isGatewayMessage(`${before}\n[INTERNAL NOTIFICATION — generated by the Hermes gateway\n${after}`)).toBe(true)
    }), propParams())
  })

  it('plain words with no display kind are never gateway messages', () => {
    // Guards Inv. 29: a user's ordinary text is never hidden as a gateway deposit.
    fc.assert(fc.property(words, fc.constantFrom('', 'user', 'unknown'), (text, kind) => {
      expect(isGatewayMessage(text, kind)).toBe(false)
    }), propParams())
  })
})

describe('turn instructions', () => {
  const notes = [
    '[HermesBot mode: EXEC. For this turn only, work.]',
    '[HermesBot style: caveman. For this turn only, answer first.]',
    '[HermesBot turn style: background task. For this message only: ack now.]',
    '[HermesBot tone: warm and concise.]',
    '[HermesBot voice mode. For this message only, spoken.]',
    '[HermesBot voice: the user cut your last spoken reply short.]',
    '[HermesBot scope: chat reply only.]',
    '[HermesBot priority: the user interrupted your task.]',
  ]
  const history = async (content: string) => {
    const client = { request: async () => ({ messages: [{ row_id: 1, role: 'user', content, timestamp: 1000 }] }) } as unknown as HermesClient
    const page = await fetchHistoryPage(client, 'orion', 'chat-orion', 10)
    return page.messages.map((message) => message.content)
  }

  it('notes appended after a user message never reach the bubble', async () => {
    // Guards Inv. 29: the one-line app notes are stripped, leaving exactly what the user wrote.
    await fc.assert(fc.asyncProperty(words, fc.array(fc.constantFrom(...notes), { minLength: 1, maxLength: 4 }), fc.constantFrom('\n', '\n\n'), async (text, chosen, gap) => {
      expect(await history(text + gap + chosen.join(gap))).toEqual([text])
    }), propParams())
  })

  it('a note between two lines of text leaves both lines', async () => {
    // Guards Inv. 29: stripping a note in the middle does not eat the text around it.
    await fc.assert(fc.asyncProperty(words, words, fc.constantFrom(...notes), async (first, second, note) => {
      expect(await history(`${first}\n${note}\n${second}`)).toEqual([`${first}\n${second}`])
    }), propParams())
  })
})
