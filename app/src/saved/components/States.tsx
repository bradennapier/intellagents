import { Link } from '@tanstack/react-router'
import { AlertTriangleIcon, RefreshCwIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { Skeleton } from '../../components/ui/skeleton'
import { parseTemporal } from '../../ask/tools/values'
import { AskParam, withAsk } from '../../shell/root-search'

const timeFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' })

/** A ClickHouse UTC time as a `<time>` element in the viewer's time zone. Unparsable text shows as it is. */
export function SavedTime({ value, className }: { value: string; className?: string }) {
  const date = parseTemporal(value)
  return (
    <time
      className={className}
      dateTime={date ? date.toISOString() : value}
      title={date ? `${date.toISOString().replace('T', ' ').slice(0, 19)} UTC` : undefined}
    >
      {date ? timeFormat.format(date) : value}
    </time>
  )
}

interface EmptyStateProps {
  /** One sentence pair: what is missing and which Ask tool fills it. */
  children: ReactNode
  /** Absent in demo mode: the demo link would point at the page the user already sees. */
  showDemoLink: boolean
}

const textLink =
  'font-medium text-foreground underline decoration-muted-foreground/50 underline-offset-3 hover:decoration-foreground'

/**
 * The state of a tab with no saved items: one line at the left, then text links to ask a question or see the demo.
 * <agent>The live database has no notes, tags or panels yet, so this is the first state that a user sees on each tab.</agent>
 */
export function EmptyState({ children, showDemoLink }: EmptyStateProps) {
  return (
    <p className="text-md text-muted-foreground">
      {children}{' '}
      <Link
        to="."
        search={(previous) => withAsk(previous, AskParam.New) as never}
        resetScroll={false}
        className={textLink}
      >
        Ask a question
      </Link>
      {showDemoLink ? (
        <>
          {' or '}
          <Link to="/saved" search={(previous) => ({ ...previous, demo: true })} className={textLink}>
            see the demo data
          </Link>
        </>
      ) : null}
      .
    </p>
  )
}

/** A failed read, with a retry button. */
export function FailedState({ what, message, onRetry }: { what: string; message: string; onRetry: () => void }) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-md text-destructive"
    >
      <AlertTriangleIcon aria-hidden className="size-4 shrink-0" />
      <p className="min-w-0 flex-1">
        The {what} did not load. {message}
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-md font-medium hover:bg-destructive/10"
      >
        <RefreshCwIcon aria-hidden className="size-3.5" />
        Try again
      </button>
    </div>
  )
}

/** Placeholder rows while a list loads. The label is for screen readers; the bars are decoration. */
export function LoadingRows({
  label,
  rows = 3,
  className = 'h-24',
}: {
  label: string
  rows?: number
  className?: string
}) {
  return (
    <div role="status" className="flex flex-col gap-3">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} aria-hidden className={`${className} rounded-md`} />
      ))}
    </div>
  )
}
