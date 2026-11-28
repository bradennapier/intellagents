/** @packageDocumentation Interpret recorded tool text without executing it or reading the named files. */
import { CodeLang, MAX_COLOR_CHARS } from './code-colors'
import { parseObject } from './transcript-model'

const LANGUAGES: ReadonlySet<string> = new Set(Object.values(CodeLang))
const LANGUAGE_ALIASES: Readonly<Record<string, CodeLang>> = {
  sh: CodeLang.Bash,
  shell: CodeLang.Bash,
  zsh: CodeLang.Bash,
  ts: CodeLang.TypeScript,
  js: CodeLang.JavaScript,
  py: CodeLang.Python,
  yml: CodeLang.Yaml,
  rs: CodeLang.Rust,
  cxx: CodeLang.Cpp,
  ps1: CodeLang.PowerShell,
  pwsh: CodeLang.PowerShell,
}

function recordedLanguage(value: string): CodeLang | null {
  const key = value.toLowerCase()
  // Shiki accepts only the grammar IDs declared by the reader.
  if (Object.hasOwn(LANGUAGE_ALIASES, key)) return LANGUAGE_ALIASES[key] ?? null
  return LANGUAGES.has(key) ? (key as CodeLang) : null
}

const SHELL_LANGUAGES: ReadonlySet<CodeLang> = new Set([CodeLang.Bash, CodeLang.Fish, CodeLang.PowerShell])

function shellLanguage(executable: unknown): CodeLang | null {
  if (typeof executable !== 'string') return null
  const name =
    executable
      .split(/[\\/]/)
      .at(-1)
      ?.replace(/\.exe$/i, '') ?? ''
  const lang = recordedLanguage(name)
  return lang && SHELL_LANGUAGES.has(lang) ? lang : null
}

/** Older shell tools record an argv array; shell invocations carry the actual script after -c. */
export function commandForTool(
  input: Record<string, unknown> | null,
  fallback: string,
): { text: string; lang: CodeLang | null } {
  const command = input?.command ?? input?.cmd
  const explicitShell = typeof input?.shell === 'string' ? shellLanguage(input.shell) : CodeLang.Bash
  if (typeof command === 'string') return { text: command, lang: explicitShell }
  if (Array.isArray(command) && command.every((item): item is string => typeof item === 'string') && command.length) {
    const lang = shellLanguage(command[0])
    const commandFlag = command.findIndex((item, i) => i > 0 && /^(?:-[a-z]*c|-command)$/i.test(item))
    const script = commandFlag >= 1 ? command[commandFlag + 1] : undefined
    if (lang && script !== undefined) return { text: script, lang }
    return {
      text: command
        .map((argument) => (/^[\w./:=+@%,-]+$/.test(argument) ? argument : JSON.stringify(argument)))
        .join(' '),
      lang: null,
    }
  }
  return { text: fallback, lang: explicitShell }
}

/** A result that declares a language with one complete fence and no surrounding text. */
export function fencedSource(text: string): { text: string; lang: CodeLang } | null {
  const opening = /^(\x60{3,}|~{3,})([\w+-]+)[ \t]*\r?\n/.exec(text)
  if (!opening) return null
  const marker = opening[1]!
  const lang = recordedLanguage(opening[2]!)
  if (!lang) return null
  const lines = text.slice(opening[0].length).trimEnd().split(/\r?\n/)
  const isClose = (line: string) => line.startsWith(marker) && [...line.trimEnd()].every((char) => char === marker[0])
  if (!isClose(lines.at(-1) ?? '') || lines.slice(0, -1).some(isClose)) return null
  return { text: lines.slice(0, -1).join('\n'), lang }
}

/** Match the shell's record format without treating an arbitrary log containing “Output” as metadata. */
export function shellResult(text: string): { details: string; output: string } {
  const match =
    /^(Chunk ID: [^\n]*\r?\nWall time: [^\n]*\r?\n(?:(?:Process exited with code .*|Process running with session ID .*|Original token count: .*)\r?\n)*)(?:Final output|Output):[ \t]*\r?\n/.exec(
      text,
    )
  if (match) return { details: match[1]!.trimEnd(), output: text.slice(match[0].length) }
  const record = text.trimStart().startsWith('{') ? parseObject(text) : null
  if (
    record &&
    typeof record.output === 'string' &&
    (Number.isInteger(record.exit_code) || typeof record.chunk_id === 'string')
  ) {
    const { output, ...details } = record
    return { details: JSON.stringify(details, null, 2), output }
  }
  return { details: '', output: text }
}

export function isJsonSource(text: string): boolean {
  if (text.length > MAX_COLOR_CHARS || !/^\s*[[{]/.test(text)) return false
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

/** SGR color escapes add no characters to a terminal line. Leave the original available to copy. */
export const terminalText = (text: string): string => text.replace(/\x1b\[[\d:;]*m/g, '')
