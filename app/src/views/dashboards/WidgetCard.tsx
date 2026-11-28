/**
 * @packageDocumentation
 * One dashboard widget: a title row with its status and menu, then a key number, a chart, a table or Markdown.
 * - The query runs through React Query, keyed on the variable values. A refresh keeps the last result on screen, dimmed (`data-refetching`), until the new result arrives.
 * - A chart column or a key number that the result does not have shows a message and the rows, never a broken chart.
 *
 * <agent>
 * - The server checked the columns when the widget was saved. The data can change later, so the card checks them again against each result.
 * - Edit mode runs unsaved SQL through `runSql`, so a new widget shows its data before the save.
 * </agent>
 */
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { AlertTriangleIcon, Loader2Icon } from 'lucide-react'
import { type ReactNode, useId, useMemo } from 'react'
import { Streamdown } from 'streamdown'
import {
  chartOf,
  readMetric,
  usedParams,
  VARIABLE_LABEL,
  VARIABLE_NAMES,
  type VariableValues,
  type Widget,
  widgetColumns,
  WidgetKind,
  type WidgetResult,
  widthOf,
} from '../../../shared/dashboard'
import { ResultChart } from '../../ask/tools/ResultChart'
import { formatCell, isNumericType } from '../../ask/tools/values'
import { Skeleton } from '../../components/ui/skeleton'
import { Align, type Column, DataTable } from '../../gallery/components/DataTable'
import { useElementWidth } from '../../gallery/components/useElementWidth'
import { formatCount } from '../../gallery/format'
import { formatPanelNumber } from '../../saved/panel-values'
import {
  READER_COMPONENTS,
  READER_REHYPE_PLUGINS,
  READER_REMARK_PLUGINS,
  STREAMDOWN_PLUGINS,
} from '../../shell/markdown/streamdown-setup'
import { ActionMenu, type MenuItem } from './ActionMenu'
import { widgetGapStep } from './model'

/**
 * The data table shows at most this many rows. The chart draws all rows.
 */
const TABLE_ROWS = 500

type Row = Record<string, unknown>

/**
 * The rows of a result. The column of a key number shows its unit in the header.
 */
export function ResultTable({
  result,
  unit,
  column,
}: {
  result: WidgetResult
  unit?: string | undefined
  column?: string | undefined
}) {
  const columns = useMemo(
    (): Column<Row>[] =>
      result.columns.map((item) => {
        const numeric = isNumericType(item.type)
        const header = unit && column === item.name ? `${item.name} (${unit})` : item.name
        return {
          header,
          ...(numeric ? { align: Align.num } : {}),
          value: (row: Row) => (numeric ? formatPanelNumber(row[item.name]) : formatCell(row[item.name])),
        }
      }),
    [result.columns, unit, column],
  )
  const rows = result.rows.slice(0, TABLE_ROWS)
  const total = result.rows.length
  return (
    <DataTable
      caption={
        rows.length < total
          ? `First ${formatCount(rows.length)} of ${formatCount(total)} rows`
          : `${formatCount(total)} ${total === 1 ? 'row' : 'rows'}`
      }
      columns={columns}
      rows={rows}
      rowKey={(_row, index) => `${index}`}
    />
  )
}

/**
 * Markdown of a note widget, with the safe reader settings.
 */
export function NoteText({ markdown }: { markdown: string }) {
  return (
    <Streamdown
      mode="static"
      className="ask-markdown dash-note"
      plugins={STREAMDOWN_PLUGINS}
      remarkPlugins={READER_REMARK_PLUGINS}
      rehypePlugins={READER_REHYPE_PLUGINS}
      components={READER_COMPONENTS}
      controls={false}
    >
      {markdown}
    </Streamdown>
  )
}

/**
 * The variables that are set on the bar but that the widget SQL does not use: "Ignores Project".
 */
export function ignoredVariables(widget: Widget, values: VariableValues, offered: readonly string[]): string[] {
  if (widget.kind === WidgetKind.Note) return []
  const used = usedParams(widget.sql)
  return VARIABLE_NAMES.filter((name) => offered.includes(name) && values[name] && !used.has(name)).map(
    (name) => VARIABLE_LABEL[name],
  )
}

/**
 * The body of a widget for one result: the display, or a message and the rows.
 * - `values`: the variable values that the query ran with. A time series breaks its line at a missing bucket ({@link widgetGapStep}).
 */
