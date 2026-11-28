import type { ToolCallMessagePartComponent } from '@assistant-ui/react'
import { DatabaseIcon, Grid2X2Icon, NotebookTextIcon, PlugIcon, TagsIcon, Trash2Icon } from 'lucide-react'
import { type ReactNode, useEffect, useMemo } from 'react'
import { z } from 'zod'
import { type ChartSpec, NoteKind, tagCountSchema } from '../../../shared/contract'
import { describeDataOutputSchema } from '../../../shared/code-mode-trace'
import { SchemaBrowser } from './SchemaBrowser'
import { CONNECTOR_NAMES, connectorForTool } from '../../../shared/connectors'
import { queryClient } from '../../data/client'
import { noteKeys } from '../../data/notes'
import { SessionLink } from '../../data/session-links'
import { formatCount } from '../../gallery/format'
import { ApprovalControls } from './ApprovalControls'
import {
  CardTone,
  errorText,
  MetaChip,
  SqlWithCopy,
  toneOf,
  ToolCard,
  ToolCode,
  ToneBadge,
  ToolValue,
} from './ToolCard'

/**
 * Optional ids that the write tools may return.
 * <agent>`shared/contract.ts` defines no output schema for `save_note`, `tag_items` or `save_panel`. These cards read the model input and treat the output as optional extras. Move the shapes into the contract when the server fixes them.</agent>
 */
const savedIdSchema = z.looseObject({ noteId: z.string().optional(), panelId: z.string().optional() })
const taggedSchema = z.looseObject({ sessions: z.number().optional(), parts: z.number().optional() })

const NOTE_LABEL: Record<NoteKind, string> = {
  [NoteKind.Summary]: 'Summary',
  [NoteKind.Answer]: 'Answer',
  [NoteKind.Finding]: 'Finding',
  [NoteKind.Headline]: 'Headline',
  [NoteKind.KeyPoints]: 'Key points',
  [NoteKind.Title]: 'Title',
}

const isNoteKind = (value: unknown): value is NoteKind => Object.values(NoteKind).some((kind) => kind === value)

function Chips({ items }: { items: readonly string[] }) {
  return (
    <ul className="flex flex-wrap gap-1" aria-label="Tags">
      {items.map((item) => (
        <li key={item} className="rounded-md border bg-muted px-2 py-0.5 font-mono text-xs text-ink-2">
          {item}
        </li>
      ))}
    </ul>
  )
}

const Body = ({ children }: { children: ReactNode }) => (
  <div className="flex flex-col gap-2 text-md text-ink-2">{children}</div>
)

/** The error text of a failed call, in the card body. */
const Failure = ({ result }: { result: unknown }) => (
  <p className="text-md text-destructive">{errorText(result) ?? 'The call failed.'}</p>
)

/**
 * The card of one `save_note` call.
 * - When the save is done, it marks every notes read stale, so an open session page shows a new summary without a reload (spec U11).
 * - The cards of an old thread do the same when it opens. `cancelRefetch: false` joins a read that runs, so that costs about one read.
 */
export const SaveNoteCard: ToolCallMessagePartComponent<
  { kind?: string; title?: string; body?: string; session_id?: string; part_uid?: string },
  unknown
> = (part) => {
  const saved = savedIdSchema.safeParse(part.result)
  const kind = isNoteKind(part.args.kind) ? NOTE_LABEL[part.args.kind] : 'Note'
  const tone = toneOf(part)
  const done = tone === CardTone.Done
  useEffect(() => {
    if (done) {
      void queryClient.invalidateQueries({ queryKey: noteKeys.all }, { cancelRefetch: false })
      if (part.args.kind === NoteKind.Title)
        void queryClient.invalidateQueries(
          { queryKey: ['session-link-label', part.args.session_id] },
          { cancelRefetch: false },
        )
    }
  }, [done, part.args.kind, part.args.session_id])
  return (
    <ToolCard
      icon={NotebookTextIcon}
      kind={part.approval?.approved === false ? 'Note rejected' : done ? `${kind} saved` : kind}
      title={part.args.title ?? 'Note'}
      tone={tone}
      actions={<ApprovalControls part={part} description="Review the note before Ask saves it." />}
    >
      {tone === CardTone.Failed ? (
        <Failure result={part.result} />
      ) : part.args.body ? (
        <Body>
          {part.approval && part.approval.approved === undefined ? (
            <pre>{part.args.body}</pre>
          ) : (
            <ToolValue value={part.args.body} />
          )}
          {part.approval && part.args.session_id && (
            <p>
              <SessionLink sessionId={part.args.session_id} />
            </p>
          )}
          {part.approval && part.args.part_uid && (
            <p>
              Part <code>{part.args.part_uid}</code>
            </p>
          )}
          {saved.success && saved.data.noteId ? (
            <p className="font-mono text-xs text-muted-foreground">{saved.data.noteId}</p>
          ) : null}
        </Body>
      ) : null}
    </ToolCard>
  )
}

