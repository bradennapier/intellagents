import { RefreshCwIcon, RotateCwIcon, TriangleAlertIcon } from 'lucide-react'
import type { ComponentType, FC } from 'react'
import { Button } from '../../components/ui/button'
import { isChunkLoadError, reloadPage, RenderBoundary, type RenderFailure } from '../../shell/dock/render-boundary'
import { AskFailure } from '../errors'

/**
 * The fallback of one reply part that did not render. The other parts, the thread, the dock and the page stay on screen.
 * - A failed chunk (for example the Mermaid renderer of Streamdown after the network dropped, or after a deploy removed the old file) offers only "Reload the page": React keeps the failed import, so a new render fails again at once ({@link isChunkLoadError}).
 * - Any other render error offers "Try again", which renders the part again.
 * - `raw` is the live text of the part. The fallback renders again with each parent render, so the text of a reply that still streams stays readable.
 */
function PartProblem({ failure, raw }: { failure: RenderFailure; raw: string }) {
  const chunk = isChunkLoadError(failure.error)
  return (
    <div className="ask-part-problem">
      <div role="alert" className="ask-problem" data-failure={chunk ? AskFailure.Temporary : AskFailure.Other}>
        <TriangleAlertIcon aria-hidden className="ask-problem-icon" />
        <p className="ask-problem-text">
          {chunk
            ? 'This part did not show, because a file of the app did not load. The reply is saved. Reload the page to show it.'
            : 'This part did not render. Its text is below.'}
        </p>
        <Button variant="outline" size="sm" className="ask-problem-action" onClick={chunk ? reloadPage : failure.reset}>
          {chunk ? <RotateCwIcon aria-hidden /> : <RefreshCwIcon aria-hidden />}
          {chunk ? 'Reload the page' : 'Try again'}
        </Button>
      </div>
      {raw.trim() && (
        <pre className="ask-part-raw" aria-label="The text of this part">
          <code>{raw}</code>
        </pre>
      )}
    </div>
  )
}

/**
 * Wraps one reply part renderer in a {@link RenderBoundary}, so a failed part never replaces the thread, the dock or the page.
 * - `rawText` gives the plain text that the fallback shows: the Markdown of a reply, the reasoning, or the input and the result of a tool call.
 * <agent>Used by `PART_COMPONENTS` in `Thread.tsx` and by each card in `toolkit.ts`. Wrap at registration: never edit the card files (the dashboard cards belong to WS5).</agent>
 */
export function withPartBoundary<P extends object>(Part: ComponentType<P>, rawText: (props: P) => string): FC<P> {
  function GuardedPart(props: P) {
    return (
      <RenderBoundary fallback={(failure) => <PartProblem failure={failure} raw={rawText(props)} />}>
        <Part {...props} />
      </RenderBoundary>
    )
  }
  GuardedPart.displayName = `Guarded(${Part.displayName ?? Part.name})`
  return GuardedPart
}

/** The fields of a tool call part that its fallback shows. */
export interface ToolPartText {
  toolName: string
  argsText?: string | undefined
  result?: unknown
}

/** The input and the result of a tool call as plain text, for {@link withPartBoundary}. */
export function toolPartText({ toolName, argsText, result }: ToolPartText): string {
  let output = ''
  if (result !== undefined) {
    try {
      output = typeof result === 'string' ? result : (JSON.stringify(result, null, 2) ?? '')
    } catch {
      output = String(result)
    }
  }
  return [toolName, argsText?.trim() ?? '', output].filter(Boolean).join('\n\n')
}
