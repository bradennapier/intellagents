import './media.css'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowUpRightIcon, InfoIcon } from 'lucide-react'
import { useMemo, useState } from 'react'
import { dataKeys, runSavedQuery } from '../../../../data/client'
import { formatBytes, formatNumber, formatTime, shortId } from '../../../../data/format'
import { isWorkflow, nodeName, type TreeNode } from '../../tree-model'
import { PartType, transcriptRowSchema, type TranscriptRow } from '../transcript-model'
import {
  fileNameOf,
  groupMessageMedia,
  inlineImagesOf,
  itemsOfAttachments,
  itemsOfGroup,
  itemsOfPartList,
  MediaKind,
  type MediaItem,
  MediaQuery,
  pageNumbersOf,
  type PartItem,
  parsePromptMedia,
  shotsByImage,
  ReadKind,
  readImageItem,
  readKindOf,
  type WorkflowAgentInfo,
  workflowAgentsOf,
} from './media-model'
import { MediaGallery } from './MediaViewer'
import { useMediaIndexState, usePartItemLists } from './PromptMedia'

/** What the Media view lists. */
export const MediaFilter = {
  All: 'all',
  Images: 'images',
  Files: 'files',
} as const
export type MediaFilter = (typeof MediaFilter)[keyof typeof MediaFilter]

const FILTER_LABEL: Readonly<Record<MediaFilter, string>> = { all: 'All', images: 'Images', files: 'Files' }

/** One tool result row of `queries/session_media.sql`: the result of a `Read` or `view_image` call of an image or a PDF. */
interface ReadRow {
  node: string
  partUid: string
  ts: string
  path: string
  kind: ReadKind
  /** The `pages` argument of a PDF read, for the page numbers of its items. */
  pages: string
}

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '')

/** The read rows of `session_media` rows. A row whose path is not an image or a PDF is left out. */
function readRowsOf(rows: readonly Record<string, unknown>[]): ReadRow[] {
  return rows.flatMap((row) => {
    if (row.part_type !== PartType.ToolResult) return []
    const path = textOf(row.path)
    const kind = readKindOf(path)
    return kind
      ? [
          {
            node: textOf(row.node),
            partUid: textOf(row.part_uid),
            ts: textOf(row.ts),
            path,
            kind,
            pages: textOf(row.pages),
          },
        ]
      : []
  })
}

/**
 * The media items of one node, without duplicates, in time order.
 * - Prompt rows (`session_media`): the image parts with their prompt, and the T3 Code attachments.
 * - Read rows: the image of each image `Read`, and the pages of each PDF `Read` once its item list loads.
 * - Index items (`session_media_index`): the images of other tool results and the stored attachments. A read whose result part is in
 *   the index uses the index items, which carry the real type and size.
 */
function nodeItems(
  node: string,
  rows: readonly Record<string, unknown>[],
  reads: readonly ReadRow[],
  indexItems: readonly MediaItem[],
  lists: ReadonlyMap<string, readonly PartItem[]>,
): MediaItem[] {
  const transcript: TranscriptRow[] = rows.map((row, position) =>
    transcriptRowSchema.parse({ ...row, n: position + 1, role: 'user' }),
  )
  const grouping = groupMessageMedia(transcript)
  const items: MediaItem[] = []
  for (const group of grouping.byAnchor.values()) {
    const prompt = group.promptN !== null ? transcript[group.promptN - 1] : undefined
    const media = prompt ? parsePromptMedia(prompt.text) : null
    const inline = itemsOfGroup(node, group, media?.contexts, media ? shotsByImage(media, group.images.length) : [])
    items.push(...inline)
    if (media)
      items.push(
        ...itemsOfAttachments(media, inline.length).map((item) => ({
          ...item,
          node,
          partUid: prompt!.part_uid,
          ts: prompt!.ts,
        })),
      )
  }
  for (const row of transcript) {
    if (row.part_type === PartType.Image || grouping.hidden.has(row.n) || grouping.byAnchor.has(row.n)) continue
    items.push(
      ...itemsOfAttachments(parsePromptMedia(row.text), inlineImagesOf(grouping, row)).map((item) => ({
        ...item,
        node,
        partUid: row.part_uid,
        ts: row.ts,
      })),
    )
  }
  const indexedParts = new Set(indexItems.map((item) => item.partUid))
  for (const read of reads) {
    if (indexedParts.has(read.partUid)) continue
    if (read.kind === ReadKind.Image) items.push(readImageItem(node, read.partUid, read.path, read.ts))
    const list = lists.get(read.partUid)
    if (read.kind === ReadKind.Pdf && list) {
      items.push(
        ...itemsOfPartList(node, read.partUid, list, {
          fileName: fileNameOf(read.path),
          pages: pageNumbersOf(read.pages),
          ts: read.ts,
          source: read.path,
        }),
      )
    }
  }
  items.push(...indexItems.filter((item) => !isDuplicate(item, items)))
  return items.sort((a, b) => (a.ts ?? '').localeCompare(b.ts ?? ''))
}

