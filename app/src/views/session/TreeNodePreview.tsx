/** @packageDocumentation Details for links to nodes already loaded by the session reader. */
import type { ReactElement } from 'react'
import { useSessionLink } from '../../data/session-links'
import { SessionDetails, SessionPreview, type SessionPreviewFacts } from '../../shell/hovercard/SessionPreview'
import { nodeName, type TreeNode } from './tree-model'

/** The facts that a loaded tree node already holds. */
function nodeFacts(node: TreeNode): SessionPreviewFacts {
  return {
    harness: node.harness,
    project: node.project,
    place: node.git_branch || node.worktree,
    started: node.first_ts,
    model: node.model,
    tickets: node.tickets,
    summary: node.prompt_title,
    subagent: { type: node.agent_type, description: node.agent_description },
  }
}

/**
 * The details of a tree node preview, mounted only when the preview opens.
 * - The tree query has no prompt for a subagent ({@link TreeNode.prompt_title} is empty there), so the stored label of the node fills the description and a missing model.
 * - Owner rule (REQUEST.md follow-ups 13 and 15): every link to a session shows the full preview, with its description and model.
 */
function NodeDetails({ node, title }: { node: TreeNode; title: string }) {
  const link = useSessionLink(node.session_id)
  const label = link.facts && 'sessionId' in link.facts ? link.facts : undefined
  const facts = nodeFacts(node)
  return (
    <SessionDetails
      title={title}
      facts={{ ...facts, summary: facts.summary || label?.summary, model: facts.model || label?.model }}
      pending={link.pendingId !== undefined}
    />
  )
}

export function TreeNodePreview({ node, title, children }: { node: TreeNode; title?: string; children: ReactElement }) {
  const name = title || node.title || nodeName(node)
  return (
    <SessionPreview title={name} facts={nodeFacts(node)} details={<NodeDetails node={node} title={name} />}>
      {children}
    </SessionPreview>
  )
}
