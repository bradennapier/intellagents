-- @title Compare shell commands
-- @description Shell commands and failures for each value of a dimension. A pipeline counts once, under its main program.
-- Detail: Shell commands and failures for each value of a dimension, split by a second dimension. A pipeline counts once, under its main program (git status, pnpm test). Keeps the values with the most of the chosen metric (top = 0 keeps all). Agent types come from idb.sessions. This query reads every tool result, so it takes a few seconds for long time ranges.
-- @group program project host harness client agent_type tool ticket git_branch worktree repo day week origin automation
-- @split none program project host harness client agent_type tool ticket git_branch worktree repo day week origin automation
-- @metric commands failed
-- @param top = 30 | Values to keep (0 = all)
-- @chart hbar x=key y=commands,failed series=key2
SELECT key, key2, commands, failed, fail_rate, median_ms, sessions
FROM (
  SELECT *, dense_rank() OVER (ORDER BY key_total DESC, key) AS key_rank
  FROM (
    SELECT *, sum(toFloat64({metric:Identifier})) OVER (PARTITION BY key) AS key_total
    FROM (
      SELECT arrayJoin(arrayMap(x -> toString(x), arrayFlatten([{group:Identifier}]))) AS key,
        arrayJoin(arrayMap(x -> toString(x), arrayFlatten([{split:Identifier}]))) AS key2,
        count() AS commands, countIf(d.failed = 1) AS failed, if(commands = 0, 0, failed / commands) AS fail_rate,
        quantileExact(0.5)(d.duration_ms) AS median_ms, uniqExact(d.root_session_id) AS sessions
      FROM (
        SELECT f.failed AS failed, f.duration_ms AS duration_ms, f.root_session_id AS root_session_id,
          [f.head] AS program, [toString(f.project)] AS project, [toString(f.host)] AS host, [toString(f.harness)] AS harness,
          [toString(f.client)] AS client, [f.agent_type] AS agent_type, [toString(f.tool_name)] AS tool,
          if(empty(idb_project_tickets(f.project, f.tickets)), [''], idb_project_tickets(f.project, f.tickets)) AS ticket, [f.git_branch] AS git_branch, [toString(f.worktree)] AS worktree,
          [toString(f.repo)] AS repo, [f.origin] AS origin, [f.automation] AS automation,
          [toString(toDate(f.ts, if({tz:String} = '', 'UTC', {tz:String})))] AS day,
          [toString(toMonday(f.ts, if({tz:String} = '', 'UTC', {tz:String})))] AS week,
          [''] AS none
        FROM (
          SELECT c.ts AS ts, c.root_session_id AS root_session_id, c.head AS head, c.failed AS failed, c.duration_ms AS duration_ms,
            c.project AS project, c.host AS host, c.harness AS harness, c.client AS client, c.tool_name AS tool_name,
            c.tickets AS tickets, c.git_branch AS git_branch, c.worktree AS worktree, c.repo AS repo,
            if(s.agent_type = '', '(unknown type)', s.agent_type) AS agent_type, s.origin AS origin, s.automation AS automation
          FROM idb.shell_commands AS c
          LEFT JOIN (
            SELECT session_id,
              if(session_id = root_session_id, '(main session)', if(ifNull(toString(agent_type), '') = '', '(unknown type)', toString(agent_type))) AS agent_type,
              anyIf(origin, session_id = root_session_id) OVER (PARTITION BY root_session_id) AS origin,
              anyIf(automation, session_id = root_session_id) OVER (PARTITION BY root_session_id) AS automation
            FROM idb.sessions
          ) AS s ON s.session_id = c.session_id
          WHERE c.ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND c.ts < toDateTime64({to:DateTime}, 3, 'UTC')
            AND ({project:String} = '' OR c.project = if({project:String} = '(none)', '', {project:String}))
            AND ({host:String} = '' OR c.host = {host:String})
            AND ({harness:String} = '' OR c.harness = {harness:String})
            AND ({client:String} = '' OR c.client = {client:String})
            AND ({ticket:String} = '' OR c.root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(tickets, {ticket:String}) AND notEmpty(idb_project_tickets(project, [{ticket:String}]))))
            AND ({pr:String} = '' OR c.root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(pr_refs, {pr:String})))
            AND ({origin:String} = '' OR c.root_session_id IN (SELECT session_id FROM idb.sessions WHERE session_id = root_session_id AND origin = {origin:String}))
        ) AS f
      ) AS d
      GROUP BY key, key2
    )
  )
)
WHERE {top:UInt32} = 0 OR key_rank <= {top:UInt32}
ORDER BY key_rank, toFloat64({metric:Identifier}) DESC, key2
