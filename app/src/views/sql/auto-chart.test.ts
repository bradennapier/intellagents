import { describe, expect, it } from 'vitest'
import { ChartForm } from '../../shell/chart/chart-model'
import { AUTO_CHART_MAX_ROWS, AUTO_SERIES_MAX, autoChartHint } from './auto-chart'

const rows = (count: number, row: (index: number) => Record<string, unknown>) =>
  Array.from({ length: count }, (_, index) => row(index))

describe('autoChartHint', () => {
  it('draws columns of every number column over the first text column', () => {
    const result = {
      columns: [
        { name: 'project', type: 'String' },
        { name: 'tool_calls', type: 'UInt64' },
        { name: 'errors', type: 'UInt64' },
      ],
      rows: rows(3, (index) => ({ project: `p${index}`, tool_calls: index, errors: 0 })),
    }
    expect(autoChartHint(result)).toEqual({
      kind: ChartForm.Bar,
      x: ['project'],
      y: ['tool_calls', 'errors'],
      series: null,
    })
  })

  it('draws a line over a date column, and columns once a series column applies', () => {
    const columns = [
      { name: 'day', type: 'Date' },
      { name: 'sessions', type: 'UInt64' },
    ]
    expect(
      autoChartHint({ columns, rows: rows(5, (index) => ({ day: `2026-11-0${index + 1}`, sessions: index })) })?.kind,
    ).toBe(ChartForm.Line)
    const split = {
      columns: [...columns, { name: 'model', type: 'String' }],
      rows: rows(4, (index) => ({ day: '2026-11-01', sessions: index, model: `m${index}` })),
    }
    expect(autoChartHint(split)).toMatchObject({ kind: ChartForm.Bar, series: 'model' })
  })

  it('drops a series column with too many values', () => {
    const result = {
      columns: [
        { name: 'project', type: 'String' },
        { name: 'session_id', type: 'String' },
        { name: 'n', type: 'UInt64' },
      ],
      rows: rows(AUTO_SERIES_MAX + 1, (index) => ({ project: 'a', session_id: `s${index}`, n: 1 })),
    }
    expect(autoChartHint(result)?.series).toBeNull()
  })

  it('draws nothing without a text or a number column, or with 1 row or too many rows', () => {
    const columns = [
      { name: 'project', type: 'String' },
      { name: 'n', type: 'UInt64' },
    ]
    expect(autoChartHint({ columns: [{ name: 'n', type: 'UInt64' }], rows: rows(3, () => ({ n: 1 })) })).toBeNull()
    expect(
      autoChartHint({ columns: [{ name: 'project', type: 'String' }], rows: rows(3, () => ({ project: 'a' })) }),
    ).toBeNull()
    expect(autoChartHint({ columns, rows: rows(1, () => ({ project: 'a', n: 1 })) })).toBeNull()
    expect(autoChartHint({ columns, rows: rows(AUTO_CHART_MAX_ROWS + 1, () => ({ project: 'a', n: 1 })) })).toBeNull()
  })
})
