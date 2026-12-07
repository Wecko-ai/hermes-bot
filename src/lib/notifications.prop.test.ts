import fc from 'fast-check'
import { beforeEach, describe, expect, it } from 'vitest'
import { propParams } from '../../tests/prop-config.mjs'
import { forgetTurn, noteTurnEvent, noteTurnInput, noteTurnSilence, resetTurns, turnEndsFromRows, turnForUser, turnReply } from './notifications'

// Property tests for the end-of-turn notification decision: who started the turn and whether it ended in silence.

const SLUGS = ['orion', 'iris'] as const
type Slug = (typeof SLUGS)[number]

// User rows and gateway/bot rows. The incoming-message wrapper is what another bot's message looks like.
const userText = fc.constantFrom('Give me the status.', 'Write the summary.', 'Hello', 'What changed today?')
const botText = fc.constantFrom('Nova', 'Vega', 'Sage').map((name) => `Message from ${name} (@${name.toLowerCase()}): please review the plan`)
const inputText = fc.oneof(userText, botText)
// Replies: real text, a blank string, or a silence marker.
const replyText = fc.constantFrom('All done.', 'Here is the plan.', '', '   ', '[SILENT]')
const isSilentModel = (text: string) => !text.trim() || text === '[SILENT]'
const isBotInput = (text: string) => text.startsWith('Message from ')

type Op =
  | { op: 'start'; slug: Slug }
  | { op: 'delta'; slug: Slug; type: string }
  | { op: 'complete'; slug: Slug; text: string | undefined }
  | { op: 'silence'; slug: Slug; text: string }
  | { op: 'input'; slug: Slug; input: string | null; reply: string | null | undefined }
  | { op: 'forget'; slug: Slug }

const slugArb = fc.constantFrom(...SLUGS)
const opArb: fc.Arbitrary<Op> = fc.oneof(
  slugArb.map((slug) => ({ op: 'start' as const, slug })),
  fc.record({ op: fc.constant('delta' as const), slug: slugArb, type: fc.constantFrom('message.delta', 'tool.start', 'tool.complete', 'reasoning.delta', 'status.update') }),
  fc.record({ op: fc.constant('complete' as const), slug: slugArb, text: fc.option(replyText, { nil: undefined }) }),
  fc.record({ op: fc.constant('silence' as const), slug: slugArb, text: replyText }),
  fc.record({ op: fc.constant('input' as const), slug: slugArb, input: fc.option(inputText, { nil: null }), reply: fc.option(replyText, { nil: undefined }) }),
  fc.record({ op: fc.constant('forget' as const), slug: slugArb }),
)

function apply(op: Op) {
  switch (op.op) {
    case 'start': return noteTurnEvent(op.slug, { type: 'message.start', payload: {} })
    case 'delta': return noteTurnEvent(op.slug, { type: op.type, payload: { text: 'partial' } })
    case 'complete': return noteTurnEvent(op.slug, { type: 'message.complete', payload: op.text === undefined ? {} : { text: op.text } })
    case 'silence': return noteTurnSilence(op.slug, op.text)
    case 'input': return noteTurnInput(op.slug, op.input, op.reply)
    case 'forget': return forgetTurn(op.slug)
  }
}

type ModelTurn = { fromBot: boolean; silent: boolean; known: boolean }
type Model = Record<Slug, ModelTurn | undefined>

// Reference model: one record per bot, replaced by each event.
function step(model: Model, op: Op): Model {
  const current = model[op.slug]
  const next = { ...model }
  switch (op.op) {
    case 'start': next[op.slug] = { fromBot: false, silent: false, known: false }; break
    case 'complete': next[op.slug] = {
      fromBot: current?.known ? current.fromBot : false,
      known: current?.known ?? false,
      silent: op.text !== undefined && isSilentModel(op.text),
    }; break
    case 'silence': if (current) next[op.slug] = { ...current, silent: isSilentModel(op.text) }; break
    case 'input': next[op.slug] = {
      fromBot: op.input !== null && isBotInput(op.input),
      known: op.input !== null,
      silent: op.reply == null ? Boolean(current?.silent) : isSilentModel(op.reply),
    }; break
    case 'forget': next[op.slug] = undefined; break
    case 'delta': break
  }
  return next
}

