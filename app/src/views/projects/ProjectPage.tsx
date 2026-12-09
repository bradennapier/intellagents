/**
 * One project (spec ai-feature-followups M6): `/project?name=<project>`.
 * - The page shows all time and all origins of the project. It reads no global filter: every saved query gets fixed params ({@link projectPageParams}).
 * - A hidden project and a project that does not exist both show {@link NotFoundView}.
 * - The page shows no cost.
 * @packageDocumentation
 */
import '../trends/fields.css'
import '../../shell/results/results.css'
import '../../shell/table/table.css'
import '../ai-calls/ai-calls.css'
import '../home/home.css'
import './projects.css'
import './project-page.css'
import { useQuery } from '@tanstack/react-query'
import { getRouteApi, Link } from '@tanstack/react-router'
import { ArrowUpRightIcon } from 'lucide-react'
import { useId } from 'react'
import { ProjectKey, type ProjectItem, type ProjectList } from '../../../shared/contract'
import { aiCallKeys, fetchCallHistory, isOwnerOnly } from '../../data/ai-calls'
import { dataKeys, runSavedQuery, useQueryCatalog } from '../../data/client'
import { formatAgo, formatDate, formatNumber, NO_PROJECT_VALUE } from '../../data/format'
import { GlossaryTerm } from '../../data/glossary'
import { projectForParam, projectLabel, repoUrl, useProjectSettings } from '../../data/project-links'
import { Dimension } from '../../data/metrics'
import { Card, StatTile } from '../../shell/Card'
import { ChartForm } from '../../shell/chart/chart-model'
import { QueryChart } from '../../shell/chart/QueryChart'
import { applyFilterPatch, browserTimeZone, FilterOrigin, FilterRange, pickFilters } from '../../shell/filters'
import { ResultTable } from '../../shell/table/ResultTable'
import { NotFoundView, ViewHeader } from '../../shell/View'
import { CallsTable } from '../ai-calls/AiCallsPage'
import { QueryBody, TableTwin, Block } from '../home/HomeParts'
import { SessionResultList } from '../sessions/SessionResult'
import { EditForm } from './ProjectEditForm'
import { ProjectAiSettings } from './ProjectAiSettings'
import { CALLS_SHOWN, projectPageParams, ProjectQuery, projectTotals, SESSIONS_SHOWN } from './project-page-model'
import { ProjectSummary, SummaryPlace } from './ProjectSummary'
import { repoLabel } from './projects-model'

const projectRoute = getRouteApi('/project')

const TILE_LABELS = ['Sessions', 'Prompts', 'Tool calls', 'Fresh tokens', 'First activity', 'Last activity'] as const

/** The chart of "Activity by day": one bar for each day, and a choice of the y column. */
const DAILY_HINT = {
  kind: ChartForm.Bar,
  x: ['day'],
  y: ['sessions', 'prompts', 'tool_calls', 'fresh_tokens', 'tool_errors'],
} as const

const DAILY_COLUMNS = ['day', 'sessions', 'prompts', 'tool_calls', 'tool_errors', 'fresh_tokens'] as const

/**
 * Runs one saved query for the project with the fixed params of {@link projectPageParams}.
 * - The key holds the project and the UTC day, never a filter value.
 * - Returns the fields that {@link QueryBody} reads.
 */
function useProjectQuery(name: string, project: string) {
  const catalog = useQueryCatalog()
  const info = catalog.data?.get(name)
  const result = useQuery({
    queryKey: [...dataKeys.savedQuery(name), 'project-page', project, new Date().toISOString().slice(0, 10)],
    enabled: info !== undefined,
    queryFn: ({ signal }) => {
      if (!info) throw new Error(`The ${name} query is not on this server.`)
      return runSavedQuery(name, projectPageParams(info, project, new Date(), browserTimeZone()), 0, signal)
    },
  })
  return { ...result, missing: catalog.isSuccess && !info, catalogError: catalog.error }
}

