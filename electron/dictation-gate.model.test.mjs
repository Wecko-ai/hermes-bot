import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import gateModule from './dictation-gate.cjs'
import speechModule from './speech.cjs'

const {
  createDictationGate,
  GESTURE_MS,
  START_WINDOW_MS,
  MAX_LISTEN_MS,
  CONVERSATION_MS,
  RELISTEN_MAX_LISTEN_MS,
  MAX_RELISTENS,
  MIN_SPEECH_MS,
} = gateModule
const { maySay } = speechModule

const inFront = { focused: true, visible: true }
const click = { type: 'mouseDown', button: 'left' }
const enter = { type: 'keyDown', key: 'Enter', isAutoRepeat: false }
const TIME_REGIONS = [0, GESTURE_MS, START_WINDOW_MS, RELISTEN_MAX_LISTEN_MS, MAX_LISTEN_MS, CONVERSATION_MS]

describe('dictation-gate state machine model (invariants 1-9)', () => {
  it('explores reachable states across time boundaries and proves invariants 1-8', () => {
    const ACTIONS = [
      'click',
      'enter',
      'typingSpace',
      'typingChar',
      'typingRepeatEnter',
      'mayPrepare',
      'openConversation',
      'closeConversation',
      'mayRelistenFront',
      'mayRelistenBlurred',
      'mayRelistenHidden',
      'mayRelistenCallerListening',
      'armGesture',
      'armRelisten',
      'noteSpeechEndShort',
      'noteSpeechEndAudible',
      'takeStartFront',
      'takeStartBlurred',
      'takeStartHidden',
      'setListeningTrue',
      'setListeningFalse',
      'disarm',
      'adv2000',
      'adv2001',
      'adv10000',
      'adv10001',
      'adv30000',
      'adv120000',
      'adv600000',
      'adv600001',
    ]

    function runSequence(seq) {
      let now = 1_000_000
      const gate = createDictationGate({ now: () => now })
      // Shadow specification of the hardened gate.
      const shadow = {
        gestureAt: null, // number | null
        issuedKind: 'none', // 'none' | 'gesture' | 'relisten'
        armedAt: null, // number | null
        armedRelisten: false,
        convUntil: 0,
        speechCredit: false,
        relistens: 0,
        listening: false,
      }
      let gestureToken = null
      let relistenToken = null
      let lastOutcome = null

      for (const act of seq) {
        switch (act) {
          case 'click':
          case 'enter': {
            gate.noteInput(act === 'click' ? click : enter)
            shadow.gestureAt = now
            shadow.issuedKind = 'none'
            gestureToken = null
            relistenToken = null
            break
          }
          case 'typingSpace': {
            gate.noteInput({ type: 'keyDown', key: ' ', isAutoRepeat: false })
            break
          }
          case 'typingChar': {
            gate.noteInput({ type: 'keyDown', key: 'a', isAutoRepeat: false })
            break
          }
          case 'typingRepeatEnter': {
            gate.noteInput({ type: 'keyDown', key: 'Enter', isAutoRepeat: true })
            break
          }
          case 'mayPrepare': {
            const token = gate.mayPrepare()
            const expectedOk = shadow.gestureAt !== null && now - shadow.gestureAt <= GESTURE_MS
            expect(token !== null).toBe(expectedOk)
            // Consumed in all cases: a second immediate prepare must fail (Inv. 1, Inv. 3).
            expect(gate.mayPrepare()).toBeNull()
            shadow.gestureAt = null
            if (expectedOk) {
              shadow.issuedKind = 'gesture'
              shadow.armedAt = null
              shadow.armedRelisten = false
              gestureToken = token
              relistenToken = null
            }
            lastOutcome = token !== null
            break
          }
          case 'openConversation': {
            const until = gate.openConversation()
            const expectedOk = shadow.gestureAt !== null && now - shadow.gestureAt <= GESTURE_MS
            expect(until > 0).toBe(expectedOk)
            shadow.gestureAt = null
            if (expectedOk) {
              expect(until).toBe(now + CONVERSATION_MS)
              shadow.convUntil = until
              shadow.speechCredit = true
              shadow.relistens = 0
              // Inv. 1: consumed gesture can no longer prepare.
              expect(gate.mayPrepare()).toBeNull()
            }
            lastOutcome = until
            break
          }
          case 'closeConversation': {
            gate.closeConversation()
            shadow.gestureAt = null
            shadow.issuedKind = 'none'
            shadow.armedAt = null
            shadow.armedRelisten = false
            shadow.convUntil = 0
            shadow.speechCredit = false
            gestureToken = null
            relistenToken = null
            break
          }
          case 'mayRelistenFront':
          case 'mayRelistenBlurred':
          case 'mayRelistenHidden':
          case 'mayRelistenCallerListening': {
            const arg = act === 'mayRelistenFront'
              ? inFront
              : act === 'mayRelistenBlurred'
                ? { focused: false, visible: true }
                : act === 'mayRelistenHidden'
                  ? { focused: true, visible: false }
                  : { ...inFront, listening: true }
            const token = gate.mayRelisten(arg)
            const convAlive = shadow.convUntil > 0 && now <= shadow.convUntil
            if (!convAlive) shadow.convUntil = 0
            const expectedOk = convAlive
              && arg.focused === true
              && arg.visible === true
              && !shadow.listening
              && !arg.listening
              && shadow.speechCredit
              && shadow.relistens < MAX_RELISTENS
            expect(token !== null).toBe(expectedOk)
            if (expectedOk) {
              expect(token.relisten).toBe(true)
              shadow.speechCredit = false
              shadow.relistens += 1
              shadow.issuedKind = 'relisten'
              shadow.armedAt = null
              shadow.armedRelisten = false
              relistenToken = token
              gestureToken = null
              // Inv. 7: immediate second relisten without speech end must fail.
              expect(gate.mayRelisten(inFront)).toBeNull()
            }
            lastOutcome = token !== null
            break
          }
          case 'armGesture': {
            const ok = gate.armStart(gestureToken)
            const expectedOk = gestureToken !== null && shadow.issuedKind === 'gesture'
            expect(ok).toBe(expectedOk)
            if (expectedOk) {
              shadow.issuedKind = 'none'
              shadow.armedAt = now
              shadow.armedRelisten = false
              expect(gate.armStart(gestureToken)).toBe(false)
            }
            lastOutcome = ok
            break
          }
          case 'armRelisten': {
            const ok = gate.armStart(relistenToken)
            const convAlive = shadow.convUntil > 0 && now <= shadow.convUntil
            const expectedOk = relistenToken !== null && shadow.issuedKind === 'relisten' && convAlive
            expect(ok).toBe(expectedOk)
            if (relistenToken !== null && shadow.issuedKind === 'relisten' && !convAlive) {
              shadow.convUntil = 0
              shadow.speechCredit = false
              shadow.issuedKind = 'none'
            }
            if (expectedOk) {
              shadow.issuedKind = 'none'
              shadow.armedAt = now
              shadow.armedRelisten = true
              expect(gate.armStart(relistenToken)).toBe(false)
            }
            lastOutcome = ok
            break
          }
          case 'noteSpeechEndShort': {
            gate.noteSpeechEnd(MIN_SPEECH_MS - 1)
            gate.noteSpeechEnd(0)
            gate.noteSpeechEnd()
            gate.noteSpeechEnd(Number.NaN)
            break
          }
          case 'noteSpeechEndAudible': {
            gate.noteSpeechEnd(MIN_SPEECH_MS)
            if (shadow.convUntil > 0 && now <= shadow.convUntil) shadow.speechCredit = true
            break
          }
          case 'takeStartFront':
          case 'takeStartBlurred':
          case 'takeStartHidden': {
            const arg = act === 'takeStartFront'
              ? inFront
              : act === 'takeStartBlurred'
                ? { focused: false, visible: true }
                : { focused: true, visible: false }
            const ok = gate.takeStart(arg)
            const armedValid = shadow.armedAt !== null && now - shadow.armedAt <= START_WINDOW_MS
            const expectedOk = armedValid && arg.focused === true && arg.visible === true
            expect(ok).toBe(expectedOk)
            const expectedLimit = expectedOk && shadow.armedRelisten ? RELISTEN_MAX_LISTEN_MS : MAX_LISTEN_MS
            expect(gate.maxListenMs()).toBe(expectedLimit)
            // Inv. 4: single-use even when refused.
            shadow.armedAt = null
            shadow.armedRelisten = false
            expect(gate.takeStart(inFront)).toBe(false)
            lastOutcome = ok
            break
          }
          case 'setListeningTrue': {
            gate.setListening(true)
            shadow.listening = true
            break
          }
          case 'setListeningFalse': {
            gate.setListening(false)
            shadow.listening = false
            break
          }
          case 'disarm': {
            gate.disarm()
            shadow.gestureAt = null
            shadow.issuedKind = 'none'
            shadow.armedAt = null
            shadow.armedRelisten = false
            shadow.convUntil = 0
            shadow.speechCredit = false
            gestureToken = null
            relistenToken = null
            break
          }
          case 'adv2000': now += GESTURE_MS; break
          case 'adv2001': now += GESTURE_MS + 1; break
          case 'adv10000': now += START_WINDOW_MS; break
          case 'adv10001': now += START_WINDOW_MS + 1; break
          case 'adv30000': now += RELISTEN_MAX_LISTEN_MS; break
          case 'adv120000': now += MAX_LISTEN_MS; break
          case 'adv600000': now += CONVERSATION_MS; break
          case 'adv600001': now += CONVERSATION_MS + 1; break
        }
      }

      const gBucket = shadow.gestureAt === null ? 'none' : now - shadow.gestureAt <= GESTURE_MS ? 'fresh' : 'expired'
      const aBucket = shadow.armedAt === null ? 'none' : now - shadow.armedAt <= START_WINDOW_MS ? (shadow.armedRelisten ? 'relisten' : 'gesture') : 'expired'
      const cBucket = shadow.convUntil === 0 ? 'closed' : now <= shadow.convUntil ? 'open' : 'expired'
      const rBucket = shadow.relistens === 0 ? 0 : shadow.relistens < MAX_RELISTENS ? 1 : 2
      const key = `${gBucket}|${shadow.issuedKind}|${aBucket}|${cBucket}|${shadow.speechCredit}|${rBucket}|${shadow.listening}`
      return { key, lastOutcome }
    }

    const visited = new Set()
    const queue = [[]]
    visited.add(runSequence([]).key)
    let transitions = 0
    const MAX_STATES = 900

    for (let cursor = 0; cursor < queue.length && visited.size < MAX_STATES; cursor += 1) {
      const prefix = queue[cursor]
      if (prefix.length >= 8) continue
      for (const act of ACTIONS) {
        const nextSeq = [...prefix, act]
        const { key } = runSequence(nextSeq)
        transitions += 1
        if (!visited.has(key)) {
          visited.add(key)
          queue.push(nextSeq)
          if (visited.size >= MAX_STATES) break
        }
      }
    }

    expect(visited.size).toBeGreaterThan(50)
    expect(transitions).toBeGreaterThan(1500)
  })

  it('checks exact time-region boundaries including +1ms transitions and 30-listen bound', () => {
    for (const region of TIME_REGIONS) {
      for (const delta of [0, 1]) {
        const elapsed = region + delta
        let now = 10_000
        const gate = createDictationGate({ now: () => now })

        // Gesture expiration boundary (2_000 ms)
        gate.noteInput(click)
        now += elapsed
        expect(gate.mayPrepare() !== null).toBe(elapsed <= GESTURE_MS)

        // Start window boundary (10_000 ms)
        now = 10_000
        gate.noteInput(click)
        const token = gate.mayPrepare()
        expect(gate.armStart(token)).toBe(true)
        now += elapsed
        expect(gate.takeStart(inFront)).toBe(elapsed <= START_WINDOW_MS)

        // Conversation boundary (600_000 ms) on both mayRelisten and armStart(relisten)
        now = 10_000
        gate.noteInput(click)
        gate.openConversation()
        const relisten = gate.mayRelisten(inFront)
        expect(relisten).not.toBeNull()
        now += elapsed
        expect(gate.armStart(relisten)).toBe(elapsed <= CONVERSATION_MS)
        gate.noteSpeechEnd(MIN_SPEECH_MS - 1)
        expect(gate.mayRelisten(inFront)).toBeNull()
        gate.noteSpeechEnd(MIN_SPEECH_MS)
        expect(gate.mayRelisten(inFront) !== null).toBe(elapsed <= CONVERSATION_MS)
      }
    }

    // 30-listen cap across repeated cycles
    let now = 50_000
    const gate = createDictationGate({ now: () => now })
    gate.noteInput(enter)
    gate.openConversation()
    for (let i = 0; i < MAX_RELISTENS; i += 1) {
      now += 1_000
      const tok = gate.mayRelisten(inFront)
      expect(tok).not.toBeNull()
      expect(gate.armStart(tok)).toBe(true)
      expect(gate.takeStart(inFront)).toBe(true)
      expect(gate.maxListenMs()).toBe(RELISTEN_MAX_LISTEN_MS)
      gate.setListening(true)
      // While listening, relisten is refused even if audible speech ended
      gate.noteSpeechEnd(MIN_SPEECH_MS)
      expect(gate.mayRelisten(inFront)).toBeNull()
      gate.setListening(false)
    }
    expect(gate.mayRelisten(inFront)).toBeNull()
  })

  it('proves invariant 9 over the product gate x dictation.active x voice (maySay)', () => {
    for (const microphoneOpen of [false, true]) {
      for (const dictationActive of [false, true]) {
        const canSpeak = maySay({ microphoneOpen, dictationActive })
        // Microphone open or dictation active MUST block voice output.
        expect(canSpeak).toBe(!microphoneOpen && !dictationActive)
      }
    }

    // Also verify live product flow: start -> microphone open -> cannot speak -> mic closed -> can speak -> relisten refused while speaking/listening
    let now = 1_000
    const gate = createDictationGate({ now: () => now })
    let dictationActive = false
    let microphoneOpen = false
    let voiceSpeaking = false
    const onMicrophone = (open) => {
      microphoneOpen = open
      gate.setListening(open)
      if (open) expect(voiceSpeaking).toBe(false)
    }

    gate.noteInput(click)
    gate.openConversation()
    const t1 = gate.mayRelisten(inFront)
    expect(gate.armStart(t1)).toBe(true)
    expect(gate.takeStart(inFront)).toBe(true)
    dictationActive = true
    onMicrophone(true)
    expect(maySay({ microphoneOpen, dictationActive })).toBe(false)
    expect(gate.mayRelisten(inFront)).toBeNull()
    onMicrophone(false)
    dictationActive = false
    expect(maySay({ microphoneOpen, dictationActive })).toBe(true)
    voiceSpeaking = true
    voiceSpeaking = false
    gate.noteSpeechEnd(MIN_SPEECH_MS - 1)
    expect(gate.mayRelisten(inFront)).toBeNull()
    gate.noteSpeechEnd(MIN_SPEECH_MS)
    expect(gate.mayRelisten(inFront)).not.toBeNull()
  })

  it('verifies main.cjs wires every window exit path and onMicrophone to the gate', () => {
    const mainSource = readFileSync(new URL('./main.cjs', import.meta.url), 'utf8')
    for (const exitEvent of ["'blur'", "'hide'", "'minimize'", "'did-start-navigation'", "'render-process-gone'", "'closed'"]) {
      expect(mainSource).toContain(exitEvent)
    }
    expect(mainSource).toMatch(/for \(const name of \['blur', 'hide', 'minimize'\]\)[\s\S]*?dictationGate\?\.disarm\(\)/)
    expect(mainSource).toMatch(/did-start-navigation[\s\S]*?dictationGate\?\.disarm\(\)/)
    expect(mainSource).toMatch(/action === 'close'[\s\S]*?gate\.closeConversation\(\)/)
    expect(mainSource).toMatch(/onMicrophone:\s*\(open\)\s*=>\s*\{[\s\S]*?dictationGate\?\.setListening\?\.\(open\)/)
    expect(mainSource).toMatch(/if\s*\(event\.type === 'end'\)\s*dictationGate\?\.noteSpeechEnd\(event\.playedMs\)/)
    expect(mainSource).not.toMatch(/event\.type === 'error'[\s\S]{0,80}noteSpeechEnd/)
  })
})