const due = (turn: ModelTurn | undefined) => Boolean(turn?.known && !turn.fromBot && !turn.silent)

describe('turn notification properties', () => {
  beforeEach(() => resetTurns())

  it('turnForUser follows the reference model over any event sequence, for both bots', () => {
    // Guards 5bb82b8 and Inv. 28: the decision comes from this turn's own events, never from a previous turn.
    fc.assert(fc.property(fc.array(opArb, { maxLength: 40 }), (ops) => {
      resetTurns()
      let model: Model = { orion: undefined, iris: undefined }
      for (const op of ops) {
        apply(op)
        model = step(model, op)
        for (const slug of SLUGS) expect(turnForUser(slug)).toBe(due(model[slug]))
      }
    }), propParams())
  })

  it('a turn started by another bot never notifies, whatever follows until the next input', () => {
    // Guards Inv. 28: gateway-originated or background turns stay quiet.
    const after = fc.array(fc.oneof(
      fc.constantFrom('message.delta', 'tool.start', 'tool.complete').map((type) => ({ type, text: 'x' as string | undefined })),
      replyText.map((text) => ({ type: 'message.complete', text: text as string | undefined })),
      fc.constant({ type: 'message.complete', text: undefined as string | undefined }),
    ), { maxLength: 8 })
    fc.assert(fc.property(botText, fc.option(replyText, { nil: undefined }), after, (input, reply, events) => {
      resetTurns()
      noteTurnEvent('orion', { type: 'message.start', payload: {} })
      noteTurnInput('orion', input, reply)
      for (const event of events) {
        noteTurnEvent('orion', { type: event.type, payload: event.text === undefined ? {} : { text: event.text } })
        expect(turnForUser('orion')).toBe(false)
      }
    }), propParams())
  })

  it('an unreadable input or a missing input never notifies, even after a user turn', () => {
    // Guards 5bb82b8: the previous turn's flag is never reused when the input is unknown.
    fc.assert(fc.property(userText, replyText, fc.boolean(), (text, reply, reset) => {
      resetTurns()
      noteTurnInput('orion', text, 'All done.')
      expect(turnForUser('orion')).toBe(true)
      if (reset) forgetTurn('orion')
      else noteTurnInput('orion', null, reply)
      expect(turnForUser('orion')).toBe(false)
      noteTurnEvent('orion', { type: 'message.start', payload: {} })
      noteTurnEvent('orion', { type: 'message.complete', payload: { text: reply } })
      expect(turnForUser('orion')).toBe(false)
    }), propParams())
  })

  it('a user turn notifies exactly when its reply is not silent', () => {
    // Guards 1cde2bb and Inv. 28: a finished user turn is due unless it ended in silence; an absent reply is not silence.
    fc.assert(fc.property(userText, fc.option(replyText, { nil: undefined }), (text, reply) => {
      resetTurns()
      noteTurnEvent('orion', { type: 'message.start', payload: {} })
      noteTurnInput('orion', text)
      noteTurnEvent('orion', { type: 'message.complete', payload: reply === undefined ? {} : { text: reply } })
      expect(turnForUser('orion')).toBe(reply === undefined || !isSilentModel(reply))
    }), propParams())
  })

  it('events of one bot never change the verdict of another', () => {
    // Guards Inv. 28: no state leaks between sessions or profiles.
    fc.assert(fc.property(fc.array(opArb, { maxLength: 30 }), (ops) => {
      resetTurns()
      for (const op of ops.filter((item) => item.slug === 'orion')) apply(op)
      const alone = turnForUser('orion')
      resetTurns()
      for (const op of ops) apply(op)
      expect(turnForUser('orion')).toBe(alone)
    }), propParams())
  })
})