/** The repository link of the header. The URL goes through {@link repoUrl}, never straight into `href`. */
function RepoLink({ item }: { item: ProjectItem }) {
  const url = repoUrl(item.effective)
  if (!url) return <p className="pp-repo">No repository detected</p>
  return (
    <p className="pp-repo">
      <a href={url} target="_blank" rel="noreferrer noopener" title={url}>
        {repoLabel(url)}
        <ArrowUpRightIcon aria-hidden />
      </a>
    </p>
  )
}

/** A date tile: the day, and "5 days ago" under it. */
function dateTile(label: string, value: string) {
  return (
    <StatTile
      label={label}
      value={0}
      display={value ? formatDate(value) : 'None'}
      sub={value ? formatAgo(value) : 'No activity yet'}
    />
  )
}

/** The six tiles with no values: the first-load placeholder, at the final height of the tiles, so nothing moves when the totals arrive. */
function TileSkeleton() {
  return (
    <div className="pp-tiles">
      {TILE_LABELS.map((label) => (
        <StatTile key={label} label={label} value={0} display="…" sub={'\u00a0'} />
      ))}
    </div>
  )
}

/** Sessions, prompts, tool calls, fresh tokens, and the first and last activity, from `overview_totals`. */
function Totals({ project }: { project: string }) {
  const state = useProjectQuery(ProjectQuery.Totals, project)
  return (
    <section className="pp-section" aria-labelledby="pp-totals">
      <h2 id="pp-totals">Totals</h2>
      <QueryBody state={state} what="totals" placeholder={<TileSkeleton />}>
        {(data) => {
          const totals = projectTotals(data.rows)
          return (
            <div className="pp-tiles">
              <StatTile label="Sessions" term={GlossaryTerm.Session} value={totals.sessions} />
              <StatTile label="Prompts" value={totals.prompts} />
              <StatTile label="Tool calls" term={GlossaryTerm.ToolCalls} value={totals.toolCalls} />
              <StatTile label="Fresh tokens" term={GlossaryTerm.FreshTokens} value={totals.freshTokens} />
              {dateTile('First activity', totals.firstTs)}
              {dateTile('Last activity', totals.lastTs)}
            </div>
          )
        }}
      </QueryBody>
    </section>
  )
}

/** "Activity by day" from `overview_daily`: a chart, and its table in a disclosure. */
function DailyActivity({ project }: { project: string }) {
  const state = useProjectQuery(ProjectQuery.Daily, project)
  return (
    <section className="pp-section" aria-labelledby="pp-daily">
      <Card title={<h2 id="pp-daily">Activity by day</h2>}>
        <QueryBody state={state} what="activity by day" placeholder={<Block height={300} />}>
          {(data) =>
            data.rows.length ? (
              <>
                <QueryChart result={data} hint={DAILY_HINT} group={Dimension.Project} sortX showSelect />
                <TableTwin>
                  <ResultTable result={data} caption="Activity by day" columns={DAILY_COLUMNS} />
                </TableTwin>
              </>
            ) : (
              <p className="chart-empty">This project has no activity yet.</p>
            )
          }
        </QueryBody>
      </Card>
    </section>
  )
}

/** The 10 newest sessions of the project, and a link to the Sessions list for all of them. */
function NewestSessions({ item }: { item: ProjectItem }) {
  const state = useProjectQuery(ProjectQuery.Sessions, item.project)
  const project = item.project === ProjectKey.None ? NO_PROJECT_VALUE : item.project
  return (
    <section className="pp-section" aria-labelledby="pp-sessions">
      <div className="pp-section-head">
        <h2 id="pp-sessions">Newest sessions</h2>
        <Link
          to="/sessions"
          search={(previous) =>
            applyFilterPatch(pickFilters(previous), {
              project,
              range: FilterRange.All,
              origin: FilterOrigin.All,
            }) as never
          }
        >
          All {formatNumber(item.sessions)} {item.sessions === 1 ? 'session' : 'sessions'}
        </Link>
      </div>
      <QueryBody state={state} what="sessions" placeholder={<Block height={240} />}>
        {(data) =>
          data.rows.length ? (
            <SessionResultList
              rows={data.rows.slice(0, SESSIONS_SHOWN)}
              label={`The newest sessions of this project`}
              showOrigin
            />
          ) : (
            <p className="chart-empty">This project has no session yet.</p>
          )
        }
      </QueryBody>
    </section>
  )
}

