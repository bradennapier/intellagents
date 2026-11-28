-- @title Compare activity
-- @description Sessions, prompts, tool calls, tool errors and subagents for each value of a dimension. You can split each bar by a second dimension.
-- Detail: Sessions, prompts, tool calls, tool errors and subagents for each value of a dimension, split by a second dimension. Keeps the values with the most of the chosen metric (top = 0 keeps all). Agent types and subagents come from idb.sessions; "(main session)" is the top-level session. Tool results take the tool name of their call.
-- @group project model harness host client agent_type tool ticket git_branch worktree repo day week origin automation
-- @split none project model harness host client agent_type tool ticket git_branch worktree repo day week origin automation
-- @metric sessions prompts tool_calls tool_errors subagents
-- @param top = 30 | Values to keep (0 = all)
-- @chart hbar x=key y=sessions,prompts,tool_calls,tool_errors,subagents series=key2
-- Each dimension is an Array(String) column so that ticket (several per part) and the others group the same way. arrayFlatten([...]) + toString also accept the 0 that idb doctor puts in place of an identifier.
SELECT key, key2, sessions, prompts, tool_calls, tool_errors, subagents
FROM (
  SELECT *, dense_rank() OVER (ORDER BY key_total DESC, key) AS key_rank
  FROM (
    SELECT *, sum(toFloat64({metric:Identifier})) OVER (PARTITION BY key) AS key_total
    FROM (
      SELECT arrayJoin(arrayMap(x -> toString(x), arrayFlatten([{group:Identifier}]))) AS key,
        arrayJoin(arrayMap(x -> toString(x), arrayFlatten([{split:Identifier}]))) AS key2,
        uniqExact(root_session_id) AS sessions,
        uniqExactIf(part_uid, role = 'user' AND part_type = 'text') AS prompts,
        uniqExactIf(part_uid, part_type = 'tool_call') AS tool_calls,
        uniqExactIf(part_uid, part_type = 'tool_result' AND is_error = 1) AS tool_errors,
        uniqExactIf(session_id, is_subagent) AS subagents
      FROM (
        SELECT f.root_session_id AS root_session_id, f.session_id AS session_id, f.part_uid AS part_uid, f.role AS role,
          f.part_type AS part_type, f.is_error AS is_error, f.session_id != f.root_session_id AS is_subagent,
          [toString(f.project)] AS project, [toString(f.model)] AS model, [toString(f.harness)] AS harness,
          [toString(f.host)] AS host, [toString(f.client)] AS client, [f.agent_type] AS agent_type, [toString(f.tool)] AS tool,
          if(empty(idb_project_tickets(f.project, f.tickets)), [''], idb_project_tickets(f.project, f.tickets)) AS ticket, [f.git_branch] AS git_branch, [toString(f.worktree)] AS worktree,
          [toString(f.repo)] AS repo, [f.origin] AS origin, [f.automation] AS automation,
          [toString(toDate(f.ts, if({tz:String} = '', 'UTC', {tz:String})))] AS day,
          [toString(toMonday(f.ts, if({tz:String} = '', 'UTC', {tz:String})))] AS week,
          [''] AS none
        FROM (
          SELECT p.ts AS ts, p.root_session_id AS root_session_id, p.session_id AS session_id, p.part_uid AS part_uid,
            p.role AS role, p.part_type AS part_type, p.is_error AS is_error, p.project AS project, p.host AS host,
            p.harness AS harness, p.client AS client, p.tickets AS tickets, p.git_branch AS git_branch, p.worktree AS worktree, p.repo AS repo,
            if(p.model = '', m.last_model, p.model) AS model,
            if(p.part_type = 'tool_result', c.call_tool, toString(p.tool_name)) AS tool,
            if(s.agent_type = '', '(unknown type)', s.agent_type) AS agent_type, s.origin AS origin, s.automation AS automation
          FROM idb.parts AS p FINAL
          LEFT JOIN (SELECT session_id, argMax(model, ts) AS last_model FROM idb.parts WHERE model != '' GROUP BY session_id) AS m
            ON m.session_id = p.session_id
          LEFT JOIN (
            SELECT session_id, tool_call_id, any(toString(tool_name)) AS call_tool
            FROM idb.parts
            WHERE part_type = 'tool_call' AND tool_call_id != '' AND ts >= toDateTime64({from:DateTime}, 3, 'UTC') - INTERVAL 1 DAY
            GROUP BY session_id, tool_call_id
          ) AS c ON c.session_id = p.session_id AND c.tool_call_id = p.tool_call_id
          LEFT JOIN (
            SELECT session_id,
              if(session_id = root_session_id, '(main session)', if(ifNull(toString(agent_type), '') = '', '(unknown type)', toString(agent_type))) AS agent_type,
              anyIf(origin, session_id = root_session_id) OVER (PARTITION BY root_session_id) AS origin,
              anyIf(automation, session_id = root_session_id) OVER (PARTITION BY root_session_id) AS automation
            FROM idb.sessions
          ) AS s ON s.session_id = p.session_id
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
      )
      GROUP BY key, key2
    )
  )
)
WHERE {top:UInt32} = 0 OR key_rank <= {top:UInt32}
ORDER BY key_rank, toFloat64({metric:Identifier}) DESC, key2
