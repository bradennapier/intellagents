import { CheckIcon, CopyIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

/** How long "Copied" or "Copy failed" shows. */
const FEEDBACK_MS = 2000

/** The result of the last press. */
const CopyState = {
  Idle: 'idle',
  Copied: 'copied',
  Failed: 'failed',
} as const
type CopyState = (typeof CopyState)[keyof typeof CopyState]

/**
 * A button that copies one text value (modern-web-guidance "copy-button").
 * - Icon only, named by `label`. The status bubble next to it is the live region, and shows "Copied" or "Copy failed" for 2 s. The icon changes to a check on success, so the state is not color alone.
 * - It never disables itself: a copy can repeat, and a failed copy can retry.
 * - The page shows it on hover and focus with a mouse, and always on touch (projects.css `.pj-copy`).
 * <agent>A plain click handler, not the `--copy` invoker command of the guide: the text is a prop, not the text of another element.</agent>
 */
export function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<CopyState>(CopyState.Idle)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  const copy = async () => {
    clearTimeout(timer.current)
    try {
      await navigator.clipboard.writeText(text)
      setState(CopyState.Copied)
    } catch {
      setState(CopyState.Failed)
    }
    timer.current = setTimeout(() => setState(CopyState.Idle), FEEDBACK_MS)
  }

  return (
    <span className="pj-copy" data-state={state}>
      <button type="button" className="pj-copy-button" aria-label={label} onClick={() => void copy()}>
        {state === CopyState.Copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
      </button>
      <span className="pj-copy-tip" role="status">
        {state === CopyState.Copied ? 'Copied' : state === CopyState.Failed ? 'Copy failed' : ''}
      </span>
    </span>
  )
}
