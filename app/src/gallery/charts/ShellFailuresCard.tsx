/** @packageDocumentation Card 10 shows shell failure causes and prevention scenarios. */
import '../shellFailures.css'
import { barX, defineChart } from '@tanstack/charts'
import { Chart } from '@tanstack/charts/react'
import { scaleBand, scaleLinear } from 'd3-scale'
import { useMemo } from 'react'
import { CardSpan, ChartCard } from '../components/ChartCard'
import { Align, DataTable } from '../components/DataTable'
import { Legend } from '../components/Legend'
import { Segmented } from '../components/Segmented'
import { useCardTransition } from '../components/useCardTransition'
import type { ShellFailureData } from '../shellFailuresData'
import { formatCount, formatPercent } from '../format'
import { PROJECT_COLORS } from '../palette'
import { FailureGroup, type GallerySearch, type GallerySearchPatch } from '../search'

const GROUPS = Object.values(FailureGroup)

/** The URL keys of this card (`gallery/search.ts`), so a link opens the same group, cause and command. */
type FailureSearch = Pick<GallerySearch, 'fail_group' | 'fail_cause' | 'fail_cmd'>

/**
 * Card 10: shell failure causes, the commands of one cause, and prevention scenarios.
 * - The group, cause and command are search params: `fail_group`, `fail_cause`, `fail_cmd`. A value that the data does not hold falls back to the first one.
 */
