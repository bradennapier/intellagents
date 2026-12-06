import { type UseQueryResult, useQueries, useQuery } from '@tanstack/react-query'
import { createContext, useContext, useMemo } from 'react'
import { z } from 'zod'
import { dataKeys, fetchJson, runSavedQuery } from '../../../../data/client'
import { Harness } from '../../../../gallery/format'
import { useReader } from '../context'
import { PartRole, PartType, type TranscriptRow } from '../transcript-model'
import { AppShotCard } from './AppShotCard'
import {
  AttachmentSource,
  EMPTY_GROUPING,
  EMPTY_INDEX,
  fileNameOf,
  inlineImagesOf,
  itemsOfAttachments,
  itemsOfGroup,
  itemsOfPartList,
  MediaKind,
  type MediaGrouping,
  type MediaIndex,
  mediaIndexOf,
  type MediaItem,
  MediaQuery,
  noteContexts,
  pageNumbersOf,
  parseIndexRows,
  parsePartItems,
  parsePromptMedia,
  type PartItem,
  partItemsUrl,
  ReadKind,
  readImageItem,
  readMediaOf,
  appShotCards,
  shotsByImage,
  storedAttachment,
} from './media-model'
import { MediaGallery, T3ContextNotes } from './MediaViewer'

/**
 * The image grouping of the rendered transcript window ({@link groupMessageMedia}). `TurnList` provides it.
 * <agent>The reader skips every row in `hidden` and shows each group at its `anchorN`: in the prompt card, or in the first image part's card.</agent>
 */
export const MediaGroupingContext = createContext<MediaGrouping>(EMPTY_GROUPING)

export const useMediaGrouping = (): MediaGrouping => useContext(MediaGroupingContext)

/**
 * Set once the server answers that the media index does not exist, so no page asks again.
 * - Before `stack/sql/099-media.sql` the server answers 200 with no rows and `missingTables` (`@optional` in the query file).
 * - An older server answers 400 (`UNKNOWN_TABLE`), and an older queries folder answers "Unknown saved query".
 */
let indexUnavailable = false
const isMissingIndex = (error: unknown): boolean =>
  /UNKNOWN_TABLE|Code: 60\b|Unknown saved query/.test(String((error as Error | null)?.message ?? ''))

/** {@link useMediaIndexState}'s result. */
export interface MediaIndexState {
  index: MediaIndex
  /** True when the database has no media index yet (before `stack/sql/099-media.sql`): images of other tool results cannot show. */
  missing: boolean
  /** True while the first load of the index runs: an item that the index does not list yet can still come. */
  loading: boolean
}

/**
 * The media index of some nodes (`queries/session_media_index.sql`): tool result images, documents and stored attachments.
 * - Empty before the media migration: the first answer says so ({@link indexUnavailable}), and later calls do not run the query.
 */
export function useMediaIndexState(nodes: readonly string[]): MediaIndexState {
  const key = nodes.join(',')
  const params = useMemo(() => ({ nodes: key }), [key])
  const query = useQuery({
    queryKey: dataKeys.query(MediaQuery.Index, params, 0),
    queryFn: ({ signal }) => runSavedQuery(MediaQuery.Index, params, 0, signal),
    enabled: key !== '' && !indexUnavailable,
    retry: false,
    staleTime: 5 * 60_000,
  })
  if (query.data?.missingTables?.length || (query.error && isMissingIndex(query.error))) indexUnavailable = true
  const index = useMemo(() => (query.data ? mediaIndexOf(parseIndexRows(query.data.rows)) : EMPTY_INDEX), [query.data])
  return { index, missing: indexUnavailable, loading: query.isLoading }
}

/** {@link useMediaIndexState} without the state: the index only. */
export const useMediaIndex = (nodes: readonly string[]): MediaIndex => useMediaIndexState(nodes).index

const anyBody = z.unknown()

