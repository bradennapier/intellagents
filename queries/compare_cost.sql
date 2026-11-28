-- @title Compare cost
-- @description Cost in US dollars and requests for each value of a dimension. Only Claude Code sessions with telemetry have a cost.
-- Detail: Cost in US dollars and model requests from Claude Code telemetry (api_request events), for each value of a dimension, split by a second dimension. Only Claude Code sessions with telemetry turned on have a cost, so older sessions and Codex are not in it. Project, branch and agent type come from idb.sessions.
-- @group model project host harness client agent_type ticket git_branch worktree repo day week origin automation
-- @split none model project host harness client agent_type ticket git_branch worktree repo day week origin automation
-- @metric cost_usd requests
-- @param top = 30 | Values to keep (0 = all)
-- @chart hbar x=key y=cost_usd,requests series=key2
SELECT key, key2, requests, cost_usd, input_tokens, output_tokens, cache_read_tokens
FROM (
  SELECT *, dense_rank() OVER (ORDER BY key_total DESC, key) AS key_rank
  FROM (
    SELECT *, sum(toFloat64({metric:Identifier})) OVER (PARTITION BY key) AS key_total
    FROM (
      SELECT arrayJoin(arrayMap(x -> toString(x), arrayFlatten([{group:Identifier}]))) AS key,
        arrayJoin(arrayMap(x -> toString(x), arrayFlatten([{split:Identifier}]))) AS key2,
        count() AS requests, round(sum(d.cost), 4) AS cost_usd, sum(d.input_tokens) AS input_tokens,
        sum(d.output_tokens) AS output_tokens, sum(d.cache_read_tokens) AS cache_read_tokens
      FROM (
        SELECT f.cost AS cost, f.input_tokens AS input_tokens, f.output_tokens AS output_tokens, f.cache_read_tokens AS cache_read_tokens,
          [f.model] AS model, [toString(f.project)] AS project, [f.host] AS host, [toString(f.harness)] AS harness,
          [toString(f.client)] AS client, [f.agent_type] AS agent_type, if(empty(idb_project_tickets(f.project, f.tickets)), [''], idb_project_tickets(f.project, f.tickets)) AS ticket,
          [f.git_branch] AS git_branch, [toString(f.worktree)] AS worktree, [toString(f.repo)] AS repo, [f.origin] AS origin, [f.automation] AS automation,
          [toString(toDate(f.ts, if({tz:String} = '', 'UTC', {tz:String})))] AS day,
          [toString(toMonday(f.ts, if({tz:String} = '', 'UTC', {tz:String})))] AS week,
          [''] AS none
        FROM (
          SELECT o.ts AS ts, o.model AS model, o.host AS host, o.cost AS cost, o.input_tokens AS input_tokens,
            o.output_tokens AS output_tokens, o.cache_read_tokens AS cache_read_tokens,
            s.root_session_id AS root_session_id, s.project AS project, s.harness AS harness, s.client AS client,
            s.repo AS repo, s.worktree AS worktree, s.git_branch AS git_branch, s.tickets AS tickets, s.origin AS origin, s.automation AS automation,
            if(s.session_id = '', '(unknown type)', if(s.session_id = s.root_session_id, '(main session)',
              if(toString(s.agent_type) = '', '(unknown type)', toString(s.agent_type)))) AS agent_type
          FROM (
            SELECT Timestamp AS ts, LogAttributes['session.id'] AS session_id, LogAttributes['model'] AS model,
              ResourceAttributes['host.name'] AS host, toFloat64OrZero(LogAttributes['cost_usd']) AS cost,
              toUInt64OrZero(LogAttributes['input_tokens']) AS input_tokens, toUInt64OrZero(LogAttributes['output_tokens']) AS output_tokens,
              toUInt64OrZero(LogAttributes['cache_read_tokens']) AS cache_read_tokens
            FROM otel.otel_logs
            WHERE ServiceName = 'claude-code' AND LogAttributes['event.name'] = 'api_request'
              AND Timestamp >= toDateTime64({from:DateTime}, 3, 'UTC') AND Timestamp < toDateTime64({to:DateTime}, 3, 'UTC')
          ) AS o
          LEFT JOIN (
            SELECT session_id, root_session_id, project, harness, client, repo, worktree, git_branch, tickets, ifNull(agent_type, '') AS agent_type,
              anyIf(origin, session_id = root_session_id) OVER (PARTITION BY root_session_id) AS origin,
              anyIf(automation, session_id = root_session_id) OVER (PARTITION BY root_session_id) AS automation
            FROM idb.sessions
          ) AS s ON s.session_id = o.session_id
        ) AS f
        WHERE ({project:String} = '' OR f.project = if({project:String} = '(none)', '', {project:String}))
          AND ({host:String} = '' OR f.host = {host:String})
          AND ({harness:String} = '' OR f.harness = {harness:String})
          AND ({client:String} = '' OR f.client = {client:String})
          AND ({model:String} = '' OR f.model = {model:String})
          AND ({ticket:String} = '' OR f.root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(tickets, {ticket:String}) AND notEmpty(idb_project_tickets(project, [{ticket:String}]))))
          AND ({pr:String} = '' OR f.root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(pr_refs, {pr:String})))
          AND ({origin:String} = '' OR f.root_session_id IN (SELECT session_id FROM idb.sessions WHERE session_id = root_session_id AND origin = {origin:String}))
      ) AS d
      GROUP BY key, key2
    )
  )
)
WHERE {top:UInt32} = 0 OR key_rank <= {top:UInt32}
ORDER BY key_rank, toFloat64({metric:Identifier}) DESC, key2
