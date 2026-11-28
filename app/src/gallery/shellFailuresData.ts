/** @packageDocumentation Checks the shell export before a chart uses its values. */
import { exportUrl } from './export-files'

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error('Shell failures: expected an object.')
  return Object.fromEntries(Object.entries(value))
}
function text(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Shell failures: expected text.')
  return value
}
function number(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
    throw new Error('Shell failures: expected a nonnegative number.')
  return value
}
function rows<T>(value: unknown, parse: (value: unknown) => T): T[] {
  if (!Array.isArray(value)) throw new Error('Shell failures: expected a list.')
  return value.map(parse)
}
const counts = (value: unknown) =>
  Object.fromEntries(Object.entries(object(value)).map(([key, value]) => [key, number(value)]))
function fix(value: unknown) {
  const r = object(value)
  return {
    title: text(r.title),
    cause: text(r.cause),
    action: text(r.action),
    observed: number(r.observed),
    estimated: number(r.estimated),
    assumption: text(r.assumption),
  }
}
function parse(value: unknown) {
  const r = object(value)
  const iso = object(r.isolation)
  const result = {
    generated: text(r.generated),
    totalRuns: number(r.totalRuns),
    totalFailed: number(r.totalFailed),
    method: text(r.method),
    baseline: counts(r.baseline),
    attribution: counts(r.attribution),
    causes: rows(r.causes, (value) => {
      const c = object(value)
      return { group: text(c.group), cause: text(c.cause), failures: number(c.failures) }
    }),
    commands: rows(r.commands, (value) => {
      const c = object(value)
      return {
        group: text(c.group),
        cause: text(c.cause),
        head: text(c.head),
        failures: number(c.failures),
        runs: number(c.runs),
        rate: number(c.rate),
        examples: rows(c.examples, text),
      }
    }),
    fixes: rows(r.fixes, fix),
    allFixes: rows(r.allFixes, fix),
    isolation: {
      count: number(iso.count),
      subagent: number(iso.subagent),
      main: number(iso.main),
      estimatedTokens: number(iso.estimatedTokens),
      uniqueMessages: number(iso.uniqueMessages),
      messageBytes: number(iso.messageBytes),
      retryPairs: number(iso.retryPairs),
      sameHeadFollowups: number(iso.sameHeadFollowups ?? 0),
      paths: counts(iso.paths),
      operations: counts(iso.operations),
      reasons: counts(iso.reasons),
      retryHistogram: counts(iso.retryHistogram),
      projects: rows(iso.projects, (value) => {
        const p = object(value)
        return { project: text(p.project), failures: number(p.failures) }
      }),
      sessions: rows(iso.sessions, (value) => {
        const s = object(value)
        return { project: text(s.project), session: text(s.session), failures: number(s.failures) }
      }),
    },
  }
  if (result.causes.reduce((n, c) => n + c.failures, 0) !== result.totalFailed)
    throw new Error('Shell failures: cause counts do not match the total.')
  return result
}
export type ShellFailureData = ReturnType<typeof parse>

/** Fetches and checks `shell_failures.json`. `null` when the export file is missing. */
export async function loadShellFailures(): Promise<ShellFailureData | null> {
  const url = exportUrl('shell_failures.json')
  if (url === undefined) return null
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Shell failures: HTTP ${response.status}.`)
  const value: unknown = await response.json()
  return parse(value)
}