/**
 * True when an index item repeats an item that the transcript rows already give.
 * - An `idb.media` item of an image part (key `<part_uid>#0`): the part's own gallery item (key `<part_uid>`).
 * - An `idb.media` item that a read row already gave (the same key `<part_uid>#<item>`).
 * - A stored T3 Code attachment (key `att:t3:<id>:…`): the prompt's T3 item (key `t3:<id>`).
 * - A stored `[Image: source: …]` file (key `att:image-path:<path>:…`): the inline image with that source path.
 */
function isDuplicate(item: MediaItem, items: readonly MediaItem[]): boolean {
  const keys = new Set(items.map((other) => other.key))
  if (keys.has(item.key) || (item.partUid && keys.has(item.partUid))) return true
  const t3 = /^att:t3:(.+):[^:]*$/.exec(item.key)
  if (t3 && keys.has(`t3:${t3[1]}`)) return true
  const path = /^att:image-path:(.+):[^:]*$/.exec(item.key)
  return Boolean(path && items.some((other) => other.source === path[1]))
}

/** One node of the Media view: a transcript node of the tree, or a Workflow agent that a run ID added. */
interface MediaNode {
  id: string
  /** The node name before {@link uniqueTitles}: "Main session", the subagent or agent name. */
  name: string
  /** The Workflow run of an agent: "Workflow run: <run name>". Empty for a tree node. */
  context: string
}

/**
 * The nodes of the view in tree order. Each Workflow run gives its agents in its place (the run itself has no transcript).
 * - An agent shows only when a media query found it: `agents` holds the agents that have media.
 */
function mediaNodes(
  nodes: readonly TreeNode[],
  defaultNode: string,
  agents: ReadonlyMap<string, WorkflowAgentInfo>,
): MediaNode[] {
  const byRun = new Map<string, string[]>()
  for (const [id, agent] of agents) byRun.set(agent.run, [...(byRun.get(agent.run) ?? []), id])
  return nodes.flatMap((node): MediaNode[] => {
    if (!isWorkflow(node))
      return [
        { id: node.session_id, name: node.session_id === defaultNode ? 'Main session' : nodeName(node), context: '' },
      ]
    const runName = nodeName(node)
    return (byRun.get(node.session_id) ?? []).map((id) => ({
      id,
      name: agents.get(id)?.label || 'Workflow agent',
      context: `Workflow run: ${runName}`,
    }))
  })
}

/**
 * The heading of each node: its name, with the short ID added when two nodes share the name (two "audit:reader" agents of two runs,
 * two continued sessions). The route's own session keeps "Main session".
 */
function uniqueTitles(nodes: readonly MediaNode[], defaultNode: string): Map<string, string> {
  const uses = new Map<string, number>()
  for (const node of nodes) uses.set(node.name, (uses.get(node.name) ?? 0) + 1)
  return new Map(
    nodes.map((node) => [
      node.id,
      (uses.get(node.name) ?? 0) > 1 && node.id !== defaultNode ? `${node.name} (${shortId(node.id)})` : node.name,
    ]),
  )
}

const plural = (count: number, one: string, many: string): string =>
  `${formatNumber(count)} ${count === 1 ? one : many}`

/**
 * The session's Media view: every image and file of the session and its subagents, by node, with one viewer per node.
 * - Sources: image parts, prompts with attachments and the image and PDF reads (`session_media`, works on every stored transcript),
 *   and the media index (`session_media_index`: other tool result images, documents, stored T3 Code attachments) after the media migration.
 * - Nodes: the tree's transcript nodes, and the agents of each Workflow run (the queries expand a run ID), each after its run.
 * - Each item links to its event in the transcript.
 * - Sticky levels (`.sticky-bar` in `shell/shell.css`): the filter bar is level 1, each node heading is level 2 while its section scrolls.
 */