describe('turnEndsFromRows properties', () => {
  const word = fc.constantFrom('alpha', 'beta', 'gamma', 'ready')
  const nonBlank = word.map((value) => `${value} text`)
  const maybeBlank = fc.oneof(nonBlank, fc.constantFrom('', '  '))

  // A row that opens a turn: a user row (plain string or content parts) or a message.start that carries text.
  const inputRow = nonBlank.chain((text) => fc.constantFrom(
    { input: text, row: { role: 'user', content: text } as unknown },
    { input: text, row: { role: 'user', content: [{ type: 'text', text }] } as unknown },
    { input: text, row: { type: 'message.start', payload: { text } } as unknown },
    { input: text, row: { message: { role: 'user', content: text } } as unknown },
  ))
  // Rows that follow the input inside the same turn: tool rows, assistant rows, completions, empty starts.
  const tailRow = fc.oneof(
    nonBlank.map((content) => ({ kind: 'tool' as const, row: { role: 'tool', content } as unknown })),
    fc.constant({ kind: 'tool' as const, row: { type: 'message.start', payload: {} } as unknown }),
    fc.constant({ kind: 'tool' as const, row: { type: 'tool.start', payload: { name: 'search' } } as unknown }),
    maybeBlank.map((content) => ({ kind: 'reply' as const, text: content.trim() ? content : '', row: { role: 'assistant', content } as unknown })),
    maybeBlank.map((text) => ({ kind: 'reply' as const, text, row: { type: 'message.complete', payload: { text } } as unknown })),
  )
  const oldRows = fc.array(fc.oneof(
    nonBlank.map((content) => ({ role: 'user', content }) as unknown),
    nonBlank.map((content) => ({ role: 'assistant', content }) as unknown),
    nonBlank.map((text) => ({ type: 'message.complete', payload: { text } }) as unknown),
  ), { maxLength: 4 })

  it('reads the latest input and the last reply after it, ignoring older turns', () => {
    // Guards 5bb82b8: the reply and input belong to the latest turn, older rows never leak in.
    fc.assert(fc.property(oldRows, inputRow, fc.array(tailRow, { maxLength: 6 }), (older, opener, tail) => {
      const rows = [...older, opener.row, ...tail.map((item) => item.row)]
      const lastReply = [...tail].reverse().find((item) => item.kind === 'reply')
      const result = turnEndsFromRows(rows)
      expect(result.input).toBe(opener.input)
      expect(result.reply).toBe(lastReply && 'text' in lastReply ? lastReply.text : null)
    }), propParams())
  })

  it('an empty message.start is never the input and rows without any user text give no input', () => {
    // Guards 5bb82b8: an empty message.start payload does not count as the input.
    fc.assert(fc.property(fc.array(tailRow, { maxLength: 6 }), (tail) => {
      expect(turnEndsFromRows(tail.map((item) => item.row)).input).toBeNull()
    }), propParams())
  })

  it('feeds turnForUser consistently: bot rows never notify, user rows do unless silent', () => {
    // Guards Inv. 28: rows read from history decide the same way as live events.
    const reply = fc.constantFrom('All done.', '[SILENT]', 'Plan ready.')
    fc.assert(fc.property(inputText, reply, (text, answer) => {
      resetTurns()
      const rows = [{ role: 'user', content: text }, { role: 'assistant', content: answer }]
      const ends = turnEndsFromRows(rows)
      noteTurnInput('iris', ends.input, ends.reply)
      expect(turnForUser('iris')).toBe(!isBotInput(text) && answer !== '[SILENT]')
      expect(turnForUser('orion')).toBe(false)
    }), propParams())
  })

  it('B5: turnReply never returns a silent marker or blank message as a notification reply', () => {
    const now = 1_700_000_000_000
    const createdAt = new Date(now - 1_000).toISOString()
    const silent = fc.constantFrom('NO_REPLY', 'NOREPLY', '[SILENT]', 'NO_REPLY ', '\n[SILENT]\n', '', '   ')
    fc.assert(fc.property(silent, (content) => {
      expect(turnReply([{ role: 'assistant', content, createdAt }], now)).toBeUndefined()
    }), propParams())
    expect(turnReply([{ role: 'assistant', content: 'All done.', createdAt }], now)).toBe('All done.')
  })
})
