/**
 * Charts with the vendored Chart.js (window.Chart). The table under each chart holds the same data as text.
 */
import { columnKind, cssVar, fmtTime, fmtValue, h, label } from './core.js'
import { tip } from './glossary.js'

/** Shared chart series in display order. */
const PALETTE = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#0ca30c', '#9085e9', '#e66767']
const OTHER_COLOR = '#898781'
const charts = new Set()

/**
 * Draws a chart from a result and a chart hint (`@chart` in the saved query).
 * - With `series`, the rows pivot into one stacked dataset per series value: the 8 largest, then "Other".
 * - `hbar` keeps the 20 largest rows. `sortX: true` sorts the x labels as text (days and weeks).
 */
/**
 * @param {object} [opts.parts] - stack these columns as one bar each row (the four token parts, `TOKEN_PARTS` in core.js), in their fixed colors
 * @param {(pick: {label: string, rows: object[], series: string|null}) => void} [opts.onPick] - called when a bar or point is clicked
 * @param {string} [opts.color] - CSS variable for a one-series chart, for example `--tok-cread`
 * @param {{zero?: boolean, max?: number}} [opts.axis] - `zero: false` lets a line of shares near 100% use the space; `max` caps the value axis
 * @param {boolean} [opts.keepOrder] - keep the row order of `result` for `hbar` (the caller sorted it). {@link tokenPartsGrid} uses it so all four charts list the same rows
 */
