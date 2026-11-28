/**
 * @packageDocumentation Transcript media (spec combined-explorer WS8): images and files of prompts and tool results, the viewer, and the
 * session Media view.
 * <agent>
 * Wiring in `parts.tsx` (the reader owns it):
 * - `TurnList`: `const media = useMemo(() => groupMessageMedia(rows), [rows])` and wrap the list in `<MediaGroupingContext value={media}>`.
 * - `PartView`: render nothing for a row in `useMediaGrouping().hidden`.
 * - `ImagePart`: `<ImagePartGallery row={row} />` in place of the "does not store images" note.
 * - The prompt card: `<PromptAttachments row={row} text={text} />` after the text, and `promptBodyOf(text)` as the formatted text.
 * - Tool cards: `<ToolResultMedia row={row} />` in the result area. It shows an image `Read`, every page of a PDF `Read`, and the index items.
 * - A user part with part_type `other` and no text (a Claude Code `document` block, for example an attached PDF): `<DocumentPartMedia row={row} />`
 *   in its card. It renders nothing for any other part.
 * </agent>
 */
export {
  groupMessageMedia,
  hasPromptMedia,
  imageSourceNotes,
  MediaKind,
  type MediaGrouping,
  type MediaItem,
  parsePromptMedia,
  type PromptMedia,
} from './media-model'
export { MediaGallery, MediaViewer, T3ContextNotes } from './MediaViewer'
export {
  DocumentPartMedia,
  ImagePartGallery,
  MediaGroupingContext,
  PromptAttachments,
  promptBodyOf,
  ToolResultMedia,
  useMediaGrouping,
  useMediaIndex,
} from './PromptMedia'
export { SessionMedia } from './SessionMedia'