/** The react-query options of one part's item list. The list of a part never changes. */
const partItemsQuery = (node: string, partUid: string) => ({
  queryKey: ['media-items', node, partUid] as const,
  queryFn: async ({ signal }: { signal: AbortSignal }): Promise<PartItem[]> =>
    parsePartItems(await fetchJson(partItemsUrl(node, partUid), anyBody, { signal })),
  staleTime: Number.POSITIVE_INFINITY,
  retry: false,
})

/** The data of each query. TanStack Query shares the structure of a `combine` result, so it changes only when a list arrives. */
const dataOf = (results: readonly UseQueryResult<PartItem[]>[]): (PartItem[] | undefined)[] =>
  results.map((result) => result.data)

/** The item lists of some parts, by part UID. A list that loads or fails is not in the map. */
export function usePartItemLists(
  parts: readonly { node: string; partUid: string }[],
): ReadonlyMap<string, readonly PartItem[]> {
  const lists = useQueries({ queries: parts.map((part) => partItemsQuery(part.node, part.partUid)), combine: dataOf })
  return useMemo(
    () =>
      new Map(
        parts.flatMap((part, position) => {
          const list = lists[position]
          return list ? [[part.partUid, list] as const] : []
        }),
      ),
    [parts, lists],
  )
}

/** The typed words of a prompt, without T3 Code's attachment envelope and lines. The formatted prompt view shows this text. */
export function promptBodyOf(text: string): string {
  return parsePromptMedia(text).body
}

/**
 * The attachments of one prompt, under its text: the T3 Code context notes (a quoted earlier reply, a review comment), one card for
 * each app shot (docs/specs/app-shots), and the gallery of the other images and files: the message's image parts (with their
 * `[Image: source: …]` file names) and T3 Code attachments that have no inline image.
 * - The image of an app shot: the stored T3 Code original, else the image part at its position (`appShotCards`), else a note.
 * - `loadRest` loads the full prompt text, for an app shot block that the transcript cut.
 * - Renders nothing for a prompt with no attachment.
 */
export function PromptAttachments({
  row,
  text,
  loadRest,
}: {
  row: TranscriptRow
  text: string
  loadRest?: (() => Promise<unknown>) | undefined
}) {
  const { nodeId } = useReader()
  const grouping = useMediaGrouping()
  const media = useMemo(() => parsePromptMedia(text), [text])
  const group = grouping.byAnchor.get(row.n)
  const { index, loading } = useMediaIndexState(
    useMemo(() => (media.shots.length ? [nodeId] : []), [media.shots.length, nodeId]),
  )
  const { items, cards } = useMemo(() => {
    const byImage = shotsByImage(media, group?.images.length ?? 0)
    const inline = group ? itemsOfGroup(nodeId, group, media.contexts, byImage) : []
    const attachments = itemsOfAttachments(media, inline.length || inlineImagesOf(grouping, row))
    const { cards, replaced } = appShotCards(media.shots, byImage, inline, attachments, (id) =>
      storedAttachment(index, AttachmentSource.T3, id),
    )
    return { items: [...inline, ...attachments].filter((item) => !replaced.has(item.key)), cards }
  }, [group, grouping, index, media, nodeId, row])
  const notes = noteContexts(media)
  if (!items.length && !notes.length && !cards.length) return null
  return (
    <>
      <T3ContextNotes contexts={notes} />
      {cards.map(({ shot, image }, position) => (
        <AppShotCard
          key={`${shot.attachmentId ?? 'shot'}-${position}`}
          shot={shot}
          image={image}
          imagePending={!image && loading}
          loadRest={loadRest}
        />
      ))}
      {items.length ? <MediaGallery items={items} label="Attachments of the prompt" /> : null}
    </>
  )
}

/**
 * The images of a message that has no prompt text, in the card of its first image part. A lone image part shows itself.
 * - The other image parts of the message are in `hidden`, so they render nothing.
 */