export function chartCard(
  result,
  hint,
  {
    group = null,
    seriesGroup = null,
    metric = null,
    onMetric = null,
    height = null,
    sortX = false,
    showSelect = true,
    parts = null,
    onPick = null,
    keepOrder = false,
    color = null,
    axis = {},
  } = {},
) {
  const box = h('div', { class: 'chart-box' })
  const names = new Set(result.columns.map((c) => c.name))
  const metrics = parts ? [parts[0].key] : hint.y.filter((y) => names.has(y))
  if (!window.Chart || !metrics.length || !result.rows.length || !hint.x.every((x) => names.has(x))) {
    return h('div', { class: 'muted' }, result.rows.length ? '' : 'No data for these filters.')
  }
  const fixedColor = color
  let current = metrics.includes(metric) ? metric : metrics[0]
  const kindOf = (n) => columnKind(result.columns.find((c) => c.name === n))
  const select =
    showSelect && metrics.length > 1
      ? h(
          'select',
          {
            'aria-label': 'Chart metric',
            onchange: (e) => {
              current = e.target.value
              onMetric?.(current)
              draw()
            },
          },
          metrics.map((m) => h('option', { value: m, selected: m === current }, label(m, group))),
        )
      : null
  let chart = null
  const canvas = h('canvas', { role: 'img' })
  const draw = () => {
    chart?.destroy()
    charts.delete(chart)
    const xKinds = hint.x.map(kindOf)
    const xLabel = (r) =>
      hint.x
        .map((x, i) => {
          const v = r[x]
          if (v === '' || v === null) return '(none)'
          if (xKinds[i] === 'time') return fmtTime(v)
          return String(v).length > 60 ? `${String(v).slice(0, 57)}…` : String(v)
        })
        .join(' / ')
    const yKind = kindOf(current)
    let rows = result.rows
    const partSum = (r) => parts.reduce((t, p) => t + (r[p.key] ?? 0), 0)
    if (hint.kind === 'hbar' && !hint.series && !keepOrder)
      rows = rows
        .slice()
        .sort((a, b) => (parts ? partSum(b) - partSum(a) : (b[current] ?? 0) - (a[current] ?? 0)))
        .slice(0, 20)
    let labels = []
    let datasets = []
    const style = (i, other = false) => {
      const color = other ? OTHER_COLOR : fixedColor && i === 0 ? cssVar(fixedColor) : PALETTE[i % PALETTE.length]
      return {
        backgroundColor: color,
        borderColor: hint.kind === 'line' ? color : cssVar('--surface'),
        borderWidth: hint.kind === 'line' ? 2 : 1,
        borderRadius: 3,
        maxBarThickness: 36,
        pointRadius: hint.kind === 'line' ? 2 : 0,
      }
    }
    const pickRows = new Map()
    for (const r of rows) {
      const lx = xLabel(r)
      if (!pickRows.has(lx)) pickRows.set(lx, [])
      pickRows.get(lx).push(r)
    }
    if (parts) {
      if (sortX) rows = rows.slice().sort((a, b) => String(a[hint.x[0]]).localeCompare(String(b[hint.x[0]])))
      labels = rows.map(xLabel)
      datasets = parts.map((p) => ({
        label: p.text,
        data: rows.map((r) => r[p.key] ?? 0),
        backgroundColor: cssVar(p.color),
        borderColor: cssVar('--surface'),
        borderWidth: 1,
        borderRadius: 2,
        maxBarThickness: 36,
        fill: hint.kind === 'area',
        pointRadius: 0,
      }))
    } else if (hint.series && names.has(hint.series)) {
      const totals = new Map()
      for (const r of rows) totals.set(r[hint.series], (totals.get(r[hint.series]) ?? 0) + (r[current] ?? 0))
      const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k)
      const keep = new Set(ranked.slice(0, ranked.length > 8 ? 7 : 8))
      const seriesName = (v) => (keep.has(v) ? (v === '' ? '(none)' : String(v)) : 'Other')
      labels = [...new Set(rows.map(xLabel))]
      if (sortX || xKinds.every((k) => k === 'date')) labels.sort()
      const matrix = new Map()
      for (const r of rows) {
        const s = seriesName(r[hint.series])
        if (!matrix.has(s)) matrix.set(s, new Map())
        const lx = xLabel(r)
        matrix.get(s).set(lx, (matrix.get(s).get(lx) ?? 0) + (r[current] ?? 0))
      }
      const order = [...ranked.filter((k) => keep.has(k)).map(seriesName), ...(matrix.has('Other') ? ['Other'] : [])]
      if (hint.kind === 'hbar' && !sortX && !keepOrder) {
        const sum = (lx) => order.reduce((t, s) => t + (matrix.get(s)?.get(lx) ?? 0), 0)
        labels = labels.sort((a, b) => sum(b) - sum(a)).slice(0, 20)
      }
      datasets = order.map((s, i) => ({
        label: s,
        data: labels.map((lx) => matrix.get(s)?.get(lx) ?? 0),
        ...style(i, s === 'Other'),
      }))
    } else {
      if (sortX) rows = rows.slice().sort((a, b) => String(a[hint.x[0]]).localeCompare(String(b[hint.x[0]])))
      labels = rows.map(xLabel)
      datasets = [{ label: label(current, group), data: rows.map((r) => r[current]), ...style(0) }]
    }
    const horizontal = hint.kind === 'hbar'
    box.style.height = `${height ?? (horizontal ? Math.max(160, labels.length * 26 + 60) : 300)}px`
    const stacked = (datasets.length > 1 && hint.kind !== 'line') || hint.kind === 'area'
    if (hint.kind === 'area')
      for (const d of datasets) {
        d.fill = true
        d.borderColor = d.backgroundColor
        d.borderWidth = 1.5
        d.pointRadius = 0
        d.backgroundColor = `${d.backgroundColor}66`
      }
    const text = cssVar('--text-2')
    const grid = cssVar('--grid')
    const valueAxis = {
      stacked,
      beginAtZero: axis.zero ?? true,
      ...(axis.max !== undefined ? { max: axis.max } : {}),
      ticks: { color: text, callback: (v) => fmtValue(v, yKind) },
      grid: { color: grid },
      border: { display: false },
    }
    const catAxis = {
      stacked,
      ticks: { color: text, autoSkip: true, maxRotation: 0 },
      grid: { display: false },
      border: { color: grid },
    }
    canvas.setAttribute(
      'aria-label',
      `Chart of ${parts ? (parts.length === 1 ? parts[0].text : 'the four token parts') : label(current, group)} by ${label('key', group)}${datasets.length > 1 ? `, split by ${label('key', seriesGroup)}` : ''}. The table below has the same data.`,
    )
    chart = new window.Chart(canvas, {
      type: hint.kind === 'line' || hint.kind === 'area' ? 'line' : 'bar',
      data: { labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        onClick: onPick
          ? (evt, elements) => {
              const el = elements[0]
              if (!el) return
              const lx = labels[el.index]
              onPick({
                label: lx,
                rows: pickRows.get(lx) ?? [],
                series: datasets.length > 1 && !parts ? datasets[el.datasetIndex].label : null,
              })
            }
          : undefined,
        onHover: onPick
          ? (evt, elements) => {
              evt.native.target.style.cursor = elements.length ? 'pointer' : 'default'
            }
          : undefined,
        indexAxis: horizontal ? 'y' : 'x',
        interaction: { mode: 'index', intersect: false, axis: horizontal ? 'y' : 'x' },
        scales: horizontal ? { x: valueAxis, y: catAxis } : { x: catAxis, y: valueAxis },
        plugins: {
          legend: {
            display: datasets.length > 1,
            position: 'top',
            align: 'start',
            labels: { color: text, boxWidth: 10, boxHeight: 10, useBorderRadius: true, borderRadius: 2 },
          },
          tooltip: {
            callbacks: {
              label: (ctx) => `${ctx.dataset.label}: ${fmtValue(ctx.parsed[horizontal ? 'x' : 'y'], yKind)}`,
            },
          },
        },
      },
    })
    charts.add(chart)
  }
  box.append(canvas)
  const wrap = h(
    'div',
    {},
    select
      ? h('div', { class: 'controls' }, h('label', { class: 'field' }, h('span', {}, 'Chart shows'), select))
      : null,
    box,
  )
  requestAnimationFrame(draw)
  return wrap
}

