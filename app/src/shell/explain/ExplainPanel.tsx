import './explain.css'
import { useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { XIcon } from 'lucide-react'
import { type MouseEvent, type ReactNode, type RefObject, useEffect, useId, useMemo, useRef, useState } from 'react'
import { dataKeys, useGlobalFilters, useSavedQuery } from '../../data/client'
import { SessionLink } from '../../data/session-links'
import { formatCompact, formatNumber, toNumber } from '../../data/format'
import { GROUP_LABELS } from '../../data/labels'
import { Dimension, Metric } from '../../data/metrics'
import { SearchKind } from '../../views/search/search'
import { announce } from '../announce'
import { useSetFilters } from '../FilterBar'
import { PAGE_TITLE_ATTR } from '../focus'
import { useLightDismiss, usePhone } from '../phone'
import { Sheet, SheetSize } from '../sheet/Sheet'
import { Tip } from '../tip/Tip'
import { FlagChips, OriginChip, TokenBar } from '../tokens/tokens'
import { IgnoresNote, Spinner } from '../View'
import { closeExplain, type ExplainSlice, useExplainSlice } from './explain'
import {
  EXPLAIN_LIST_MAX,
  ExplainSection,
  groupPrompts,
  promptQuery,
  rankTrees,
  sectionRows,
  sliceFilter,
} from './explain-model'

type Row = Readonly<Record<string, unknown>>

const EXPLAIN_QUERY = 'explain_slice'
/** The saved query that a shell program row opens, with `?p.program=`. */
const SHELL_COMMANDS_QUERY = 'shell_commands'

const num = (row: Row, key: string) => toNumber(row[key]) ?? 0
const plural = (count: number, one: string, many: string) => `${formatNumber(count)} ${count === 1 ? one : many}`

/** A plain left click on a link: the page navigates here, so the panel closes. A modified click opens a new tab and keeps the panel. */
const isPlainLinkClick = (event: MouseEvent) =>
  event.button === 0 &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.shiftKey &&
  !event.altKey &&
  event.target instanceof Element &&
  event.target.closest('a[href]') !== null

/**
 * The "why" panel: what happened in one slice (the old `openExplain`, `explorer/public/explain.js`).
 * - A modal `<dialog>` opened with `showModal()`: Escape, the back gesture and a backdrop click ({@link useLightDismiss}) close it, and the browser returns focus to the bar or row.
 * - It keeps the last slice while it closes, so the exit animation does not show an empty panel.
 * - `AppShell` mounts it once. Callers open it with `useExplain()`.
 * - On a phone the same content opens in the shared {@link Sheet} ({@link ExplainSheet}), not in this side panel.
 * - "Show only this …" ({@link FilterAction}) sets a filter, closes the panel and moves focus to the view `h1` ({@link finishClose}).
 */
export function ExplainPanel() {
  const slice = useExplainSlice()
  const [shown, setShown] = useState<ExplainSlice | null>(slice)
  if (slice && slice !== shown) setShown(slice)
  const pending = useRef<string | null>(null)
  const onClose = () => finishClose(pending)
  if (usePhone()) return <ExplainSheet slice={slice} shown={shown} pending={pending} onClose={onClose} />
  return <ExplainDialog slice={slice} shown={shown} pending={pending} onClose={onClose} />
}

/**
 * The close handler of both forms of the panel.
 * - It moves focus here, not in the button handler: the browser (dialog) or {@link Sheet} focuses the opener first, and the opener can be gone after the filter draws the page again.
 * - A close with no pending status (the X button, Escape, the scrim or a link) only calls `closeExplain()`.
 * @param pending the status that {@link FilterAction} put in the ref, or null.
 */
function finishClose(pending: RefObject<string | null>): void {
  const status = pending.current
  pending.current = null
  closeExplain()
  if (!status) return
  document.querySelector<HTMLElement>(`.shell-main [${PAGE_TITLE_ATTR}]`)?.focus({ preventScroll: true })
  announce(status)
}

/**
 * The "Show only this …" button. It shows only when {@link sliceFilter} gives a patch.
 * - It sits under the `when` line, outside {@link ExplainBody}, so it shows while the body loads and after an error.
 * - It closes its own `<dialog>`, as the X button does. With `closeExplain()`, the dialog closes later in an effect, and the opener focus then comes after the focus move.
 * - A click while the dialog is not open (the exit motion) does nothing.
 */
function FilterAction({ slice, pending }: { slice: ExplainSlice; pending: RefObject<string | null> }) {
  const filters = useGlobalFilters()
  const setFilters = useSetFilters()
  const patch = sliceFilter(slice, filters)
  if (!patch) return null
  const onClick = (event: MouseEvent<HTMLButtonElement>) => {
    const dialog = event.currentTarget.closest('dialog')
    if (!dialog?.open) return
    pending.current = `Filter set: ${slice.dim} ${slice.value === '' ? 'None' : slice.value}.`
    setFilters(patch)
    dialog.close()
  }
  return (
    <div className="toolbar explain-actions">
      <button type="button" className="text-button" onClick={onClick}>
        Show only this {slice.dim}
      </button>
    </div>
  )
}

interface ExplainFormProps {
  slice: ExplainSlice | null
  shown: ExplainSlice | null
  pending: RefObject<string | null>
  /**
   * {@link finishClose} with the ref of the panel.
   */
  onClose: () => void
}

const sliceTitle = (shown: ExplainSlice | null) =>
  shown ? `${GROUP_LABELS[shown.dim] ?? shown.dim}: ${shown.value === '' ? 'None' : shown.value}` : 'Details'
const sliceKey = (shown: ExplainSlice) => `${shown.dim}\u0000${shown.value}\u0000${JSON.stringify(shown.extra ?? {})}`

/**
 * The phone form of the "why" panel: the same body in the shared bottom sheet (mobile/MOBILE.md, lane `m-charts`, item 2).
 * - `shown` keeps the last slice while the sheet closes, so the exit motion does not show an empty sheet.
 * - The sheet closes itself when a link changes the page path. A link that keeps the path (Compare to Compare) closes it here.
 */
function ExplainSheet({ slice, shown, pending, onClose }: ExplainFormProps) {
  return (
    <Sheet
      open={slice !== null}
      onClose={onClose}
      title={sliceTitle(shown)}
      size={SheetSize.Content}
      className="explain-sheet"
    >
      <div
        className="sheet-pad explain-sheet-body"
        onClick={(event) => {
          if (isPlainLinkClick(event)) closeExplain()
        }}
      >
        {shown?.when ? <p className="explain-when">{shown.when}</p> : null}
        {shown ? <FilterAction slice={shown} pending={pending} /> : null}
        {shown ? <ExplainBody key={sliceKey(shown)} slice={shown} open={slice !== null} /> : null}
      </div>
    </Sheet>
  )
}

function ExplainDialog({ slice, shown, pending, onClose }: ExplainFormProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const dismiss = useLightDismiss()

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (slice && !dialog.open) dialog.showModal()
    if (!slice && dialog.open) dialog.close()
  }, [slice])

  return (
    <dialog
      ref={dialogRef}
      className="explain-panel"
      aria-labelledby={titleId}
      onClose={onClose}
      onPointerDown={dismiss.onPointerDown}
      onClick={(event) => {
        dismiss.onClick(event)
        if (isPlainLinkClick(event)) closeExplain()
      }}
    >
      <header className="explain-head">
        <h2 id={titleId}>{sliceTitle(shown)}</h2>
        <button
          type="button"
          className="icon-button"
          aria-label="Close the panel"
          onClick={() => dialogRef.current?.close()}
        >
          <XIcon aria-hidden />
        </button>
      </header>
      {shown?.when ? <p className="explain-when">{shown.when}</p> : null}
      {shown ? <FilterAction slice={shown} pending={pending} /> : null}
      {shown ? <ExplainBody key={sliceKey(shown)} slice={shown} open={slice !== null} /> : null}
    </dialog>
  )
}

