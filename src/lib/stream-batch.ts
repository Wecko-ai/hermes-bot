/**
 * Batches high-frequency `message.delta` tokens into at most one store update per animation frame.
 * Callers MUST call `flush()` synchronously on `message.complete`, errors, stops, and profile switches
 * because `requestAnimationFrame` pauses while the window is hidden.
 */
export interface StreamBatch {
  push: (chunk: string) => void
  flush: () => void
  clear: () => void
  pending: () => string
  dispose: () => void
}

interface StreamBatchOptions {
  schedule?: (cb: () => void) => number
  cancel?: (id: number) => void
}

export function createStreamBatch(onFlush: (text: string) => void, options: StreamBatchOptions = {}): StreamBatch {
  const schedule = options.schedule ?? (typeof requestAnimationFrame === 'function' ? (cb) => requestAnimationFrame(cb) : null)
  const cancel = options.cancel ?? (typeof cancelAnimationFrame === 'function' ? (id) => cancelAnimationFrame(id) : null)
  let buffer = ''
  let frameId: number | null = null

  const cancelScheduled = () => {
    if (frameId === null) return
    cancel?.(frameId)
    frameId = null
  }

  const flush = () => {
    cancelScheduled()
    if (!buffer) return
    const text = buffer
    buffer = ''
    onFlush(text)
  }

  const push = (chunk: string) => {
    if (!chunk) return
    buffer += chunk
    if (!schedule) {
      flush()
      return
    }
    if (frameId === null) {
      frameId = schedule(() => {
        frameId = null
        flush()
      })
    }
  }

  const clear = () => {
    cancelScheduled()
    buffer = ''
  }

  return {
    push,
    flush,
    clear,
    pending: () => buffer,
    dispose: clear,
  }
}
