import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { propParams } from '../../tests/prop-config.mjs'
import { findQuestions, splitLooseQuestions, splitOpenQuestions } from './questions'

const questionText = fc.constantFrom('Which colour?', 'Should it ship today?', 'Who owns the draft?', 'Is this final?', 'Keep the old name?')
const heading = fc.constantFrom('## Open questions', '**Open questions:**', 'Questions for you:', '### Questions ouvertes', 'Open questions')
const bullet = fc.constantFrom('- ', '* ', '1. ', '2) ')
const questionList = fc.array(fc.tuple(bullet, questionText), { minLength: 2, maxLength: 4 }).map((items) => items.map(([b, q]) => `${b}${q}`))
// A block that would be a form outside code: heading, list, plus plain question lines.
const questionBlock = fc.tuple(heading, questionList, fc.array(questionText, { maxLength: 3 })).map(([h, list, plain]) => [h, ...list, '', ...plain])
const fenceOpen = fc.tuple(fc.constantFrom('`', '~'), fc.integer({ min: 3, max: 7 }), fc.constantFrom('', 'text', 'md')).map(([char, length, info]) => ({ char, length, open: char.repeat(length) + info, close: char.repeat(length) }))
const indent = fc.constantFrom('', ' ', '  ', '   ')
const intro = fc.constantFrom('Here is the plan.', 'Nothing was sent.', 'Draft below.')

describe('questions inside code fences', () => {
  it('a question block wrapped in a closed fence never becomes a form', () => {
    // Guards dc7c53b / Inv. 35: an example list quoted in code is not a question for the user.
    fc.assert(fc.property(fenceOpen, indent, questionBlock, fc.option(intro, { nil: undefined }), (fence, pad, block, lead) => {
      const text = [...(lead ? [lead, ''] : []), pad + fence.open, ...block, pad + fence.close].join('\n')
      expect(splitOpenQuestions(text)).toBeNull()
      expect(splitLooseQuestions(text)).toBeNull()
      expect(findQuestions(text, true)).toBeNull()
    }), propParams())
  })

  it('a fence that is never closed swallows the rest of the reply', () => {
    // Guards 183d534: an unterminated fence still hides everything after it.
    fc.assert(fc.property(fenceOpen, questionBlock, (fence, block) => {
      const text = [fence.open, ...block].join('\n')
      expect(findQuestions(text, true)).toBeNull()
    }), propParams())
  })

  it('a longer closing fence still closes, and a shorter or other-kind one does not', () => {
    // Guards 183d534: only a same-kind fence at least as long closes; a "~~~" line inside a backtick fence is code.
    fc.assert(fc.property(fc.integer({ min: 3, max: 6 }), fc.integer({ min: 1, max: 3 }), questionBlock, (length, extra, block) => {
      const open = '`'.repeat(length)
      const longerClose = '`'.repeat(length + extra)
      const other = ['~~~', '~~~~~~~~', '`'.repeat(length - 1 > 2 ? length - 1 : 2)]
      const wrapped = [open, ...other, ...block, longerClose].join('\n')
      expect(findQuestions(wrapped, true)).toBeNull()
    }), propParams())
  })

  it('real questions after a fenced example are found, and the fence stays in the text before', () => {
    // Guards dc7c53b: the fenced decoy is ignored, the real section below it still becomes the form.
    fc.assert(fc.property(fenceOpen, questionBlock, questionList, (fence, decoy, real) => {
      const fenced = [fence.open, ...decoy, fence.close].join('\n')
      const text = [fenced, '', '## Open questions', ...real].join('\n')
      const found = splitOpenQuestions(text)
      expect(found).not.toBeNull()
      expect(found?.questions).toHaveLength(real.length)
      expect(found?.before).toBe(fenced)
      expect(found?.after).toBe('')
    }), propParams())
  })

  it('real questions before a fenced example are found, and the fence stays in the text after', () => {
    // Guards dc7c53b: a decoy fenced after the real list is not mistaken for the latest section.
    fc.assert(fc.property(fenceOpen, questionBlock, questionList, (fence, decoy, real) => {
      const fenced = [fence.open, ...decoy, fence.close].join('\n')
      const text = ['## Open questions', ...real, '', 'Example:', fenced].join('\n')
      const found = splitOpenQuestions(text)
      expect(found?.questions).toHaveLength(real.length)
      expect(found?.after).toContain(fence.open)
      expect(found?.after).toContain(decoy[0])
    }), propParams())
  })

  it('findQuestions only uses the loose rule when allowed', () => {
    // Guards Inv. 35: the looser rule is for the latest reply only, never applied by default.
    fc.assert(fc.property(questionList, fc.boolean(), (list, loose) => {
      const text = ['Quick check', ...list].join('\n')
      const strict = findQuestions(text, false)
      expect(strict).toBeNull()
      expect(findQuestions(text, loose)).toEqual(loose ? splitLooseQuestions(text) : null)
    }), propParams())
  })

  it('every question returned is clean of bold markers and never empty', () => {
    // Guards Inv. 35: the form never shows raw markup or an empty field.
    fc.assert(fc.property(heading, fc.array(questionText, { minLength: 1, maxLength: 4 }), fc.boolean(), (head, list, bold) => {
      const items = list.map((q, i) => `${i + 1}. ${bold ? `**${q}**` : q}`)
      const found = findQuestions([head, ...items].join('\n'), true)
      expect(found).not.toBeNull()
      for (const question of found?.questions ?? []) {
        expect(question).not.toMatch(/\*\*|__/)
        expect(question.trim()).not.toBe('')
      }
    }), propParams())
  })
})
