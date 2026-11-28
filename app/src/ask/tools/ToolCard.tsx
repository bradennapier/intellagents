import type { ToolCallMessagePartProps } from '@assistant-ui/react'
import { AlertTriangleIcon, CheckIcon, ChevronRightIcon, Loader2Icon, WrenchIcon, type LucideIcon } from 'lucide-react'
import { createContext, type ReactNode, type Ref, useContext, useState } from 'react'
import { ToolMarkdown } from '../components/MarkdownText'
import { toolErrorMessage } from './tool-error'
import { cn } from '../../lib/utils'

/** Visual state of a tool card. Each state has a label and an icon, so it never depends on color alone. */
export const CardTone = {
  Preparing: 'preparing',
  Running: 'running',
  Done: 'done',
  NeedsApproval: 'needs-approval',
  Failed: 'failed',
} as const
export type CardTone = (typeof CardTone)[keyof typeof CardTone]

/** Part status `type` values of assistant-ui (`MessagePartStatus`). */
export const PartStatus = {
  Running: 'running',
  RequiresAction: 'requires-action',
  Incomplete: 'incomplete',
  Complete: 'complete',
} as const

/** Tone of a tool part from its status and result. A part with `isError` or a failed status is `failed`. */
export function toneOf(part: Pick<ToolCallMessagePartProps, 'status' | 'isError' | 'result' | 'artifact'>): CardTone {
  if (part.isError || part.status.type === PartStatus.Incomplete) return CardTone.Failed
  const state =
    part.artifact && typeof part.artifact === 'object' && 'state' in part.artifact ? part.artifact.state : undefined
  if (part.result !== undefined || state === 'complete') return CardTone.Done
  if (state === 'awaiting-input' || state === 'input-streaming') return CardTone.Preparing
  if (part.status.type === PartStatus.RequiresAction) return CardTone.NeedsApproval
  return CardTone.Running
}

const TONE_BADGE: Record<CardTone, { label: string; className: string; icon: LucideIcon }> = {
  [CardTone.Preparing]: { label: 'Preparing', className: 'text-muted-foreground', icon: Loader2Icon },
  [CardTone.Running]: { label: 'Running', className: 'text-muted-foreground', icon: Loader2Icon },
  [CardTone.Done]: { label: 'Done', className: 'text-muted-foreground', icon: CheckIcon },
  [CardTone.NeedsApproval]: { label: 'Needs approval', className: 'text-approve', icon: AlertTriangleIcon },
  [CardTone.Failed]: { label: 'Failed', className: 'text-destructive', icon: AlertTriangleIcon },
}

/** The status of a tool card: an icon and a word, so it never depends on color alone. */
export function ToneBadge({ tone, label }: { tone: CardTone; label?: string | undefined }) {
  const badge = TONE_BADGE[tone]
  const Icon = badge.icon
  return (
    <span data-status={tone} className={cn('tool-status', badge.className)}>
      <Icon
        aria-hidden
        className={cn('size-3.5', tone === CardTone.Running && 'animate-spin motion-reduce:animate-none')}
      />
      <span>{label ?? badge.label}</span>
    </span>
  )
}

/** A meta chip in a card header ("42 rows"), as the session reader's `.badge`. */
export function MetaChip({ children, mono = false }: { children: ReactNode; mono?: boolean }) {
  return <span className={cn('tool-card-chip', mono && 'font-mono')}>{children}</span>
}

/**
 * The error text of a failed tool result: a string, an `error` or `message` field, else the JSON.
 * <agent>The server returns tool errors in several shapes (a thrown message as a string, `{ error }` from a tool). Read all of them here, not per card.</agent>
 */
export function errorText(result: unknown): string | null {
  if (result === undefined || result === null) return null
  return toolErrorMessage(result) ?? JSON.stringify(result)
}

