import '../trends/fields.css'
import './queries.css'
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router'
import { PlayIcon } from 'lucide-react'
import { Fragment, type MouseEvent, type SubmitEvent, useId, useMemo, useRef } from 'react'
import { IDENTIFIER_KEYS, type IdentifierKey, type QueryParam } from '../../data/catalog'
import { useGlobalFilters, useSavedQuery } from '../../data/client'
import { formatNumber, shortId } from '../../data/format'
import { GROUP_LABELS, label } from '../../data/labels'
import { NO_SPLIT } from '../../data/metrics'
import { Card } from '../../shell/Card'
import { QueryChart } from '../../shell/chart/QueryChart'
import type { ChartHint } from '../../shell/chart/chart-model'
import { scopedTransition } from '../../shell/motion'
import { CsvButton, listCellProps, ResultMeta, ResultTable, type TableResult } from '../../shell/table/ResultTable'
import { IgnoresNote, Spinner, ViewHeader } from '../../shell/View'
import { useShownValue } from '../trends/useShownValue'
import { type QueryDetail, useQueryDetails } from './details'
import {
  IDENTIFIER_TEXT,
  InputType,
  inputType,
  isSameSearch,
  missingRequired,
  ownParams,
  ParamControl,
  paramControl,
  paramKey,
  paramLabel,
  runValues,
  searchPatch,
} from './query-form'

const queryRoute = getRouteApi('/query/$name')

function CatalogState({ pending, error }: { pending: boolean; error: Error | null }) {
  if (error)
    return (
      <p role="alert" className="view-alert">
        The list of saved queries did not load. {error.message}
      </p>
    )
  if (pending)
    return (
      <p className="view-loading">
        <Spinner label="Loading the saved queries" />
        Loading the saved queries.
      </p>
    )
  return null
}

/** One row of the index: the name links to the query, and a click anywhere on the row opens it. */
function IndexRow({
  to,
  name,
  title,
  summary,
  bad = false,
}: {
  to: '/query/$name' | '/sql'
  name?: string
  title: string
  summary: string
  bad?: boolean
}) {
  const navigate = useNavigate()
  const open = (event: MouseEvent<HTMLTableRowElement>) => {
    if (event.target instanceof Element && event.target.closest('a, button')) return
    void (name ? navigate({ to: '/query/$name', params: { name } }) : navigate({ to: '/sql' }))
  }
  return (
    <tr className="click" onClick={open}>
      <th scope="row">
        {name ? (
          <Link to="/query/$name" params={{ name }}>
            {title}
          </Link>
        ) : (
          <Link to={to}>{title}</Link>
        )}
        {bad ? <span className="query-index-bad">Not valid</span> : null}
      </th>
      <td className="query-index-summary" {...listCellProps(1)}>
        <span className="cell-clip" title={summary}>
          {summary}
        </span>
      </td>
    </tr>
  )
}

/**
 * The Queries index (P8): every saved query that is not hidden, and the SQL page, as a table of name and one-line summary. The old `/query` opened the first query instead.
 * - On a phone the table is in the list form of table.css: the name, then the summary on 2 lines.
 */
