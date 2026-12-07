import { describe, expect, it } from 'vitest'
import { queuedApiText } from './delivery'
import {
  BACKGROUND_TASK_CAVEMAN_NOTE, BACKGROUND_TASK_NOTE, SCOPE_NOTE, TONE_CHARTER_NOTE, styledApiText, turnStyleNotes,
} from './turn-style'

const off = { caveman: false, backgroundTask: false, toneCharter: false }
const count = (text: string | undefined, part: string) => (text ?? '').split(part).length - 1

describe('turnStyleNotes', () => {
  it('appends background and tone notes for this message only', () => {
    const next = turnStyleNotes(undefined, 'Hello', { backgroundTask: true, toneCharter: true })
    expect(next).toBe(`Hello\n\n${BACKGROUND_TASK_NOTE}\n\n${TONE_CHARTER_NOTE}`)
    expect(BACKGROUND_TASK_NOTE).toContain('For this message only')
    expect(TONE_CHARTER_NOTE).toContain('For this message only')
  })

  it('takes the short background note under caveman', () => {
    expect(turnStyleNotes(undefined, 'Hello', { backgroundTask: true, toneCharter: false, caveman: true })).toBe(`Hello\n\n${BACKGROUND_TASK_CAVEMAN_NOTE}`)
  })

  it('leaves the text unchanged when both options are off', () => {
    expect(turnStyleNotes('Mode line', 'Hello', { backgroundTask: false, toneCharter: false })).toBe('Mode line')
  })
})

describe('styledApiText', () => {
  it('stays undefined for a plain EXEC message', () => {
    expect(styledApiText('Fais-le', 'exec', off)).toBeUndefined()
  })

  it('keeps the order: mode, caveman, background, tone, then the scope note once', () => {
    const text = styledApiText('Idée', 'brain', { caveman: true, backgroundTask: true, toneCharter: true })!
    const order = ['[HermesBot mode: BRAIN.', '[HermesBot style: caveman.', BACKGROUND_TASK_CAVEMAN_NOTE, TONE_CHARTER_NOTE, SCOPE_NOTE].map((part) => text.indexOf(part))
    expect(order.every((at, index) => at > 0 && (index === 0 || at > order[index - 1]))).toBe(true)
    expect(text.endsWith(SCOPE_NOTE)).toBe(true)
    expect(count(text, '[HermesBot scope:')).toBe(1)
    expect(count(text, 'messages to others stay normal')).toBe(1)
  })

  it('adds the scope note with caveman, voice or tone, and not for a mode or background task alone', () => {
    expect(styledApiText('x', 'exec', { ...off, caveman: true })).toContain(SCOPE_NOTE)
    expect(styledApiText('x', 'exec', { ...off, toneCharter: true })).toContain(SCOPE_NOTE)
    expect(styledApiText('x', 'exec', { ...off, voice: { cutShort: false } })).toContain(SCOPE_NOTE)
    expect(styledApiText('x', 'plan', off)).not.toContain(SCOPE_NOTE)
    expect(styledApiText('x', 'exec', { ...off, backgroundTask: true })).toBe(`x\n\n${BACKGROUND_TASK_NOTE}`)
  })

  it('caveman + background task do not contradict each other', () => {
    const text = styledApiText('x', 'exec', { ...off, caveman: true, backgroundTask: true })!
    expect(text).toContain(BACKGROUND_TASK_CAVEMAN_NOTE)
    expect(text).not.toContain(BACKGROUND_TASK_NOTE)
    expect(text).not.toMatch(/full result|as complete as needed/)
  })

  it('voice replaces caveman and keeps the cut-short note on its own line', () => {
    const text = styledApiText('x', 'exec', { ...off, caveman: true, voice: { cutShort: true } })!
    expect(text).not.toContain('[HermesBot style: caveman.')
    expect(text).toMatch(/\[HermesBot voice mode\.[^\]]+\]\n\[HermesBot voice: [^\]]+\]\n\n\[HermesBot scope:/)
  })
})

describe('queued messages', () => {
  it('keep the background task and tone notes when queued without priority', () => {
    const style = { ...off, backgroundTask: true, toneCharter: true }
    const queued = queuedApiText('Et ajoute le tableau', styledApiText('Et ajoute le tableau', 'exec', style), false)
    expect(queued).toContain(BACKGROUND_TASK_NOTE)
    expect(queued).toContain(TONE_CHARTER_NOTE)
    expect(queued).toContain(SCOPE_NOTE)
  })

  it('stay a plain message when no note applies, and add the resume note in priority', () => {
    expect(queuedApiText('Suite', styledApiText('Suite', 'exec', off), false)).toBeUndefined()
    const priority = queuedApiText('Suite', styledApiText('Suite', 'exec', { ...off, toneCharter: true }), true)
    expect(priority).toMatch(/^Suite\n\n\[HermesBot tone\..*\[HermesBot scope:.*\[HermesBot priority:/s)
    expect(queuedApiText('Suite', undefined, true)).toMatch(/^Suite\n\n\[HermesBot priority:/)
  })
})
