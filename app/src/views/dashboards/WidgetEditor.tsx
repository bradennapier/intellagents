/**
 * @packageDocumentation
 * The widget editor of a dashboard in edit mode: a modal `<dialog>` (modern-web-guidance "dialog").
 * - The reader chooses the kind, writes the SQL with the variable parameters, runs it, and picks the columns from the result.
 * - "Apply" changes the draft of the page only. The dashboard save runs every changed query on the server, and one failure saves nothing.
 *
 * <agent>
 * - Escape closes the dialog only while nothing changed (`cancel` is prevented when the draft differs), so a typed query is not lost by accident.
 * - The draft fields are loose text. `widgetSchema` checks them on Apply, and each issue shows under the form.
 * </agent>
 */
import { useMutation } from '@tanstack/react-query'
import { PlayIcon, XIcon } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { BarLayout, ChartKind } from '../../../shared/contract'
import {
  type DashboardGroup,
  newWidgetId,
  PROJECT_FILTER_SQL,
  SeriesStyle,
  TIME_FILL_SQL,
  type VariableValues,
  type Widget,
  WIDGET_KIND_LABEL,
  WIDGET_SQL_HELP,
  WIDGET_WIDTH_LABEL,
  WidgetKind,
  type WidgetResult,
  widgetSchema,
  WidgetWidth,
  widthOf,
} from '../../../shared/dashboard'
import { isNumericType, isTemporalType } from '../../ask/tools/values'
import { useElementWidth } from '../../gallery/components/useElementWidth'
import { WidgetBody } from './WidgetCard'

/**
 * The loose fields of the form. Each kind reads the fields it needs.
 */
interface Draft {
  kind: WidgetKind
  title: string
  description: string
  width: WidgetWidth
  sql: string
  column: string
  unit: string
  x: string
  y: string
  series: string
  style: SeriesStyle
  layout: BarLayout
  chartKind: ChartKind
  markdown: string
}

/**
 * A count per time bucket. {@link TIME_FILL_SQL} makes an empty bucket a 0, and {@link PROJECT_FILTER_SQL} maps the "(none)" project choice.
 */
const STARTER_SQL = `SELECT toStartOfInterval(ts, toIntervalSecond({bucket_seconds:UInt32})) AS time, count() AS parts
FROM idb.parts
WHERE ts >= {from:DateTime64(3)} AND ts < {to:DateTime64(3)}
  AND ${PROJECT_FILTER_SQL}
GROUP BY time
${TIME_FILL_SQL}`

function draftOf(widget: Widget | null): Draft {
  const base: Draft = {
    kind: WidgetKind.TimeSeries,
    title: '',
    description: '',
    width: WidgetWidth.Half,
    sql: STARTER_SQL,
    column: '',
    unit: '',
    x: 'time',
    y: 'parts',
    series: '',
    style: SeriesStyle.Line,
    layout: BarLayout.Stacked,
    chartKind: ChartKind.Scatter,
    markdown: '',
  }
  if (!widget) return base
  const draft: Draft = {
    ...base,
    kind: widget.kind,
    title: widget.title,
    description: widget.description ?? '',
    width: widthOf(widget),
    sql: 'sql' in widget ? widget.sql : '',
  }
  switch (widget.kind) {
    case WidgetKind.Number:
      return { ...draft, column: widget.column, unit: widget.unit ?? '' }
    case WidgetKind.TimeSeries:
      return {
        ...draft,
        x: widget.x,
        y: widget.y,
        series: widget.series ?? '',
        style: widget.style ?? SeriesStyle.Line,
        unit: widget.unit ?? '',
      }
    case WidgetKind.Bar:
      return {
        ...draft,
        x: widget.x,
        y: widget.y,
        series: widget.series ?? '',
        layout: widget.layout ?? BarLayout.Stacked,
        unit: widget.unit ?? '',
      }
    case WidgetKind.Chart:
      return {
        ...draft,
        x: widget.chart.x,
        y: widget.chart.y,
        series: widget.chart.series ?? '',
        chartKind: widget.chart.kind,
      }
    case WidgetKind.Note:
      return { ...draft, markdown: widget.markdown }
    default:
      return draft
  }
}

/**
 * The widget object of a draft, before the schema check. Empty optional fields are left out.
 */
