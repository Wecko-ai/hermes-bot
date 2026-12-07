import { afterEach, describe, expect, it, vi } from 'vitest'
import { cavemanApiText, loadModes, modeApiText, modePlaceholder, saveModes, voiceApiText } from './modes'

describe('modes de travail', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('garde le texte de l’utilisateur et ajoute la consigne du mode', () => {
    expect(modeApiText('Une idée ?', 'brain')).toMatch(/^Une idée \?\n\n\[HermesBot mode: BRAIN\./)
    expect(modeApiText('Prépare ça', 'plan')).toMatch(/^Prépare ça\n\n\[HermesBot mode: PLAN\./)
    expect(modeApiText('Fais-le', 'exec')).toBeUndefined()
  })

  it('interdit l’exécution en BRAIN et en PLAN', () => {
    for (const mode of ['brain', 'plan'] as const) expect(modeApiText('x', mode)).toContain('do not change files')
  })

  it('ajoute la note caveman après la consigne du mode, et rien quand le réglage est coupé', () => {
    expect(cavemanApiText('Fais-le', undefined, false)).toBeUndefined()
    expect(cavemanApiText('Fais-le', undefined, true)).toMatch(/^Fais-le\n\n\[HermesBot style: caveman\. For this message only/)
    const brain = modeApiText('Une idée ?', 'brain')
    expect(cavemanApiText('Une idée ?', brain, false)).toBe(brain)
    expect(cavemanApiText('Une idée ?', brain, true)).toMatch(/^Une idée \?\n\n\[HermesBot mode: BRAIN\..*\]\n\n\[HermesBot style: caveman\./s)
  })

  it('garde les valeurs exactes ; la portée chat seul part une fois dans la note commune', () => {
    const note = cavemanApiText('x', undefined, true)
    for (const kept of ['numbers, names, paths, commands, negations exact', 'user\'s language', 'Fragments OK']) expect(note).toContain(kept)
    expect(note).not.toContain('messages to others')
  })

  it('donne une longueur et dit qu’elle passe avant le format habituel', () => {
    const note = cavemanApiText('x', undefined, true)
    for (const rule of ['1-3 short lines', '<50 words', 'override your usual format', 'result first', 'what the user must decide/do', 'E.g. "']) expect(note).toContain(rule)
  })

  it('adapte le champ de saisie', () => {
    expect(modePlaceholder('brain', 'Nova')).toBe('Réfléchir avec Nova')
    expect(modePlaceholder('plan', 'Nova')).toBe('Préparer un plan avec Nova')
    expect(modePlaceholder('exec', 'Nova')).toBe('Message Nova')
  })

  it('retrouve le mode de chaque bot et ignore une valeur inconnue', () => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value) })
    saveModes({ nova: 'plan' })
    expect(loadModes()).toEqual({ nova: 'plan' })
    store.set('hermesbot-modes', JSON.stringify({ nova: 'brain', sage: 'inconnu' }))
    expect(loadModes()).toEqual({ nova: 'brain' })
    store.set('hermesbot-modes', 'pas du json')
    expect(loadModes()).toEqual({})
  })
})

describe('voiceApiText', () => {
  it('adds the voice note after the mode text, and the cut-short note when the voice was interrupted', () => {
    const plain = voiceApiText('Où en est la vidéo ?', undefined)
    expect(plain).toMatch(/^Où en est la vidéo \?\n\n\[HermesBot voice mode\. For this message only/)
    expect(plain).not.toContain('cut your last spoken reply')
    const planned = voiceApiText('Plan', modeApiText('Plan', 'plan'), true)
    expect(planned).toMatch(/^Plan\n\n\[HermesBot mode: PLAN\./)
    expect(planned).toMatch(/\[HermesBot voice mode\.[^\]]+\]\n\[HermesBot voice: the user cut your last spoken reply short\.\]$/)
  })
})
