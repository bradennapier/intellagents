import { Link } from '@tanstack/react-router'
import { type CSSProperties, useId, useMemo, useState } from 'react'
import { z } from 'zod'
import { useSavedQuery } from '../../data/client'
import { formatTime } from '../../data/format'
import { HarnessMark, WorkflowMark } from '../../shell/agents/AgentMarks'
import { HoverCard, HoverCardSize, HoverPlacement, HoverSection, hoverTrigger } from '../../shell/hovercard/HoverCard'
import { useMediaQuery } from '../../shell/useMediaQuery'
import { TreeNodePreview } from './TreeNodePreview'
import { SessionQuery } from './data'
import { PreviewStatus, PreviewText, QuickLook } from './QuickLook'
import { parseRows } from './reader/transcript-model'
import { HOVER_POINTER, TREE_LINK_ACTIVE } from './SessionTree'
import {
  isWorkflow,
  type LineageStep,
  lineage,
  nodeColor,
  nodeSearch,
  previewSchema,
  type TreeNode,
} from './tree-model'

const text = z
  .string()
  .nullish()
  .transform((value) => value ?? '')

/** The row of `queries/spawn_call.sql`: the call that started a node, in its parent. */
export const spawnCallSchema = z.object({
  part_uid: z.string(),
  tool_name: text,
  call_ts: text,
  /** The first 4,000 characters of the call's input, so a long prompt can end in the middle of the JSON. */
  tool_input: text,
})
export type SpawnCall = z.infer<typeof spawnCallSchema>

/** The value of one JSON string field in `input`, read with a regex, because the input may be cut in the middle. Empty when absent. */
function stringField(input: string, key: string): string {
  const match = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`).exec(input)
  if (!match?.[1]) return ''
  try {
    return JSON.parse(`"${match[1]}"`) as string
  } catch {
    return match[1]
  }
}

/**
 * What a spawning call asked for, for its card: the Agent or Task call's description and prompt, or the Workflow script's meta description.
 * <agent>The Workflow tool's input is one `script` field: `export const meta = { name, description, phases }` then the body. Read its `description:` string.</agent>
 */
export function spawnSummary(input: string): { description: string; prompt: string } {
  const script = stringField(input, 'script')
  const meta = /\bdescription\s*:\s*(['"`])((?:(?!\1)[^\\]|\\.)*)\1/.exec(script)
  return {
    description: stringField(input, 'description') || meta?.[2] || '',
    prompt: stringField(input, 'prompt') || script,
  }
}

/** A name link of the lineage line: one line, cut with an ellipsis; its accessible name keeps the full name. */
function StepLink({
  step,
  routeId,
  defaultNode,
  cardId,
  anchor,
}: {
  step: LineageStep
  routeId: string
  defaultNode: string
  cardId: string | null
  anchor: string
}) {
  const link = (
    <Link
      className="lineage-name"
      to="/session/$id"
      params={{ id: routeId }}
      search={nodeSearch(step.node.session_id, defaultNode)}
      activeOptions={TREE_LINK_ACTIVE}
      aria-label={step.name}
      style={{ '--lineage-anchor': anchor, '--span-color': nodeColor(step.node) } as CSSProperties}
      {...(cardId ? hoverTrigger(cardId) : {})}
    >
      {isWorkflow(step.node) ? (
        <WorkflowMark />
      ) : (
        <HarnessMark harness={step.node.harness} model={step.node.model} title />
      )}{' '}
      {step.name}
    </Link>
  )
  return cardId ? (
    link
  ) : (
    <TreeNodePreview node={step.node} title={step.name}>
      {link}
    </TreeNodePreview>
  )
}

/**
 * The lineage line of a node that is not the tree's top (spec unified-explorer U15): "Workflow agent of <run> · in <session> · Started by <call>".
 * - It names the direct parent by its real title, then the tree's top when that is another node. Each name is a node link ({@link nodeSearch}).
 * - "Started by" opens the parent at the spawning call (`?part=`, `part_locate.sql` places it). Without a stored call it is not shown.
 * - One calm line that wraps on narrow screens; the separators are CSS, so a screen reader reads only the words (modern-web-guidance "breadcrumbs"). Each part wraps as one unit, and the separator ends the part before it, so no line starts with a lone separator (trace F22).
 * - "in <top>" is left out when the top has the same name as the parent: the line would repeat one title (reader audit R1).
 * - A name link keeps its full accessible name when the line cuts it short.
 * - For a fine pointer that can hover, each link opens a card on the shared shell: the drawer's {@link QuickLook} for a node, and the call's tool, time and request for "Started by". The texts load from `session_previews` (`{ session: <top> }`, the drawer's and the rail's cached fetch) on the first pointer or focus inside the line.
 * <agent>The reader renders this under its sticky bar (`Reader` prop `lineage`), and `WorkflowView` under its bar. The page builds it, because it owns the session title.</agent>
 */
