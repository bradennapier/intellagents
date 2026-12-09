/**
 * The button of the session summary block (spec ai-feature-followups M4). `SessionSummary.tsx` renders it.
 * @packageDocumentation
 */
import { parseTime } from '../../data/format'

/** The one summary button that `SessionSummary.tsx` shows. */
export const SummaryButton = {
  /** No summary, and the account can write one: "Write summary" calls the summary route. It does not open Ask. */
  Write: 'write',
  /** No summary, and the account cannot write one (not an owner, or no model): "Ask for a summary" opens Ask. */
  Ask: 'ask',
  /** A stale summary ({@link isStale}), and the account can write one: "Refresh summary". */
  Refresh: 'refresh',
  /** A summary that is not stale, and the account can write one: "Summarize again". */
  Again: 'again',
  /** A summary, and the account cannot write one: no button. */
  None: 'none',
} as const
export type SummaryButton = (typeof SummaryButton)[keyof typeof SummaryButton]

/** True when the last activity of the session is newer than the summary. A time that does not parse gives false. */
export const isStale = (summaryCreatedAt: string, lastActivity: string): boolean =>
  parseTime(lastActivity) > parseTime(summaryCreatedAt)

/**
 * The button for the newest summary of a session, or for no summary.
 * - `canWrite`: `sessionSummary` of `GET /api/ai/features/available`. True only for an owner when the project has a summary model.
 */
export function summaryButton(
  summary: { createdAt: string } | null,
  lastActivity: string,
  canWrite: boolean,
): SummaryButton {
  if (!summary) return canWrite ? SummaryButton.Write : SummaryButton.Ask
  if (!canWrite) return SummaryButton.None
  return isStale(summary.createdAt, lastActivity) ? SummaryButton.Refresh : SummaryButton.Again
}
