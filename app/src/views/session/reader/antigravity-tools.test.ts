import { describe, expect, it } from 'vitest'
import { Harness } from '../../../gallery/format'
import {
  AgyCard,
  AgyTool,
  agyCardOf,
  agyDisplay,
  agyExitCode,
  agyInput,
  agyReadLines,
  agyResultText,
  agyResultTimes,
  agyRow,
} from './antigravity-tools'
import { transcriptRowSchema } from './transcript-model'

const HEADER = 'Created At: 2026-11-30T10:00:00+01:00\nCompleted At: 2026-11-30T10:00:02.500+01:00\n'

const row = (fields: Record<string, unknown>) =>
  transcriptRowSchema.parse({ n: 1, harness: Harness.antigravity, part_type: 'tool_call', result_n: 2, ...fields })

describe('agyCardOf', () => {
  it('maps each agy tool to its card and keeps unknown tools generic', () => {
    expect(agyCardOf(AgyTool.RunCommand)).toBe(AgyCard.Shell)
    expect(agyCardOf(AgyTool.UpdateSteps)).toBe(AgyCard.Steps)
    expect(agyCardOf(AgyTool.GenerateImage)).toBe(AgyCard.Image)
    expect(agyCardOf('mcp_linear_linear_list_issues')).toBe(AgyCard.Mcp)
    expect(agyCardOf('manage_task')).toBe(AgyCard.Other)
  })
})

describe('agyInput', () => {
  it('adds the keys of the matching card and keeps the recorded keys', () => {
    expect(
      agyInput(AgyTool.RunCommand, { CommandLine: 'ls -la', toolSummary: 'List files', WaitMsBeforeAsync: 0 }),
    ).toMatchObject({
      CommandLine: 'ls -la',
      command: 'ls -la',
      description: 'List files',
    })
    expect(agyInput(AgyTool.EditFile, { Path: '/w/a.ts', Target: 'old', Replacement: 'new' })).toMatchObject({
      file_path: '/w/a.ts',
      old_string: 'old',
      new_string: 'new',
    })
    expect(
      agyInput(AgyTool.InvokeSubagent, { TypeName: 'image-generator', Role: 'Image Generator', Prompt: 'Draw' }),
    ).toMatchObject({
      subagent_type: 'image-generator',
      description: 'Image Generator',
      prompt: 'Draw',
    })
  })

  it('maps the steps of update_steps to task list items', () => {
    const input = agyInput(AgyTool.UpdateSteps, {
      steps: [
        { title: 'Read', status: 'done' },
        { title: 'Build', status: 'in_progress' },
        { title: 'Ship', status: 'failed' },
        { title: 'Docs', status: 'skipped' },
      ],
    })
    expect(input?.todos).toEqual([
      { content: 'Read', status: 'completed' },
      { content: 'Build', status: 'in_progress' },
      { content: 'Ship', status: 'failed' },
      { content: 'Docs', status: 'skipped' },
    ])
  })

  it('never replaces a recorded key', () => {
    expect(agyInput(AgyTool.WriteFile, { Path: '/a', content: 'kept' })?.content).toBe('kept')
    expect(agyInput(AgyTool.WriteFile, null)).toBeNull()
  })
})

describe('agy results', () => {
  it('reads the header times and the exit code', () => {
    expect(agyResultTimes(`${HEADER}ok`)).toEqual({
      start: Date.parse('2026-11-30T09:00:00Z'),
      end: Date.parse('2026-11-30T09:00:02.500Z'),
    })
    expect(agyResultTimes('no header')).toBeNull()
    expect(agyExitCode(`${HEADER}Command exited with code 2.\n\nCommand output:\nboom`)).toBe(2)
    expect(agyExitCode('Command exited with code 1.')).toBe(1)
  })

  it('removes the header and moves the exit line to the details', () => {
    expect(
      agyResultText(AgyTool.RunCommand, `${HEADER}Command exited with code 0.\n\nCommand output:\na.txt\nb.txt`),
    ).toEqual({
      details: 'Command exited with code 0.',
      output: 'a.txt\nb.txt',
    })
    expect(agyResultText(AgyTool.SearchWeb, `${HEADER}**Answer** with [a link](https://example.com)`)).toEqual({
      details: '',
      output: '**Answer** with [a link](https://example.com)',
    })
  })

  it('gives read_file lines the prefix of the line number gutter', () => {
    expect(
      agyResultText(AgyTool.ReadFile, `${HEADER}Showing lines 1-2 of 2\n1: const a = 1\n2: export { a }`).output,
    ).toBe('1\tconst a = 1\n2\texport { a }')
  })

  it('counts the file lines of a read_file result', () => {
    expect(agyReadLines({ text: `${HEADER}Showing lines 1-2 of 2\n1: a\n2: b`, lines: 5 })).toBe(2)
    expect(agyReadLines({ text: `${HEADER}Read the image.`, lines: 3 })).toBe(1)
  })

  it('keeps one display function per tool name', () => {
    expect(agyDisplay(AgyTool.ReadFile)).toBe(agyDisplay(AgyTool.ReadFile))
  })
})

describe('agyRow', () => {
  it('adds the exit code, the run time and the path of an agy call', () => {
    const mapped = agyRow(
      row({
        tool_name: AgyTool.RunCommand,
        tool_input: '{"CommandLine":"false"}',
        result_text: `${HEADER}Command exited with code 1.\n\nCommand output:\n`,
      }),
    )
    expect([mapped.exit_code, mapped.wall_ms]).toEqual([1, 2500])
    const cut = agyRow(
      row({ tool_name: AgyTool.WriteFile, tool_input: '{"Path":"/w/b.md","Content":"# cut here', result_text: '' }),
    )
    expect(cut.file_path).toBe('/w/b.md')
  })

  it('leaves the rows of other harnesses as they are', () => {
    const codex = row({ harness: Harness.codex, tool_name: 'read_file', result_text: `${HEADER}x` })
    expect(agyRow(codex)).toBe(codex)
  })
})