export function LineageLine({
  node,
  nodes,
  rootTitle,
  routeId,
  defaultNode,
}: {
  node: TreeNode
  nodes: readonly TreeNode[]
  rootTitle: string
  routeId: string
  defaultNode: string
}) {
  const line = useMemo(() => lineage(node, nodes, rootTitle), [node, nodes, rootTitle])
  const native = useMediaQuery(HOVER_POINTER) && 'interestForElement' in HTMLButtonElement.prototype
  const prefix = `lineage${useId().replace(/[^\w-]/g, '')}`
  const [interested, setInterested] = useState(false)
  const topId = line ? (line.root ?? line.parent).node.session_id : ''
  const previewParams = useMemo(() => ({ session: topId }), [topId])
  const previewQuery = useSavedQuery(SessionQuery.Previews, {
    params: previewParams,
    enabled: native && interested && topId !== '',
  })
  const previewRows = previewQuery.isPlaceholderData ? undefined : previewQuery.data?.rows
  const previews = useMemo(
    () => new Map(parseRows(previewRows ?? [], previewSchema).map((row) => [row.session_id, row])),
    [previewRows],
  )
  const previewStatus = previewQuery.isError
    ? PreviewStatus.Failed
    : previewRows
      ? PreviewStatus.Ready
      : PreviewStatus.Loading
  const callParams = useMemo(() => ({ node: line?.parent.node.session_id ?? '', call: line?.spawnCall ?? '' }), [line])
  const callQuery = useSavedQuery(SessionQuery.SpawnCall, { params: callParams, enabled: Boolean(line?.spawnCall) })
  const call =
    callQuery.isPlaceholderData || !line?.spawnCall
      ? undefined
      : parseRows(callQuery.data?.rows ?? [], spawnCallSchema)[0]
  if (!line) return null
  const parentOf = (item: TreeNode) => nodes.find((other) => other.session_id === item.tree_parent)
  const card = (name: string) => (native ? `${prefix}-${name}` : null)
  const anchor = (name: string) => `--${prefix}-${name}`
  const summary = call ? spawnSummary(call.tool_input) : null
  return (
    <nav
      className="lineage"
      aria-label="Lineage"
      onPointerEnter={() => setInterested(true)}
      onFocusCapture={() => setInterested(true)}
    >
      <span className="lineage-part">
        {line.relation}{' '}
        <StepLink
          step={line.parent}
          routeId={routeId}
          defaultNode={defaultNode}
          cardId={card('parent')}
          anchor={anchor('parent')}
        />
        {line.provider ? <span className="chip">{line.provider}</span> : null}
      </span>
      {line.root && line.root.name !== line.parent.name ? (
        <span className="lineage-part">
          in{' '}
          <StepLink
            step={line.root}
            routeId={routeId}
            defaultNode={defaultNode}
            cardId={card('root')}
            anchor={anchor('root')}
          />
        </span>
      ) : null}
      {call ? (
        <span className="lineage-part">
          Started by{' '}
          <Link
            className="lineage-name"
            to="/session/$id"
            params={{ id: routeId }}
            search={{ ...nodeSearch(line.parent.node.session_id, defaultNode), part: call.part_uid }}
            style={{ '--lineage-anchor': anchor('call') } as CSSProperties}
            {...(native ? hoverTrigger(`${prefix}-call`) : {})}
          >
            the {call.tool_name || 'tool'} call
          </Link>
        </span>
      ) : null}
      {native ? (
        <>
          <QuickLook
            id={`${prefix}-parent`}
            anchor={anchor('parent')}
            color={nodeColor(line.parent.node)}
            node={line.parent.node}
            parent={parentOf(line.parent.node)}
            preview={previews.get(line.parent.node.session_id)}
            status={previewStatus}
            name={line.parent.name}
          />
          {line.root ? (
            <QuickLook
              id={`${prefix}-root`}
              anchor={anchor('root')}
              color={nodeColor(line.root.node)}
              node={line.root.node}
              parent={undefined}
              preview={previews.get(line.root.node.session_id)}
              status={previewStatus}
              name={line.root.name}
            />
          ) : null}
          {call && summary ? (
            <HoverCard
              id={`${prefix}-call`}
              anchor={anchor('call')}
              placement={HoverPlacement.Below}
              size={HoverCardSize.Wide}
              title={`${call.tool_name || 'Tool'} call`}
              dot={nodeColor(line.parent.node)}
              chips={[line.parent.name]}
              stats={[{ value: formatTime(call.call_ts), label: 'started' }]}
              body={() => (
                <>
                  {summary.description ? (
                    <HoverSection label="Description">
                      <PreviewText text={summary.description} breaks status={PreviewStatus.Ready} empty="" />
                    </HoverSection>
                  ) : null}
                  <HoverSection label="Request">
                    <PreviewText
                      text={summary.prompt}
                      breaks
                      status={PreviewStatus.Ready}
                      empty="The call has no request text."
                    />
                  </HoverSection>
                </>
              )}
            />
          ) : null}
        </>
      ) : null}
    </nav>
  )
}
