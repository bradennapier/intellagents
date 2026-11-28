import {
  ActionBarPrimitive,
  type AssistantState,
  AuiIf,
  ComposerPrimitive,
  ErrorPrimitive,
  MessagePrimitive,
  type ReasoningMessagePartComponent,
  type TextMessagePartComponent,
  ThreadPrimitive,
  useAui,
  useAuiState,
} from '@assistant-ui/react'
import { useFormatForDisplay } from '@tanstack/react-hotkeys'
import {
  ArrowDownIcon,
  ArrowUpIcon,
  BrainIcon,
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  InfoIcon,
  Loader2Icon,
  MessageSquareReplyIcon,
  MessageSquareTextIcon,
  PencilIcon,
  PlugZapIcon,
  RefreshCwIcon,
  SquareIcon,
  TriangleAlertIcon,
  WifiOffIcon,
} from 'lucide-react'
import { Fragment, useLayoutEffect, useRef, type FC, type ReactNode } from 'react'
import { Button } from '../../components/ui/button'
import { Skeleton } from '../../components/ui/skeleton'
import { usePhone } from '../../shell/phone'
import { ThreadUnavailable } from '../adapters'
import { AskHotkey } from '../AskShortcuts'
import { AskAction, AskFailure } from '../errors'
import { AskExtras } from '../runtime'
import { GENERAL_STARTERS, type Starter } from '../starters'
import { FallbackToolCard } from '../tools/ConfirmCards'
import { IconButton } from './IconButton'
import { ChatMarkdownText } from './MarkdownText'
import { toolPartText, withPartBoundary } from './PartBoundary'

/**
 * Chat thread view, adapted from the assistant-ui registry component `thread` (r.assistant-ui.com/thread.json, for `@assistant-ui/react` 0.15.36).
 * - Removed: attachments, voice, images, files, follow-up suggestions, feedback and task groups. The Ask agent uses none of them.
 * - Tool calls render standalone through the toolkit in `toolkit.ts`, not inside a collapsed tool group.
 * - Every part is an event card of `shell/events/events.css`, as in the transcript reader: a question is the blue card "You", an answer is the bright card "Reply", reasoning is the violet row, and a tool call is a card in the color of its state.
 *
 * <agent>
 * - `.ask-message` is the item selector of `data-keep-scroll`. Messages have no entry motion.
 * - `composerStart` renders at the start of the composer action row (the model picker). `composerTop` renders above the composer (the dock's share chips), in one row with the "scroll to the newest message" button.
 * - `starters` come from the open page (`starters.ts` `startersFor`). A select sends the question at once (`aui.thread.append`).
 * - Icon buttons use {@link IconButton} (`title` text tips in the top layer), never the Radix tooltip: that tooltip rendered under the modal dock.
 * - Failures: one banner ({@link ProblemBanner}) with the action of `AskExtras.problem` (`errors.ts`). Reconnect loads the thread again and rejoins a running reply. It never sends the question twice.
 * - The composer has `data-autofocus`, not React `autoFocus`: the dock focuses it when it opens (`applyDockMode`), and a dock restored at page load does not take focus.
 * - The viewport has `data-keep-scroll`: `applyDockMode` keeps its scroll position across a mode change.
 * - No version switcher: the server keeps only the active branch (`server/store.ts` `persistMessages`), so an older version is gone after a reload, and a send from it fails with 409. assistant-ui also left its empty placeholder as a second version of each live reply ("2 of 2"). An edit or "Write the reply again" replaces the branch.
 * - Phone: `turnAnchor` is {@link TurnAnchor.Bottom}. With `top`, assistant-ui holds the scroll while a reply runs, and on a small screen the new text goes below the composer.
 * </agent>
 */