export function QueriesPage() {
  const details = useQueryDetails()
  const captionId = useId()
  const visible = details.data?.filter((query) => !query.hidden) ?? []
  return (
    <div className="view queries">
      <ViewHeader title="Queries" intro="Each saved query uses the filters and its own parameters." />
      <CatalogState pending={details.isPending} error={details.error} />
      {details.data ? (
        <div className="result-table query-index" data-list="">
          <div className="result-table-scroll" role="region" aria-labelledby={captionId} tabIndex={0}>
            <table>
              <caption id={captionId} className="visually-hidden">
                Saved queries
              </caption>
              <thead>
                <tr>
                  <th scope="col">Query</th>
                  <th scope="col">Summary</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((query) => (
                  <IndexRow
                    key={query.name}
                    to="/query/$name"
                    name={query.name}
                    title={query.title}
                    summary={query.description}
                    bad={query.error !== null}
                  />
                ))}
                <IndexRow
                  to="/sql"
                  title="Write SQL"
                  summary="Write and run your own read-only SQL. The filters do not apply."
                />
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </div>
  )
}

/** The saved-query list beside a query (the old `.query-list`). The router marks the open query with `aria-current="page"`. */
function QueryList({ queries }: { queries: readonly QueryDetail[] }) {
  const headId = useId()
  return (
    <nav className="query-list" aria-labelledby={headId}>
      <h2 id={headId}>Saved queries</h2>
      <ul>
        {queries.map((query) => (
          <li key={query.name}>
            <Link to="/query/$name" params={{ name: query.name }} activeOptions={{ includeSearch: false }}>
              <span>{query.title}</span>
              <small>{query.name}</small>
            </Link>
          </li>
        ))}
        <li>
          <Link to="/sql">
            <span>Write SQL</span>
            <small>Read-only</small>
          </Link>
        </li>
      </ul>
    </nav>
  )
}

/** The page of one saved query: the runner, then the list. The list follows the runner in the DOM and sits at the end of the row on wide screens. */
export function QueryPage() {
  const { name } = queryRoute.useParams()
  const details = useQueryDetails()
  const query = details.data?.find((entry) => entry.name === name)
  const visible = details.data?.filter((entry) => !entry.hidden) ?? []

  let main
  if (!details.data) {
    main = (
      <>
        <ViewHeader title={name} />
        <CatalogState pending={details.isPending} error={details.error} />
      </>
    )
  } else if (!query) {
    main = (
      <ViewHeader title="Query not found" filters={false}>
        <p>
          No saved query has the name “{name}”. <Link to="/query">See all saved queries</Link>.
        </p>
      </ViewHeader>
    )
  } else main = <QueryRunner key={query.name} query={query} />

  return (
    <div className="view queries-view">
      <div className="query-layout">
        <div className="query-main">{main}</div>
        {details.data ? <QueryList queries={visible} /> : null}
      </div>
    </div>
  )
}

function IdentifierField({ name, options, value }: { name: IdentifierKey; options: readonly string[]; value: string }) {
  const id = useId()
  const optionText = (option: string) =>
    name === 'group' || name === 'split' ? (GROUP_LABELS[option] ?? option) : label(option)
  return (
    <div className="view-field">
      <label htmlFor={id}>{IDENTIFIER_TEXT[name]}</label>
      <select id={id} name={name} className="menu-select" defaultValue={value}>
        {options.map((option) => (
          <option key={option} value={option}>
            {optionText(option)}
          </option>
        ))}
      </select>
    </div>
  )
}

/**
 * One own parameter as a labeled input (modern-web-guidance "forms"). The input holds the default, so no help text repeats it.
 * - A parameter with no default is `required`: the server refuses the run without it.
 * - A 0-or-1 parameter is a checkbox. A hidden `0` after it is the value when it is clear: `FormData.get` returns the first entry.
 */
function ParamField({ param, value }: { param: QueryParam; value: string }) {
  const id = useId()
  const text = paramLabel(param)
  if (paramControl(param, [param]) === ParamControl.Checkbox) {
    return (
      <div className="view-field view-field-inline query-check">
        <input id={id} type="checkbox" name={paramKey(param.name)} value="1" defaultChecked={value === '1'} />
        <input type="hidden" name={paramKey(param.name)} value="0" />
        <label htmlFor={id}>{text}</label>
      </div>
    )
  }
  const type = inputType(param.type)
  const required = param.default === null
  return (
    <div className="view-field">
      <label htmlFor={id}>
        {text}
        {required ? <span aria-hidden="true"> *</span> : null}
      </label>
      <input
        id={id}
        name={paramKey(param.name)}
        type={type}
        defaultValue={value}
        required={required}
        {...(type === InputType.Number ? { step: /Float/.test(param.type) ? 'any' : '1', min: 0 } : {})}
        {...(type === InputType.Text ? { autoCorrect: 'off', autoCapitalize: 'none', spellCheck: false } : {})}
      />
    </div>
  )
}

/** The one line of an empty result: a count parameter set to 0 names itself, else the filters and parameters. */
function emptyText(query: QueryDetail, values: Readonly<Record<string, string>>): string {
  const zero = ownParams(query).find(
    (param) => param.name === 'top' && values[param.name] === '0' && !/0 = all/.test(param.label ?? ''),
  )
  if (zero) return `No rows: ${paramLabel(zero)} is 0.`
  const changed = ownParams(query).some((param) => (values[param.name] ?? '') !== (param.default ?? ''))
  return changed ? 'No rows for these filters and parameters.' : 'No rows for these filters.'
}

/**
 * The chart of a result whose x column is a long title: the bars use the session ID (8 characters) instead, so the labels stay short and unique.
 * - Only the chart changes. The table keeps the titles.
 */
function chartOf(result: TableResult, hint: ChartHint): { result: TableResult; hint: ChartHint } {
  const byTitle =
    hint.x.length === 1 && hint.x[0] === 'title' && result.columns.some((column) => column.name === 'session_id')
  if (!byTitle) return { result, hint }
  return {
    hint: { ...hint, x: ['session_id'] },
    result: {
      columns: result.columns,
      rows: result.rows.map((row) => ({ ...row, session_id: shortId(String(row.session_id ?? '')).replace('…', '') })),
    },
  }
}

/**
 * The runner of one saved query (P8, the old `pageQuery`, `explorer/public/pages.js:688-729`).
 * - The form holds a draft. "Run query" (or Enter in a field) writes the values to the URL as `group`/`split`/`sort`/`metric` and `p.<name>`, and the URL change runs the query. With no change, it runs the query again.
 * - Selects do not run on change (modern-web-guidance "forms"); the old page ran on each change.
 * - `?m=` picks the chart's y column ("Chart shows"); Back restores it.
 * - A new result swaps into the card by a scoped view transition ({@link useShownValue}).
 */
function QueryRunner({ query }: { query: QueryDetail }) {
  const search = queryRoute.useSearch()
  const filters = useGlobalFilters()
  const navigate = queryRoute.useNavigate()
  const goTo = useNavigate()
  const values = useMemo(() => runValues(query, search), [query, search])
  const missing = missingRequired(query, values)
  const result = useSavedQuery(query.name, { params: values, enabled: query.error === null && missing.length === 0 })
  const resultRef = useRef<HTMLDivElement>(null)
  const next = useMemo(
    () => (result.data && !result.isPlaceholderData ? { data: result.data, values } : null),
    [result.data, result.isPlaceholderData, values],
  )
  const shown = useShownValue(next, resultRef, JSON.stringify([values, filters]))
  /** With a required value missing the query is off, but the shown value still holds the last result (Back to a URL without the value): show the "Fill in" note instead. */
  const current = missing.length ? null : shown?.data
  const shownValues = shown?.values ?? values
  const own = ownParams(query)
  const limits = own.filter((param) => paramControl(param, own) === ParamControl.Limit)
  const chart = current && query.chart ? chartOf(current, query.chart) : null
  /** "No split" leaves `key2` empty in every row. */
  const tableColumns =
    shownValues.split === NO_SPLIT && current
      ? current.columns.map((column) => column.name).filter((name) => name !== 'key2')
      : undefined

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const patch = searchPatch(query, (field) => String(data.get(field) ?? ''))
    if (isSameSearch(search, patch)) void result.refetch()
    else void navigate({ search: (previous) => ({ ...previous, ...patch }), resetScroll: false, viewTransition: false })
  }

  const hasSession = current?.columns.some((column) => column.name === 'session_id') ?? false
  const openSession = (row: Readonly<Record<string, unknown>>) => {
    if (typeof row.session_id === 'string' && row.session_id)
      void goTo({ to: '/session/$id', params: { id: row.session_id } })
  }

  return (
    <div className="query-runner">
      <ViewHeader title={query.title} intro={query.description || undefined} />
      {query.error ? (
        <p role="alert" className="view-alert">
          This saved query is not valid: {query.error}
        </p>
      ) : null}

      {IDENTIFIER_KEYS.some((key) => query[key]) || own.length ? (
        <form className="view-controls query-form" aria-label="Query parameters" onSubmit={submit}>
          <Fragment key={JSON.stringify(values)}>
            {IDENTIFIER_KEYS.map((key) => {
              const identifier = query[key]
              return identifier ? (
                <IdentifierField
                  key={key}
                  name={key}
                  options={identifier.options}
                  value={values[key] ?? identifier.default}
                />
              ) : null
            })}
            {own
              .filter((param) => paramControl(param, own) !== ParamControl.Limit)
              .map((param) => (
                <ParamField key={param.name} param={param} value={values[param.name] ?? ''} />
              ))}
            {limits.length ? (
              <details
                className="disclose query-limits"
                open={limits.some((param) => (values[param.name] ?? '') !== (param.default ?? ''))}
              >
                <summary>Limits</summary>
                <p className="view-field-hint">0 means no limit.</p>
                <div className="view-controls">
                  {limits.map((param) => (
                    <ParamField key={param.name} param={param} value={values[param.name] ?? ''} />
                  ))}
                </div>
              </details>
            ) : null}
          </Fragment>
          <button type="submit" className="view-button" disabled={query.error !== null}>
            <PlayIcon aria-hidden />
            Run query
          </button>
          {result.isFetching ? <Spinner label="Running the query" /> : null}
        </form>
      ) : (
        <form className="view-controls" aria-label="Run the query" onSubmit={submit}>
          <button type="submit" className="view-button" disabled={query.error !== null}>
            <PlayIcon aria-hidden />
            Run again
          </button>
          {result.isFetching ? <Spinner label="Running the query" /> : null}
        </form>
      )}
      <IgnoresNote filters={result.ignored} />

      <div
        ref={resultRef}
        className="query-result"
        {...(current && result.isFetching ? { 'data-refetching': '' } : {})}
      >
        <Card>
          {result.error ? (
            <p role="alert" className="view-alert">
              The query did not run. {result.error.message}
            </p>
          ) : null}
          {current ? (
            <div className="query-result-body">
              {chart && current.rows.length ? (
                <QueryChart
                  result={chart.result}
                  hint={chart.hint}
                  group={shownValues.group ?? null}
                  seriesGroup={shownValues.split ?? null}
                  metric={search.m ?? null}
                  onMetric={(metric) =>
                    scopedTransition(resultRef.current, () =>
                      navigate({
                        search: (previous) => ({ ...previous, m: metric }),
                        replace: true,
                        resetScroll: false,
                        viewTransition: false,
                      }),
                    )
                  }
                />
              ) : null}
              <ResultMeta result={current}>
                {query.paged ? <span>First page only: at most {formatNumber(query.paged)} rows</span> : null}
                <CsvButton result={current} filename={query.name} />
              </ResultMeta>
              {current.rows.length ? (
                <ResultTable
                  result={current}
                  caption={query.title}
                  group={shownValues.group ?? null}
                  split={shownValues.split ?? null}
                  {...(tableColumns ? { columns: tableColumns } : {})}
                  {...(hasSession ? { onRow: openSession } : {})}
                />
              ) : (
                <p className="panel-note">{emptyText(query, shownValues)}</p>
              )}
            </div>
          ) : result.error || query.error ? null : missing.length ? (
            <p className="panel-note">
              Fill in {missing.map((param) => param.label ?? param.name).join(', ')}, then run the query.
            </p>
          ) : (
            <p className="view-loading">
              <Spinner label="Running the query" />
              Running the query.
            </p>
          )}
        </Card>
      </div>

      <details className="disclose query-sql">
        <summary>SQL of {query.name}.sql</summary>
        <pre>
          <code>{query.sql}</code>
        </pre>
      </details>
    </div>
  )
}
