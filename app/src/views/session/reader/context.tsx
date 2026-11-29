import { Link } from '@tanstack/react-router'
import { createContext, useContext, useId } from 'react'
import { formatNumber, formatTime, formatUsd, LOCALE } from '../../../data/format'
import type { TreeNode } from '../tree-model'
import { PartRole, type RequestRow, type TranscriptRow } from './transcript-model'

/** What the part renderers need from the reader around them: the open node, or a subagent read in place. */
export interface ReaderContextValue {
  /** The route's session id, which every permalink keeps. */
  routeId: string
  /** The node these parts belong to. */
  nodeId: string
  /** The node the route opens without `?node=`. Its permalinks omit `node`. */
  defaultNode: string
  /** The top session of the tree: the `session` param of `session_previews.sql`, the same query key as the tree drawer's previews. */
  treeTop: string
  /** Parts in this node. */
  total: number
  /** Subagent nodes by the id of the tool call that started them. */
  children: ReadonlyMap<string, TreeNode>
  /** Nodes of the tree by their T3 Code thread id (`tree-model.ts` `threadMap`): the T3 Code cards link a thread to its node. */
  threads: ReadonlyMap<string, TreeNode>
  /** The model request that wrote part `n`. Null inside a subagent read in place: its requests are not loaded. */
  requestFor: (n: number) => RequestRow | null
  /** Shows part `n` of this node. A no-op inside a subagent read in place. */
  goToN: (n: number) => void
  /** Tells the reader that nested content loaded, so find collects its matches again. */
  onContentChange: () => void
  /** Part UIDs of this node with find matches past the transcript cut. A cut part in this set loads its full text (`parts.tsx` `useLoadForFind`). */
  findLate: ReadonlySet<string>
  /** True inside a subagent read in place. */
  nested: boolean
}

export const ReaderContext = createContext<ReaderContextValue | null>(null)

export function useReader(): ReaderContextValue {
  const value = useContext(ReaderContext)
  if (!value) throw new Error('A transcript part rendered outside the reader.')
  return value
}

const clock = new Intl.DateTimeFormat(LOCALE, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

/** "14:03:22" for a part time. */
export function formatClock(value: string): string {
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? value : clock.format(ms)
}

/** The search of a permalink to one part of the open node. */
export function partSearch(context: ReaderContextValue, uid: string) {
  return { ...(context.nodeId === context.defaultNode ? {} : { node: context.nodeId }), part: uid }
}

/**
 * The time of a part as a permalink, with a hint (modern-web-guidance "interest-triggered-tooltips").
 * - The hint gives the model request (four token parts, context, cost, request id) for a reply, then the part number and id.
 * - The link has its own action, so the hint is its description (`aria-describedby`, `role="tooltip"`), never `aria-expanded`.
 * - Browsers without `interestfor` do not show the hint; the link still works. The hint carries nothing the user must have.
 * - The link is out of the tab order (`tabindex="-1"`, reader audit R12): each part would add a tab stop. The `j` and `k` keys move between parts.
 */
export function PartTime({ row, className }: { row: TranscriptRow; className?: string }) {
  const context = useReader()
  const hintId = `hint${useId().replace(/[^\w-]/g, '')}`
  const request = row.role === PartRole.Assistant ? context.requestFor(row.n) : null
  const lines: [string, string][] = []
  if (request) {
    lines.push(
      ['Request', request.model || 'model not known'],
      ['Uncached input', `${formatNumber(request.input_tokens)} tokens`],
      ['Cache writes', `${formatNumber(request.cache_write_tokens)} tokens`],
      ['Cache reads', `${formatNumber(request.cache_read_tokens)} tokens`],
      ['Output', `${formatNumber(request.output_tokens)} tokens`],
    )
    if (request.reasoning_tokens) lines.push(['Thinking', `${formatNumber(request.reasoning_tokens)} tokens`])
    lines.push(
      ['Context', `${formatNumber(request.context_tokens)} tokens`],
      ['Fresh', `${formatNumber(request.fresh_tokens)} tokens`],
    )
    if (request.cost_usd !== null) lines.push(['Cost', formatUsd(request.cost_usd)])
    lines.push(['Request ID', request.request_id || request.request_uid])
  } else if (row.role === PartRole.Assistant && !context.nested) {
    lines.push(['Request', 'no token data for this part'])
  }
  const fullTime = formatTime(row.ts)
  lines.push(
    ['Part', `${formatNumber(row.n)} of ${formatNumber(context.total)}`],
    ['Time', fullTime],
    ['Part ID', row.part_uid],
  )
  return (
    <>
      <Link
        to="/session/$id"
        params={{ id: context.routeId }}
        search={(previous) => ({ ...previous, node: undefined, ...partSearch(context, row.part_uid) })}
        resetScroll={false}
        replace
        className={`part-time${className ? ` ${className}` : ''}`}
        tabIndex={-1}
        aria-label={`${formatClock(row.ts)}, open part ${formatNumber(row.n)}, ${fullTime}`}
        aria-describedby={hintId}
        {...({ interestfor: hintId } as Record<string, string>)}
      >
        <time dateTime={row.ts}>{formatClock(row.ts)}</time>
      </Link>
      <div id={hintId} popover="hint" role="tooltip" className="part-hint">
        <dl>
          {lines.map(([term, value]) => (
            <div key={term}>
              <dt>{term}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </>
  )
}
