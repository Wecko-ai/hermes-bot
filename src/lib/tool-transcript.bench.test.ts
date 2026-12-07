import { describe, expect, it } from 'vitest'
import { createIncrementalToolTranscript, parseToolTranscript } from './tool-transcript'

describe('tool transcript streaming benchmark', () => {
  it('parses >100x fewer characters incrementally over a 50,000-character streamed reply', () => {
    const line = 'The quick brown fox inspects the workspace and summarizes findings cleanly.\n'
    const toolBlock = '[Tool call] Shell\n  command: ls -la\n  description: Inspect directory\n\n[Tool result] Shell\nok\n\n'
    let reply = `${toolBlock}`
    while (reply.length < 50_000) reply += line
    reply = reply.slice(0, 50_000)

    const chunkSize = 100
    let fullParsedChars = 0
    let buffer = ''
    const fullStart = performance.now()
    let lastFull = parseToolTranscript('')
    for (let offset = 0; offset < reply.length; offset += chunkSize) {
      buffer += reply.slice(offset, offset + chunkSize)
      fullParsedChars += buffer.length
      lastFull = parseToolTranscript(buffer)
    }
    const fullMs = performance.now() - fullStart

    const incStart = performance.now()
    const parser = createIncrementalToolTranscript()
    let lastInc = parser.snapshot()
    for (let offset = 0; offset < reply.length; offset += chunkSize) {
      parser.append(reply.slice(offset, offset + chunkSize))
      lastInc = parser.snapshot()
    }
    const incMs = performance.now() - incStart
    const ratio = fullParsedChars / Math.max(1, parser.parsedChars)

    console.info(
      `[tool-transcript-bench] 50k stream (100-char chunks): full=${fullParsedChars} chars (${fullMs.toFixed(1)} ms) vs incremental=${parser.parsedChars} chars (${incMs.toFixed(1)} ms), ratio=${ratio.toFixed(1)}x`,
    )

    expect(lastInc).toEqual(lastFull)
    expect(fullParsedChars).toBeGreaterThan(12_000_000)
    expect(ratio).toBeGreaterThan(100)
  })
})