export function ShellFailuresCard({
  data,
  search,
  onSearch,
}: {
  data: ShellFailureData
  search: FailureSearch
  onSearch: (patch: Pick<GallerySearchPatch, keyof FailureSearch>) => Promise<unknown> | void
}) {
  const [ref, transition] = useCardTransition<HTMLElement>()
  const group: FailureGroup = search.fail_group ?? FailureGroup.All
  const inGroup = (row: { group: string }) => group === FailureGroup.All || row.group === group
  const cause = data.causes.some((row) => inGroup(row) && row.cause === search.fail_cause)
    ? (search.fail_cause ?? '')
    : (data.causes.find(inGroup)?.cause ?? '')
  const head = search.fail_cmd ?? ''
  const causes = useMemo(
    () => data.causes.filter(inGroup).map((r) => ({ ...r, key: `${r.group}: ${r.cause}` })),
    [data.causes, group],
  )
  const commands = data.commands.filter((r) => r.cause === cause && inGroup(r))
  const selected = commands.find((r) => `${r.group}:${r.head}` === head) ?? commands[0]
  const notErrors = data.causes.filter((r) => r.group === FailureGroup.NotErrors).reduce((n, r) => n + r.failures, 0)
  const reduction = data.fixes.reduce((n, r) => n + r.estimated, 0)
  const definition = useMemo(
    () =>
      defineChart({
        marks: [barX(causes, { y: 'key', x: 'failures', color: 'group', radius: { end: 3 }, key: (r) => r.key })],
        scales: {
          x: {
            scale: scaleLinear,
            nice: true,
            grid: true,
            axis: { label: 'Failed command rows', ticks: { format: formatCount } },
          },
          y: {
            scale: scaleBand<string>()
              .domain(causes.map((r) => r.key))
              .padding(0.25),
            axis: {
              ticks: {
                format: (key: string) =>
                  key.replace(`${FailureGroup.NotErrors}: `, '').replace(`${FailureGroup.Claude}: `, 'Claude: '),
              },
            },
          },
        },
        color: { domain: GROUPS.slice(1), range: PROJECT_COLORS },
        margin: { left: 245, right: 20, top: 8, bottom: 44 },
      }),
    [causes],
  )
  const iso = data.isolation
  return (
    <ChartCard
      ref={ref}
      span={CardSpan.full}
      question="Shell command failures by cause"
      takeaway={`${formatCount(data.totalFailed)} of ${formatCount(data.totalRuns)} command rows failed. ${formatPercent(notErrors / data.totalFailed)} were blocks or expected negative results.`}
      insight={{
        text: `Worktree isolation caused ${formatCount(iso.count)} blocks (${formatPercent(iso.count / data.totalFailed)}). The five prevention scenarios cover up to ${formatCount(reduction)} rows (${formatPercent(reduction / data.totalFailed)}). The data does not support an 85% reduction claim.`,
      }}
      legend={
        <Legend
          label="Failure group"
          items={GROUPS.slice(1).map((label, i) => ({ label, color: PROJECT_COLORS[i] ?? PROJECT_COLORS[0] }))}
        />
      }
      controls={
        <Segmented
          legend="Failure group"
          options={GROUPS.map((value) => ({ value, label: value }))}
          value={group}
          onChange={(value) =>
            transition(() =>
              onSearch({
                fail_group: value === FailureGroup.All ? undefined : value,
                fail_cause: undefined,
                fail_cmd: undefined,
              }),
            )
          }
        />
      }
      note={`Interactive session trees, last 90 days. Exported ${data.generated.slice(0, 16).replace('T', ' ')} UTC. Counts refer to parsed command rows. Fix reductions are scenarios, not measured results.`}
      table={
        <>
          <DataTable
            caption="Coarse classification for comparison with the original count"
            rows={Object.entries(data.baseline)}
            rowKey={([name]) => name}
            columns={[
              { header: 'Class', value: ([name]) => name },
              { header: 'Rows', align: Align.num, value: ([, n]) => formatCount(n) },
            ]}
          />
          <DataTable
            caption="All failure causes"
            rows={data.causes}
            rowKey={(r) => `${r.group}:${r.cause}`}
            columns={[
              { header: 'Group and cause', value: (r) => `${r.group}: ${r.cause}` },
              { header: 'Failures', align: Align.num, value: (r) => formatCount(r.failures) },
              { header: 'Share', align: Align.num, value: (r) => formatPercent(r.failures / data.totalFailed) },
            ]}
          />
          <DataTable
            caption="Commands for the selected cause"
            rows={commands}
            rowKey={(r) => `${r.group}:${r.head}`}
            columns={[
              { header: 'Command', value: (r) => `${r.group}: ${r.head}` },
              { header: 'Failures', align: Align.num, value: (r) => formatCount(r.failures) },
              { header: 'All runs of this head', align: Align.num, value: (r) => formatCount(r.runs) },
              { header: 'Failure rate', align: Align.num, value: (r) => formatPercent(r.rate) },
            ]}
          />
          <DataTable
            caption="Sessions with the most isolation blocks"
            rows={iso.sessions}
            rowKey={(r) => r.session}
            columns={[
              { header: 'Session', value: (r) => `${r.project}: ${r.session}` },
              { header: 'Blocks', align: Align.num, value: (r) => formatCount(r.failures) },
            ]}
          />
        </>
      }
    >
      <div
        className="chart-scroll"
        role="region"
        aria-label="Failure causes, scrolls sideways on narrow screens"
        tabIndex={0}
      >
        <div className="chart-frame chart-frame--wide">
          <Chart
            definition={definition}
            height={Math.max(240, causes.length * 26 + 60)}
            ariaLabel="Horizontal bars show failed shell command rows by cause and coding tool. Use the cause selector below to inspect commands and examples."
          />
        </div>
      </div>
      <div className="controls shell-failure-controls">
        <label>
          Cause{' '}
          <select
            className="menu-select"
            aria-label="Failure cause"
            value={cause}
            onChange={(event) => {
              const value = event.target.value
              transition(() => onSearch({ fail_cause: value, fail_cmd: undefined }))
            }}
          >
            {[...new Set(causes.map((r) => r.cause))].map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
        <label>
          Command{' '}
          <select
            className="menu-select"
            aria-label="Failed command"
            value={selected ? `${selected.group}:${selected.head}` : ''}
            onChange={(event) => {
              const value = event.target.value
              transition(() => onSearch({ fail_cmd: value }))
            }}
          >
            {commands.map((r) => (
              <option key={`${r.group}:${r.head}`} value={`${r.group}:${r.head}`}>
                {r.group}: {r.head} · {formatCount(r.failures)} failures · {formatPercent(r.rate)} of all runs
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="note">{data.allFixes.find((fix) => fix.cause === cause)?.action}</p>
      <section aria-label="Example error lines" aria-live="polite">
        <h3>{selected?.head ?? 'No command'}: first error lines</h3>
        <p className="note">
          Up to three distinct cases. Output can be incomplete. A call can contain several programs, so its head may
          differ from the program that failed.
        </p>
        <ul>
          {selected?.examples.map((line, i) => (
            <li key={`${i}:${line}`}>
              <code style={{ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>{line}</code>
            </li>
          ))}
        </ul>
      </section>
      <section aria-label="Top five fixes">
        <h3>Five changes to try</h3>
        <ol>
          {data.fixes.map((fix) => (
            <li key={fix.cause} style={{ marginBlock: '1rem' }}>
              <strong>
                {fix.title} · up to {formatCount(fix.estimated)} fewer failures
              </strong>
              <p>{fix.action}</p>
              <p className="note">
                {formatCount(fix.observed)} observed rows. {fix.assumption}
              </p>
            </li>
          ))}
        </ol>
      </section>
      <details className="disclose">
        <summary>How these counts work</summary>
        {data.method.split(/(?<=\.)\s+/).map((sentence) => (
          <p key={sentence}>{sentence}</p>
        ))}
      </details>
      <details className="disclose">
        <summary>What the worktree blocks show</summary>
        <p>
          {formatCount(iso.subagent)} blocks came from subagents. {formatCount(iso.main)} came from main sessions.{' '}
          {formatCount(iso.reasons['Too complex to verify'] ?? 0)} said the command was too complex to check.
        </p>
        <p>
          {formatCount(iso.estimatedTokens)} estimated tokens in {formatCount(iso.uniqueMessages)} block messages (
          {formatCount(iso.messageBytes)} bytes). This uses characters divided by four, not measured token billing.
        </p>
        <p>
          {formatCount(iso.retryPairs)} identical-command retries followed blocks within ten minutes. Changed commands
          are not counted as retries.
        </p>
        <p>
          {formatCount(iso.sameHeadFollowups)} later calls used the same command head within ten minutes of a block.
          These may include revised retries or unrelated work.
        </p>
        <DataTable
          caption="Exact retries after each block"
          rows={Object.entries(iso.retryHistogram)}
          rowKey={([name]) => name}
          columns={[
            { header: 'Later identical commands', value: ([name]) => name },
            { header: 'Blocks', align: Align.num, value: ([, n]) => formatCount(n) },
          ]}
        />
        <DataTable
          caption="Literal path candidates (categories can overlap)"
          rows={Object.entries(iso.paths)}
          rowKey={([name]) => name}
          columns={[
            { header: 'Path class', value: ([name]) => name },
            { header: 'Blocks', align: Align.num, value: ([, n]) => formatCount(n) },
          ]}
        />
        <DataTable
          caption="Likely operation"
          rows={Object.entries(iso.operations)}
          rowKey={([name]) => name}
          columns={[
            { header: 'Operation', value: ([name]) => name },
            { header: 'Blocks', align: Align.num, value: ([, n]) => formatCount(n) },
          ]}
        />
        <DataTable
          caption="Projects with isolation blocks"
          rows={iso.projects}
          rowKey={(r) => r.project}
          columns={[
            { header: 'Project', value: (r) => r.project },
            { header: 'Blocks', align: Align.num, value: (r) => formatCount(r.failures) },
          ]}
        />
        <p>
          {formatCount(data.attribution.uncertain ?? 0)} Codex rows have uncertain exit attribution. Matching sequential
          results support {formatCount(data.attribution.ordinal ?? 0)} batched assignments.{' '}
          {formatCount(data.attribution.single ?? 0)} have one parsed command and one result.
        </p>
        <p className="note">
          The Mac workflow note says to enter the worktree before starting agents. Literal path checks cannot prove the
          actual target when a path uses a variable or a symbolic link.
        </p>
      </details>
    </ChartCard>
  )
}
