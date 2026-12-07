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
})
