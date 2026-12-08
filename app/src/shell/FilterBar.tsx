import { useNavigate } from '@tanstack/react-router'
import { SlidersHorizontalIcon, XIcon } from 'lucide-react'
import { type ChangeEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react'
import { type FilterValue, useEffectiveFilters, useFilterValues, useGlobalFilters } from '../data/client'
import { formatCompact } from '../data/format'
import { useProjectSettings } from '../data/project-links'
import {
  applyFilterPatch,
  DEFAULT_RANGE,
  DIMENSION_KEYS,
  DIMENSION_LABELS,
  type DimensionKey,
  FILTER_KEYS,
  filterButtonSummary,
  FilterOrigin,
  type FilterPatch,
  FilterRange,
  type GlobalFilters,
  ORIGIN_LABELS,
  RANGE_LABELS,
} from './filters'
import { GlossaryTerm } from '../data/glossary'
import { usePhone } from './phone'
import { Sheet } from './sheet/Sheet'
import { Tip } from './tip/Tip'

/** Most values one dimension offers. `filter_values` orders them by part count, so the long tail is the rarest. */
const MAX_OPTIONS = 200

/** How many filters the bar shows inline, from the bar width. The panel shows the rest. */
const InlineLevel = {
  /** Range, origin and project inline. */
  All: 'all',
  /** Range and origin inline; project in the panel. */
  Some: 'some',
  /** Only the Filters button; everything in the panel. */
  None: 'none',
} as const
type InlineLevel = (typeof InlineLevel)[keyof typeof InlineLevel]

/**
 * Writes filter keys into the URL of the current route through {@link applyFilterPatch}. `undefined` or `''` removes a key, so the default never shows in the URL.
 * Each change is a history entry, as in the old explorer: Back undoes a filter.
 */
export function useSetFilters(): (patch: FilterPatch) => void {
  const navigate = useNavigate()
  return (patch) => {
    void navigate({
      to: '.',
      search: (previous: Record<string, unknown>) => applyFilterPatch(previous, patch) as never,
      resetScroll: false,
    })
  }
}

/** Milliseconds as the value of `<input type="datetime-local">`, in local time. */
function toLocalInput(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
  return local.toISOString().slice(0, 16)
}

function dimensionOptions(values: readonly FilterValue[] | undefined, current: string | undefined): FilterValue[] {
  const list = (values ?? []).slice(0, MAX_OPTIONS)
  if (current && !list.some((option) => option.value === current)) list.unshift({ value: current, parts: 0 })
  return list
}

/**
 * "storefront (479.8K parts)": the count always has its unit (audit S11). The panel foot says what a part is.
 * - A project shows its alias (`projectText`). The option value stays the project name.
 */
const optionLabel = (key: DimensionKey, option: FilterValue, projectText: (project: string) => string) => {
  const name = key === 'project' ? projectText(option.value) : option.value
  return option.parts > 0 ? `${name} (${formatCompact(option.parts)} parts)` : name
}

const allLabel = (key: DimensionKey) =>
  key === 'project' ? 'All projects' : `Any ${DIMENSION_LABELS[key].toLowerCase()}`

function RangeSelect({
  filters,
  onChange,
  id,
}: {
  filters: GlobalFilters
  onChange: (event: ChangeEvent<HTMLSelectElement>) => void
  id?: string
}) {
  return (
    <select id={id} name="range" className="filter-select" value={filters.range ?? DEFAULT_RANGE} onChange={onChange}>
      {Object.values(FilterRange).map((range) => (
        <option key={range} value={range}>
          {RANGE_LABELS[range]}
        </option>
      ))}
    </select>
  )
}

function OriginSelect({
  filters,
  onChange,
  id,
}: {
  filters: GlobalFilters
  onChange: (event: ChangeEvent<HTMLSelectElement>) => void
  id?: string
}) {
  return (
    <select
      id={id}
      name="origin"
      className="filter-select"
      value={filters.origin ?? FilterOrigin.Interactive}
      onChange={onChange}
    >
      {Object.values(FilterOrigin).map((origin) => (
        <option key={origin} value={origin}>
          {ORIGIN_LABELS[origin]}
        </option>
      ))}
    </select>
  )
}

function DimensionSelect({
  dimension,
  filters,
  values,
  onChange,
  id,
}: {
  dimension: DimensionKey
  filters: GlobalFilters
  values: readonly FilterValue[] | undefined
  onChange: (dimension: DimensionKey, value: string) => void
  id?: string
}) {
  const current = filters[dimension]
  const { labelFor } = useProjectSettings()
  const projectText = (project: string) => labelFor(project).text
  return (
    <select
      id={id}
      name={dimension}
      className="filter-select"
      value={current ?? ''}
      onChange={(event) => onChange(dimension, event.target.value)}
    >
      <option value="">{allLabel(dimension)}</option>
      {dimensionOptions(values, current).map((option) => (
        <option
          key={option.value}
          value={option.value}
          title={dimension === 'project' ? labelFor(option.value).title : undefined}
        >
          {optionLabel(dimension, option, projectText)}
        </option>
      ))}
    </select>
  )
}

/** Dimensions that take free text with suggestions, as in the old explorer: a ticket or PR may not be in the list yet. */
const TEXT_DIMENSIONS: ReadonlySet<DimensionKey> = new Set(['ticket', 'pr'])
const PLACEHOLDERS: Partial<Record<DimensionKey, string>> = { ticket: 'SHOP-1234', pr: 'owner/repo#123' }

/**
 * A text input with a datalist of known values (the old `datalistInput`, `explorer/public/app.js:68`).
 * It commits on Enter, on blur and on a pick from the list, never per keystroke: each commit is a history entry and a refetch.
 */
function DatalistInput({
  dimension,
  filters,
  values,
  onChange,
  id,
}: {
  dimension: DimensionKey
  filters: GlobalFilters
  values: readonly FilterValue[] | undefined
  onChange: (dimension: DimensionKey, value: string) => void
  id: string
}) {
  const current = filters[dimension] ?? ''
  const listId = `${id}-list`
  const commit = (value: string) => {
    if (value.trim() !== current) onChange(dimension, value.trim())
  }
  return (
    <>
      <input
        key={current}
        id={id}
        type="search"
        name={dimension}
        list={listId}
        defaultValue={current}
        placeholder={PLACEHOLDERS[dimension]}
        autoComplete="off"
        onBlur={(event) => commit(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) commit(event.currentTarget.value)
        }}
        onInput={(event) => {
          if (!(event.nativeEvent instanceof InputEvent) || event.nativeEvent.inputType === 'insertReplacementText')
            commit(event.currentTarget.value)
        }}
      />
      <datalist id={listId}>
        {(values ?? []).slice(0, MAX_OPTIONS).map((option) => (
          <option key={option.value} value={option.value} />
        ))}
      </datalist>
    </>
  )
}

