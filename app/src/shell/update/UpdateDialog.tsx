/**
 * @packageDocumentation The update details (spec in-app-updater, M6 "Dialog"): a modal `<dialog>` on wide screens, the shared sheet on a phone.
 * - The rail button, the "More" row and the Settings button "Open update details" open it.
 * - It stays open until the owner closes it, also when the rail button hides.
 * <agent>
 * - All text and rules come from `update-model.ts` (`dialog()`). This file only renders and handles focus.
 * - `UpdateDialogHost` is mounted once in `RailFooter` (`shell/Rail.tsx`). It renders the dialog into `document.body` through a portal: the rail is `display: none` under 720 px, and a modal dialog under a hidden ancestor would make the page inert with no visible box.
 * </agent>
 */
import './update.css'
import { useQueryClient } from '@tanstack/react-query'
import {
  CircleCheckIcon,
  CircleDashedIcon,
  CircleMinusIcon,
  CircleXIcon,
  ExternalLinkIcon,
  LoaderCircleIcon,
  type LucideIcon,
  XIcon,
} from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { useExplorerAccount } from '../../data/account'
import { startUpdate, UPDATE_STATUS_KEY, useUpdateStatus } from '../../data/update'
import { useLightDismiss } from '../phone'
import { openSheet, pushSheet } from '../sheet/Sheet'
import {
  ACTION_POST,
  Block,
  type ControlButton,
  type ControlLink,
  dialog,
  DialogAction,
  type DialogBlock,
  EMPTY_MEMORY,
  type HighlightView,
  StepState,
  stepChanges,
  steps,
  type StepView,
  UpdateText,
  type UpdateMemory,
  withRequest,
} from './update-model'

/** The mark before each step label. A state that this page does not know gets the "waiting" mark. */
const STEP_ICON: Readonly<Record<StepState, LucideIcon>> = {
  [StepState.Running]: LoaderCircleIcon,
  [StepState.Done]: CircleCheckIcon,
  [StepState.Failed]: CircleXIcon,
  [StepState.Skipped]: CircleMinusIcon,
}

const stepIcon = (state: string | null): LucideIcon =>
  state !== null && Object.hasOwn(STEP_ICON, state) ? STEP_ICON[state as StepState] : CircleDashedIcon

/** The control that got the focus back from the dialog. Its hover card stays closed until a key press or a pointer move on it. */
let quietTrigger: HTMLElement | null = null
let quietEnd: AbortController | null = null

/**
 * Keeps the hover card of `trigger` closed until the next key press, or a pointer move on `trigger` (spec M6, the pattern of `WorkflowGantt.tsx` "restore").
 * - Only a pointer move on the trigger ends it, not a move anywhere: the pointer that clicked "Close" moves on, and its move must not open the card of the focused rail button.
 */
function quietUntilInput(trigger: HTMLElement): void {
  quietEnd?.abort()
  const end = new AbortController()
  quietEnd = end
  quietTrigger = trigger
  const wake = () => {
    if (quietTrigger === trigger) quietTrigger = null
    end.abort()
  }
  window.addEventListener('keydown', wake, { signal: end.signal, capture: true })
  trigger.addEventListener('pointermove', (event) => (event.movementX || event.movementY ? wake() : undefined), {
    signal: end.signal,
  })
}

/** True while focus that the dialog gave back holds `element` ({@link quietUntilInput}). The rail card cancels its interest then. */
export const isQuietTrigger = (element: HTMLElement): boolean => element === quietTrigger

/** The control that opened the dialog, or the main region (`#main`, `AppShell.tsx`) when that control is gone. */
const returnTarget = (opener: HTMLElement | null): HTMLElement | null =>
  opener?.isConnected ? opener : document.getElementById('main')

