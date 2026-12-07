/** Shared JSON fetch helper with consistent error extraction. */

export interface FetchJsonOptions {
  init?: RequestInit
  errorMessage?: (status: number, body: Record<string, unknown>) => string
  attachStatus?: boolean
}

export async function fetchJson<T>(url: string, options: FetchJsonOptions = {}): Promise<T> {
  const response = await fetch(url, { credentials: 'same-origin', ...options.init })
  const body = await response.json().catch(() => ({})) as Record<string, unknown>
  if (!response.ok) {
    const message = options.errorMessage
      ? options.errorMessage(response.status, body)
      : String(body.error || response.status)
    const error = new Error(message) as Error & { status?: number }
    if (options.attachStatus) error.status = response.status
    throw error
  }
  return body as T
}
