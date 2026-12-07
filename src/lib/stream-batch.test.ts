import { describe, expect, it, vi } from 'vitest'
import { createStreamBatch } from './stream-batch'

describe('createStreamBatch', () => {
  it('coalesces multiple deltas into a single flush per animation frame', () => {
    const flushed: string[] = []
    let queued: (() => void) | undefined
    const schedule = vi.fn((cb: () => void) => {
      queued = cb
      return 42
    })
    const cancel = vi.fn()
    const batch = createStreamBatch((text) => flushed.push(text), { schedule, cancel })

    batch.push('Hel')
    batch.push('lo ')
    batch.push('world')
    expect(schedule).toHaveBeenCalledTimes(1)
    expect(flushed).toEqual([])

    const runFrame = () => {
      const cb = queued
      queued = undefined
      cb?.()
    }
    runFrame()
    expect(flushed).toEqual(['Hello world'])

    batch.push('!')
    expect(schedule).toHaveBeenCalledTimes(2)
    runFrame()
    expect(flushed).toEqual(['Hello world', '!'])
  })

  it('flushes synchronously and cancels pending frame on demand (hidden window / turn end)', () => {
    const flushed: string[] = []
    const cancel = vi.fn()
    const batch = createStreamBatch((text) => flushed.push(text), {
      schedule: () => 99,
      cancel,
    })

    batch.push('A')
    batch.push('B')
    batch.flush()
    expect(cancel).toHaveBeenCalledWith(99)
    expect(flushed).toEqual(['AB'])
    expect(batch.pending()).toBe('')
  })

  it('clear drops buffered deltas and cancels scheduled frame', () => {
    const flushed: string[] = []
    const cancel = vi.fn()
    const batch = createStreamBatch((text) => flushed.push(text), {
      schedule: () => 7,
      cancel,
    })

    batch.push('stale')
    batch.clear()
    expect(cancel).toHaveBeenCalledWith(7)
    expect(batch.pending()).toBe('')
    batch.flush()
    expect(flushed).toEqual([])
  })

  it('delivers 100% of buffered deltas synchronously on turn end when rAF is suspended in a hidden window', () => {
    let nextId = 1
    const pendingFrames = new Map<number, () => void>()
    const schedule = vi.fn((cb: () => void) => {
      const id = nextId++
      pendingFrames.set(id, cb)
      return id
    })
    const cancel = vi.fn((id: number) => {
      pendingFrames.delete(id)
    })

    let streamingStore = ''
    const delivered: string[] = []
    const batch = createStreamBatch((chunk) => {
      streamingStore += chunk
      delivered.push(chunk)
    }, { schedule, cancel })

    // Simulate document.hidden === true: deltas arrive, rAF is scheduled, but frames never fire.
    batch.push('First ')
    batch.push('part, ')
    batch.push('second part.')
    expect(schedule).toHaveBeenCalledTimes(1)
    expect(pendingFrames.size).toBe(1)
    expect(streamingStore).toBe('')

    // Turn ends (message.complete): flush() must cancel the suspended rAF and commit synchronously.
    batch.flush()
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(pendingFrames.size).toBe(0)
    expect(streamingStore).toBe('First part, second part.')
    expect(delivered).toEqual(['First part, second part.'])
    expect(batch.pending()).toBe('')

    // Even if a suspended callback were somehow invoked later, nothing duplicates.
    for (const cb of pendingFrames.values()) cb()
    expect(streamingStore).toBe('First part, second part.')
  })
})
