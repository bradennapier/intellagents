import { getRouteApi, Link } from '@tanstack/react-router'
import { ArrowUpRightIcon } from 'lucide-react'
import { Fragment, useId, useRef } from 'react'
import { type ProjectHost, type ProjectItem, ProjectKey, type ProjectList } from '../../../shared/contract'
import { formatAgo, formatNumber, formatTime, NO_PROJECT_VALUE } from '../../data/format'
import { projectLabel, projectParam, repoUrl } from '../../data/project-links'
import { programName } from '../../shell/agents/agent-line-model'
import { HarnessMark } from '../../shell/agents/AgentMarks'
import { applyFilterPatch, FilterOrigin, FilterRange, pickFilters } from '../../shell/filters'
import { scopedTransition } from '../../shell/motion'
import { EmptyValue } from '../../shell/results/EmptyValue'
import { ariaSort, SortHeader } from '../../shell/table/ResultTable'
import { SortDirection } from '../../shell/table/table-model'
import { CopyButton } from './CopyButton'
import { ProjectSummary, SummaryPlace } from './ProjectSummary'
import { noFolderText, repoLabel, RepoSource, repoSource, sortProjects, splitFolder } from './projects-model'
import { ProjectSort } from './search'

const projectsRoute = getRouteApi('/projects')
const ANIMATED_PROJECTS_MAX = 40

/** The text of each sort key, for the select and the caption. */
const SORT_TEXT: Readonly<Record<ProjectSort, string>> = {
  [ProjectSort.LastActivity]: 'Last activity',
  [ProjectSort.Sessions]: 'Sessions',
  [ProjectSort.Worktrees]: 'Worktrees',
  [ProjectSort.Branches]: 'Branches',
  [ProjectSort.Name]: 'Name',
}

/** The number columns of the body, in order. Each one sorts the list from its header, largest first. */
const STAT_COLUMNS = [
  { sort: ProjectSort.Sessions, text: 'Sessions' },
  { sort: ProjectSort.LastActivity, text: 'Last activity' },
  { sort: ProjectSort.Worktrees, text: 'Worktrees' },
  { sort: ProjectSort.Branches, text: 'Branches' },
] as const

/** A URL with a line break chance after each `/`, so it wraps between path parts and never inside one. Text only: no HTML from the value. */
function slashBreaks(url: string) {
  return url.split(/(?<=\/)/).map((part, index) => (
    <Fragment key={index}>
      <span>{part}</span>
      <wbr />
    </Fragment>
  ))
}

/** "12 sessions". */
const sessionsText = (count: number): string => `${formatNumber(count)} ${count === 1 ? 'session' : 'sessions'}`

/** A time as "2 days ago", with the full time in `title`, or the empty value. */
function Ago({ value }: { value: string }) {
  if (!value) return <EmptyValue />
  return (
    <time dateTime={value} title={formatTime(value)}>
      {formatAgo(value)}
    </time>
  )
}

/** The count link to the Sessions list of a project: every origin and all time, the set that the count describes (review F2). */
function SessionsLink({ item }: { item: ProjectItem }) {
  const project = item.project === ProjectKey.None ? NO_PROJECT_VALUE : item.project
  return (
    <Link
      className="pj-sessions-link"
      to="/sessions"
      search={(previous) =>
        applyFilterPatch(pickFilters(previous), { project, range: FilterRange.All, origin: FilterOrigin.All }) as never
      }
      aria-label={`${sessionsText(item.sessions)} of ${projectLabel(item.project, item.alias ?? '').text}`}
    >
      {formatNumber(item.sessions)}
    </Link>
  )
}

/** The repository line under the title: the link through {@link repoUrl} with "detected" or "set", or "No repository detected". */
function RepoLine({ item }: { item: ProjectItem }) {
  const url = repoUrl(item.effective)
  const source = repoSource(item)
  if (!url || source === RepoSource.None) return <p className="pj-repo pj-repo-none">No repository detected</p>
  return (
    <p className="pj-repo">
      <a href={url} target="_blank" rel="noreferrer noopener" title={url}>
        <span className="pj-repo-text">{repoLabel(url)}</span>
        <ArrowUpRightIcon aria-hidden className="pj-repo-arrow" />
      </a>
      <span className="pj-mark">{source === RepoSource.Set ? 'set' : 'detected'}</span>
    </p>
  )
}

/**
 * One machine line of "Hosts and folders": host, folder, sessions, last activity. The four parts are columns of a subgrid, so they align across the lines.
 * - The folder cuts in the middle: the head takes the ellipsis, the last path part stays whole (modern-web-guidance "single-line-overflow"). The full path is in `title` and in the copy button.
 */
