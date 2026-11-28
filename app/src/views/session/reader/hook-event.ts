import { parseObject, type TranscriptRow } from './transcript-model'

const Outcome = {
  Invoked: 'Invoked',
  Completed: 'Completed',
  Error: 'Error',
  Cancelled: 'Cancelled',
  Context: 'Added context',
  Message: 'Message',
  Recorded: 'Recorded',
} as const

function readText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function readInteger(value: unknown): number | null {
  if (typeof value !== 'string' || !/^-?\d+$/.test(value)) return null
  const number = Number(value)
  return Number.isSafeInteger(number) ? number : null
}

export function hookDetails(row: Pick<TranscriptRow, 'is_error' | 'tool_input' | 'tool_name'>) {
  const input = parseObject(row.tool_input)
  const event = row.tool_name || 'Hook'
  const kind = input?.kind
  const collector = input?.source === 'collector'
  const name = readText(input?.name)
  const emitter = readText(input?.emitter)
  const launcher = readText(input?.launcher)
  const duration = readInteger(input?.durationMs)
  const details = [
    ['Source', collector ? 'Intellagents collector' : input?.source === 'transcript' ? 'Session transcript' : ''],
    ['Hook name', name === event ? '' : name],
    [collector ? 'Emitter path' : 'Configured script', emitter],
    [collector ? 'Interpreter' : 'Configured launcher', launcher],
    ['Collector version', collector ? readText(input?.version) : ''],
    ['Claude Code version', readText(input?.clientVersion)],
  ].filter(([, value]) => value)
  const outcome = row.is_error
    ? Outcome.Error
    : collector
      ? Outcome.Invoked
      : kind === 'hook_success'
        ? Outcome.Completed
        : kind === 'hook_cancelled' || kind === 'hook_canceled'
          ? Outcome.Cancelled
          : kind === 'hook_additional_context'
            ? Outcome.Context
            : kind === 'hook_system_message'
              ? Outcome.Message
              : Outcome.Recorded
  return {
    event,
    details,
    outcome,
    duration: duration !== null && duration >= 0 ? duration : null,
    exitCode: readInteger(input?.exitCode),
  }
}
