import { WorkflowIcon } from 'lucide-react'
import { type CSSProperties, type ReactNode, useMemo, useRef } from 'react'
import { useSavedQuery } from '../../data/client'
import { formatCompact, formatNumber } from '../../data/format'
import { Spinner } from '../../shell/View'
import { SessionQuery } from './data'
import { parseRows } from './reader/transcript-model'
import { BadgeTone, nodeName, type TreeNode, WORKFLOW_COLOR, workflowRunSchema } from './tree-model'
import { useStickyBarHeight } from './sticky-bar'
import { WorkflowGantt } from './WorkflowGantt'

/**
 * The view of one Workflow run on the session page, in place of the transcript reader (`?node=<run id>`; spec unified-explorer U15, U16).
 * - The bar keeps the "Session tree" button, so the drawer and the back button work as on a transcript.
 * - A summary line (agents, done, failed, fresh tokens, the completion notice), then the {@link WorkflowGantt} of the run's agents from `workflow_runs.sql`, grouped by phase. The Gantt's rows are the agent list: each row links to that agent's transcript.
 */
export function WorkflowView({
  workflow,
  routeId,
  defaultNode,
  treeButton,
  lineage,
  onOpenNode,
}: {
  workflow: TreeNode
  routeId: string
  defaultNode: string
  treeButton: ReactNode
  lineage?: ReactNode
  /** Called when a Gantt row opens an agent with a plain click: the page then focuses the tree button, because the view remounts and the row goes away (as `Reader` `onOpenNode`). */
  onOpenNode?: (() => void) | undefined
}) {
  const params = useMemo(() => ({ node: workflow.session_id }), [workflow.session_id])
  const query = useSavedQuery(SessionQuery.WorkflowRuns, { params })
  const runs = useMemo(
    () => (query.isPlaceholderData ? [] : parseRows(query.data?.rows ?? [], workflowRunSchema)),
    [query.data, query.isPlaceholderData],
  )
  const barRef = useRef<HTMLDivElement>(null)
  useStickyBarHeight(barRef)
  return (
    <section
      className="workflow-view"
      aria-labelledby="workflow-h"
      style={{ '--span-color': WORKFLOW_COLOR } as CSSProperties}
    >
      <div ref={barRef} className="reader-bar-wrap">
        <div className="reader-bar">
          {treeButton}
          <h2 id="workflow-h" className="bar-title" title={nodeName(workflow)}>
            <WorkflowIcon aria-hidden="true" className="tree-row-icon" />
            <span className="visually-hidden">Workflow run: </span>
            {nodeName(workflow)}
          </h2>
        </div>
      </div>
      {lineage}
      <WorkflowTotals workflow={workflow} />
      {query.error ? <p role="alert">{query.error.message}</p> : null}
      {!query.error && (query.isPending || query.isPlaceholderData) ? (
        <p className="flex items-center gap-3 text-text-3">
          <Spinner label="Loading the agents" />
          Loading the workflow agents.
        </p>
      ) : null}
      {runs.length > 0 ? (
        <WorkflowGantt
          workflow={workflow}
          runs={runs}
          routeId={routeId}
          defaultNode={defaultNode}
          onOpenNode={onOpenNode}
        />
      ) : null}
      {!query.error && !query.isPending && !query.isPlaceholderData && runs.length === 0 ? (
        <p className="t-muted">This workflow run has no captured workflow agents.</p>
      ) : null}
    </section>
  )
}

/**
 * The totals line of a Workflow run: its agents, done and failed agents, fresh tokens and its completion notice.
 * - The workflow view and the transcript's run card (`reader/parts.tsx` `WorkflowCard`) show it, so the two read the same.
 */
export function WorkflowTotals({ workflow }: { workflow: TreeNode }) {
  return (
    <p className="workflow-summary">
      <span>
        <strong>{formatNumber(workflow.agents)}</strong> {workflow.agents === 1 ? 'workflow agent' : 'workflow agents'}
      </span>
      <span>
        <strong>{formatNumber(workflow.done_agents)}</strong> done
      </span>
      {workflow.failed_agents > 0 ? (
        <span className="badge" data-tone={BadgeTone.Error}>
          {formatNumber(workflow.failed_agents)} failed
        </span>
      ) : null}
      <span>
        <strong>{formatCompact(workflow.fresh_tokens)}</strong> fresh tokens
      </span>
      <span>
        {workflow.workflow_status ? `Completion notice: ${workflow.workflow_status}` : 'No completion notice'}
      </span>
    </p>
  )
}