/**
 * The result of `explain_slice` for one slice.
 * - It stays mounted while the panel closes, so the exit motion keeps the last result ({@link ExplainPanel}).
 * - A mounted body keeps its query alive, and TanStack Query stops a fetch only when its last observer unmounts. So a close turns the query off and cancels a running `explain_slice` fetch.
 *   - The cancel aborts the browser request. The explorer then stops the ClickHouse query (`cancel_http_readonly_queries_on_client_close` in `explorer/lib/clickhouse.mjs`).
 *   - It cancels only inactive runs: `useBaseQuery` sets `enabled: false` in an effect that runs before this one. The Queries page can run `explain_slice` too, and its active run keeps its fetch.
 * @param open false while the panel closes and after it closed.
 */
function ExplainBody({ slice, open }: { slice: ExplainSlice; open: boolean }) {
  const params = useMemo(() => ({ group: slice.dim, value: slice.value, ...slice.extra }), [slice])
  const result = useSavedQuery(EXPLAIN_QUERY, { params, enabled: open })
  const client = useQueryClient()
  useEffect(() => {
    if (!open) void client.cancelQueries({ queryKey: dataKeys.savedQuery(EXPLAIN_QUERY), type: 'inactive' })
  }, [open, client])
  const error = result.error ?? result.catalogError
  if (error) {
    return (
      <p role="alert" className="explain-error">
        {error.message}
      </p>
    )
  }
  if (!result.data || result.isPlaceholderData) {
    return (
      <p className="explain-loading">
        <Spinner label="Loading the details" />
        Loading the details.
      </p>
    )
  }
  const { rows, elapsedMs } = result.data
  return (
    <div className="explain-body">
      <IgnoresNote filters={result.ignored} />
      <ExplainSections rows={rows} />
      {elapsedMs !== undefined ? (
        <p className="explain-foot">{(elapsedMs / 1000).toFixed(1)} s in ClickHouse.</p>
      ) : null}
    </div>
  )
}