function widgetOf(draft: Draft, id: string): unknown {
  const optional = (key: string, value: string) => (value.trim() ? { [key]: value.trim() } : {})
  const common = {
    id,
    kind: draft.kind,
    title: draft.title.trim(),
    width: draft.width,
    ...optional('description', draft.description),
  }
  switch (draft.kind) {
    case WidgetKind.Number:
      return { ...common, sql: draft.sql, column: draft.column.trim(), ...optional('unit', draft.unit) }
    case WidgetKind.TimeSeries:
      return {
        ...common,
        sql: draft.sql,
        x: draft.x.trim(),
        y: draft.y.trim(),
        ...optional('series', draft.series),
        style: draft.style,
        ...optional('unit', draft.unit),
      }
    case WidgetKind.Bar:
      return {
        ...common,
        sql: draft.sql,
        x: draft.x.trim(),
        y: draft.y.trim(),
        ...optional('series', draft.series),
        layout: draft.layout,
        ...optional('unit', draft.unit),
      }
    case WidgetKind.Chart:
      return {
        ...common,
        sql: draft.sql,
        chart: { kind: draft.chartKind, x: draft.x.trim(), y: draft.y.trim(), ...optional('series', draft.series) },
      }
    case WidgetKind.Table:
      return { ...common, sql: draft.sql }
    case WidgetKind.Note:
      return { ...common, markdown: draft.markdown }
  }
}

/**
 * Snippets that the SQL helper buttons insert at the cursor.
 */
const SNIPPETS = [
  { label: 'Start time', text: '{from:DateTime64(3)}' },
  { label: 'End time', text: '{to:DateTime64(3)}' },
  { label: 'Time bucket', text: 'toStartOfInterval(ts, toIntervalSecond({bucket_seconds:UInt32}))' },
  { label: 'Project', text: PROJECT_FILTER_SQL },
  { label: 'Model', text: "({model:String} = '' OR model = {model:String})" },
  { label: 'Harness', text: "({harness:String} = '' OR harness = {harness:String})" },
  { label: 'Host', text: "({host:String} = '' OR host = {host:String})" },
] as const

/**
 * Fills empty column fields from a result: the first time or text column for x, the first number for y.
 */
function guessColumns(draft: Draft, result: WidgetResult): Draft {
  const numeric = result.columns.filter((column) => isNumericType(column.type)).map((column) => column.name)
  const other = result.columns.filter((column) => !isNumericType(column.type))
  const time = other.find((column) => isTemporalType(column.type))?.name ?? other[0]?.name ?? ''
  const names = new Set(result.columns.map((column) => column.name))
  const keep = (value: string, fallback: string) => (value && names.has(value) ? value : fallback)
  return {
    ...draft,
    x: keep(draft.x, time),
    y: keep(draft.y, numeric[0] ?? ''),
    column: keep(draft.column, numeric[0] ?? ''),
  }
}

interface WidgetEditorProps {
  /**
   * The widget to change, or null for a new widget.
   */
  widget: Widget | null
  groups: readonly DashboardGroup[]
  /**
   * The group of a new widget.
   */
  groupId: string
  values: VariableValues
  run: (sql: string, values: VariableValues) => Promise<WidgetResult>
  onApply: (widget: Widget, groupId: string) => void
  onClose: () => void
}

