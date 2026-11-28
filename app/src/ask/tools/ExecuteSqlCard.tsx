import type { ToolCallMessagePartComponent } from '@assistant-ui/react'
import { DatabaseIcon } from 'lucide-react'
import { useMemo } from 'react'
import { executeSqlOutputSchema, SqlKind } from '../../../shared/contract'
import { ApprovalControls } from './ApprovalControls'
import { cn } from '../../lib/utils'
import { CardTone, MetaChip, SqlWithCopy, ToneBadge, toneOf, ToolCard } from './ToolCard'

interface ExecuteSqlArgs {
  sql?: string
  purpose?: string
}

const KIND_LABEL: Record<SqlKind, string> = {
  [SqlKind.Read]: 'Read',
  [SqlKind.Write]: 'Write',
  [SqlKind.Destructive]: 'Destructive',
  [SqlKind.Refused]: 'Refused',
}

/** Show the exact SQL before the user approves a database change. */
export const ExecuteSqlCard: ToolCallMessagePartComponent<ExecuteSqlArgs, unknown> = (part) => {
  const parsed = useMemo(
    () => (part.result === undefined ? null : executeSqlOutputSchema.safeParse(part.result)),
    [part.result],
  )
  const output = parsed?.success ? parsed.data : null
  const approval = part.approval
  const awaiting =
    approval !== undefined &&
    approval.approved === undefined &&
    approval.resolution === undefined &&
    part.result === undefined
  const rejected = approval?.approved === false
  const kind = output?.kind
  const sql = output?.sql ?? part.args.sql ?? ''
  const tone = awaiting
    ? CardTone.NeedsApproval
    : output && !output.ok
      ? rejected
        ? CardTone.Done
        : CardTone.Failed
      : toneOf(part)

  return (
    <ToolCard
      icon={DatabaseIcon}
      kind="SQL statement"
      title={part.args.purpose ?? 'Run a statement'}
      tone={tone}
      meta={kind && <MetaChip>{KIND_LABEL[kind]}</MetaChip>}
      badge={rejected ? <ToneBadge tone={CardTone.Done} label="Rejected" /> : undefined}
      actions={<ApprovalControls part={part} description="Review this statement before it runs." />}
    >
      <SqlWithCopy sql={sql} />
      {part.isError && !output && !rejected && (
        <p className="text-md text-destructive">
          {typeof part.result === 'string' ? part.result : 'The statement failed.'}
        </p>
      )}
      {output ? (
        <p
          className={cn('text-md', output.ok ? 'text-ink-2' : rejected ? 'text-muted-foreground' : 'text-destructive')}
        >
          {output.message}
        </p>
      ) : null}
    </ToolCard>
  )
}
