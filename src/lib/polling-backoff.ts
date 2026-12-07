/**
 * Adaptive polling intervals for idle background checks.
 * Starts at the fast interval after any activity, `sessions.changed`, send, or window focus,
 * and steps up to the steady-state idle interval when consecutive polls observe no active bots.
 */
export const LIVE_STATUS_BACKOFF_MS = [6_000, 6_000, 15_000, 30_000, 60_000, 180_000] as const
export const BACKGROUND_WORK_BACKOFF_MS = [15_000, 15_000, 30_000, 60_000, 120_000, 300_000] as const
export const ROOM_LIST_BACKOFF_MS = [10_000, 10_000, 30_000] as const
export const ROSTER_POLL_MS = 30_000
export const DRAFTS_POLL_MS = 30_000

export interface PollingBackoff {
  currentDelay: () => number
  noteIdle: () => number
  reset: () => number
  steadyStateIdleMs: () => number
}

export function createPollingBackoff(delays: readonly number[]): PollingBackoff {
  if (!delays.length) throw new Error('polling backoff requires at least one interval')
  let step = 0
  const at = (index: number) => delays[Math.min(index, delays.length - 1)]
  return {
    currentDelay: () => at(step),
    noteIdle: () => {
      step = Math.min(step + 1, delays.length - 1)
      return at(step)
    },
    reset: () => {
      step = 0
      return at(0)
    },
    steadyStateIdleMs: () => delays[delays.length - 1],
  }
}

export interface IdleRpcBudgetInput {
  botCount: number
  liveStatusIdleMs: number
  backgroundIdleMs: number
  draftsIdleMs: number
  rosterMs: number
  heartbeatMs: number
  roomsIdleMs?: number
}

/** Steady-state JSON-RPC/s when all bots are idle and window is visible (0 when hidden). */
export function estimateIdleRpcPerSec(input: IdleRpcBudgetInput): number {
  const {
    botCount,
    liveStatusIdleMs,
    backgroundIdleMs,
    draftsIdleMs,
    rosterMs,
    heartbeatMs,
    roomsIdleMs = 0,
  } = input
  const perSecond = (calls: number, intervalMs: number) => (intervalMs > 0 ? (calls * 1_000) / intervalMs : 0)
  return (
    perSecond(botCount, liveStatusIdleMs)
    + perSecond(botCount, backgroundIdleMs)
    + perSecond(1, draftsIdleMs)
    + perSecond(1, rosterMs)
    + perSecond(1, heartbeatMs)
    + (roomsIdleMs > 0 ? perSecond(1, roomsIdleMs) : 0)
  )
}
