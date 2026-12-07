/**
 * Size budget of the notes the app adds to `api_text`. Hermes keeps `api_text` in `messages.api_content`
 * and replays it on every later turn, so each character here is paid again for the rest of the session.
 * The rules each note carries are checked too: shortening must never drop one.
 */
import { describe, expect, it } from 'vitest'
import type { Bot } from '../types'
import { BOT_KICKOFF_TEXT, kickoffApiText } from './bot-kickoff'
import { priorityApiText, queuedApiText } from './delivery'
import { withMentionNote, withoutMentionNote } from './mentions'
import { CAVEMAN_NOTE, VOICE_CUT_NOTE, VOICE_NOTE, modeApiText, type ChatMode } from './modes'
import {
  BACKGROUND_TASK_CAVEMAN_NOTE, BACKGROUND_TASK_NOTE, SCOPE_NOTE, TONE_CHARTER_NOTE, styledApiText, type TurnStyle,
} from './turn-style'

const bot = (slug: string, name: string): Bot => ({ slug, name, role: '', section: '', sectionId: '', model: '', status: 'idle', preview: '', timestamp: null, unread: 0, hidden: false })
const roster = [bot('nova', 'Nova'), bot('sage', 'Sage')]
const after = (text: string | undefined, prefix: string) => (text ?? '').slice(prefix.length + 2)
const modeNote = (mode: ChatMode) => after(modeApiText('x', mode), 'x')
const priorityNote = after(priorityApiText('x'), 'x')
const mentionNote = after(withMentionNote('x @sage', roster, 'nova'), 'x @sage')
const mentionBoilerplate = mentionNote.replace('@sage = agent profile "sage" ("Sage")', '')
const onboardingNote = after(kickoffApiText({ title: 'Léa', slug: 'lea', language: 'fr' }), BOT_KICKOFF_TEXT).replace('"Léa"', '""').replace('"lea"', '""')

const NOTES: [string, string, number][] = [
  ['BRAIN', modeNote('brain'), 240],
  ['PLAN', modeNote('plan'), 250],
  ['CAVEMAN_NOTE', CAVEMAN_NOTE, 360],
  ['VOICE_NOTE', VOICE_NOTE, 300],
  ['VOICE_CUT_NOTE', VOICE_CUT_NOTE, 65],
  ['BACKGROUND_TASK_NOTE', BACKGROUND_TASK_NOTE, 200],
  ['BACKGROUND_TASK_CAVEMAN_NOTE', BACKGROUND_TASK_CAVEMAN_NOTE, 120],
  ['TONE_CHARTER_NOTE', TONE_CHARTER_NOTE, 120],
  ['SCOPE_NOTE', SCOPE_NOTE, 170],
  ['PRIORITY_NOTE', priorityNote, 130],
  ['mention boilerplate', mentionBoilerplate, 165],
  ['onboarding', onboardingNote, 290],
]

/** The largest `api_text` a composer message can carry, shared memory aside. */
function worstCase() {
  const prompt = withMentionNote('x @sage', roster, 'nova')
  const styles: TurnStyle[] = [
    { caveman: true, backgroundTask: true, toneCharter: true },
    { caveman: false, backgroundTask: true, toneCharter: true },
    { caveman: false, backgroundTask: false, toneCharter: false, voice: { cutShort: true } },
  ]
  const sizes = (['brain', 'plan', 'exec'] as ChatMode[]).flatMap((mode) => styles.map((style) =>
    (queuedApiText(prompt, styledApiText(prompt, mode, style), true) ?? '').length - 'x @sage'.length))
  return Math.max(...sizes)
}

describe('note budget', () => {
  it.each(NOTES)('%s stays within its budget', (_name, note, max) => {
    expect(note.length).toBeGreaterThan(0)
    expect(note.length).toBeLessThanOrEqual(max)
    // One line, closed: the display filter strips it if it ever reaches `content`.
    expect(note).not.toContain('\n')
    expect(note.endsWith(']')).toBe(true)
  })

  it('keeps the whole worst case under 1700 characters, shared memory aside', () => {
    expect(worstCase()).toBeLessThanOrEqual(1_700)
  })

  it('keeps the kickoff sentence as it is', () => {
    expect(BOT_KICKOFF_TEXT).toBe('New bot: introduce yourself and ask me what your role is.')
    expect(BOT_KICKOFF_TEXT).toHaveLength(57)
  })

  it('says every style or mode note is for this message only (Hermes replays api_text)', () => {
    for (const note of [modeNote('brain'), modeNote('plan'), CAVEMAN_NOTE, VOICE_NOTE, BACKGROUND_TASK_NOTE, BACKGROUND_TASK_CAVEMAN_NOTE, TONE_CHARTER_NOTE]) {
      expect(note).toContain('For this message only')
    }
  })
})

