import { fetchJson } from './http'

export type MemoryType = 'profile' | 'rules' | 'people' | 'workstreams'

export interface MemoryEntry {
  id: string
  title: string
  date: string
  source: string
  body: string
  type: MemoryType
}

export interface MemoryFile {
  type: MemoryType
  text: string
  entries: MemoryEntry[]
}

const ROUTE = '/api/shared-memory'

const requestMemory = <T>(url: string, init?: RequestInit) => fetchJson<T>(url, { init: { cache: 'no-store', ...init } })

export async function loadMemoryIndex() {
  return requestMemory<{ types: Record<MemoryType, { entries: number; preview: string }> }>(ROUTE)
}

export async function loadMemory(type: MemoryType) {
  return requestMemory<MemoryFile>(`${ROUTE}/${type}`)
}

export async function saveMemoryEntry(type: MemoryType, entry: Partial<MemoryEntry> & { title: string; body: string }) {
  return requestMemory<MemoryFile>(`${ROUTE}/${type}/entries`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(entry),
  })
}

export async function deleteMemoryEntry(type: MemoryType, id: string) {
  return requestMemory<MemoryFile>(`${ROUTE}/${type}/entries/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function searchMemory(query: string) {
  return requestMemory<{ hits: MemoryEntry[] }>(`${ROUTE}/search?${new URLSearchParams({ q: query })}`)
}

export async function loadMemorySummary() {
  return requestMemory<{ enabled: boolean; summary: string }>(`${ROUTE}/summary`)
}

/**
 * Appends the shared-memory summary to what the model reads. Without other notes (`apiText` undefined)
 * it goes after the prompt: `api_text` replaces the prompt for the model, so it must never lose it.
 */
export function sharedMemoryApiText(prompt: string, apiText: string | undefined, summary: string) {
  if (!summary.trim()) return apiText
  return `${apiText ?? prompt}\n\n${summary}`
}
/**
 * The summary a turn carries: none for a turn sent without an explicit mode (approved email, suggestion,
 * vault form), and none once the session already got it, since Hermes replays `api_text` on later turns.
 */
export function memoryForTurn(summary: string, withMemory: boolean, sentSessions: ReadonlySet<string>, sessionId: string) {
  return withMemory && !sentSessions.has(sessionId) ? summary : ''
}