/** Elapsed time of a call: "48 ms", "1.2 s". */
export const formatElapsed = (ms: number): string =>
  ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`

interface ToolCardProps {
  ref?: Ref<HTMLElement>
  /** The tool kind as plain text, before the title: "Query", "Note". */
  kind: string
  icon?: LucideIcon
  title: ReactNode
  tone: CardTone
  /** Meta chips after the title: rows, tags. */
  meta?: ReactNode
  /** Elapsed time, at the end of the header row. */
  time?: string | undefined
  /** Use a specific label when the user rejected an action. */
  badge?: ReactNode
  /** Decisions stay accessible when the call is collapsed. */
  actions?: ReactNode
  /** The body. Without it the header is a static row with no chevron. */
  children?: ReactNode
}

const OpenedCard = createContext(false)

/** A native disclosure keeps the call visible while its input and result are folded away. */
export function ToolCard({
  ref,
  kind,
  icon: Icon = WrenchIcon,
  title,
  tone,
  meta,
  time,
  badge,
  actions,
  children,
}: ToolCardProps) {
  const [opened, setOpened] = useState(false)
  const status = badge ?? <ToneBadge tone={tone} />
  return (
    <section ref={ref} data-tone={tone} className="tool-card event">
      <details
        className="tool-card-details"
        onToggle={(event) => {
          if (event.currentTarget.open) setOpened(true)
        }}
      >
        <summary className="event-head tool-card-head">
          <ChevronRightIcon aria-hidden className="event-chevron" />
          <Icon aria-hidden className="event-icon" />
          <span className="event-label" title={kind}>
            {kind}
          </span>
          <span className="event-detail" title={typeof title === 'string' ? title : undefined}>
            {title}
          </span>
          {meta && <span className="tool-card-meta">{meta}</span>}
          <span className="tool-card-end">
            {status}
            {time && <span className="event-time">{time}</span>}
          </span>
        </summary>
        <div className="event-body tool-card-body">
          <OpenedCard.Provider value={opened}>{children}</OpenedCard.Provider>
        </div>
      </details>
      {actions}
    </section>
  )
}

/** Keep code literal, even when it contains Markdown fences from an external service. */
export function ToolCode({
  text,
  language,
  highlight = true,
}: {
  text: string
  language: 'sql' | 'json' | 'typescript' | 'text'
  highlight?: boolean
}) {
  const opened = useContext(OpenedCard)
  if (!opened || !highlight)
    return (
      <pre>
        <code>{text}</code>
      </pre>
    )
  const runs = text.match(/`+/g) ?? []
  const length = runs.reduce((max, run) => Math.max(max, run.length + 1), 3)
  const fence = '`'.repeat(length)
  return (
    <ToolMarkdown
      lineNumbers={(language === 'sql' || language === 'typescript') && text.includes('\n')}
    >{`${fence}${language}\n${text}\n${fence}`}</ToolMarkdown>
  )
}

function textPart(part: unknown): part is { type: 'text'; content: string } {
  return (
    typeof part === 'object' &&
    part !== null &&
    'type' in part &&
    part.type === 'text' &&
    'content' in part &&
    typeof part.content === 'string'
  )
}

export function ToolValue({ value }: { value: unknown }) {
  const opened = useContext(OpenedCard)
  if (Array.isArray(value) && value.length > 0 && value.every(textPart)) {
    return value.map((part, index) => <ToolValue key={index} value={part.content} />)
  }
  if (typeof value === 'string') {
    if (/^\s*[\[{]/.test(value)) {
      try {
        return <ToolCode language="json" text={JSON.stringify(JSON.parse(value), null, 2)} />
      } catch {
        /* A Markdown paragraph can also start with a bracket. */
      }
    }
    return opened ? <ToolMarkdown>{value}</ToolMarkdown> : <pre>{value}</pre>
  }
  return <ToolCode language="json" text={JSON.stringify(value, null, 2) ?? 'null'} />
}

export function SqlWithCopy({ sql, highlight = true }: { sql: string; highlight?: boolean }) {
  return <ToolCode text={sql} language="sql" highlight={highlight} />
}

/** Saved dashboard panels use a plain SQL block outside the chat. */
export function SqlBlock({ sql, className }: { sql: string; className?: string }) {
  return (
    <pre
      className={cn(
        'overflow-x-auto rounded-md border bg-code px-3 py-2 font-mono [font-variant-ligatures:none] text-sm leading-prose text-ink-2',
        className,
      )}
    >
      <code>{sql}</code>
    </pre>
  )
}