export function ImagePartGallery({ row }: { row: TranscriptRow }) {
  const { nodeId } = useReader()
  const grouping = useMediaGrouping()
  const group = grouping.byAnchor.get(row.n) ?? { anchorN: row.n, promptN: null, images: [row], sources: [null] }
  const items = useMemo(() => itemsOfGroup(nodeId, group), [group, nodeId])
  return <MediaGallery items={items} label={items.length > 1 ? `${items.length} images` : 'Image'} />
}

/**
 * The images and documents of a tool call's result: a `Read` of a screenshot or a PDF, a browser tool screenshot, a Codex image output.
 * - With the media index, every item of the result shows.
 * - Without it, a `Read` of a PNG, JPEG, GIF or WebP file shows its one image, because Claude Code stores that image in the result.
 * - A `Read` of a PDF asks the items route for its pages (one image per page) or its document, so each shows with its real type.
 */
export function ToolResultMedia({ row }: { row: TranscriptRow }) {
  const { nodeId } = useReader()
  const index = useMediaIndex(useMemo(() => [nodeId], [nodeId]))
  const indexed = row.result_uid ? index.byPart.get(row.result_uid) : undefined
  const read =
    row.result_uid && !row.result_error && !indexed?.length ? readMediaOf(row.tool_name, row.tool_input) : null
  const list = useQuery({ ...partItemsQuery(nodeId, row.result_uid), enabled: read?.kind === ReadKind.Pdf })
  const items = useMemo((): readonly MediaItem[] => {
    if (indexed?.length) return indexed
    if (!read) return []
    if (read.kind === ReadKind.Image) return [readImageItem(nodeId, row.result_uid, read.path)]
    if (list.data)
      return itemsOfPartList(nodeId, row.result_uid, list.data, {
        fileName: fileNameOf(read.path),
        pages: pageNumbersOf(read.pages),
        source: read.path,
      })
    if (!list.error) return []
    return [
      {
        key: `${row.result_uid}#0`,
        kind: MediaKind.Pdf,
        name: fileNameOf(read.path),
        type: 'application/pdf',
        bytes: null,
        url: null,
        downloadUrl: null,
        missing: list.error.message,
        node: nodeId,
        partUid: row.result_uid,
        source: read.path,
      },
    ]
  }, [indexed, list.data, list.error, nodeId, read?.kind, read?.pages, read?.path, row.result_uid])
  return (
    <MediaGallery
      items={items}
      label={
        read?.kind === ReadKind.Pdf
          ? `Pages of ${fileNameOf(read.path)}`
          : row.harness === Harness.antigravity && items.some((item) => item.kind !== MediaKind.Image)
            ? 'Files in the tool result'
            : 'Images in the tool result'
      }
    />
  )
}

/**
 * The files of a user part that the database keeps as `other` with no text: a Claude Code `document` block (a PDF that the user
 * attached). Shows a file chip per item, from the media index or from the items route.
 * - Renders nothing for any other part, so a caller can render it for every `other` part.
 * <agent>The reader owns `parts.tsx`: render `<DocumentPartMedia row={row} />` in the card of a user part with part_type `other`.</agent>
 */
export function DocumentPartMedia({ row }: { row: TranscriptRow }) {
  const { nodeId } = useReader()
  const document = row.role === PartRole.User && row.part_type === PartType.Other && row.text === ''
  const index = useMediaIndex(useMemo(() => (document ? [nodeId] : []), [document, nodeId]))
  const indexed = index.byPart.get(row.part_uid)
  const list = useQuery({ ...partItemsQuery(nodeId, row.part_uid), enabled: document && !indexed?.length })
  const items = useMemo(
    (): readonly MediaItem[] =>
      indexed?.length ? indexed : list.data ? itemsOfPartList(nodeId, row.part_uid, list.data, { ts: row.ts }) : [],
    [indexed, list.data, nodeId, row.part_uid, row.ts],
  )
  if (!document) return null
  return <MediaGallery items={items} label="Files of the prompt" />
}
