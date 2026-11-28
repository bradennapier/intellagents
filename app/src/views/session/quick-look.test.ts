import { describe, expect, it } from 'vitest'
import { familyDescription, resultText } from './QuickLook'

describe(resultText.name, () => {
  it('shows the report field of a JSON result', () => {
    expect(resultText('{"report":"# Title\\n\\nBody"}')).toBe('# Title\n\nBody')
  })

  it('shows the first prose field when there is no report', () => {
    expect(resultText('{"designs":["cost-precision"],"red":{"verdict":"Both designs pass."}}')).toBe(
      'Both designs pass.',
    )
  })

  it('reads the fields of a JSON text that the preview cut', () => {
    expect(resultText('{"designs":["a-b"],"red":{"verdict":"Both designs route\\nevery doc')).toBe(
      'Both designs route\nevery doc',
    )
  })

  it('keeps text that is not JSON', () => {
    expect(resultText('Plain **Markdown**')).toBe('Plain **Markdown**')
  })

  it('reads prose that is only inside arrays of cut JSON', () => {
    expect(
      resultText('{"winners":[{"winner":"ship-first","mustFix":["Add a test for the empty page","Rename the'),
    ).toBe('Add a test for the empty page')
  })
})

describe(familyDescription.name, () => {
  const family = {
    descendants: 3,
    intervals: [],
    span: { start: 0, end: 90_000 },
    descendantToolErrors: 10,
    descendantFailedAgents: 1,
  }

  it('names the errors of the child sessions that a closed family hides', () => {
    expect(familyDescription(family)).toContain('The child sessions have 10 tool errors and 1 failed agent.')
  })

  it('says nothing about errors when the child sessions have none', () => {
    expect(familyDescription({ ...family, descendantToolErrors: 0, descendantFailedAgents: 0 })).not.toContain('error')
  })
})
