/**
 * @packageDocumentation
 * The variable bar of a dashboard: the time range, the template variables the dashboard offers, and refresh.
 * - Every value is a search param of the page (`search.ts`), so a link reproduces the view and Back restores the last values.
 * - The value lists come from the `filter_values` saved query of the global time range (`useFilterValues`).
 * - The bar is always one row, so the sticky group headers stop at `--sticky-1-h`. When the controls do not fit, they move into the shared sheet behind one "time and filters" button (`dashboards.css`, "compact variable bar").
 *
 * <agent>
 * - `data-slots` on `.dash-varrow` is the count of inline controls after Time (one per offered variable, three for the custom range form). A `dash-page` container query per count sets `--dash-vars: compact`, and a style query switches the controls. Change the thresholds there when a control gets wider.
 * - Both forms render. CSS hides one, so the hidden form leaves the accessibility tree.
 * </agent>
 */
import { RefreshCwIcon, SlidersHorizontalIcon } from 'lucide-react'
import { useId, useState } from 'react'
import { ProjectKey } from '../../../shared/contract'
import {
  describeTime,
  TIME_PRESET_LABEL,
  TimePreset,
  VARIABLE_LABEL,
  VariableName,
  type VariableValues,
} from '../../../shared/dashboard'
import { useFilterValues } from '../../data/client'
import { Sheet, SheetSize } from '../../shell/sheet/Sheet'
import { countOf } from '../session/plural'
import type { DashboardSearch } from './search'
import { variableSearch } from './search'

/**
 * The choices of the auto-refresh control, in seconds. 0 is off. `short` shows on the compact refresh button while auto-refresh is on.
 * - Keep each non-zero value in `REFRESH_SECONDS` (`search.ts`): the search param accepts only those.
 */
export const REFRESH_CHOICES = [
  { seconds: 0, label: 'Off', short: '' },
  { seconds: 30, label: 'Every 30 seconds', short: '30 s' },
  { seconds: 60, label: 'Every minute', short: '1 min' },
  { seconds: 300, label: 'Every 5 minutes', short: '5 min' },
  { seconds: 900, label: 'Every 15 minutes', short: '15 min' },
] as const

/**
 * The value of the time select for a custom range.
 */
const CUSTOM = 'custom'

/**
 * `2026-11-19T10:00` in the reader's time zone, for a `datetime-local` input.
 */