export const TagItemsCard: ToolCallMessagePartComponent<
  { tags?: string[]; session_ids?: string[]; part_uids?: string[] },
  unknown
> = (part) => {
  const result = taggedSchema.safeParse(part.result)
  const sessions = (result.success ? result.data.sessions : undefined) ?? part.args.session_ids?.length ?? 0
  const parts = (result.success ? result.data.parts : undefined) ?? part.args.part_uids?.length ?? 0
  const target =
    parts > 0
      ? `${formatCount(parts)} ${parts === 1 ? 'part' : 'parts'}`
      : `${formatCount(sessions)} ${sessions === 1 ? 'session' : 'sessions'}`
  return (
    <ToolCard
      icon={TagsIcon}
      kind={part.approval?.approved === false ? 'Tags rejected' : 'Tags'}
      title={`Tag ${target}`}
      tone={toneOf(part)}
      actions={<ApprovalControls part={part} description="Review the tags and the items they apply to." />}
    >
      {toneOf(part) === CardTone.Failed ? (
        <Failure result={part.result} />
      ) : part.args.tags?.length ? (
        <Body>
          <Chips items={part.args.tags} />
          {part.approval && part.args.session_ids?.length ? (
            <ul>
              {part.args.session_ids.map((id) => (
                <li key={id}>
                  <SessionLink sessionId={id} />
                </li>
              ))}
            </ul>
          ) : null}
          {part.approval && part.args.part_uids?.length ? (
            <p>
              Parts <code>{part.args.part_uids.join(', ')}</code>
            </p>
          ) : null}
        </Body>
      ) : null}
    </ToolCard>
  )
}

export const ListTagsCard: ToolCallMessagePartComponent<Record<string, never>, unknown> = (part) => {
  const tags = z.array(tagCountSchema).safeParse(part.result)
  const list = tags.success ? tags.data : []
  const tone = toneOf(part)
  return (
    <ToolCard
      icon={TagsIcon}
      kind="Tags read"
      title="Existing tags"
      tone={tone}
      meta={
        tags.success ? <MetaChip>{`${formatCount(list.length)} ${list.length === 1 ? 'tag' : 'tags'}`}</MetaChip> : null
      }
    >
      {tone === CardTone.Failed ? (
        <Failure result={part.result} />
      ) : list.length > 0 ? (
        <Body>
          <Chips items={list.map((tag) => `${tag.tag} ${formatCount(tag.sessions)}`)} />
        </Body>
      ) : (
        <p>{tags.success ? 'No tags found.' : 'Reading tags.'}</p>
      )}
    </ToolCard>
  )
}

/**
 * The label of a `save_panel` card.
 * - A call with a `panel_id` replaces a panel: the label says "change", so a reader sees that an existing graph changed.
 * <agent>A pure function, so a node test can read it: a card that mounts `ApprovalControls` needs the chat provider and cannot render alone (`panel-cards.test.ts`).</agent>
 */
export function savePanelLabel(state: { rejected: boolean; done: boolean; replace: boolean }): string {
  if (state.rejected) return state.replace ? 'Panel change rejected' : 'Panel rejected'
  if (state.done) return state.replace ? 'Panel changed' : 'Panel saved'
  return state.replace ? 'Panel change' : 'Panel'
}

/** The label of a `remove_panel` card. */
export function removePanelLabel(state: { rejected: boolean; done: boolean }): string {
  return state.rejected ? 'Panel removal rejected' : state.done ? 'Panel removed' : 'Panel removal'
}

export const SavePanelCard: ToolCallMessagePartComponent<
  { dashboard?: string; title?: string; sql?: string; chart?: ChartSpec; panel_id?: string },
  unknown