describe('mandatory rules survive the shortening', () => {
  it('BRAIN and PLAN', () => {
    for (const mode of ['brain', 'plan'] as const) {
      expect(modeNote(mode)).toContain('Read only: do not change files, run side effects, send messages or start work.')
    }
    for (const rule of ['think with the user', 'assumptions', 'options', 'recommend one', 'open questions']) expect(modeNote('brain')).toContain(rule)
    for (const rule of ['do not execute', 'ordered steps', 'what each touches', 'risks', 'checks', 'blocking questions', 'wait for the go']) expect(modeNote('plan')).toContain(rule)
  })

  it('caveman', () => {
    for (const rule of ['override your usual format', '1-3 short lines', '<50 words', "user's language", 'result first', 'what the user must decide/do', 'Fragments OK', 'no greeting, filler, recap, headings or closing offer', 'lists only if asked', 'E.g. "', 'Keep numbers, names, paths, commands, negations exact']) {
      expect(CAVEMAN_NOTE).toContain(rule)
    }
  })

  it('voice', () => {
    for (const rule of ['read aloud', '1-4 short spoken sentences', 'under 60 words', "user's language", 'No markdown, headings, lists, tables, code, links or emoji', 'file or message', 'one sentence on what and where', 'At most one short question']) {
      expect(VOICE_NOTE).toContain(rule)
    }
    expect(VOICE_CUT_NOTE).toContain('cut your last spoken reply short')
  })

  it('background task, tone, scope and priority', () => {
    for (const rule of ['ack now', '1 short warm sentence', "user's language", '1-sentence milestones', 'full result', 'without repeating the ack']) expect(BACKGROUND_TASK_NOTE).toContain(rule)
    for (const rule of ['1-line ack', '1-line milestones', 'the result']) expect(BACKGROUND_TASK_CAVEMAN_NOTE).toContain(rule)
    expect(BACKGROUND_TASK_CAVEMAN_NOTE).not.toMatch(/full result|as complete as needed/)
    for (const rule of ['friendly', 'direct', 'no filler or performative enthusiasm', "user's language"]) expect(TONE_CHARTER_NOTE).toContain(rule)
    expect(SCOPE_NOTE).toBe('[HermesBot scope: chat reply only — work, files, code, emails, posts, and messages to others stay normal. Use full sentences for warnings and irreversible actions.]')
    for (const rule of ['handle this first', 'resume your interrupted task where it stopped', 'unless this changes or cancels it']) expect(priorityNote).toContain(rule)
  })

  it('the scope clause lives only in SCOPE_NOTE', () => {
    for (const note of [CAVEMAN_NOTE, VOICE_NOTE, TONE_CHARTER_NOTE, BACKGROUND_TASK_NOTE]) {
      expect(note).not.toMatch(/messages to others|irreversible/)
    }
  })

  it('mentions keep the roster prefix the display filter looks for', () => {
    expect(mentionNote.startsWith('[@mentions resolved from the Bot Mode roster')).toBe(true)
    for (const rule of ['message_agent', 'write your own message', 'never the user’s text verbatim', 'say so']) expect(mentionNote).toContain(rule)
    expect(withoutMentionNote(withMentionNote('x @sage', roster, 'nova'))).toBe('x @sage')
  })

  it('onboarding', () => {
    const note = kickoffApiText({ title: 'Léa', slug: 'lea', language: 'fr' })
    for (const rule of ['Your name is "Léa"', 'Hermes profile "lea"', 'in French', 'Greet them', 'ask what role they want you to have', 'confirm it', 'record it durably (memory and SOUL.md)', 'Do nothing else until your role is known.']) {
      expect(note).toContain(rule)
    }
  })
})