/** The open wide-screen dialog and the control that opened it, or `null`. */
let opened: { opener: HTMLElement | null } | null = null
const listeners = new Set<() => void>()
const setOpened = (next: typeof opened) => {
  opened = next
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const readOpened = () => opened

/** Opens the update dialog of wide screens. Focus returns to `opener` on close. */
export const openUpdateDialog = (opener: HTMLElement | null): void => setOpened({ opener })

/** Shows the update details in the "More" sheet, over its list, with a back button to the list. */
export const pushUpdateSheet = (): void => pushSheet({ title: UpdateText.Update, content: <UpdateDetails /> })

/** "Open update details" of the Settings card: the sheet on a phone, else the dialog. */
export function openUpdateDetails(opener: HTMLElement, phone: boolean): void {
  if (phone) openSheet({ title: UpdateText.Update, content: <UpdateDetails /> })
  else openUpdateDialog(opener)
}

/** Mount it once (`RailFooter`). It renders the dialog only while it is open. */
export function UpdateDialogHost() {
  const current = useSyncExternalStore(subscribe, readOpened, readOpened)
  return current ? createPortal(<UpdateDialog opener={current.opener} />, document.body) : null
}

/**
 * The modal dialog of wide screens (modern-web-guidance "dialog" rule 1).
 * - `showModal()` moves focus into it. Escape, the close button and a click on the scrim ({@link useLightDismiss}) close it.
 * - On close, focus goes to the control that opened it, or to `#main`. That control then stays quiet ({@link quietUntilInput}).
 */
function UpdateDialog({ opener }: { opener: HTMLElement | null }) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const quiet = () => {
    const target = returnTarget(opener)
    if (target) quietUntilInput(target)
  }
  const close = () => {
    quiet()
    ref.current?.close()
  }
  const dismiss = useLightDismiss(close)

  useLayoutEffect(() => {
    const element = ref.current
    if (element && !element.open) element.showModal()
  }, [])

  return (
    <dialog
      ref={ref}
      className="update-dialog"
      aria-labelledby={titleId}
      {...dismiss}
      onCancel={quiet}
      onClose={(event) => {
        if (event.currentTarget.open) return
        const target = returnTarget(opener)
        if (target) {
          quietUntilInput(target)
          target.focus({ preventScroll: true })
        }
        setOpened(null)
      }}
    >
      <UpdateDetails titleId={titleId} onClose={close} />
    </dialog>
  )
}

/** A refused `POST`: its `error` text, under the controls of the button that sent it. */
interface Refusal {
  action: DialogAction
  text: string
}

/**
 * Sends the `POST` of a control and keeps its state for this component.
 * - After a 200, the returned request goes into the shown `Status`. After each answer, the status query refetches at once.
 * - `busy` is true while a `POST` runs and while the account loads (the `X-Expected-Account` header needs its id).
 * - A refusal shows its `error` text (`requestJson` throws it). A `TypeError` from `fetch` means no answer came: it shows {@link UpdateText.NoAnswer}.
 */
export function useUpdatePost() {
  const queryClient = useQueryClient()
  const account = useExplorerAccount()
  const [posting, setPosting] = useState(false)
  const [refused, setRefused] = useState<Refusal | null>(null)

  async function run(action: DialogAction) {
    if (action === DialogAction.Reload) {
      window.location.reload()
      return
    }
    const post = ACTION_POST[action]
    const accountId = account.data?.id
    if (!post || !accountId) return
    setPosting(true)
    setRefused(null)
    try {
      const request = await startUpdate(post, accountId)
      queryClient.setQueryData<UpdateMemory>(UPDATE_STATUS_KEY, (memory) =>
        withRequest(memory ?? EMPTY_MEMORY, request),
      )
    } catch (failure) {
      const text = failure instanceof TypeError || !(failure instanceof Error) ? UpdateText.NoAnswer : failure.message
      setRefused({ action, text })
    } finally {
      setPosting(false)
      void queryClient.refetchQueries({ queryKey: UPDATE_STATUS_KEY })
    }
  }

  return { busy: posting || !account.data, refused, run }
}

/**
 * The text of the step live region: each change of a step state since the last render, not each percent.
 * - Empty at first, so opening the dialog says nothing more than its name.
 */
function useStepAnnouncement(memory: UpdateMemory): string {
  const current = memory.status ? steps(memory.status) : []
  const key = current.map((step) => `${step.step}=${step.state ?? ''}`).join('\n')
  const previous = useRef<readonly StepView[]>(current)
  const latest = useRef(current)
  latest.current = current
  const [message, setMessage] = useState('')
  useEffect(() => {
    const change = stepChanges(previous.current, latest.current)
    previous.current = latest.current
    if (change) setMessage(change)
  }, [key])
  return message
}

/**
 * The update details: the title, the meta line, the connecting or fetch text, then the content of the state.
 * - In the dialog (`titleId` set) the title is the dialog name, with a close button. In the sheet the sheet title is "Update", and this title is an `h3`.
 * - A `role="status"` region says each change of a step state. The live region of the shell is hidden while a modal dialog is open.
 */