export function WidgetEditor({ widget, groups, groupId, values, run, onApply, onClose }: WidgetEditorProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const sqlRef = useRef<HTMLTextAreaElement>(null)
  const id = useId()
  const initial = useMemo(() => draftOf(widget), [widget])
  const [draft, setDraft] = useState(initial)
  const [group, setGroup] = useState(groupId)
  const [issues, setIssues] = useState<string[]>([])
  const [frameRef, width] = useElementWidth<HTMLDivElement>()
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial)
  const preview = useMutation({
    mutationFn: () => run(draft.sql, values),
    onSuccess: (result) => setDraft((current) => guessColumns(current, result)),
  })
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((current) => ({ ...current, [key]: value }))
  const note = draft.kind === WidgetKind.Note
  const widgetId = widget?.id ?? 'w_preview0'

  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (dialog && !dialog.open) dialog.showModal()
  }, [])
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    const onCancel = (event: Event) => {
      if (dirty) event.preventDefault()
      else onClose()
    }
    dialog.addEventListener('cancel', onCancel)
    return () => dialog.removeEventListener('cancel', onCancel)
  }, [dirty, onClose])

  const insert = (text: string) => {
    const area = sqlRef.current
    if (!area) return set('sql', `${draft.sql}${text}`)
    const { selectionStart, selectionEnd } = area
    const next = draft.sql.slice(0, selectionStart) + text + draft.sql.slice(selectionEnd)
    set('sql', next)
    requestAnimationFrame(() => {
      area.focus()
      area.setSelectionRange(selectionStart + text.length, selectionStart + text.length)
    })
  }
  const apply = () => {
    const parsed = widgetSchema.safeParse(widgetOf(draft, widget?.id ?? newWidgetId()))
    if (!parsed.success) {
      setIssues(parsed.error.issues.map((issue) => `${issue.path.join('.') || 'Widget'}: ${issue.message}`))
      return
    }
    onApply(parsed.data, group)
  }
  const draftWidget = widgetSchema.safeParse(widgetOf(draft, widgetId))
  const columns = preview.data?.columns.map((column) => column.name) ?? []
  const listId = `${id}-columns`
  /**
   * One column field. A render function, not a component: a component made in render would remount and drop the input focus on each key press.
   */
  const columnField = (field: 'x' | 'y' | 'series' | 'column', label: string, optional = false) => (
    <div key={field} className="view-field">
      <label htmlFor={`${id}-${field}`}>
        {label}
        {optional ? <span className="dash-optional"> (optional)</span> : null}
      </label>
      <input
        id={`${id}-${field}`}
        list={listId}
        value={draft[field]}
        onChange={(event) => set(field, event.target.value)}
        required={!optional}
        spellCheck={false}
      />
    </div>
  )

  return (
    <dialog ref={dialogRef} className="dash-dialog dash-editor" aria-labelledby={`${id}-title`} onClose={onClose}>
      <form
        method="dialog"
        className="dash-dialog-body"
        onSubmit={(event) => {
          event.preventDefault()
          apply()
        }}
      >
        <header className="dash-dialog-head">
          <h2 id={`${id}-title`}>{widget ? `Change "${widget.title}"` : 'Add a widget'}</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Close without changes"
            title="Close without changes"
            onClick={onClose}
          >
            <XIcon aria-hidden />
          </button>
        </header>
        <div className="dash-editor-grid">
          <div className="dash-editor-fields">
            <fieldset className="segmented dash-kinds">
              <legend>Kind</legend>
              <div className="options">
                {Object.values(WidgetKind).map((kind) => (
                  <label key={kind}>
                    <input
                      type="radio"
                      name={`${id}-kind`}
                      value={kind}
                      checked={draft.kind === kind}
                      onChange={() => set('kind', kind)}
                    />
                    {WIDGET_KIND_LABEL[kind]}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="dash-editor-row">
              <div className="view-field dash-grow">
                <label htmlFor={`${id}-name`}>Title</label>
                <input
                  id={`${id}-name`}
                  value={draft.title}
                  onChange={(event) => set('title', event.target.value)}
                  required
                  maxLength={200}
                />
              </div>
              <div className="view-field">
                <label htmlFor={`${id}-width`}>Width</label>
                <select
                  className="menu-select"
                  id={`${id}-width`}
                  value={draft.width}
                  onChange={(event) => set('width', event.target.value as WidgetWidth)}
                >
                  {Object.values(WidgetWidth).map((value) => (
                    <option key={value} value={value}>
                      {WIDGET_WIDTH_LABEL[value]}
                    </option>
                  ))}
                </select>
              </div>
              {!widget && groups.length > 1 ? (
                <div className="view-field">
                  <label htmlFor={`${id}-group`}>Group</label>
                  <select
                    className="menu-select"
                    id={`${id}-group`}
                    value={group}
                    onChange={(event) => setGroup(event.target.value)}
                  >
                    {groups.map((item, index) => (
                      <option key={item.id} value={item.id}>
                        {item.title || `Group ${index + 1}`}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
            </div>
            <div className="view-field">
              <label htmlFor={`${id}-description`}>
                Description<span className="dash-optional"> (optional)</span>
              </label>
              <input
                id={`${id}-description`}
                value={draft.description}
                onChange={(event) => set('description', event.target.value)}
                maxLength={1000}
                placeholder="What the widget shows and how to read it."
              />
            </div>
            {note ? (
              <div className="view-field">
                <label htmlFor={`${id}-markdown`}>Markdown</label>
                <textarea
                  id={`${id}-markdown`}
                  className="dash-code"
                  value={draft.markdown}
                  onChange={(event) => set('markdown', event.target.value)}
                  rows={8}
                  required
                />
              </div>
            ) : (
              <>
                <div className="view-field">
                  <label htmlFor={`${id}-sql`}>Read query (SQL)</label>
                  <textarea
                    ref={sqlRef}
                    id={`${id}-sql`}
                    className="dash-code"
                    value={draft.sql}
                    onChange={(event) => set('sql', event.target.value)}
                    rows={9}
                    spellCheck={false}
                    required
                  />
                  <p className="view-field-hint">{WIDGET_SQL_HELP}</p>
                  <div className="dash-snippets" role="group" aria-label="Insert a variable">
                    {SNIPPETS.map((snippet) => (
                      <button
                        key={snippet.label}
                        type="button"
                        className="dash-chip dash-chip-button"
                        onClick={() => insert(snippet.text)}
                      >
                        {snippet.label}
                      </button>
                    ))}
                  </div>
                </div>
                <datalist id={listId}>
                  {columns.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
                {draft.kind === WidgetKind.Number ? (
                  <div className="dash-editor-row">
                    {columnField('column', 'Number column')}
                    <div className="view-field">
                      <label htmlFor={`${id}-unit`}>
                        Unit<span className="dash-optional"> (optional)</span>
                      </label>
                      <input
                        id={`${id}-unit`}
                        value={draft.unit}
                        onChange={(event) => set('unit', event.target.value)}
                        maxLength={20}
                        placeholder="%, ms, USD"
                      />
                    </div>
                  </div>
                ) : draft.kind === WidgetKind.Table ? null : (
                  <div className="dash-editor-row">
                    {draft.kind === WidgetKind.Chart ? (
                      <div className="view-field">
                        <label htmlFor={`${id}-chart`}>Chart</label>
                        <select
                          className="menu-select"
                          id={`${id}-chart`}
                          value={draft.chartKind}
                          onChange={(event) => set('chartKind', event.target.value as ChartKind)}
                        >
                          {Object.values(ChartKind).map((kind) => (
                            <option key={kind} value={kind}>
                              {kind}
                            </option>
                          ))}
                        </select>
                      </div>
                    ) : null}
                    {columnField('x', draft.kind === WidgetKind.TimeSeries ? 'Time column' : 'Category column')}
                    {columnField('y', 'Value column')}
                    {columnField('series', 'Series column', true)}
                    {draft.kind === WidgetKind.TimeSeries ? (
                      <div className="view-field">
                        <label htmlFor={`${id}-style`}>Line</label>
                        <select
                          className="menu-select"
                          id={`${id}-style`}
                          value={draft.style}
                          onChange={(event) => set('style', event.target.value as SeriesStyle)}
                        >
                          <option value={SeriesStyle.Line}>Line</option>
                          <option value={SeriesStyle.Area}>Area</option>
                        </select>
                      </div>
                    ) : null}
                    {draft.kind === WidgetKind.Bar ? (
                      <div className="view-field">
                        <label htmlFor={`${id}-layout`}>Series</label>
                        <select
                          className="menu-select"
                          id={`${id}-layout`}
                          value={draft.layout}
                          onChange={(event) => set('layout', event.target.value as BarLayout)}
                        >
                          <option value={BarLayout.Stacked}>Stacked</option>
                          <option value={BarLayout.Grouped}>Side by side</option>
                        </select>
                      </div>
                    ) : null}
                  </div>
                )}
              </>
            )}
          </div>
          <div className="dash-editor-preview" ref={frameRef}>
            <div className="dash-editor-preview-head">
              <h3>Preview</h3>
              {note ? null : (
                <button
                  type="button"
                  className="text-button"
                  onClick={() => preview.mutate()}
                  disabled={preview.isPending || !draft.sql.trim()}
                >
                  <PlayIcon aria-hidden />
                  {preview.isPending ? 'Running' : 'Run query'}
                </button>
              )}
            </div>
            {note ? (
              draftWidget.success && draftWidget.data.kind === WidgetKind.Note ? (
                <WidgetBody
                  widget={draftWidget.data}
                  result={{ columns: [], rows: [{}], truncated: false, elapsedMs: 0 }}
                  width={width}
                  showData={false}
                />
              ) : null
            ) : preview.isError ? (
              <p role="alert" className="dash-widget-message" data-tone="error">
                The query failed. {preview.error instanceof Error ? preview.error.message : String(preview.error)}
              </p>
            ) : preview.data ? (
              draftWidget.success ? (
                <WidgetBody
                  widget={draftWidget.data}
                  result={preview.data}
                  width={width}
                  showData={false}
                  values={values}
                />
              ) : (
                <p className="dash-widget-message">
                  Fill in the fields to see the widget. The query returned {preview.data.rows.length} rows with the
                  columns {columns.join(', ')}.
                </p>
              )
            ) : (
              <p className="dash-widget-message">Run the query to see the widget with the current variable values.</p>
            )}
          </div>
        </div>
        {issues.length ? (
          <ul className="dash-issues" role="alert">
            {issues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        ) : null}
        <footer className="dash-dialog-foot">
          {dirty ? (
            <p className="dash-dialog-hint">
              Escape does not close a changed form. Select Cancel to discard the changes.
            </p>
          ) : null}
          <button type="button" className="text-button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="text-button">
            {widget ? 'Apply' : 'Add widget'}
          </button>
        </footer>
      </form>
    </dialog>
  )
}