export function Thread({
  composerStart,
  composerTop,
  starters = GENERAL_STARTERS,
}: {
  composerStart?: ReactNode
  composerTop?: ReactNode
  starters?: readonly Starter[]
}) {
  const isEmpty = useAuiState(isNewChatView)
  const phone = usePhone()
  const viewportRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (isEmpty) viewportRef.current?.scrollTo({ top: 0, behavior: 'instant' })
  }, [isEmpty])
  return (
    <ThreadPrimitive.Root className="aui-root ask-thread flex h-full min-h-0 flex-col">
      <ThreadPrimitive.Viewport
        ref={viewportRef}
        autoScroll={isEmpty ? false : undefined}
        scrollToBottomOnThreadSwitch={!isEmpty}
        turnAnchor={phone ? TurnAnchor.Bottom : TurnAnchor.Top}
        data-keep-scroll=".ask-message"
        className="ask-viewport relative flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-scroll"
      >
        <div className="ask-reading-column">
          <AuiIf condition={isNewChatView}>
            <SwitchNotice />
            <Welcome />
            <Starters starters={starters} />
          </AuiIf>
          <AuiIf condition={isHistoryLoadingView}>
            <HistorySkeleton />
          </AuiIf>
          <div className="ask-messages empty:hidden">
            <ThreadPrimitive.Messages>{() => <ThreadMessage />}</ThreadPrimitive.Messages>
          </div>
          <ThreadPrimitive.ViewportFooter className="ask-footer" data-empty={isEmpty ? '' : undefined}>
            <div className="ask-footer-top">
              <div className="min-w-0 flex-1">{composerTop}</div>
              {!isEmpty && <ScrollToBottom />}
            </div>
            <ProblemBanner />
            <Composer start={composerStart} />
            <FooterNote />
          </ThreadPrimitive.ViewportFooter>
        </div>
      </ThreadPrimitive.Viewport>
    </ThreadPrimitive.Root>
  )
}

/** Where assistant-ui keeps a new turn: `top` pins the question to the top edge and does not follow the reply; `bottom` follows the newest text until the user scrolls up. */
const TurnAnchor = {
  Top: 'top',
  Bottom: 'bottom',
} as const

/** The loading placeholder uses the same layout as an empty chat. */
const isNewChatView = (state: AssistantState) =>
  state.thread.messages.length === 0 && (!state.thread.isLoading || state.threads.isLoading)

/** A switched thread that still loads its history shows a skeleton, not the welcome. */
const isHistoryLoadingView = (state: AssistantState) =>
  state.thread.messages.length === 0 && state.thread.isLoading && !state.thread.isDisabled && !state.threads.isLoading

/** The icon of each failure, so the banner does not depend on its text alone. */
const FAILURE_ICON = {
  [AskFailure.Offline]: WifiOffIcon,
  [AskFailure.Connection]: PlugZapIcon,
  [AskFailure.Temporary]: TriangleAlertIcon,
  [AskFailure.Conflict]: RefreshCwIcon,
  [AskFailure.Other]: TriangleAlertIcon,
} as const satisfies Record<AskFailure, unknown>

/**
 * The failure of the thread, in plain words, with one recovery action (`errors.ts`).
 * - While the browser is offline and a reply runs, a quiet status line says that the reply keeps running on the server.
 * - While Ask reconnects to a reply stream that went silent (`AskExtras.reconnecting`), a quiet status line says so. It needs no action.
 */
function ProblemBanner() {
  const extras = useAuiState((state) => state.thread.extras)
  const running = useAuiState((state) => state.thread.isRunning)
  if (!(extras instanceof AskExtras)) return null
  const { problem } = extras
  if (!problem) {
    if (!running || !(extras.offline || extras.reconnecting)) return null
    if (extras.offline) {
      return (
        <p role="status" className="ask-problem" data-failure={AskFailure.Offline}>
          <WifiOffIcon aria-hidden className="ask-problem-icon" />
          <span className="ask-problem-text">
            You are offline. The reply keeps running on the server. Ask shows it when the network is back.
          </span>
        </p>
      )
    }
    return (
      <p role="status" className="ask-problem" data-failure={AskFailure.Connection}>
        <Loader2Icon aria-hidden className="ask-problem-icon" data-spin="" />
        <span className="ask-problem-text">
          The connection to the reply stopped. Ask reconnects now. The reply keeps running on the server.
        </span>
      </p>
    )
  }
  const Icon = FAILURE_ICON[problem.failure]
  const reconnect = problem.action === AskAction.Reconnect
  return (
    <div role="alert" className="ask-problem" data-failure={problem.failure}>
      <Icon aria-hidden className="ask-problem-icon" />
      <p className="ask-problem-text">{problem.message}</p>
      <Button variant="outline" size="sm" className="ask-problem-action" onClick={extras.recover}>
        {reconnect ? <PlugZapIcon aria-hidden /> : <RefreshCwIcon aria-hidden />}
        {reconnect ? 'Reconnect' : 'Try again'}
      </Button>
    </div>
  )
}

