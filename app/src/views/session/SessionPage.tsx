import './session.css'
import { RunTrace } from './RunTrace'
import { SessionTrace, SessionView, TREE_PARAMS, TreePanel } from './search'
import { getRouteApi, Link } from '@tanstack/react-router'
import { ImagesIcon, MessageSquareIcon, RouteIcon, ScrollTextIcon, WebhookIcon } from 'lucide-react'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useSavedQuery } from '../../data/client'
import { formatNumber, oneLine, shortId } from '../../data/format'
import { AgentFocusKind, useAskAbout } from '../../shell/agent-context'
import { TreeNodePreview } from './TreeNodePreview'
import { HarnessMark, WorkflowMark } from '../../shell/agents/AgentMarks'
import { PAGE_TITLE_ATTR, usePageTitle } from '../../shell/focus'
import { SharedElement, useSharedElement, viewSwitchTransition } from '../../shell/motion'
import { usePhone } from '../../shell/phone'
import { Spinner } from '../../shell/View'
import { SearchReturnLink } from '../search/return-link'
import { SessionQuery } from './data'
import { pendingTitle } from './pending-title'
import { SessionHooks } from './hooks/SessionHooks'
import { SessionMedia } from './reader/media'
import { Reader } from './reader/Reader'
import { parseRows } from './reader/transcript-model'
import { SessionMenu } from './DeleteSession'
import { SessionHeader, WorkflowHeader } from './SessionHeader'
import { SessionSummary } from './SessionSummary'
import { SessionTreeDrawer, TREE_BUTTON_ID, TreeButton } from './SessionTree'
import { LineageLine } from './LineageLine'
import {
  countsLabel,
  isWorkflow,
  nodeCounts,
  nodeName,
  nodeSearch,
  rootOf,
  type TreeNode,
  treeNodeSchema,
  workflowRunSchema,
} from './tree-model'
import { WorkflowView } from './WorkflowView'

/**
 * Both view tabs link to the same route, so TanStack marks both active and sets `aria-current="page"` on both.
 * - With an exact search match, a tab is active only on its own URL. Each tab sets `aria-current` itself from `search.view`.
 */
const EXACT_VIEW = { exact: true, includeSearch: true } as const

const sessionRoute = getRouteApi('/session/$id')

/**
 * The message of a session with no rows. The row filters remove every row of a session of a hidden project (spec settings-onboarding M3), so the page asks {@link SessionQuery.Hidden} why.
 */
function MissingSession({ id }: { id: string }) {
  const params = useMemo(() => ({ session: id }), [id])
  const hidden = useSavedQuery(SessionQuery.Hidden, { params })
  if (hidden.isPending && !hidden.missing && !hidden.catalogError) return null
  if (Number(hidden.data?.rows[0]?.hidden) === 1)
    return (
      <p role="alert">
        This session belongs to a hidden project. <Link to="/settings">Show hidden projects in Settings</Link>
      </p>
    )
  return <p role="alert">No session with ID {id} is in the database.</p>
}

/**
 * The phone form of a long title (mobile/MOBILE.md "Session page" item 1): `reader-phone.css` cuts the title at 3 lines, and a "Show the title" button opens the rest.
 * - The button renders only on a phone and only when the title is longer than 3 lines. A new heading starts closed.
 */
