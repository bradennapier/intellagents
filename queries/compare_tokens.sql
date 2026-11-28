-- @title Compare tokens
-- @description Requests and tokens by type for each value of a dimension. You can split each bar by a second dimension.
-- Detail: Model requests and the four token parts (uncached input, cache writes, cache reads, output) for each value of a dimension, split by a second dimension. Keeps the values with the most of the chosen metric (top = 0 keeps all). token_parts (the four parts together) only orders the stacked bars; fresh_tokens = uncached input + cache writes + output. avg_context_tokens = (input + cache reads + cache writes) / requests. The ticket comes from the branch and worktree of each request. Agent types and origin come from idb.sessions.
-- @group project model harness host client agent_type ticket git_branch worktree repo day week origin automation
-- @split none project model harness host client agent_type ticket git_branch worktree repo day week origin automation
-- @metric token_parts fresh_tokens input_tokens cache_write_tokens cache_read_tokens output_tokens requests avg_context_tokens
-- @param top = 30 | Values to keep (0 = all)
-- @chart hbar x=key y=input_tokens,cache_write_tokens,cache_read_tokens,output_tokens,fresh_tokens,requests,avg_context_tokens series=key2
-- Each dimension is an Array(String) column so that every dimension groups the same way. arrayFlatten([...]) + toString also accept the 0 that idb doctor puts in place of an identifier.
SELECT key, key2, input_tokens, cache_write_tokens, cache_read_tokens, output_tokens, requests, avg_context_tokens, fresh_tokens, token_parts
FROM (
  SELECT *, dense_rank() OVER (ORDER BY key_total DESC, key) AS key_rank
  FROM (
    SELECT *, sum(toFloat64({metric:Identifier})) OVER (PARTITION BY key) AS key_total
    FROM (
      SELECT arrayJoin(arrayMap(x -> toString(x), arrayFlatten([{group:Identifier}]))) AS key,
        arrayJoin(arrayMap(x -> toString(x), arrayFlatten([{split:Identifier}]))) AS key2,
        count() AS requests, sum(d.input_tokens) AS input_tokens, sum(d.output_tokens) AS output_tokens,
        sum(d.cache_read_tokens) AS cache_read_tokens, sum(d.cache_write_tokens) AS cache_write_tokens,
        input_tokens + cache_write_tokens + output_tokens AS fresh_tokens,
        input_tokens + cache_write_tokens + cache_read_tokens + output_tokens AS token_parts,
        round((input_tokens + cache_read_tokens + cache_write_tokens) / requests) AS avg_context_tokens
      FROM (
        SELECT f.input_tokens AS input_tokens, f.output_tokens AS output_tokens, f.cache_read_tokens AS cache_read_tokens,
          f.cache_write_tokens AS cache_write_tokens,
          [toString(f.project)] AS project, [toString(f.model)] AS model, [toString(f.harness)] AS harness,
          [toString(f.host)] AS host, [toString(f.client)] AS client, [f.agent_type] AS agent_type,
          if(empty(idb_project_tickets(f.project, f.tickets)), [''], idb_project_tickets(f.project, f.tickets)) AS ticket, [f.git_branch] AS git_branch, [toString(f.worktree)] AS worktree,
          [toString(f.repo)] AS repo, [f.origin] AS origin, [f.automation] AS automation,
          [toString(toDate(f.ts, if({tz:String} = '', 'UTC', {tz:String})))] AS day,
          [toString(toMonday(f.ts, if({tz:String} = '', 'UTC', {tz:String})))] AS week,
          [''] AS none
        FROM (
          SELECT u.ts AS ts, u.root_session_id AS root_session_id, u.project AS project, u.model AS model, u.harness AS harness,
            u.host AS host, u.client AS client, x.repo AS repo, x.worktree AS worktree, x.git_branch AS git_branch,
            idb_tickets(upper(concat(x.git_branch, ' ', toString(x.worktree)))) AS tickets,
            if(s.agent_type = '', '(unknown type)', s.agent_type) AS agent_type, s.origin AS origin, s.automation AS automation,
            u.input_tokens AS input_tokens, u.output_tokens AS output_tokens, u.cache_read_tokens AS cache_read_tokens,
            u.cache_write_tokens AS cache_write_tokens
          FROM idb.usage_unique AS u
          LEFT JOIN (SELECT session_id, request_uid, repo, worktree, git_branch FROM idb.usage FINAL) AS x
            ON x.session_id = u.session_id AND x.request_uid = u.request_uid
          LEFT JOIN (
            SELECT session_id,
              if(session_id = root_session_id, '(main session)', if(ifNull(toString(agent_type), '') = '', '(unknown type)', toString(agent_type))) AS agent_type,
              anyIf(origin, session_id = root_session_id) OVER (PARTITION BY root_session_id) AS origin,
              anyIf(automation, session_id = root_session_id) OVER (PARTITION BY root_session_id) AS automation
            FROM idb.sessions
          ) AS s ON s.session_id = u.session_id
        ) AS f
        WHERE f.ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND f.ts < toDateTime64({to:DateTime}, 3, 'UTC')
          AND ({project:String} = '' OR f.project = if({project:String} = '(none)', '', {project:String}))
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