> = (part) => (
  <ToolCard
    icon={Grid2X2Icon}
    kind={savePanelLabel({
      rejected: part.approval?.approved === false,
      done: toneOf(part) === CardTone.Done,
      replace: Boolean(part.args.panel_id),
    })}
    title={part.args.title ?? 'Panel'}
    tone={toneOf(part)}
    meta={part.args.dashboard ? <MetaChip>{part.args.dashboard}</MetaChip> : null}
    actions={
      <ApprovalControls
        part={part}
        description={
          part.args.panel_id
            ? 'Review the change before Ask replaces the panel. The old query is lost.'
            : 'Review the panel before Ask saves it.'
        }
      />
    }
  >
    <Body>
      {toneOf(part) === CardTone.Failed ? <Failure result={part.result} /> : null}
      {part.args.chart ? (
        <p className="text-xs text-muted-foreground">
          {part.args.chart.kind} chart of {part.args.chart.y} by {part.args.chart.x}
          {part.args.chart.series ? `, one series per ${part.args.chart.series}` : ''}
        </p>
      ) : null}
      {part.args.sql ? <SqlWithCopy sql={part.args.sql} /> : null}
    </Body>
  </ToolCard>
)

/** The card of `remove_panel`: the title of the panel that leaves its dashboard. */
export const RemovePanelCard: ToolCallMessagePartComponent<{ panel_id?: string; title?: string }, unknown> = (part) => (
  <ToolCard
    icon={Trash2Icon}
    kind={removePanelLabel({ rejected: part.approval?.approved === false, done: toneOf(part) === CardTone.Done })}
    title={part.args.title ?? 'Panel'}
    tone={toneOf(part)}
    actions={
      <ApprovalControls part={part} description="Review the removal before Ask removes the panel from its dashboard." />
    }
  >
    <Body>
      {toneOf(part) === CardTone.Failed ? <Failure result={part.result} /> : null}
      <p className="text-xs text-muted-foreground">
        The panel leaves its dashboard. A dashboard with no panels is gone.
      </p>
    </Body>
  </ToolCard>
)

export const DescribeDataCard: ToolCallMessagePartComponent<{ database?: string; table?: string }, unknown> = (
  part,
) => {
  const catalog = useMemo(() => describeDataOutputSchema.safeParse(part.result).data, [part.result])
  const title = [part.args.database, part.args.table].filter(Boolean).join('.') || 'Database schema'
  const tone = toneOf(part)
  return (
    <ToolCard
      icon={DatabaseIcon}
      kind="Catalog"
      title={title}
      tone={tone}
      meta={catalog && <MetaChip>{formatCount(catalog.columns.length)} columns</MetaChip>}
    >
      {tone === CardTone.Failed ? (
        <Failure result={part.result} />
      ) : catalog ? (
        <SchemaBrowser output={catalog} />
      ) : part.result !== undefined ? (
        <ToolValue value={part.result} />
      ) : (
        <p>Reading the database schema.</p>
      )}
    </ToolCard>
  )
}

/** Keep remote service names and the exact operation visible before a decision. */
export const FallbackToolCard: ToolCallMessagePartComponent = (part) => {
  const serviceId = connectorForTool(part.toolName)
  const service = serviceId && CONNECTOR_NAMES[serviceId]
  const operation = serviceId ? part.toolName.slice(`connector_${serviceId}_`.length) : part.toolName
  const rejected = part.approval?.approved === false
  const awaiting = !!part.approval && part.approval.approved === undefined && part.result === undefined
  const tone = rejected ? CardTone.Done : awaiting ? CardTone.NeedsApproval : toneOf(part)
  const approvalLabel = rejected
    ? 'Rejected'
    : part.approval?.approved && tone === CardTone.Done
      ? 'Approved'
      : undefined
  const raw = part.argsText || '{}'
  let input = raw
  try {
    input = JSON.stringify(JSON.parse(raw), null, 2)
  } catch {
    /* Keep partial arguments visible while the tool streams. */
  }
  return (
    <ToolCard
      icon={PlugIcon}
      kind={service ?? 'Tool'}
      title={operation}
      tone={tone}
      badge={approvalLabel ? <ToneBadge tone={CardTone.Done} label={approvalLabel} /> : undefined}
      actions={service && awaiting && <ApprovalControls part={part} description={`Allow this action in ${service}?`} />}
    >
      <div className="tool-card-section">
        <span className="tool-card-label">Arguments</span>
        <ToolCode language="json" text={input} />
      </div>
      {rejected ? (
        <p>You rejected this action.</p>
      ) : tone === CardTone.Failed ? (
        <Failure result={part.result} />
      ) : part.result !== undefined ? (
        <div className="tool-card-section">
          <span className="tool-card-label">Result</span>
          <ToolValue value={part.result} />
        </div>
      ) : (
        <p>{awaiting ? 'Waiting for your decision.' : 'Waiting for the result.'}</p>
      )}
    </ToolCard>
  )
}