/** The 20 newest AI calls of the project. For an owner only: another account sees no section. */
function ProjectCalls({ project }: { project: string }) {
  const { labelFor } = useProjectSettings()
  const captionId = useId()
  const calls = useQuery({
    queryKey: [...aiCallKeys.all, 'project', project],
    queryFn: ({ signal }) => fetchCallHistory({ feature: '', status: '', project, before: '' }, signal),
    retry: false,
  })
  if (isOwnerOnly(calls.error)) return null
  return (
    <section className="pp-section" aria-labelledby="pp-calls">
      <h2 id="pp-calls">Newest AI calls</h2>
      {calls.error ? (
        <p role="alert" className="view-alert">
          The AI calls did not load. {calls.error.message}
        </p>
      ) : !calls.data ? (
        <Block height={120} />
      ) : calls.data.calls.length === 0 ? (
        <p className="chart-empty">No AI call used this project yet.</p>
      ) : (
        <CallsTable
          rows={calls.data.calls.slice(0, CALLS_SHOWN)}
          labelFor={labelFor}
          captionId={captionId}
          caption="The newest AI calls of this project"
        />
      )}
    </section>
  )
}

/**
 * The settings of the project on the page, not in a dialog: the ticket form and the AI settings.
 * - The ticket form shows only to an owner: the server refuses its save from another account. The AI settings show their values to each account.
 */
function Settings({ item, list }: { item: ProjectItem; list: ProjectList }) {
  return (
    <section className="pp-section pp-settings" aria-labelledby="pp-settings">
      <h2 id="pp-settings">Settings</h2>
      {list.canChange === true ? (
        <EditForm
          key={JSON.stringify([item.alias, item.repo_url, item.ticket_prefixes, item.ticket_url])}
          item={item}
          defaults={list.defaults}
        />
      ) : null}
      <ProjectAiSettings project={item.project} ai={item.ai} />
    </section>
  )
}

function ProjectView({ item, list }: { item: ProjectItem; list: ProjectList }) {
  const label = projectLabel(item.project, item.alias ?? '')
  return (
    <div className="view project-page">
      <ViewHeader title={label.text} filters={false} intro="Everything about this project, for all time.">
        {label.title ? <p className="pp-name">Project name: {label.title}</p> : null}
        <RepoLink item={item} />
        <p className="pp-back">
          <Link to="/projects">All projects</Link>
        </p>
      </ViewHeader>
      <ProjectSummary item={item} place={SummaryPlace.Page} />
      <Totals project={item.project} />
      <DailyActivity project={item.project} />
      <NewestSessions item={item} />
      <Settings item={item} list={list} />
      {list.canChange === true && item.project !== ProjectKey.None ? <ProjectCalls project={item.project} /> : null}
    </div>
  )
}

/**
 * The project page. It finds its project in `GET /api/ai/projects`: a name that is not in the list, and a hidden project, show the same {@link NotFoundView}.
 */
export function ProjectPage() {
  const { name } = projectRoute.useSearch()
  const projects = useProjectSettings()
  if (name === undefined || name === '') return <NotFoundView />
  if (projects.error)
    return (
      <div className="view">
        <ViewHeader title="Project" filters={false}>
          <p role="alert" className="view-alert">
            The project did not load. {projects.error.message}
          </p>
        </ViewHeader>
      </div>
    )
  if (!projects.data)
    return (
      <div className="view">
        <ViewHeader title="Project" filters={false} />
        <Block height={240} />
      </div>
    )
  const item = projectForParam(projects.data, name)
  return item ? <ProjectView item={item} list={projects.data} /> : <NotFoundView />
}