export function WidgetBody({
  widget,
  result,
  width,
  showData,
  large = false,
  values,
}: {
  widget: Widget
  result: WidgetResult
  width: number
  showData: boolean
  large?: boolean
  values?: VariableValues | undefined
}) {
  const chart = chartOf(widget)
  const missing = widgetColumns(widget).filter((name) => !result.columns.some((column) => column.name === name))
  const unit = 'unit' in widget ? widget.unit : undefined
  const column = widget.kind === WidgetKind.Number ? widget.column : undefined
  let display: ReactNode = null
  let rows = showData || widget.kind === WidgetKind.Table
  if (result.rows.length === 0) {
    display = <p className="dash-widget-message">The query returned no rows for these values.</p>
    rows = false
  } else if (missing.length > 0) {
    display = (
      <p className="dash-widget-message">
        The widget needs the {missing.length === 1 ? 'column' : 'columns'}{' '}
        {missing.map((name) => `"${name}"`).join(', ')}, which the query does not return. The rows are below.
      </p>
    )
    rows = true
  } else if (widget.kind === WidgetKind.Number) {
    const value = readMetric(widget.column, result)
    if (value === undefined) {
      display = (
        <p className="dash-widget-message">
          A key number needs one row with a number in "{widget.column}". The rows are below.
        </p>
      )
      rows = true
    } else {
      display = (
        <p className="dash-kpi" data-large={large || undefined}>
          <span className="dash-kpi-value">{formatPanelNumber(result.rows[0]?.[widget.column])}</span>
          {widget.unit ? (
            <span className="dash-kpi-unit" data-percent={widget.unit === '%' || undefined}>
              {widget.unit}
            </span>
          ) : null}
        </p>
      )
    }
  } else if (chart) {
    display = (
      <ResultChart
        spec={chart}
        columns={result.columns}
        rows={result.rows}
        width={width}
        context={widget.title}
        animate
        gapStepMs={widgetGapStep(widget, result, values)}
        emptyFallback={
          <p className="dash-widget-message">
            The query returned no values that this chart can show. Open "View data" to see the rows.
          </p>
        }
      />
    )
  }
  return (
    <>
      {display}
      {rows ? <ResultTable result={result} unit={unit} column={column} /> : null}
      {result.truncated ? <p className="dash-widget-note">The result stops at 10,000 rows.</p> : null}
    </>
  )
}

interface WidgetCardProps {
  widget: Widget
  /**
   * The React Query key of the result, without the variable values.
   */
  queryKey: readonly unknown[]
  run: (values: VariableValues) => Promise<WidgetResult>
  values: VariableValues
  /**
   * The variables the dashboard offers: "Ignores" names the ones that this widget does not use.
   */
  offered: readonly string[]
  showData: boolean
  menu: readonly (MenuItem | false | null | undefined)[]
  /**
   * Edit-mode controls at the start of the title row (the drag handle).
   */
  lead?: ReactNode
  /**
   * Edit-mode controls before the menu.
   */
  tools?: ReactNode
  editing?: boolean
}

/**
 * A key for variable values that does not move with the clock: a preset keys on its name, not on its bounds.
 */
export const valuesKey = (values: VariableValues): string => JSON.stringify(values)

export function WidgetCard({
  widget,
  queryKey,
  run,
  values,
  offered,
  showData,
  menu,
  lead,
  tools,
  editing = false,
}: WidgetCardProps) {
  const headingId = useId()
  const [frameRef, width] = useElementWidth<HTMLDivElement>()
  const note = widget.kind === WidgetKind.Note
  const result = useQuery({
    queryKey: [...queryKey, widget.id, note ? '' : widget.sql, valuesKey(values)],
    queryFn: () => run(values),
    enabled: !note,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    retry: false,
  })
  const ignored = ignoredVariables(widget, values, offered)
  const refetching = result.isFetching && result.data !== undefined
  return (
    <section
      className="dash-widget"
      aria-labelledby={headingId}
      data-kind={widget.kind}
      data-width={widthOf(widget)}
      data-editing={editing || undefined}
    >
      <header className="dash-widget-head">
        {lead}
        <div className="dash-widget-titles">
          <h3 id={headingId} title={widget.title}>
            {widget.title}
          </h3>
          {widget.description ? <p className="dash-widget-description">{widget.description}</p> : null}
        </div>
        {ignored.length ? (
          <span
            className="dash-chip dash-chip-quiet"
            title={`This widget does not use ${ignored.join(' or ')}: it shows every value.`}
          >
            Ignores {ignored.join(', ')}
          </span>
        ) : null}
        {result.isFetching ? (
          <span className="dash-widget-status" role="status">
            <Loader2Icon aria-hidden className="dash-spin" />
            <span className="sr-only">Running</span>
          </span>
        ) : result.isError ? (
          <span className="dash-widget-status" data-tone="error">
            <AlertTriangleIcon aria-hidden />
            Failed
          </span>
        ) : null}
        {tools}
        <ActionMenu label={`Options for ${widget.title}`} title={widget.title} items={menu} />
      </header>
      <div ref={frameRef} className="dash-widget-body" data-refetching={refetching || undefined}>
        {note ? (
          <NoteText markdown={widget.markdown} />
        ) : result.data ? (
          <WidgetBody widget={widget} result={result.data} width={width} showData={showData} values={values} />
        ) : result.isError ? (
          <div role="alert" className="dash-widget-error">
            <p>The query failed. {result.error instanceof Error ? result.error.message : String(result.error)}</p>
            <button type="button" className="text-button" onClick={() => void result.refetch()}>
              Run again
            </button>
          </div>
        ) : (
          <div role="status">
            <span className="sr-only">Running the widget query.</span>
            <Skeleton
              aria-hidden
              className={widget.kind === WidgetKind.Number ? 'h-16 rounded-md' : 'h-[220px] rounded-md'}
            />
          </div>
        )}
      </div>
    </section>
  )
}