function localInput(ms: number): string {
  const date = new Date(ms)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * The clock time of the last run: "10:42:05 AM".
 */
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' })

interface VariableBarProps {
  values: VariableValues
  offered: readonly VariableName[]
  /**
   * Leave out the "(none)" project choice: an older widget of the dashboard cannot match it and would show 0 (`missesNoProject`). A current "(none)" value stays.
   */
  hideNoProject?: boolean
  /**
   * Changes search params of the page. `undefined` removes a key.
   */
  onChange: (patch: Partial<DashboardSearch>) => void
  refreshSeconds: number
  lastRun: number | null
  onRefresh: () => void
  refreshing: boolean
}

interface FieldsProps {
  idPrefix: string
  values: VariableValues
  offered: readonly VariableName[]
  hideNoProject: boolean
  onChange: (patch: Partial<DashboardSearch>) => void
  range: RangeState
}

/**
 * The custom range draft: shared by the inline bar and the sheet, so a range typed in one form shows in the other.
 */
interface RangeState {
  showCustom: boolean
  start: string
  end: string
  setStart: (value: string) => void
  setEnd: (value: string) => void
  pickTime: (value: string) => void
  applyCustom: () => void
}

/**
 * The time select, the custom range form and one select per offered variable.
 */
function VariableFields({ idPrefix, values, offered, hideNoProject, onChange, range }: FieldsProps) {
  const lists = useFilterValues()
  return (
    <>
      <div className="dash-var">
        <label htmlFor={`${idPrefix}-time`}>Time</label>
        <select
          className="menu-select"
          id={`${idPrefix}-time`}
          value={range.showCustom ? CUSTOM : values.time}
          onChange={(event) => range.pickTime(event.target.value)}
        >
          {Object.values(TimePreset).map((preset) => (
            <option key={preset} value={preset}>
              {TIME_PRESET_LABEL[preset]}
            </option>
          ))}
          <option value={CUSTOM}>Custom range</option>
        </select>
      </div>
      {range.showCustom ? (
        <form
          className="dash-var dash-var-range"
          onSubmit={(event) => {
            event.preventDefault()
            range.applyCustom()
          }}
        >
          <label htmlFor={`${idPrefix}-from`} className="sr-only">
            Start
          </label>
          <input
            id={`${idPrefix}-from`}
            type="datetime-local"
            value={range.start}
            max={range.end}
            onChange={(event) => range.setStart(event.target.value)}
            required
          />
          <span aria-hidden="true">to</span>
          <label htmlFor={`${idPrefix}-to`} className="sr-only">
            End
          </label>
          <input
            id={`${idPrefix}-to`}
            type="datetime-local"
            value={range.end}
            min={range.start}
            onChange={(event) => range.setEnd(event.target.value)}
            required
          />
          <button type="submit" className="text-button">
            Apply
          </button>
        </form>
      ) : null}
      {offered.map((name) => {
        const current = values[name] ?? ''
        const options = (lists.byDimension.get(name) ?? [])
          .slice(0, 200)
          .map((item) => item.value)
          .filter((value) => !(hideNoProject && name === VariableName.Project && value === ProjectKey.NonePath))
        if (current && !options.includes(current)) options.unshift(current)
        return (
          <div key={name} className="dash-var">
            <label htmlFor={`${idPrefix}-${name}`}>{VARIABLE_LABEL[name]}</label>
            <select
              className="menu-select"
              id={`${idPrefix}-${name}`}
              value={current}
              data-set={current !== '' || undefined}
              onChange={(event) => onChange(variableSearch(name, event.target.value))}
            >
              <option value="">All</option>
              {options.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </div>
        )
      })}
    </>
  )
}

export function VariableBar({
  values,
  offered,
  hideNoProject = false,
  onChange,
  refreshSeconds,
  lastRun,
  onRefresh,
  refreshing,
}: VariableBarProps) {
  const id = useId()
  const custom = values.fromTs !== undefined && values.toTs !== undefined
  const [editing, setEditing] = useState(false)
  const [sheetOpen, setSheetOpen] = useState(false)
  const now = Date.now()
  const [start, setStart] = useState(() => localInput(values.fromTs ?? now - 24 * 3_600_000))
  const [end, setEnd] = useState(() => localInput(values.toTs ?? now))
  const showCustom = custom || editing
  const setCount = offered.filter((name) => values[name]).length
  const auto = REFRESH_CHOICES.find((choice) => choice.seconds === refreshSeconds)

  const range: RangeState = {
    showCustom,
    start,
    end,
    setStart,
    setEnd,
    pickTime: (value) => {
      if (value === CUSTOM) {
        setEditing(true)
        return
      }
      setEditing(false)
      onChange({ time: value as TimePreset, from_ts: undefined, to_ts: undefined })
    },
    applyCustom: () => {
      const from = Date.parse(start)
      const to = Date.parse(end)
      if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) return
      onChange({ time: undefined, from_ts: from, to_ts: to })
      setEditing(false)
    },
  }
  const fields = { values, offered, hideNoProject, onChange, range }
  const refreshSelect = (idPrefix: string, labelVisible: boolean) => (
    <>
      <label htmlFor={`${idPrefix}-every`} className={labelVisible ? undefined : 'sr-only'}>
        Auto-refresh
      </label>
      <select
        className="menu-select"
        id={`${idPrefix}-every`}
        value={refreshSeconds}
        onChange={(event) => onChange({ refresh: Number(event.target.value) || undefined })}
        title="Auto-refresh"
      >
        {REFRESH_CHOICES.map((choice) => (
          <option key={choice.seconds} value={choice.seconds}>
            {choice.seconds === 0 ? 'Auto-refresh off' : choice.label}
          </option>
        ))}
      </select>
    </>
  )

  return (
    <div className="dash-varrow" data-slots={offered.length + (showCustom ? 3 : 0)}>
      <div className="dash-varbar" role="group" aria-label="Dashboard variables">
        <VariableFields idPrefix={`${id}-bar`} {...fields} />
      </div>
      <button
        type="button"
        className="text-button dash-filters-button"
        data-set={setCount > 0 || undefined}
        aria-haspopup="dialog"
        onClick={() => setSheetOpen(true)}
      >
        <SlidersHorizontalIcon aria-hidden />
        <span className="sr-only">Time and filters: </span>
        <span className="dash-filters-time">{describeTime(values)}</span>
        {setCount ? (
          <span className="dash-filters-count">{countOf(setCount, 'filter', 'filters')}</span>
        ) : offered.length ? (
          <span className="dash-filters-count" data-none="">
            Filters
          </span>
        ) : null}
      </button>
      <div className="dash-var-refresh">
        {lastRun ? (
          <span className="dash-var-time">
            Ran <time dateTime={new Date(lastRun).toISOString()}>{clock.format(lastRun)}</time>
          </span>
        ) : null}
        <span className="dash-var-every">{refreshSelect(`${id}-bar`, false)}</span>
        <button
          type="button"
          className="text-button dash-refresh"
          onClick={onRefresh}
          aria-busy={refreshing || undefined}
          title="Run every widget again"
        >
          <RefreshCwIcon aria-hidden data-spinning={refreshing || undefined} />
          <span className="dash-refresh-label">Refresh</span>
          {auto?.short ? (
            <span className="dash-refresh-auto">
              <span className="sr-only">Auto-refresh </span>
              {auto.short}
            </span>
          ) : null}
        </button>
      </div>
      <Sheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        title="Time and filters"
        size={SheetSize.Content}
        className="dash-var-sheet"
      >
        <div className="dash-var-sheet-body" role="group" aria-label="Dashboard variables">
          <VariableFields idPrefix={`${id}-sheet`} {...fields} />
          <div className="dash-var">{refreshSelect(`${id}-sheet`, true)}</div>
        </div>
      </Sheet>
    </div>
  )
}