/** A filter field of the panel: the label and its glossary toggletip OUTSIDE the `<label>` element, then the control (the old `fieldWithTip`). */
function PanelField({ id, text, term, children }: { id: string; text: string; term: string; children: ReactNode }) {
  return (
    <div className="filter-panel-field">
      <span>
        <label htmlFor={id}>{text}</label> <Tip term={term} />
      </span>
      {children}
    </div>
  )
}

/** Tracks the form width and picks how many filters stay inline. A ResizeObserver, because the panel lives in the top layer and cannot read the form's container queries. */
function useInlineLevel(form: React.RefObject<HTMLFormElement | null>): InlineLevel {
  const [level, setLevel] = useState<InlineLevel>(InlineLevel.All)
  useEffect(() => {
    const element = form.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width ?? 0
      setLevel(width < 380 ? InlineLevel.None : width < 640 ? InlineLevel.Some : InlineLevel.All)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [form])
  return level
}

/** The filter changes that the bar, the panel and the phone sheet share. Each one writes the URL at once ({@link useSetFilters}). */
function useFilterActions() {
  const filters = useGlobalFilters()
  const effective = useEffectiveFilters()
  const setFilters = useSetFilters()
  const onRange = (event: ChangeEvent<HTMLSelectElement>) => {
    const range = event.target.value
    if (range === FilterRange.Custom)
      setFilters({ range, from: filters.from ?? effective.from, to: filters.to ?? effective.to })
    else setFilters({ range: range === DEFAULT_RANGE ? undefined : range, from: undefined, to: undefined })
  }
  const onOrigin = (event: ChangeEvent<HTMLSelectElement>) => {
    const origin = event.target.value
    setFilters({ origin: origin === FilterOrigin.Interactive ? undefined : origin })
  }
  const onDimension = (dimension: DimensionKey, value: string) => setFilters({ [dimension]: value })
  const clearAll = () => setFilters(Object.fromEntries(FILTER_KEYS.map((key) => [key, undefined])))
  const activeCount = FILTER_KEYS.filter((key) => key !== 'from' && key !== 'to' && filters[key] !== undefined).length
  return { filters, effective, setFilters, onRange, onOrigin, onDimension, clearAll, activeCount }
}

/**
 * The fields of the filter panel and its foot: the filters that the bar does not show inline at `level`, the custom range, and "Clear all".
 * - The desktop popover and the phone sheet render this one component, so both hold the same filters.
 */
function FilterFields({ level }: { level: InlineLevel }) {
  const { filters, effective, setFilters, onRange, onOrigin, onDimension, clearAll, activeCount } = useFilterActions()
  const values = useFilterValues()
  const fieldId = useId()
  return (
    <>
      <div className="filter-panel-grid">
        {level === InlineLevel.None ? (
          <>
            <label className="filter-panel-field">
              <span>Range</span>
              <RangeSelect id={`${fieldId}-range`} filters={filters} onChange={onRange} />
            </label>
            <PanelField id={`${fieldId}-origin`} text="Origin" term={GlossaryTerm.Origin}>
              <OriginSelect id={`${fieldId}-origin`} filters={filters} onChange={onOrigin} />
            </PanelField>
          </>
        ) : null}
        {filters.range === FilterRange.Custom ? (
          <>
            <label className="filter-panel-field">
              <span>From</span>
              <input
                type="datetime-local"
                name="from"
                value={toLocalInput(effective.from)}
                onChange={(event) => setFilters({ from: event.target.value || undefined })}
              />
            </label>
            <label className="filter-panel-field">
              <span>To</span>
              <input
                type="datetime-local"
                name="to"
                value={toLocalInput(effective.to)}
                onChange={(event) => setFilters({ to: event.target.value || undefined })}
              />
            </label>
          </>
        ) : null}
        {DIMENSION_KEYS.filter((key) => key !== 'project' || level !== InlineLevel.All).map((key) => (
          <PanelField key={key} id={`${fieldId}-${key}`} text={DIMENSION_LABELS[key]} term={key}>
            {TEXT_DIMENSIONS.has(key) ? (
              <DatalistInput
                id={`${fieldId}-${key}`}
                dimension={key}
                filters={filters}
                values={values.byDimension.get(key)}
                onChange={onDimension}
              />
            ) : (
              <DimensionSelect
                id={`${fieldId}-${key}`}
                dimension={key}
                filters={filters}
                values={values.byDimension.get(key)}
                onChange={onDimension}
              />
            )}
          </PanelField>
        ))}
      </div>
      <div className="filter-panel-foot">
        <span>
          {values.isFetching
            ? 'Loading the filter values.'
            : values.error
              ? `The filter values did not load. ${values.error.message}`
              : 'Counts are parts in the time range.'}
        </span>
        <button type="button" className="text-button" onClick={clearAll} disabled={activeCount === 0}>
          Clear all
        </button>
      </div>
    </>
  )
}

/**
 * The phone form of the filter bar (mobile/MOBILE.md "Shell" items 3 and 5): one button with the filter summary that opens every filter in the shared sheet.
 * - One control per row, full width (`.filter-sheet` in `shell.css`). A change applies at once, as on the desktop.
 */
function PhoneFilters() {
  const filters = useGlobalFilters()
  const [open, setOpen] = useState(false)
  const { labelFor } = useProjectSettings()
  const summary = filterButtonSummary(filters, (project) => labelFor(project).text)
  return (
    <div className="filters filters-phone">
      <button type="button" className="filter-more filter-summary" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <SlidersHorizontalIcon aria-hidden />
        <span className="filter-more-summary">
          <span className="visually-hidden">Filters: </span>
          {summary}
        </span>
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Filters" className="filter-sheet">
        <form aria-label="Global filters" onSubmit={(event) => event.preventDefault()}>
          <FilterFields level={InlineLevel.None} />
        </form>
      </Sheet>
    </div>
  )
}

/**
 * Global filters appear below the page title on desktop. On a phone, {@link PhoneFilters} opens from the top bar.
 * - One row, date range first (dataviz interaction rules). Origin and project follow inline while they fit.
 * - "Filters" opens a non-modal dialog popover with every filter, a custom time range and "Clear all".
 * - Values come from the `filter_values` saved query for the current time range.
 * - A plain form of native selects: it never submits (`form-action 'none'` in the CSP), and each select keeps native keyboard use.
 */
export function FilterBar() {
  return usePhone() ? <PhoneFilters /> : <DesktopFilterBar />
}

function DesktopFilterBar() {
  const { filters, setFilters, onRange, onOrigin, onDimension, clearAll, activeCount } = useFilterActions()
  const values = useFilterValues()
  const formRef = useRef<HTMLFormElement>(null)
  const level = useInlineLevel(formRef)
  const panelId = useId()
  const { labelFor } = useProjectSettings()
  const titleId = useId()

  /** The badge counts only the active filters that sit in the panel at this width, not the ones the bar shows inline (audit S15). */
  const panelCount = useMemo(() => {
    const inPanel: readonly string[] =
      level === InlineLevel.None
        ? ['range', 'origin', ...DIMENSION_KEYS]
        : level === InlineLevel.Some
          ? DIMENSION_KEYS
          : DIMENSION_KEYS.filter((key) => key !== 'project')
    return inPanel.filter((key) => filters[key as keyof GlobalFilters] !== undefined).length
  }, [filters, level])
  const summary = level === InlineLevel.None ? filterButtonSummary(filters, (project) => labelFor(project).text) : null
  const activeDimensions = DIMENSION_KEYS.filter((key) => key !== 'project' && filters[key])

  return (
    <form ref={formRef} className="filters" aria-label="Global filters" onSubmit={(event) => event.preventDefault()}>
      <div className="filters-row">
        {level !== InlineLevel.None ? (
          <>
            <label className="filter-field" {...(filters.range ? { 'data-active': '' } : {})}>
              <span className="filter-field-label">Range</span>
              <RangeSelect filters={filters} onChange={onRange} />
            </label>
            <label className="filter-field" {...(filters.origin ? { 'data-active': '' } : {})}>
              <span className="filter-field-label">Origin</span>
              <OriginSelect filters={filters} onChange={onOrigin} />
            </label>
          </>
        ) : null}
        {level === InlineLevel.All ? (
          <label className="filter-field" {...(filters.project ? { 'data-active': '' } : {})}>
            <span className="filter-field-label">Project</span>
            <DimensionSelect
              dimension="project"
              filters={filters}
              values={values.byDimension.get('project')}
              onChange={onDimension}
            />
          </label>
        ) : null}
        <button type="button" className="filter-more" popoverTarget={panelId} aria-controls={panelId}>
          <SlidersHorizontalIcon aria-hidden />
          {summary ? (
            <span className="filter-more-summary">
              <span className="visually-hidden">Filters: </span>
              {summary}
            </span>
          ) : (
            'Filters'
          )}
          {!summary && panelCount > 0 ? (
            <span className="filter-count">
              {panelCount}
              <span className="visually-hidden"> active</span>
            </span>
          ) : null}
        </button>
        {level === InlineLevel.All
          ? activeDimensions.map((key) => (
              <button
                key={key}
                type="button"
                className="filter-chip"
                onClick={() => setFilters({ [key]: undefined })}
                aria-label={`Remove the ${DIMENSION_LABELS[key]} filter ${filters[key]}`}
              >
                <span className="filter-chip-key">{DIMENSION_LABELS[key]}</span>
                <span>{filters[key]}</span>
                <XIcon aria-hidden />
              </button>
            ))
          : null}
        {level !== InlineLevel.None && activeCount > 0 ? (
          <button type="button" className="text-button filter-clear" onClick={clearAll}>
            Clear filters
          </button>
        ) : null}
      </div>

      <dialog id={panelId} popover="auto" className="filter-panel" aria-labelledby={titleId}>
        <div className="filter-panel-head">
          <h2 id={titleId}>Filters</h2>
          <button
            type="button"
            className="icon-button"
            popoverTarget={panelId}
            popoverTargetAction="hide"
            aria-label="Close the filters"
          >
            <XIcon aria-hidden />
          </button>
        </div>
        <FilterFields level={level} />
      </dialog>
    </form>
  )
}