function HostLine({ host, project }: { host: ProjectHost; project: string }) {
  const empty = noFolderText(host, project)
  const { head, tail } = splitFolder(host.folder)
  return (
    <li>
      <span className="pj-host">{host.host}</span>
      {empty ? (
        <span className="pj-folder-none">{empty}</span>
      ) : (
        <span className="pj-folder">
          <span className="pj-folder-path mono" title={host.folder}>
            {head ? <span className="pj-folder-head">{head}</span> : null}
            <span className="pj-folder-tail">{tail}</span>
          </span>
          <CopyButton text={host.folder} label={`Copy the folder on ${host.host}`} />
        </span>
      )}
      <span className="pj-host-num">{sessionsText(host.sessions)}</span>
      <span className="pj-host-num">
        <Ago value={host.last_ts} />
      </span>
    </li>
  )
}

/** The footer band of a project (spec v03 item 5): Hosts and folders, Agents, Ticket prefixes, Ticket link. */
function ProjectFooter({ item }: { item: ProjectItem }) {
  const hosts = item.hosts ?? []
  const agents = item.agents ?? []
  return (
    <dl className="results-props pj-props">
      <div className="results-prop pj-hosts-cell">
        <dt>Hosts and folders</dt>
        <dd>
          {hosts.length === 0 ? (
            <EmptyValue />
          ) : (
            <ul className="pj-hosts">
              {hosts.map((host) => (
                <HostLine key={host.host} host={host} project={item.project} />
              ))}
            </ul>
          )}
        </dd>
      </div>
      <div className="results-prop">
        <dt>Agents</dt>
        <dd className="pj-agents">
          {agents.length === 0 ? (
            <EmptyValue />
          ) : (
            agents.map((agent) => (
              <span key={agent.harness} className="pj-agent">
                <HarnessMark harness={agent.harness} model={agent.model} />
                <span>{programName(agent.harness)}</span>
                <span className="pj-agent-count">{formatNumber(agent.sessions)}</span>
              </span>
            ))
          )}
        </dd>
      </div>
      <div className="results-prop">
        <dt>Ticket prefixes</dt>
        <dd>
          {item.effective.ticket_prefixes.length === 0 ? (
            <EmptyValue />
          ) : (
            item.effective.ticket_prefixes.map((prefix) => (
              <span key={prefix} className="chip">
                {prefix}
              </span>
            ))
          )}
          {item.ticket_prefixes.length === 0 ? <span className="pj-mark">default</span> : null}
        </dd>
      </div>
      <div className="results-prop">
        <dt>Ticket link</dt>
        <dd>
          {item.ticket_url ? (
            <span className="pj-template" title={item.ticket_url}>
              {slashBreaks(item.ticket_url)}
            </span>
          ) : (
            <span className="pj-mark">default</span>
          )}
        </dd>
      </div>
    </dl>
  )
}

/** The value of a number column, as text. */
function statValue(item: ProjectItem, sort: ProjectSort): number {
  if (sort === ProjectSort.Sessions) return item.sessions
  if (sort === ProjectSort.Worktrees) return item.worktrees ?? 0
  return item.branches ?? 0
}

/**
 * One project: a `<tbody>` with a body row (title, repository, numbers, "Edit") and a footer row (the band of property cells).
 * - The row header takes its name from the title alone (`aria-labelledby`), so a screen reader says the project name before each number.
 * - On a phone the numbers show as label and value pairs under the repository (`.results-phone-stats`).
 */
function ProjectItemRows({ item, onEdit }: { item: ProjectItem; onEdit: (project: string) => void }) {
  const titleId = useId()
  const label = projectLabel(item.project, item.alias ?? '')
  const name = label.text
  return (
    <tbody className="results-item">
      <tr className="results-body">
        <th scope="row" className="results-main" aria-labelledby={titleId}>
          <div
            id={titleId}
            className="results-title pj-name"
            {...(item.project === ProjectKey.None ? { 'data-none': '' } : {})}
            title={label.title ?? name}
          >
            <Link to="/project" search={{ name: projectParam(item.project) } as never}>
              {name}
            </Link>
          </div>
          <RepoLine item={item} />
          <ProjectSummary item={item} place={SummaryPlace.Row} />
          <dl className="results-phone-stats">
            <div>
              <dt>Sessions</dt>
              <dd>
                <SessionsLink item={item} />
              </dd>
            </div>
            <div>
              <dt>Last activity</dt>
              <dd>
                <Ago value={item.last_ts} />
              </dd>
            </div>
            <div>
              <dt>Worktrees</dt>
              <dd>{formatNumber(item.worktrees ?? 0)}</dd>
            </div>
            <div>
              <dt>Branches</dt>
              <dd>{formatNumber(item.branches ?? 0)}</dd>
            </div>
          </dl>
        </th>
        {STAT_COLUMNS.map((column) => {
          if (column.sort === ProjectSort.LastActivity)
            return (
              <td key={column.sort} className="results-stat pj-stat-when">
                <Ago value={item.last_ts} />
              </td>
            )
          const value = statValue(item, column.sort)
          return (
            <td key={column.sort} className="results-stat" {...(value === 0 ? { 'data-zero': '' } : {})}>
              {column.sort === ProjectSort.Sessions ? <SessionsLink item={item} /> : formatNumber(value)}
            </td>
          )
        })}
        <td className="pj-action">
          <button
            type="button"
            className="text-button"
            aria-haspopup="dialog"
            aria-label={`Edit ${name}`}
            data-edit-project={item.project}
            onClick={() => onEdit(item.project)}
          >
            Edit
          </button>
        </td>
      </tr>
      <tr className="results-foot">
        <td colSpan={STAT_COLUMNS.length + 2}>
          <ProjectFooter item={item} />
        </td>
      </tr>
    </tbody>
  )
}

