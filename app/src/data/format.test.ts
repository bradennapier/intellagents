import { describe, expect, it } from 'vitest'
import { toCsv, csvField, csvFileName } from './csv'
import {
  ColumnKind,
  columnKind,
  displayTitle,
  formatAgo,
  formatBytes,
  formatMs,
  formatPreciseTime,
  formatSeconds,
  formatValue,
  oneLine,
  prUrl,
  shortId,
} from './format'
import { GLOSSARY, GlossaryTerm, glossaryEntry, glossaryKey } from './glossary'
import { label } from './labels'

describe('columnKind', () => {
  it('reads the ClickHouse type and the column name, as the old explorer does', () => {
    expect(columnKind({ name: 'last_ts', type: "Nullable(DateTime64(3, 'UTC'))" })).toBe(ColumnKind.Time)
    expect(columnKind({ name: 'day', type: 'Date' })).toBe(ColumnKind.Date)
    expect(columnKind({ name: 'pr_refs', type: 'Array(String)' })).toBe(ColumnKind.Array)
    expect(columnKind({ name: 'error_rate', type: 'Float64' })).toBe(ColumnKind.Rate)
    expect(columnKind({ name: 'median_ms', type: 'UInt64' })).toBe(ColumnKind.Ms)
    expect(columnKind({ name: 'duration_s', type: 'UInt32' })).toBe(ColumnKind.Seconds)
    expect(columnKind({ name: 'cost_usd', type: 'Float64' })).toBe(ColumnKind.Usd)
    expect(columnKind({ name: 'encrypted_bytes', type: 'UInt64' })).toBe(ColumnKind.Bytes)
    expect(columnKind({ name: 'cache_read_tokens', type: 'LowCardinality(UInt64)' })).toBe(ColumnKind.Tokens)
    expect(columnKind({ name: 'sessions', type: 'UInt64' })).toBe(ColumnKind.Number)
    expect(columnKind({ name: 'project', type: 'String' })).toBe(ColumnKind.Text)
  })
})

describe('formatters', () => {
  it('formats each numeric kind', () => {
    expect(formatValue(1234567, ColumnKind.Number)).toBe('1,234,567')
    expect(formatValue(1_234_000_000, ColumnKind.Tokens)).toBe('1.2B')
    expect(formatValue(0.125, ColumnKind.Rate)).toBe('12.5%')
    expect(formatValue(3.5, ColumnKind.Usd)).toBe('$3.50')
    expect(formatValue(null, ColumnKind.Number)).toBe('')
    expect(formatValue(['a', 'b'], ColumnKind.Array)).toBe('a, b')
  })

  it('formats run times, sizes and durations', () => {
    expect(formatMs(640)).toBe('640 ms')
    expect(formatMs(4200)).toBe('4.2 s')
    expect(formatMs(210_000)).toBe('3.5 min')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(4096)).toBe('4.0 KB')
    expect(formatBytes(13_107_200)).toBe('12.5 MB')
    expect(formatSeconds(45)).toMatch(/^45 sec/)
    expect(formatSeconds(2 * 3600 + 14 * 60)).toMatch(/2 hr, 14 min/)
    expect(formatSeconds(4 * 86_400 + 5 * 3600)).toMatch(/^4 days$/)
  })

  it('formats a time relative to now', () => {
    const now = Date.parse('2026-11-16T12:00:00Z')
    expect(formatAgo('2026-11-16T11:55:00Z', now)).toBe('5 minutes ago')
    expect(formatAgo('2026-11-15T12:00:00Z', now)).toBe('yesterday')
    expect(formatAgo('2026-11-13T12:00:00Z', now)).toBe('3 days ago')
  })

  it('keeps recorded seconds and nonzero milliseconds in local time', () => {
    expect(formatPreciseTime(Date.parse('2026-11-18T14:42:07.000Z'))).toMatch(/:07\s(?:AM|PM)/)
    expect(formatPreciseTime(Date.parse('2026-11-18T14:42:07.012Z'))).toMatch(/:07\.012\s(?:AM|PM)/)
  })

  it('makes a readable title from markup, and leaves plain titles alone', () => {
    expect(displayTitle('<command-name>/review</command-name><command-args>PR 12</command-args>')).toBe('/review PR 12')
    expect(displayTitle('<local-command-caveat>Caveat</local-command-caveat>')).toBe('(local commands only)')
    expect(displayTitle('<system-reminder>x</system-reminder> Fix the build')).toBe('x Fix the build')
    expect(displayTitle('Fix the build')).toBe('Fix the build')
  })

  it('shortens ids, links PRs and cuts long text', () => {
    expect(shortId('3b64d766-290b-44c6-8670-155b83b0925b')).toBe('3b64d766…')
    expect(shortId('abc')).toBe('abc')
    expect(prUrl('acme/weather-cli#12')).toBe('https://github.com/acme/weather-cli/pull/12')
    expect(prUrl('not a pr')).toBeNull()
    expect(oneLine('a\n  b', 140)).toBe('a b')
    expect(oneLine('abcdef', 4)).toBe('abc…')
  })
})

describe('labels', () => {
  it('names the key column by its group, and falls back to sentence case', () => {
    expect(label('key', 'project')).toBe('Project')
    expect(label('key2', 'agent_type')).toBe('Subagent type')
    expect(label('cache_read_tokens')).toBe('Cache reads')
    expect(label('cache_hit')).toBe('Cache hit')
  })
})

describe('CSV', () => {
  it('quotes fields with quotes, commas and line breaks, and joins arrays with spaces', () => {
    expect(csvField('a "b"')).toBe('"a ""b"""')
    expect(csvField('a,b')).toBe('"a,b"')
    expect(csvField('a\nb')).toBe('"a\nb"')
    expect(csvField(['x', 'y'])).toBe('x y')
    expect(csvField(null)).toBe('')
    expect(csvField(12)).toBe('12')
  })

  it('writes a header row and one row per result row', () => {
    const csv = toCsv(
      [{ name: 'key' }, { name: 'sessions' }],
      [
        { key: 'acme, storefront', sessions: 3 },
        { key: '', sessions: 0 },
      ],
    )
    expect(csv).toBe('key,sessions\n"acme, storefront",3\n,0')
  })

  it('makes a safe file name', () => {
    expect(csvFileName('compare_tokens-project')).toBe('compare_tokens-project.csv')
    expect(csvFileName('a/b c')).toBe('a-b-c.csv')
    expect(csvFileName('///')).toBe('result.csv')
  })
})

describe('glossary', () => {
  it('has the 26 terms, each with a name in GlossaryTerm', () => {
    expect(Object.keys(GLOSSARY)).toHaveLength(26)
    expect(new Set(Object.values(GlossaryTerm))).toEqual(new Set(Object.keys(GLOSSARY)))
    for (const entry of Object.values(GLOSSARY)) expect(entry.text.length).toBeGreaterThan(10)
  })

  it('finds a term by column name, through the aliases', () => {
    expect(glossaryEntry('cache_hit_rate')?.term).toBe('Cached input %')
    expect(glossaryKey('tool_errors')).toBe('tool_calls')
    expect(glossaryKey('p90_ms')).toBe('p90')
    expect(glossaryEntry('harness')).toBeUndefined()
    expect(glossaryEntry(null)).toBeUndefined()
    expect(glossaryKey('toString')).toBeNull()
  })
})
