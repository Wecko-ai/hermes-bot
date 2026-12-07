/**
 * Optional per-turn instructions the app reads with the user message (`api_text`), never written
 * into bot profiles. Composed with work modes and caveman / voice notes.
 *
 * Hermes keeps `api_text` in `messages.api_content` and replays it on later turns, so every note is
 * short, stateless and says it is for this message only.
 */
import { cavemanApiText, modeApiText, voiceApiText, type ChatMode } from './modes'

export const BACKGROUND_TASK_NOTE = `[HermesBot turn style: background task. For this message only: ack now in 1 short warm sentence (user's language), 1-sentence milestones while working, then the full result without repeating the ack.]`

/** Background task under caveman: same rhythm, without asking for a long final answer caveman forbids. */
export const BACKGROUND_TASK_CAVEMAN_NOTE = `[HermesBot turn style: background task. For this message only: 1-line ack now, 1-line milestones, then the result.]`

export const TONE_CHARTER_NOTE = `[HermesBot tone. For this message only: warm, friendly, direct, no filler or performative enthusiasm, user's language.]`

/**
 * What caveman, voice and tone notes leave untouched. Sent once per message, after the style notes,
 * instead of being repeated in each of them.
 */
export const SCOPE_NOTE = '[HermesBot scope: chat reply only — work, files, code, emails, posts, and messages to others stay normal. Use full sentences for warnings and irreversible actions.]'

export interface TurnStyleOptions {
  backgroundTask: boolean
  toneCharter: boolean
  /** Caveman is on: the background task note takes its short form. */
  caveman?: boolean
}

export interface TurnStyle {
  caveman: boolean
  backgroundTask: boolean
  toneCharter: boolean
  /** Spoken in the voice overlay. The voice note replaces caveman. */
  voice?: { cutShort: boolean }
}

/** Appends enabled style notes after the mode / caveman / voice text. */
export function turnStyleNotes(modeText: string | undefined, baseText: string, options: TurnStyleOptions) {
  let text = modeText ?? baseText
  if (options.backgroundTask) text = `${text}\n\n${options.caveman ? BACKGROUND_TASK_CAVEMAN_NOTE : BACKGROUND_TASK_NOTE}`
  if (options.toneCharter) text = `${text}\n\n${TONE_CHARTER_NOTE}`
  return text
}

/**
 * Everything the model reads for a composer message, before shared memory and priority:
 * prompt, mode, caveman or voice note, background task, tone, then the scope note once.
 * `undefined` when nothing applies: the turn stays a plain message.
 */
export function styledApiText(prompt: string, mode: ChatMode, style: TurnStyle) {
  const caveman = style.caveman && !style.voice
  const modeLayer = style.voice
    ? voiceApiText(prompt, modeApiText(prompt, mode), style.voice.cutShort)
    : cavemanApiText(prompt, modeApiText(prompt, mode), caveman)
  let result = turnStyleNotes(modeLayer, prompt, { backgroundTask: style.backgroundTask, toneCharter: style.toneCharter, caveman })
  if (caveman || style.voice || style.toneCharter) result = `${result}\n\n${SCOPE_NOTE}`
  if (result === prompt && !modeLayer) return undefined
  return result
}
