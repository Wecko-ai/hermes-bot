import { i18n } from '../i18n'

/**
 * Composer work modes. BRAIN and PLAN go out in `api_text`: the bot reads the instruction for this
 * turn only, and the history keeps the user’s text. Hermes has no per-turn read-only mode on
 * a Bot Chat: this is an instruction given to the model, not a lock on its tools.
 */
export type ChatMode = 'brain' | 'plan' | 'exec'

export const CHAT_MODES: { id: ChatMode; label: string; title: string }[] = [
  // Getters: the text follows the interface language at read time.
  { id: 'brain', get label() { return i18n.t('modes.brain.label') }, get title() { return i18n.t('modes.brain.title') } },
  { id: 'plan', get label() { return i18n.t('modes.plan.label') }, get title() { return i18n.t('modes.plan.title') } },
  { id: 'exec', get label() { return i18n.t('modes.exec.label') }, get title() { return i18n.t('modes.exec.title') } },
]

// Hermes keeps `api_text` in `messages.api_content` and replays it on later turns: every note says it is
// for this message only, so an old note does not keep steering the conversation.
const NO_ACTION = 'Read only: do not change files, run side effects, send messages or start work.'

const INSTRUCTIONS: Partial<Record<ChatMode, string>> = {
  brain: `[HermesBot mode: BRAIN. For this message only, think with the user: test assumptions, weigh options, recommend one. ${NO_ACTION} End with your pick and open questions.]`,
  plan: `[HermesBot mode: PLAN. For this message only: plan, do not execute. ${NO_ACTION} Give ordered steps, what each touches, risks, checks. Ask blocking questions, then wait for the go.]`,
}

/** The text the model reads, or `undefined` in EXEC: the turn then stays a normal message. */
export function modeApiText(text: string, mode: ChatMode) {
  const instruction = INSTRUCTIONS[mode]
  return instruction ? `${text}\n\n${instruction}` : undefined
}

/**
 * Caveman mode (Settings > Conversations): the bot answers in 1 to 3 short lines.
 * Like a work mode, it is an instruction read with the turn: the bot's profile is never changed.
 * It only covers what the bot says in the chat: the shared scope note (`turn-style.ts`) says that
 * everything else keeps its normal style. A loose "few words" was not enough: bots kept writing full
 * status reports. The note gives a length, says it overrides the usual format, and shows an example.
 */
export const CAVEMAN_NOTE = '[HermesBot style: caveman. For this message only, override your usual format: 1-3 short lines, <50 words, user\'s language, result first, then only what the user must decide/do. Fragments OK; no greeting, filler, recap, headings or closing offer; lists only if asked. E.g. "v2 rendering, 4 fixes in." Keep numbers, names, paths, commands, negations exact.]'

/** What the model reads with caveman mode on: the mode text if there is one, then the style note. */
export function cavemanApiText(text: string, modeText: string | undefined, enabled: boolean) {
  return enabled ? `${modeText ?? text}\n\n${CAVEMAN_NOTE}` : modeText
}

/**
 * Voice mode: the user talks to the bot and hears the reply read aloud. Like caveman, a note read with
 * the turn, never written into the bot's profile, and only for messages spoken in the voice overlay.
 * It replaces the caveman note (both shape the length; the voice one also forbids what cannot be spoken).
 */
export const VOICE_NOTE = '[HermesBot voice mode. For this message only, your reply is read aloud: 1-4 short spoken sentences, under 60 words, user\'s language. No markdown, headings, lists, tables, code, links or emoji. Put anything long in a file or message, plus one sentence on what and where. At most one short question.]'
export const VOICE_CUT_NOTE = '[HermesBot voice: the user cut your last spoken reply short.]'

/** What the model reads for a spoken message: the mode text if there is one, then the voice note. */
export function voiceApiText(text: string, modeText: string | undefined, cutShort = false) {
  return `${modeText ?? text}\n\n${VOICE_NOTE}${cutShort ? `\n${VOICE_CUT_NOTE}` : ''}`
}

export function modePlaceholder(mode: ChatMode, botName: string) {
  return i18n.t(`modes.placeholder.${mode}`, { name: botName })
}

const STORAGE_KEY = 'hermesbot-modes'
const isMode = (value: unknown): value is ChatMode => CHAT_MODES.some((mode) => mode.id === value)

/** Each bot’s mode. An unknown value falls back to EXEC, the normal behavior. */
export function loadModes(): Record<string, ChatMode> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}')
    if (!saved || typeof saved !== 'object') return {}
    return Object.fromEntries(Object.entries(saved).filter((entry): entry is [string, ChatMode] => isMode(entry[1])))
  } catch {
    return {}
  }
}

export function saveModes(modes: Record<string, ChatMode>) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(modes)) } catch { /* storage unavailable */ }
}