/** The footer line: what Ask may do, and the keys of the composer and the dock ({@link AskHotkey}). */
function FooterNote() {
  const format = useFormatForDisplay()
  const keys = [
    ['Enter', 'sends'],
    ['Shift+Enter', 'adds a line'],
    [AskHotkey.Stop, 'stops a reply'],
    [AskHotkey.NewThread, 'starts a new thread'],
  ] as const
  return (
    <p className="ask-footer-note">
      <span>Ask can read all session data. It needs your approval to remove or replace data.</span>
      <span className="ask-keys">
        {keys.map(([key, action], index) => (
          <Fragment key={key}>
            {index > 0 && ', '}
            <kbd>{format(key)}</kbd> {action}
          </Fragment>
        ))}
        .
      </span>
    </p>
  )
}

function HistorySkeleton() {
  return (
    <div role="status" data-history-loading="" className="flex flex-col gap-y-6">
      <span className="sr-only">Loading the conversation.</span>
      <Skeleton className="ms-auto h-10 w-2/5 rounded-md motion-reduce:animate-none" />
      <div className="flex flex-col gap-y-2">
        <Skeleton className="h-4 w-11/12 motion-reduce:animate-none" />
        <Skeleton className="h-4 w-4/5 motion-reduce:animate-none" />
        <Skeleton className="h-40 w-full rounded-md motion-reduce:animate-none" />
      </div>
    </div>
  )
}

/**
 * Why a new thread shows when a link or `?ask=<id>` named another thread (`state.threads.switchError`, review finding ask-6).
 * - {@link ThreadUnavailable}: the thread was deleted, or another account keeps it private.
 * - Any other error: the thread did not load. assistant-ui opens it again when the browser is back online or the tab shows again.
 * - The next thread switch clears the error. The first send of the new thread is such a switch.
 */
function SwitchNotice() {
  const switchError = useAuiState((state) => state.threads.switchError)
  if (!switchError) return null
  if (switchError.error instanceof ThreadUnavailable) {
    return (
      <p role="status" className="ask-problem ask-switch-notice" data-tone="info">
        <InfoIcon aria-hidden className="ask-problem-icon" />
        <span className="ask-problem-text">
          The thread in this link is not available. It was deleted, or another account keeps it private. You can start a
          new thread here.
        </span>
      </p>
    )
  }
  return (
    <p role="status" className="ask-problem ask-switch-notice" data-failure={AskFailure.Connection}>
      <PlugZapIcon aria-hidden className="ask-problem-icon" />
      <span className="ask-problem-text">
        Ask could not open the thread in this link. Ask tries again when the network is back or when you show this tab
        again.
      </span>
    </p>
  )
}

function Welcome() {
  return (
    <div className="ask-welcome">
      <h3>Explore your sessions</h3>
      <p>Ask queries the recorded sessions and shows the data behind each answer.</p>
    </div>
  )
}

