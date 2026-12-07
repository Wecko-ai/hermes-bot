/** Local list of dismissed card keys, bounded to the 200 most recent entries. */

export function readDiscarded(storageKey: string): string[] {
  try {
    return JSON.parse(localStorage.getItem(storageKey) || '[]')
  } catch {
    return []
  }
}

export function writeDiscarded(storageKey: string, keys: string[]): void {
  try {
    localStorage.setItem(storageKey, JSON.stringify(keys.slice(-200)))
  } catch {
    /* storage unavailable */
  }
}