function Section({ title, term, children }: { title: string; term?: string; children: ReactNode }) {
  const id = useId()
  return (
    <section className="explain-sec" aria-labelledby={id}>
      <h3 id={id}>
        {title}
        {term ? (
          <>
            {' '}
            <Tip term={term} />
          </>
        ) : null}
      </h3>
      {children}
    </section>
  )
}

function ExplainSections({ rows }: { rows: readonly Row[] }) {
  const trees = rankTrees(rows)
  const prompts = groupPrompts(trees)
  return (
    <>
      <p className="explain-sum">{plural(trees.length, 'session tree', 'session trees')} in this slice.</p>
      <Section title="Top sessions by fresh tokens" term="fresh_tokens">
        {trees.length ? (
          <ol className="explain-list">
            {trees.slice(0, EXPLAIN_LIST_MAX).map((tree) => {
              const id = String(tree.key ?? '')
              return (
                <li key={id}>
                  <SessionLink
                    className="explain-link"
                    sessionId={id}
                    title={typeof tree.label === 'string' ? tree.label : undefined}
                  />
                  <p className="explain-meta">
                    <OriginChip origin={tree.origin} automation={tree.automation} />
                    {`${plural(num(tree, 'requests'), 'request', 'requests')}, ${formatCompact(num(tree, 'avg_context_tokens'))} average context, ${plural(num(tree, 'calls'), 'tool call', 'tool calls')}, ${plural(num(tree, 'errors'), 'error', 'errors')}`}
                  </p>
                  <FlagChips row={tree} sessionId={id} />
                  <TokenBar row={tree} compact />
                </li>
              )
            })}
          </ol>
        ) : (
          <p className="explain-none">No sessions.</p>
        )}
      </Section>
      <Section title="Most common first prompts">
        {prompts.length ? (
          <ol className="explain-list">
            {prompts.map((prompt) => (
              <li key={prompt.text}>
                <Link
                  className="explain-link"
                  to="/search"
                  search={{ q: promptQuery(prompt.text), kind: SearchKind.Prompt }}
                >
                  {prompt.text}
                </Link>
                <p className="explain-meta">{`${plural(prompt.trees, 'tree', 'trees')}, ${formatCompact(prompt.fresh)} fresh tokens, ${formatCompact(prompt.cacheReads)} cache reads`}</p>
              </li>
            ))}
          </ol>
        ) : (
          <p className="explain-none">No prompts.</p>
        )}
      </Section>
      <CallSection
        title="Top tools"
        term="tool_calls"
        rows={sectionRows(rows, ExplainSection.Tool)}
        link={(key) => (
          <Link className="explain-link" to="/search" search={{ q: key, kind: SearchKind.ToolInput }}>
            {key}
          </Link>
        )}
      />
      <CallSection
        title="Top shell programs"
        term="program"
        rows={sectionRows(rows, ExplainSection.Program)}
        link={(key) => (
          <Link
            className="explain-link"
            to="/query/$name"
            params={{ name: SHELL_COMMANDS_QUERY }}
            search={{ 'p.program': key }}
          >
            {key}
          </Link>
        )}
      />
      <CallSection
        title="Top subagent types"
        term="subagents"
        subagents
        rows={sectionRows(rows, ExplainSection.AgentType)}
        link={(key) => (
          <Link className="explain-link" to="/compare" search={{ metric: Metric.Subagents, dim: Dimension.AgentType }}>
            {key}
          </Link>
        )}
      />
    </>
  )
}

/** Tools, shell programs or subagent types: a link per row, with its calls and trees (the old `simple()` section). */
function CallSection({
  title,
  term,
  rows,
  link,
  subagents = false,
}: {
  title: string
  term: string
  rows: readonly Row[]
  link: (key: string) => ReactNode
  subagents?: boolean
}) {
  return (
    <Section title={title} term={term}>
      {rows.length ? (
        <ol className="explain-list">
          {rows.map((row) => {
            const key = String(row.key ?? '')
            const extra = subagents
              ? `, ${formatCompact(num(row, 'cache_read_tokens'))} cache reads, ${formatCompact(num(row, 'avg_context_tokens'))} average context`
              : ''
            return (
              <li key={key}>
                {key ? link(key) : <span className="explain-link">None</span>}
                <p className="explain-meta">{`${plural(num(row, 'calls'), subagents ? 'subagent' : 'call', subagents ? 'subagents' : 'calls')} in ${plural(num(row, 'sessions'), 'tree', 'trees')}${extra}`}</p>
              </li>
            )
          })}
        </ol>
      ) : (
        <p className="explain-none">No items for this selection.</p>
      )}
    </Section>
  )
}