/**
 * Four small charts, one per token part, each on its own scale, in a 2 by 2 grid.
 * - Cache reads are about 98% of all tokens. On one stacked scale, input, cache writes and output do not show.
 * - With `hint.series`, each chart stacks its part by the series. Else each chart draws its part in its fixed color.
 * - For `hbar`, all four charts list the same 20 rows, sorted by the sum of the four parts.
 * @param {object[]} parts - entries of `TOKEN_PARTS` (core.js)
 */
export function tokenPartsGrid(result, hint, parts, opts = {}) {
  let rows = result.rows
  if (hint.kind === 'hbar' && !hint.series) {
    const sum = (r) => parts.reduce((t, p) => t + (r[p.key] ?? 0), 0)
    rows = rows
      .slice()
      .sort((a, b) => sum(b) - sum(a))
      .slice(0, 20)
  }
  const sub = { ...result, rows }
  return h(
    'div',
    { class: 'parts-grid' },
    parts.map((p) => {
      const sw = h('span', { class: 'tok-swatch', 'aria-hidden': 'true' })
      sw.style.setProperty('--c', `var(${p.color})`)
      const total = result.rows.reduce((t, r) => t + (r[p.key] ?? 0), 0)
      return h(
        'figure',
        { class: 'part-chart' },
        h(
          'figcaption',
          {},
          sw,
          h('span', { class: 'part-name' }, p.text),
          ' ',
          ...(tip(p.key) ?? []),
          h('span', { class: 'part-total' }, fmtValue(total, 'tokens')),
        ),
        chartCard(
          sub,
          { ...hint, y: [p.key] },
          {
            ...opts,
            metric: p.key,
            showSelect: false,
            keepOrder: true,
            parts: hint.series ? null : [p],
            height: opts.height ?? (hint.kind === 'hbar' ? null : 200),
          },
        ),
      )
    }),
  )
}

export function destroyCharts() {
  for (const c of charts) c?.destroy()
  charts.clear()
}