export function SessionMedia({
  routeId,
  nodes,
  defaultNode,
}: {
  routeId: string
  nodes: readonly TreeNode[]
  defaultNode: string
}) {
  /** The transcript nodes and the Workflow run IDs: the queries add the agents of each run. */
  const ids = useMemo(() => nodes.map((node) => node.session_id), [nodes])
  const params = useMemo(() => ({ nodes: ids.join(',') }), [ids])
  const parts = useQuery({
    queryKey: dataKeys.query(MediaQuery.Parts, params, 0),
    queryFn: ({ signal }) => runSavedQuery(MediaQuery.Parts, params, 0, signal),
    enabled: ids.length > 0,
  })
  const { index, missing: indexMissing } = useMediaIndexState(ids)
  const [filter, setFilter] = useState<MediaFilter>(MediaFilter.All)

  const reads = useMemo(() => readRowsOf(parts.data?.rows ?? []), [parts.data])
  const pdfReads = useMemo(
    () =>
      reads
        .filter((read) => read.kind === ReadKind.Pdf && !index.byPart.has(read.partUid))
        .map((read) => ({ node: read.node, partUid: read.partUid })),
    [index, reads],
  )
  const lists = usePartItemLists(pdfReads)

  const sections = useMemo(() => {
    const agents = new Map([...workflowAgentsOf(parts.data?.rows ?? []), ...index.agents])
    const viewNodes = mediaNodes(nodes, defaultNode, agents)
    const titles = uniqueTitles(viewNodes, defaultNode)
    const rowsByNode = new Map<string, Record<string, unknown>[]>()
    for (const row of parts.data?.rows ?? []) {
      if (row.part_type === PartType.ToolResult) continue
      const node = String(row.node ?? '')
      rowsByNode.set(node, [...(rowsByNode.get(node) ?? []), row])
    }
    const readsByNode = new Map<string, ReadRow[]>()
    for (const read of reads) readsByNode.set(read.node, [...(readsByNode.get(read.node) ?? []), read])
    const indexByNode = new Map<string, MediaItem[]>()
    for (const list of index.byPart.values())
      for (const item of list) indexByNode.set(item.node ?? '', [...(indexByNode.get(item.node ?? '') ?? []), item])
    for (const item of index.attachments)
      indexByNode.set(item.node ?? '', [...(indexByNode.get(item.node ?? '') ?? []), item])
    return viewNodes
      .map((node) => ({
        node,
        title: titles.get(node.id) ?? node.name,
        items: nodeItems(
          node.id,
          rowsByNode.get(node.id) ?? [],
          readsByNode.get(node.id) ?? [],
          indexByNode.get(node.id) ?? [],
          lists,
        ),
      }))
      .filter((section) => section.items.length > 0)
  }, [defaultNode, index, lists, nodes, parts.data, reads])

  const all = sections.flatMap((section) => section.items)
  const images = all.filter((item) => item.kind === MediaKind.Image).length
  const counts: Readonly<Record<MediaFilter, number>> = { all: all.length, images, files: all.length - images }
  const bytes = all.reduce((sum, item) => sum + (item.bytes ?? 0), 0)
  const keep = (item: MediaItem) =>
    filter === MediaFilter.All || (filter === MediaFilter.Images) === (item.kind === MediaKind.Image)
  const summary = `${plural(all.length, 'item', 'items')} in ${plural(sections.length, 'node', 'nodes')}${bytes ? `, ${formatBytes(bytes)} where the size is known` : ''}`

  const eventLink = (item: MediaItem) =>
    item.partUid && item.node ? (
      <Link
        to="/session/$id"
        params={{ id: routeId }}
        search={{ ...(item.node === defaultNode ? {} : { node: item.node }), part: item.partUid }}
        className="text-button media-event-link"
      >
        Go to the event
        <ArrowUpRightIcon aria-hidden size={14} />
      </Link>
    ) : null

  const indexNote = indexMissing ? (
    <p className="session-media-note">
      <InfoIcon aria-hidden />
      Images in other tool results, for example browser screenshots, show here after the database gets its media update.
    </p>
  ) : null

  if (parts.error) return <p role="alert">{parts.error.message}</p>
  if (parts.isPending) return <p className="session-media-empty">Loading the images and files of this session.</p>
  if (!all.length) {
    return (
      <div className="session-media">
        <p className="session-media-empty">This session has no images or files.</p>
        {indexNote}
      </div>
    )
  }
  return (
    <section className="session-media" aria-label="Images and files of the session">
      <div className="sticky-bar session-media-bar-wrap" data-level="1">
        <div className="session-media-bar sticky-bar-surface">
          <div className="session-media-filter" role="group" aria-label="Show">
            {Object.values(MediaFilter).map((value) => (
              <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}>
                {FILTER_LABEL[value]} {formatNumber(counts[value])}
              </button>
            ))}
          </div>
          <p className="session-media-summary">
            <span className="session-media-summary-long">{summary}</span>
            <span className="session-media-summary-short" aria-hidden="true">
              {plural(sections.length, 'node', 'nodes')}
              {bytes ? `, ${formatBytes(bytes)}` : ''}
            </span>
          </p>
        </div>
      </div>
      {indexNote}
      {sections.map(({ node, title, items }) => {
        const shown = items.filter(keep)
        if (!shown.length) return null
        const first = shown[0]?.ts
        const facts = `${node.context ? `${node.context}, ` : ''}${plural(shown.length, 'item', 'items')}${first ? `, from ${formatTime(first)}` : ''}`
        return (
          <section
            key={node.id}
            className="session-media-section"
            aria-label={node.context ? `${title}, ${node.context}` : title}
          >
            <div className="sticky-bar session-media-head" data-level="2">
              <header className="sticky-bar-surface">
                <h2 title={title}>{title}</h2>
                <span title={facts}>
                  {node.context ? <span className="session-media-head-context">{node.context}, </span> : null}
                  {plural(shown.length, 'item', 'items')}
                  {first ? <span className="session-media-head-time">, from {formatTime(first)}</span> : null}
                </span>
              </header>
            </div>
            <MediaGallery items={shown} label={`Images and files of ${title}`} itemAction={eventLink} />
          </section>
        )
      })}
    </section>
  )
}
