import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { propParams } from '../../tests/prop-config.mjs'
import { sharedMemoryApiText } from './shared-memory'

const text = fc.string({ minLength: 1, maxLength: 40 }).filter((s) => s.trim().length > 0)
const blank = fc.constantFrom('', ' ', '\n', ' \t\n ')

describe('sharedMemoryApiText (properties)', () => {
  it('always keeps the user prompt, also without other notes', () => {
    // Guards 867ea86 (B11): `api_text` replaces the prompt for the model, so it must never lose it.
    fc.assert(fc.property(text, text, (prompt, summary) => {
      expect(sharedMemoryApiText(prompt, undefined, summary)).toContain(prompt)
    }), propParams())
  })

  it('keeps the other notes and the prompt they already carry', () => {
    // Guards 867ea86: with a note-prefixed `api_text`, the output extends it rather than replacing it.
    fc.assert(fc.property(text, text, text, (note, prompt, summary) => {
      const apiText = `${note}\n\n${prompt}`
      const out = sharedMemoryApiText(prompt, apiText, summary)
      expect(out).toContain(apiText)
      expect(out).toContain(prompt)
    }), propParams())
  })

  it('contains the summary when it is not empty', () => {
    // Guards 867ea86: the memory summary reaches the model.
    fc.assert(fc.property(text, fc.option(text, { nil: undefined }), text, (prompt, apiText, summary) => {
      expect(sharedMemoryApiText(prompt, apiText, summary)).toContain(summary)
    }), propParams())
  })

  it('passes everything through unchanged without a summary', () => {
    // Guards 867ea86: no summary, no change (undefined stays undefined so the prompt is used as is).
    fc.assert(fc.property(text, fc.option(text, { nil: undefined }), blank, (prompt, apiText, summary) => {
      expect(sharedMemoryApiText(prompt, apiText, summary)).toBe(apiText)
    }), propParams())
  })
})
