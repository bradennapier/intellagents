import { expect, it } from 'vitest'
import { CodeLang } from './code-colors'
import { parseCodexPatch, recordedPatchText } from './codex-patch'
import { DiffKind, diffStats, lineDiff } from './diff'
import { commandForTool, fencedSource, isJsonSource, shellResult, terminalText } from './tool-content'
import { parseUnifiedDiff } from './unified-diff'

const original = [
  'diff --git a/src/run.ts b/src/run.ts',
  'index 5555555..7777777 100644',
  '--- a/src/run.ts',
  '+++ b/src/run.ts',
  '@@ -4,2 +4,3 @@ function run() {',
  ' const count = 1',
  '-return first()',
  '+return second()',
  '+// end',
  'diff --git a/new.sh b/new.sh',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/new.sh',
  '@@ -0,0 +1 @@',
  '+echo "ready"',
  '\\ No newline at end of file',
  '',
].join('\n')

it('reads shell commands from string fields and explicit shell argument arrays', () => {
  expect(commandForTool({ cmd: 'printf "%s" "$name"' }, 'fallback')).toEqual({
    text: 'printf "%s" "$name"',
    lang: CodeLang.Bash,
  })
  expect(commandForTool({ command: ['/usr/bin/zsh', '-lc', 'echo "$PWD"'] }, 'fallback')).toEqual({
    text: 'echo "$PWD"',
    lang: CodeLang.Bash,
  })
  expect(commandForTool({ command: 'Write-Output $env:USER', shell: 'C:\\Tools\\pwsh.exe' }, '')).toEqual({
    text: 'Write-Output $env:USER',
    lang: CodeLang.PowerShell,
  })
  expect(commandForTool({ command: ['node', 'name with spaces.js'] }, 'fallback')).toEqual({
    text: 'node "name with spaces.js"',
    lang: null,
  })
})

it('unwraps recorded execution details without mistaking a normal log for the wrapper', () => {
  const text =
    'Chunk ID: sample\nWall time: 0.02 seconds\nProcess exited with code 0\nOriginal token count: 6\nOutput:\n'
  expect(shellResult(text + original)).toEqual({ details: text.split('\nOutput:')[0], output: original })
  expect(shellResult('{"output":"hello","exit_code":0}')).toEqual({
    details: '{\n  "exit_code": 0\n}',
    output: 'hello',
  })
  expect(shellResult('My Output:\nhello')).toEqual({ details: '', output: 'My Output:\nhello' })
  expect(terminalText('\x1b[32m+green\x1b[0m')).toBe('+green')
})

it('recognizes a complete labeled fence and valid JSON without guessing from logs', () => {
  expect(fencedSource('\x60\x60\x60ts\nconst value = 1\n\x60\x60\x60')).toEqual({
    text: 'const value = 1',
    lang: CodeLang.TypeScript,
  })
  expect(fencedSource('~~~python\r\nprint("done")\r\n~~~\r\n')).toEqual({
    text: 'print("done")',
    lang: CodeLang.Python,
  })
  expect(fencedSource('~~~python\nprint("done")')).toBeNull()
  expect(fencedSource('~~~ts\nfirst\n~~~\nsecond\n~~~')).toBeNull()
  expect(isJsonSource('{"passed":true}')).toBe(true)
  expect(isJsonSource('[notice] not JSON')).toBe(false)
})

it('keeps ordered files, context, hunk headers and changes from a complete patch', () => {
  const files = parseUnifiedDiff(original)
  expect(files?.map((file) => [file.action, file.path])).toEqual([
    ['Update', 'src/run.ts'],
    ['Add', 'new.sh'],
  ])
  expect(files?.[0]?.rows).toEqual([
    [DiffKind.Skipped, '@@ -4,2 +4,3 @@ function run() {'],
    [DiffKind.Same, 'const count = 1'],
    [DiffKind.Removed, 'return first()'],
    [DiffKind.Added, 'return second()'],
    [DiffKind.Added, '// end'],
  ])
  expect(files?.[1]?.rows.at(-1)).toEqual([DiffKind.Skipped, '\\ No newline at end of file'])
  expect(diffStats(files?.flatMap((file) => file.rows) ?? [])).toEqual({ removed: 1, added: 3 })
  expect(parseUnifiedDiff(original.replace('+// end\n', ''))).toBeNull()
  expect(parseUnifiedDiff('--- a\n+++ b\n@@ -1 +1 @@\n+incomplete')).toBeNull()
})

it('unwraps function-call patches and does not count a phantom blank line for an insertion', () => {
  const raw = '*** Begin Patch\n*** Add File: new.ts\n+const name = "sample"\n*** End Patch\n'
  expect(parseCodexPatch(recordedPatchText(JSON.stringify({ patch: raw })))?.files[0]?.path).toBe('new.ts')
  expect(parseCodexPatch(recordedPatchText(JSON.stringify({ input: raw })))?.files[0]?.path).toBe('new.ts')
  expect(lineDiff('', 'const name = "sample"\n')).toEqual([[DiffKind.Added, 'const name = "sample"']])
  expect(lineDiff('const name = "sample"\n', '')).toEqual([[DiffKind.Removed, 'const name = "sample"']])
  expect(diffStats(lineDiff('sample\n', 'sample'))).toEqual({ removed: 1, added: 1 })
})