export function UpdateDetails({ titleId, onClose }: { titleId?: string; onClose?: () => void }) {
  const { memory, now } = useUpdateStatus()
  const post = useUpdatePost()
  const view = dialog(memory, now, post.busy)
  const announcement = useStepAnnouncement(memory)
  const Heading = titleId ? 'h2' : 'h3'
  return (
    <div className="update-details">
      <header className="update-head">
        <div className="update-title">
          <Heading id={titleId}>{view.title}</Heading>
          {view.meta ? <p className="update-meta">{view.meta}</p> : null}
        </div>
        {onClose ? (
          <button type="button" className="icon-button" aria-label="Close update details" onClick={onClose}>
            <XIcon aria-hidden />
          </button>
        ) : null}
      </header>
      <div className="update-body">
        <p role="status" className="visually-hidden">
          {announcement}
        </p>
        {view.notice ? <p className="update-notice">{view.notice}</p> : null}
        {view.blocks.map((block, index) => (
          <DetailsBlock key={`${block.kind}-${index}`} block={block} post={post} />
        ))}
      </div>
    </div>
  )
}

type UpdatePost = ReturnType<typeof useUpdatePost>

function DetailsBlock({ block, post }: { block: DialogBlock; post: UpdatePost }) {
  switch (block.kind) {
    case Block.Text:
      return <p>{block.text}</p>
    case Block.Failure:
      return <p className="update-failure">{block.text}</p>
    case Block.Lines:
      return (
        <ul className="update-lines">
          {block.lines.map((line, index) => (
            <li key={index}>{line}</li>
          ))}
        </ul>
      )
    case Block.Paths:
      return (
        <ul className="update-paths">
          {block.lines.map((path, index) => (
            <li key={index}>
              <code>{path}</code>
            </li>
          ))}
        </ul>
      )
    case Block.Command:
      return (
        <pre className="update-command">
          <code>{block.command}</code>
        </pre>
      )
    case Block.Log:
      return (
        <details className="update-log">
          <summary>Show the update log</summary>
          <pre>{block.lines.join('\n')}</pre>
        </details>
      )
    case Block.Steps:
      return <StepList steps={block.steps} />
    case Block.Highlights:
      return <HighlightList highlights={block.highlights} />
    case Block.Controls:
      return <Controls buttons={block.buttons} link={block.link} post={post} />
  }
}

function StepList({ steps: list }: { steps: readonly StepView[] }) {
  return (
    <ol className="update-steps">
      {list.map((step) => {
        const Icon = stepIcon(step.state)
        return (
          <li key={step.step} className="update-step" data-state={step.state ?? undefined}>
            <Icon aria-hidden />
            <span className="update-step-label">{step.label}</span>
            <span className="update-step-state">
              {step.stateLabel}
              {step.percent ? <span className="update-step-percent">{step.percent}</span> : null}
            </span>
            {step.message ? <p className="update-step-message">{step.message}</p> : null}
          </li>
        )
      })}
    </ol>
  )
}

function HighlightList({ highlights }: { highlights: readonly HighlightView[] }) {
  return (
    <ul className="update-highlights">
      {highlights.map((highlight, index) => (
        <li key={index}>
          <p className="update-highlight-title">
            {highlight.chips.map((chip, chipIndex) => (
              <span key={chipIndex} className="chip">
                {chip}
              </span>
            ))}
            <span>{highlight.title}</span>
          </p>
          {highlight.items.length ? (
            <ul className="update-highlight-items">
              {highlight.items.map((item, itemIndex) => (
                <li key={itemIndex}>
                  <span className="update-item-title">{item.title}</span>
                  {item.text ? <span className="update-item-text">{item.text}</span> : null}
                </li>
              ))}
            </ul>
          ) : null}
        </li>
      ))}
    </ul>
  )
}

function Controls({
  buttons,
  link,
  post,
}: {
  buttons: readonly ControlButton[]
  link: ControlLink | null
  post: UpdatePost
}) {
  const refused = post.refused && buttons.some((button) => button.action === post.refused?.action) ? post.refused : null
  return (
    <div className="update-controls">
      <div className="toolbar">
        {buttons.map((button) => (
          <button
            key={button.action}
            type="button"
            className={button.action === DialogAction.Check ? 'text-button' : 'text-button update-primary'}
            disabled={button.disabled}
            onClick={() => void post.run(button.action)}
          >
            {button.label}
          </button>
        ))}
        {link ? (
          <a className="text-button" href={link.href} target="_blank" rel="noopener noreferrer">
            {link.label}
            <ExternalLinkIcon aria-hidden />
          </a>
        ) : null}
      </div>
      {buttons.map((button) => (button.note ? <p key={button.action}>{button.note}</p> : null))}
      {refused ? (
        <p role="alert" className="update-failure">
          {refused.text}
        </p>
      ) : null}
    </div>
  )
}
