import { describe, expect, it } from 'vitest'
import { HEARTBEAT_MS } from './reconnect'
import {
  BACKGROUND_WORK_BACKOFF_MS,
  DRAFTS_POLL_MS,
  LIVE_STATUS_BACKOFF_MS,
  ROOM_LIST_BACKOFF_MS,
  ROSTER_POLL_MS,
  createPollingBackoff,
  estimateIdleRpcPerSec,
} from './polling-backoff'

describe('polling backoff', () => {
  it('stays fast for two idle ticks, backs off smoothly, and resets immediately on focus/activity', () => {
    const backoff = createPollingBackoff(LIVE_STATUS_BACKOFF_MS)
    expect(backoff.currentDelay()).toBe(6_000)
    expect(backoff.noteIdle()).toBe(6_000)
    expect(backoff.noteIdle()).toBe(15_000)
    expect(backoff.noteIdle()).toBe(30_000)
    expect(backoff.noteIdle()).toBe(60_000)
    expect(backoff.noteIdle()).toBe(180_000)
    expect(backoff.noteIdle()).toBe(180_000)

    expect(backoff.reset()).toBe(6_000)
    expect(backoff.currentDelay()).toBe(6_000)
  })

  it('keeps steady-state idle polling at <= 0.50 RPC/s across 39 bots', () => {
    const rpcPerSec = estimateIdleRpcPerSec({
      botCount: 39,
      liveStatusIdleMs: LIVE_STATUS_BACKOFF_MS[LIVE_STATUS_BACKOFF_MS.length - 1],
      backgroundIdleMs: BACKGROUND_WORK_BACKOFF_MS[BACKGROUND_WORK_BACKOFF_MS.length - 1],
      draftsIdleMs: DRAFTS_POLL_MS,
      rosterMs: ROSTER_POLL_MS,
      heartbeatMs: HEARTBEAT_MS,
      roomsIdleMs: ROOM_LIST_BACKOFF_MS[ROOM_LIST_BACKOFF_MS.length - 1],
    })
    expect(rpcPerSec).toBeLessThanOrEqual(0.5)
  })
})