/**
 * The Projects list in the result list form of the Sessions list (spec v03, v05; shared rules in `shell/results/results.css`).
 * - The tool line gives the count and "Sort by". The sort is in the URL (`?sort=`, `views/projects/search.ts`). The number headers sort too, with `aria-sort` (modern-web-guidance "sortable-table").
 * - Every link to a stored URL goes through {@link repoUrl}. Names, folders and URLs render as text.
 * - Hidden projects are not in this list. Settings lists them (`views/settings/ProjectVisibility.tsx`).
 */
export function ProjectsList({ list, onEdit }: { list: ProjectList; onEdit: (project: string) => void }) {
  const { sort = ProjectSort.LastActivity } = projectsRoute.useSearch()
  const navigate = projectsRoute.useNavigate()
  const captionId = useId()
  const tableRef = useRef<HTMLTableElement>(null)
  const sortChange = useRef(0)
  const items = sortProjects(
    list.projects.filter((item) => !item.hidden),
    sort,
  )
  const count = items.length
  const sortTo = (next: ProjectSort) => {
    const intent = ++sortChange.current
    const table = tableRef.current
    const update = () => {
      if (table && (!table.isConnected || sortChange.current !== intent)) return
      return navigate({
        search: (previous) => ({ ...previous, sort: next === ProjectSort.LastActivity ? undefined : next }),
        replace: true,
        resetScroll: false,
        viewTransition: false,
      })
    }
    if (
      next === sort ||
      count > ANIMATED_PROJECTS_MAX ||
      !table?.startViewTransition ||
      matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      table?.removeAttribute('data-sorting')
      void update()
      return
    }
    table.setAttribute('data-sorting', '')
    const transition = scopedTransition(table, update)
    void transition?.finished.then(() => {
      if (sortChange.current === intent) table.removeAttribute('data-sorting')
    })
  }
  return (
    <>
      <div className="results-tools">
        <span className="results-count">
          <strong>
            {formatNumber(count)} {count === 1 ? 'project' : 'projects'}
          </strong>
        </span>
        <label className="results-sort">
          <span>Sort by</span>
          <select
            className="menu-select"
            value={sort}
            onChange={(event) => {
              const next = Object.values(ProjectSort).find((key) => key === event.target.value)
              if (next) sortTo(next)
            }}
          >
            {Object.values(ProjectSort).map((key) => (
              <option key={key} value={key}>
                {SORT_TEXT[key]}
              </option>
            ))}
          </select>
        </label>
      </div>
      {count === 0 ? (
        <p className="projects-empty">No projects yet. A project shows here after its first session.</p>
      ) : (
        <div className="results-list pj-list">
          <table ref={tableRef} aria-labelledby={captionId}>
            <caption id={captionId} className="visually-hidden">
              Projects, sorted by {SORT_TEXT[sort].toLowerCase()}
            </caption>
            <thead>
              <tr>
                <th scope="col" className="results-main">
                  Project
                </th>
                {STAT_COLUMNS.map((column) => {
                  const active = column.sort === sort
                  return (
                    <th
                      key={column.sort}
                      scope="col"
                      className="num results-stat"
                      {...(active ? { 'aria-sort': ariaSort(SortDirection.Descending) } : {})}
                    >
                      <SortHeader
                        text={column.text}
                        direction={active ? SortDirection.Descending : null}
                        onSort={() => sortTo(column.sort)}
                      />
                    </th>
                  )
                })}
                <th scope="col" className="pj-action">
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            {items.map((item) => (
              <ProjectItemRows key={item.project} item={item} onEdit={onEdit} />
            ))}
          </table>
        </div>
      )}
    </>
  )
}
