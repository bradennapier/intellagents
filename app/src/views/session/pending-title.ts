/**
 * Titles that a list row hands to the session page before the session tree loads, so the reader header shows the title at once and the title morph has text on both sides (the old `setPendingTitle`, `explorer/public/reader.js:26`).
 * Kept for the tab's life: an entry is one short string per opened session.
 */
const titles = new Map<string, string>()

export function setPendingTitle(sessionId: string, title: string): void {
  if (title) titles.set(sessionId, title)
}

export const pendingTitle = (sessionId: string): string | undefined => titles.get(sessionId)
