/** @packageDocumentation A decision applies to one server tool call, including when several calls need approval. */
import { type ToolCallMessagePartProps, useAuiState } from '@assistant-ui/react'
import { CheckIcon, XIcon } from 'lucide-react'
import { useState } from 'react'
import { Button } from '../../components/ui/button'
import { AskExtras } from '../runtime'

type ApprovalProps = Pick<ToolCallMessagePartProps, 'approval' | 'respondToApproval'>

export function ApprovalControls({ part, description }: { part: ApprovalProps; description: string }) {
  const id = part.approval?.id
  const state = useAuiState((s) =>
    s.thread.extras instanceof AskExtras && id ? s.thread.extras.approvals.get(id) : undefined,
  )
  const [error, setError] = useState('')
  if (!id || !state) return null
  const waiting = state === 'staged' || state === 'validating'
  const answer = async (approved: boolean) => {
    try {
      setError('')
      await part.respondToApproval({ approved })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Ask could not record your decision.')
    }
  }
  return (
    <div className="approval-bar flex flex-wrap items-center justify-between gap-1 border-t bg-approve-surface/60 px-2 py-1">
      <p className="text-xs text-ink-2">{waiting ? 'Decision recorded. Review the remaining actions.' : description}</p>
      {error && (
        <p role="alert" className="text-md text-destructive">
          {error}
        </p>
      )}
      <div className="flex shrink-0 justify-end gap-2">
        <Button variant="outline" size="sm" disabled={waiting} onClick={() => void answer(false)}>
          <XIcon aria-hidden />
          Reject
        </Button>
        <Button variant="destructive" size="sm" disabled={waiting} onClick={() => void answer(true)}>
          <CheckIcon aria-hidden />
          Approve
        </Button>
      </div>
    </div>
  )
}