/** Starter questions for the open page: one card each. A select sends the question at once. */
function Starters({ starters }: { starters: readonly Starter[] }) {
  const aui = useAui()
  const disabled = useAuiState((state) => state.thread.isDisabled)
  if (!starters.length) return null
  return (
    <ul aria-label="Starter questions" className="ask-starters">
      {starters.map((starter) => (
        <li key={starter.title}>
          <button
            type="button"
            className="ask-starter"
            disabled={disabled}
            onClick={() => aui.thread.append(starter.prompt)}
          >
            <span className="ask-starter-title">{starter.title}</span>
            <span className="ask-starter-text">{starter.hint}</span>
            <ChevronRightIcon aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  )
}

/** In the footer row, at the end of the share chips. Hidden (but in place) while the newest message is in view. */
function ScrollToBottom() {
  return (
    <ThreadPrimitive.ScrollToBottom asChild>
      <IconButton
        label="Scroll to the newest message"
        variant="outline"
        className="ask-scroll-bottom disabled:invisible"
      >
        <ArrowDownIcon />
      </IconButton>
    </ThreadPrimitive.ScrollToBottom>
  )
}

/**
 * The message box grows with CSS `field-sizing: content` (modern-web-guidance "form-fields-automatically-fit-contents").
 * - `asChild` replaces assistant-ui's script autosize. That script measured while the dock moved during a window resize and kept an inline `height: 600px` until a reload.
 */
function Composer({ start }: { start?: ReactNode }) {
  const format = useFormatForDisplay()
  return (
    <ComposerPrimitive.Root className="relative flex w-full flex-col">
      <div className="ask-composer-box">
        <ComposerPrimitive.Input asChild>
          <textarea
            placeholder="Ask about these sessions…"
            className="ask-composer-input field-sizing-content"
            rows={1}
            data-autofocus=""
            enterKeyHint="send"
            aria-label="Message"
          />
        </ComposerPrimitive.Input>
        <div className="ask-composer-actions">
          <div className="ask-composer-start flex min-w-0 items-center gap-1">{start}</div>
          <AuiIf condition={(state) => !state.composer.canCancel}>
            <ComposerPrimitive.Send asChild>
              <IconButton
                label={`Send the message (${format('Enter')})`}
                type="button"
                variant="default"
                className="ask-composer-send"
              >
                <ArrowUpIcon />
              </IconButton>
            </ComposerPrimitive.Send>
          </AuiIf>
          <AuiIf condition={(state) => state.composer.canCancel}>
            <ComposerPrimitive.Cancel asChild>
              <IconButton
                label={`Stop the reply (${format(AskHotkey.Stop)})`}
                type="button"
                variant="default"
                className="ask-composer-send"
              >
                <SquareIcon className="fill-current" />
              </IconButton>
            </ComposerPrimitive.Cancel>
          </AuiIf>
        </div>
      </div>
    </ComposerPrimitive.Root>
  )
}

/** assistant-ui message roles that the thread renders differently. */
const MessageRole = {
  User: 'user',
} as const

const ThreadMessage: FC = () => {
  const role = useAuiState((state) => state.message.role)
  const isEditing = useAuiState((state) => state.message.composer.isEditing)
  if (isEditing) return <EditComposer />
  if (role === MessageRole.User) return <UserMessage />
  return <AssistantMessage />
}

/**
 * The model's reasoning: the violet thinking row of the transcript reader (`shell/events/events.css`). Closed at first.
 */
const Reasoning: ReasoningMessagePartComponent = ({ text }) => (
  <div className="event" data-kind="thinking">
    <details className="disclose">
      <summary className="event-head">
        <ChevronRightIcon aria-hidden className="event-chevron" />
        <BrainIcon aria-hidden className="event-icon" />
        <span className="event-label">Thinking</span>
      </summary>
      <p className="event-body whitespace-pre-wrap text-muted-foreground">{text}</p>
    </details>
  </div>
)

/**
 * The text of an answer: the bright "Reply" card of the transcript reader, so an answer in Ask looks like a reply in a session.
 * - A text part with no text yet (the reply has only started, or the turn has tool calls only) shows nothing: an empty card would be noise.
 */
const ReplyText: TextMessagePartComponent = ({ text }) => {
  if (!text.trim()) return null
  return (
    <div className="event" data-kind="reply" data-strong="">
      <header className="event-head" data-flat="">
        <MessageSquareReplyIcon aria-hidden className="event-icon" />
        <span className="event-label">Reply</span>
      </header>
      <div className="event-body">
        <ChatMarkdownText />
      </div>
    </div>
  )
}

/**
 * Each part renders inside its own boundary ({@link withPartBoundary}): a part that fails (for example a Mermaid chunk that did not load) shows its raw text, and the rest of the thread stays.
 * <agent>The cards of named tools get the same boundary in `toolkit.ts`.</agent>
 */
const PART_COMPONENTS = {
  Text: withPartBoundary(ReplyText, ({ text }) => text),
  Reasoning: withPartBoundary(Reasoning, ({ text }) => text),
  tools: { Fallback: withPartBoundary(FallbackToolCard, toolPartText) },
} as const

function MessageError() {
  return (
    <MessagePrimitive.Error>
      <ErrorPrimitive.Root className="ask-problem" data-failure={AskFailure.Other}>
        <TriangleAlertIcon aria-hidden className="ask-problem-icon" />
        <ErrorPrimitive.Message className="ask-problem-text" />
        <ActionBarPrimitive.Reload asChild>
          <Button variant="outline" size="sm" className="ask-problem-action">
            <RefreshCwIcon aria-hidden />
            Try again
          </Button>
        </ActionBarPrimitive.Reload>
      </ErrorPrimitive.Root>
    </MessagePrimitive.Error>
  )
}

/** A compact progress line under the newest answer while the reply runs: the reader sees that Ask still works between tool calls. */
function Working() {
  return (
    <AuiIf condition={(state) => state.thread.isRunning && state.message.isLast}>
      <p className="ask-working" role="status">
        <Loader2Icon aria-hidden className="ask-working-icon" />
        Ask is working on the reply…
      </p>
    </AuiIf>
  )
}

function AssistantMessage() {
  return (
    <MessagePrimitive.Root data-role="assistant" className="ask-message relative">
      <div className="ask-parts leading-prose wrap-break-word text-foreground">
        <MessagePrimitive.Parts components={PART_COMPONENTS} />
        <MessageError />
        <Working />
      </div>
      <div className="ask-message-actions">
        <ActionBarPrimitive.Root hideWhenRunning autohide="not-last" className="ask-action-bar">
          <ActionBarPrimitive.Copy asChild>
            <IconButton label="Copy the reply">
              <AuiIf condition={(state) => state.message.isCopied}>
                <CheckIcon />
              </AuiIf>
              <AuiIf condition={(state) => !state.message.isCopied}>
                <CopyIcon />
              </AuiIf>
            </IconButton>
          </ActionBarPrimitive.Copy>
          <ActionBarPrimitive.Reload asChild>
            <IconButton label="Write the reply again">
              <RefreshCwIcon />
            </IconButton>
          </ActionBarPrimitive.Reload>
        </ActionBarPrimitive.Root>
      </div>
    </MessagePrimitive.Root>
  )
}

function UserMessage() {
  return (
    <MessagePrimitive.Root data-role="user" className="ask-message">
      <div className="event group/user" data-kind="prompt" data-strong="">
        <header className="event-head" data-flat="">
          <MessageSquareTextIcon aria-hidden className="event-icon" />
          <span className="event-label">You</span>
          <ActionBarPrimitive.Root hideWhenRunning autohide="not-last" className="ask-action-bar ms-auto">
            <ActionBarPrimitive.Edit asChild>
              <IconButton label="Edit the message">
                <PencilIcon />
              </IconButton>
            </ActionBarPrimitive.Edit>
          </ActionBarPrimitive.Root>
        </header>
        <div className="event-body min-w-0 wrap-break-word whitespace-pre-wrap text-foreground">
          <MessagePrimitive.Parts />
        </div>
      </div>
    </MessagePrimitive.Root>
  )
}

/** An edited question: the composer well of the footer, in place of the "You" card. Sending it starts a new branch of the thread. */
function EditComposer() {
  return (
    <MessagePrimitive.Root className="ask-message">
      <ComposerPrimitive.Root className="ask-composer-box ask-edit-box">
        <ComposerPrimitive.Input
          className="ask-composer-input field-sizing-content"
          autoFocus
          aria-label="Edit the message"
        />
        <div className="ask-edit-actions">
          <ComposerPrimitive.Cancel asChild>
            <Button variant="ghost" size="sm">
              Cancel
            </Button>
          </ComposerPrimitive.Cancel>
          <ComposerPrimitive.Send asChild>
            <Button size="sm">Send</Button>
          </ComposerPrimitive.Send>
        </div>
      </ComposerPrimitive.Root>
    </MessagePrimitive.Root>
  )
}
