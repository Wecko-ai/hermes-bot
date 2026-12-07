import { describe, expect, it } from 'vitest'
import { memoryForTurn, sharedMemoryApiText } from './shared-memory'
import { styledApiText } from './turn-style'

const NOTE = '[HermesBot shared memory, sent once per conversation.]\n- Timezone: Europe/Paris'
const off = { caveman: false, backgroundTask: false, toneCharter: false }

describe('shared memory client', () => {
  it('ajoute la note partagée à api_text', () => {
    expect(sharedMemoryApiText('hello', 'hello\n\n[mode]', '[note]')).toBe('hello\n\n[mode]\n\n[note]')
    expect(sharedMemoryApiText('hello', undefined, '')).toBeUndefined()
    expect(sharedMemoryApiText('hello', 'hello\n\n[mode]', '  ')).toBe('hello\n\n[mode]')
  })

  it('B11: never drops the prompt when no other note applies', () => {
    expect(sharedMemoryApiText('Fais le point', undefined, NOTE)).toBe(`Fais le point\n\n${NOTE}`)
    // EXEC without any style: styledApiText is undefined, the prompt must still reach the model.
    const apiText = sharedMemoryApiText('Fais le point', styledApiText('Fais le point', 'exec', off), NOTE)
    expect(apiText?.startsWith('Fais le point\n\n')).toBe(true)
  })

  it('B11: an approved email (no explicit mode) goes out untouched, even with shared memory on', () => {
    const mail = '```hermes-mail-approved\nId: m3\n```'
    const summary = memoryForTurn(NOTE, false, new Set(), 'chat-1')
    expect(summary).toBe('')
    expect(sharedMemoryApiText(mail, undefined, summary)).toBeUndefined()
  })

  it('sends the summary once per session: Hermes replays api_text on later turns', () => {
    const sent = new Set<string>()
    expect(memoryForTurn(NOTE, true, sent, 'chat-1')).toBe(NOTE)
    sent.add('chat-1')
    expect(memoryForTurn(NOTE, true, sent, 'chat-1')).toBe('')
    expect(memoryForTurn(NOTE, true, sent, 'chat-2')).toBe(NOTE)
  })
})