function useTitleClamp(heading: string) {
  const phone = usePhone()
  const id = useId()
  const content = useRef<HTMLSpanElement>(null)
  const [open, setOpen] = useState(false)
  const [cut, setCut] = useState(false)
  const [shownFor, setShownFor] = useState(heading)
  if (shownFor !== heading) {
    setShownFor(heading)
    setOpen(false)
  }
  useLayoutEffect(() => {
    const element = content.current
    if (!element || !phone) return setCut(false)
    const measure = () => {
      const line = parseFloat(getComputedStyle(element).lineHeight)
      setCut(element.getBoundingClientRect().height > 3 * line + 1)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [phone, heading])
  const button =
    phone && (cut || open) ? (
      <button
        type="button"
        className="link-button title-toggle"
        aria-controls={id}
        aria-expanded={open}
        onClick={() => setOpen((previous) => !previous)}
      >
        {open ? 'Show less of the title' : 'Show the title'}
      </button>
    ) : null
  return { id, content, cut, open, button }
}

/**
 * One session: header, saved summary, anatomy and the transcript reader at full width, and the subagent tree in a drawer (spec unified-explorer U2, U9 and U11, parity item P3).
 * - `$id` is any node of a tree. The page shows the tree of its root and reads that node, or `?node=`.
 * - A Workflow run's agents are not tree rows: for such a node the page loads its run (`workflow_runs.sql`) and reads the agent from there.
 * - A Workflow run node shows {@link WorkflowView} in place of the summary and the reader.
 * - The drawer opens from the reader bar's "Session tree" button. Sessions without subagents have neither.
 * - Session data ignores the global filters; the shell's top bar says so.
 * - The header describes the node on screen ({@link SessionHeader}, {@link WorkflowHeader}). For a node below the top, the breadcrumb links the main session.
 * - The title of the main session is the destination of the session-title morph from a list row ({@link useSharedElement}).
 * - The title row has the session menu ({@link SessionMenu}) for an owner account. Its delete starts at the node on screen.
 */
export function SessionPage() {
  const { id } = sessionRoute.useParams()
  const search = sessionRoute.useSearch()
  const askAbout = useAskAbout()
  const params = useMemo(() => ({ session: id }), [id])
  const tree = useSavedQuery(SessionQuery.Tree, { params })
  const nodes = useMemo(
    () => (tree.isPlaceholderData ? [] : parseRows(tree.data?.rows ?? [], treeNodeSchema)),
    [tree.data, tree.isPlaceholderData],
  )
  const root = rootOf(nodes)
  const inTree = (nodeId: string) => nodes.some((node) => node.session_id === nodeId)
  const wanted = search.node ?? id
  /** The node to read when the tree does not list it: a Workflow run's agent (or an id that no tree holds). */
  const offTree = root && !inTree(wanted) ? wanted : null
  const runParams = useMemo(() => ({ node: offTree ?? '' }), [offTree])
  const runQuery = useSavedQuery(SessionQuery.WorkflowRuns, { params: runParams, enabled: offTree !== null })
  const runs = useMemo(
    () => (offTree && !runQuery.isPlaceholderData ? parseRows(runQuery.data?.rows ?? [], workflowRunSchema) : []),
    [offTree, runQuery.data, runQuery.isPlaceholderData],
  )
  const offNode = runs.find((run) => run.session_id === offTree)
  const known = (nodeId: string) => inTree(nodeId) || offNode?.session_id === nodeId
  const defaultNode = known(id) ? id : (root?.session_id ?? id)
  /** True while the run of an off-tree node loads. The page then renders no node view: falling back to the main session for that moment remounted its reader, and that remount broke the focus move (U16 review). */
  const resolving = offTree !== null && (runQuery.isPending || runQuery.isPlaceholderData) && !runQuery.isError
  const nodeId = resolving ? wanted : search.node && known(search.node) ? search.node : defaultNode
  const node = resolving
    ? undefined
    : (nodes.find((item) => item.session_id === nodeId) ?? (offNode?.session_id === nodeId ? offNode : undefined))
  /** The reader's nodes: the tree, plus the run's agents when it reads one of them. */
  const readerNodes = useMemo(() => (runs.length ? [...nodes, ...runs] : nodes), [nodes, runs])
  const title = root?.title || pendingTitle(id) || (root ? `Session ${shortId(root.session_id)}` : 'Session')
  /** The node on screen is not the tree's top: the header then names that node, and the main session moves to the breadcrumb (reader audit R1). */
  const onChild = Boolean(root && node && node.session_id !== root.session_id)
  const heading = !node || !onChild ? title : isWorkflow(node) ? node.workflow_name || nodeName(node) : nodeName(node)
  const titleStyle = useSharedElement(SharedElement.SessionTitle, id)
  const title3 = useTitleClamp(heading)
  usePageTitle(oneLine(heading, 60))
  const loaded = tree.isSuccess && !tree.isPlaceholderData && !resolving
  /**
   * The session tree drawer is open while the URL has `tree=open`, so a link can open it with its selection, range, folds and filter (`search.ts` {@link TREE_PARAMS}).
   * - Opening and closing replace the history entry: Back leaves the page, as before the drawer had a URL.
   * - A link to another node or session has no `tree` param, so it closes the drawer.
   */
  const treeOpen = search.tree === TreePanel.Open
  const navigate = sessionRoute.useNavigate()
  const openTree = useCallback(() => {
    void navigate({ search: (previous) => ({ ...previous, tree: TreePanel.Open }), replace: true, resetScroll: false })
  }, [navigate])
  const closeTree = useCallback(() => {
    void navigate({
      search: (previous) =>
        previous.tree
          ? Object.fromEntries(
              Object.entries(previous).filter(([key]) => !(TREE_PARAMS as readonly string[]).includes(key)),
            )
          : previous,
      replace: true,
      resetScroll: false,
    })
  }, [navigate])
  /**
   * Set by a pick in the drawer, or a plain click on a node link in the rail or the workflow Gantt: the pick remounts the node view, so the browser cannot return focus to the old control.
   * - It stays set while no node view renders (the run of a workflow agent loads), so the new view's tree button gets the focus.
   */
  const focusTreeButton = useRef(false)
  /** Passed to the views whose links open another node: the reader's rail and the workflow Gantt. They call it on a plain click only (`SessionTree.tsx` `onPlainClick`). */
  const openNode = useCallback(() => {
    focusTreeButton.current = true
  }, [])
  useEffect(() => {
    if (!focusTreeButton.current || !node) return
    focusTreeButton.current = false
    document.getElementById(TREE_BUTTON_ID)?.focus({ preventScroll: true })
  }, [nodeId, node])
  /** The nodes below the top, by kind: subagents, workflow runs, linked sessions. The tree button and the drawer exist only when there is one. */
  const counts = useMemo(() => nodeCounts(nodes), [nodes])
  const below = nodes.length - 1
  const mainLink = root ? (
    <TreeNodePreview title={title} node={root}>
      <Link className="crumb-main" to="/session/$id" params={{ id }} search={nodeSearch(root.session_id, defaultNode)}>
        <HarnessMark harness={root.harness} model={root.model} title /> {title}
      </Link>
    </TreeNodePreview>
  ) : null
  /** A workflow run whose parent is the main session needs no lineage line: its header line already links the main session (trace F6). */
  const lineageFor = (shown: TreeNode) =>
    isWorkflow(shown) && root && shown.tree_parent === root.session_id ? undefined : (
      <LineageLine node={shown} nodes={readerNodes} rootTitle={title} routeId={id} defaultNode={defaultNode} />
    )

  return (
    <div className="view session-view">
      <nav className="crumbs" aria-label="Breadcrumb">
        <SearchReturnLink sessionId={id} fallback={<Link to="/sessions">← Sessions</Link>} />
        {onChild && node && !isWorkflow(node) ? mainLink : null}
      </nav>
      <header className="view-header session-title-row">
        <h1
          id={title3.id}
          tabIndex={-1}
          {...{ [PAGE_TITLE_ATTR]: '' }}
          className="session-title"
          data-open={title3.open || undefined}
          data-expandable={title3.cut || undefined}
          style={onChild ? undefined : titleStyle}
        >
          <span className="session-title-content" ref={title3.content}>
            {node ? (
              isWorkflow(node) ? (
                <WorkflowMark />
              ) : (
                <HarnessMark harness={node.harness} model={node.model} title />
              )
            ) : null}
            {node ? ' ' : null}
            {heading}
          </span>
        </h1>
        {title3.button}
        {root ? (
          <button
            type="button"
            className="text-button ask-button"
            aria-label="Ask about this session"
            title="Ask about this session"
            onClick={() =>
              askAbout({
                kind: AgentFocusKind.Session,
                title: oneLine(heading, 120),
                summary:
                  onChild && node
                    ? `Session ${node.session_id}, ${formatNumber(node.parts)} parts. It is below the main session ${root.session_id} ("${oneLine(title, 80)}").`
                    : `Session ${root.session_id}, ${countsLabel(counts)}, ${formatNumber(root.parts)} parts in the main session.`,
              })
            }
          >
            <MessageSquareIcon aria-hidden />
            <span>Ask about this session</span>
          </button>
        ) : null}
        {root && node ? <SessionMenu sessionId={node.session_id} /> : null}
      </header>
      {tree.error ? <p role="alert">{tree.error.message}</p> : null}
      {!loaded && !tree.error ? (
        <p className="flex items-center gap-3 text-text-3">
          <Spinner label="Loading the session" />
          Loading the session.
        </p>
      ) : null}
      {loaded && !root ? <MissingSession id={id} /> : null}
      {root && node ? (
        isWorkflow(node) ? (
          <WorkflowHeader run={node} mainLink={mainLink} />
        ) : (
          <SessionHeader node={node} nodes={nodes} />
        )
      ) : null}
      {root && node && !isWorkflow(node) ? (
        <nav className="session-reading-views" aria-label="Session views">
          <Link
            to="/session/$id"
            params={{ id }}
            search={nodeSearch(nodeId, defaultNode)}
            activeOptions={EXACT_VIEW}
            viewTransition={viewSwitchTransition()}
            aria-current={
              search.view !== SessionView.Trace &&
              search.view !== SessionView.Hooks &&
              search.view !== SessionView.Media
                ? 'page'
                : undefined
            }
          >
            <ScrollTextIcon aria-hidden="true" />
            <span className="session-view-name">Transcript</span>
            <span className="session-view-note">Every event and tool call, with the events rail</span>
            {search.view !== SessionView.Trace &&
            search.view !== SessionView.Hooks &&
            search.view !== SessionView.Media ? (
              <span className="session-view-line" aria-hidden="true" />
            ) : null}
          </Link>
          <Link
            to="/session/$id"
            params={{ id }}
            search={{ ...nodeSearch(nodeId, defaultNode), view: SessionView.Trace }}
            activeOptions={EXACT_VIEW}
            viewTransition={viewSwitchTransition()}
            aria-current={search.view === SessionView.Trace ? 'page' : undefined}
          >
            <RouteIcon aria-hidden="true" />
            <span className="session-view-name">Run trace</span>
            <span className="session-view-note">Runs and steering, and where the time went</span>
            {search.view === SessionView.Trace ? <span className="session-view-line" aria-hidden="true" /> : null}
          </Link>
          <Link
            to="/session/$id"
            params={{ id }}
            search={{ ...nodeSearch(nodeId, defaultNode), view: SessionView.Hooks }}
            activeOptions={EXACT_VIEW}
            viewTransition={viewSwitchTransition()}
            aria-current={search.view === SessionView.Hooks ? 'page' : undefined}
          >
            <WebhookIcon aria-hidden="true" />
            <span className="session-view-name">Hooks</span>
            <span className="session-view-note">What each hook runs, and what the analysis found</span>
            {search.view === SessionView.Hooks ? <span className="session-view-line" aria-hidden="true" /> : null}
          </Link>
          <Link
            to="/session/$id"
            params={{ id }}
            search={{ ...nodeSearch(nodeId, defaultNode), view: SessionView.Media }}
            activeOptions={EXACT_VIEW}
            viewTransition={viewSwitchTransition()}
            aria-current={search.view === SessionView.Media ? 'page' : undefined}
          >
            <ImagesIcon aria-hidden="true" />
            <span className="session-view-name">Media</span>
            <span className="session-view-note">Every image and file of the session and its subagents</span>
            {search.view === SessionView.Media ? <span className="session-view-line" aria-hidden="true" /> : null}
          </Link>
        </nav>
      ) : null}
      {root && node ? (
        <>
          {isWorkflow(node) ? (
            <WorkflowView
              key={nodeId}
              workflow={node}
              routeId={id}
              defaultNode={defaultNode}
              lineage={lineageFor(node)}
              treeButton={below > 0 ? <TreeButton counts={counts} expanded={treeOpen} onOpen={openTree} /> : undefined}
              onOpenNode={openNode}
            />
          ) : search.view === SessionView.Media ? (
            <SessionMedia routeId={id} nodes={nodes} defaultNode={defaultNode} />
          ) : search.view === SessionView.Hooks ? (
            <SessionHooks routeId={id} nodes={nodes} defaultNode={defaultNode} />
          ) : search.view === SessionView.Trace ? (
            <RunTrace
              key={nodeId}
              routeId={id}
              nodeId={nodeId}
              defaultNode={defaultNode}
              nodes={readerNodes}
              lineage={lineageFor(node)}
              steps={search.trace === SessionTrace.Steps}
              treeButton={below > 0 ? <TreeButton counts={counts} expanded={treeOpen} onOpen={openTree} /> : undefined}
            />
          ) : (
            <>
              <SessionSummary
                key={nodeId}
                nodeId={nodeId}
                title={oneLine(node.tree_parent ? nodeName(node) : title, 120)}
                project={node.project}
                lastActivity={node.last_ts}
              />
              <Reader
                key={nodeId}
                routeId={id}
                node={node}
                defaultNode={defaultNode}
                nodes={readerNodes}
                lineage={lineageFor(node)}
                treeButton={
                  below > 0 ? <TreeButton counts={counts} expanded={treeOpen} onOpen={openTree} /> : undefined
                }
                onOpenNode={openNode}
              />
            </>
          )}
        </>
      ) : null}
      {root && below > 0 ? (
        <SessionTreeDrawer
          open={treeOpen}
          onClose={closeTree}
          onPick={(picked) => {
            /** The link that called this has no `tree` param: it closes the drawer, and Back returns to the drawer with the same row and range. */
            focusTreeButton.current = picked !== nodeId
          }}
          nodes={nodes}
          root={root}
          routeId={id}
          activeId={nodeId}
          defaultNode={defaultNode}
        />
      ) : null}
    </div>
  )
}
