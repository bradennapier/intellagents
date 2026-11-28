-- @title Explain a selection
-- @description The session trees, tools, shell programs and subagent types for one value of a dimension in the time range.
-- Detail: Uses the application title when available. What happened in one slice: the session trees that have a part with the given dimension value in the time range (and the filters). Sections: session (every tree in the slice, with its first prompt, the four token parts, requests, average context and outlier flags against the 95th percentile of all trees in the range; the page ranks them and groups the first prompts), tool (top tool calls), program (top shell programs of Bash calls) and agent_type (top subagent types). Tokens are whole-tree totals. For the program dimension, only Bash commands that contain the first word of the value are parsed, because no other command can match. Agent types come from idb.agents (the source of idb.sessions.agent_type); origin and automation use idb_session_origin and the same first-prompt rule as idb.sessions.
-- @group project model harness host client agent_type tool program ticket git_branch worktree repo day week origin automation
-- @param value = | Dimension value ('' = empty value)
WITH
auto AS (
  SELECT session_id, if(startsWith(argMin(text, ts), 'Review this change for security vulnerabilities'), 'security-review', 'script') AS automation
  FROM idb.parts
  WHERE role = 'user' AND part_type = 'text' AND idb_session_origin(client) = 'automated'
  GROUP BY session_id
),
nodes AS (
  SELECT session_id, root_session_id,
    if(session_id = root_session_id, '(main session)', if(toString(agent_type) = '', '(unknown type)', toString(agent_type))) AS agent_type
  FROM idb.agents FINAL
),
slice AS (
  SELECT DISTINCT d.root_session_id
  FROM (
    SELECT p.root_session_id AS root_session_id,
      [toString(p.project)] AS project, [toString(p.model)] AS model, [toString(p.harness)] AS harness, [toString(p.host)] AS host,
      [toString(p.client)] AS client, [if(n.agent_type = '', '(unknown type)', n.agent_type)] AS agent_type, [toString(p.tool_name)] AS tool,
      [if(p.tool_name IN ('Bash', 'Monitor') AND position(p.tool_input, splitByChar(' ', {value:String})[1]) > 0,
          idb_shell_primary(idb_shell_heads(JSONExtractString(p.tool_input, 'command'))), '')] AS program,
      if(empty(idb_project_tickets(p.project, p.tickets)), [''], idb_project_tickets(p.project, p.tickets)) AS ticket, [p.git_branch] AS git_branch, [toString(p.worktree)] AS worktree, [toString(p.repo)] AS repo,
      [toString(toDate(p.ts, if({tz:String} = '', 'UTC', {tz:String})))] AS day,
      [toString(toMonday(p.ts, if({tz:String} = '', 'UTC', {tz:String})))] AS week,
      [idb_session_origin(toString(p.client))] AS origin,
      [if(idb_session_origin(toString(p.client)) = 'interactive', '', if(a.automation = '', 'script', a.automation))] AS automation
    FROM idb.parts AS p
    LEFT JOIN nodes AS n ON n.session_id = p.session_id
    LEFT JOIN auto AS a ON a.session_id = p.root_session_id
    WHERE p.ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND p.ts < toDateTime64({to:DateTime}, 3, 'UTC')
      AND ({project:String} = '' OR p.project = if({project:String} = '(none)', '', {project:String}))
      AND ({host:String} = '' OR p.host = {host:String})
      AND ({harness:String} = '' OR p.harness = {harness:String})
      AND ({client:String} = '' OR p.client = {client:String})
      AND ({model:String} = '' OR p.session_id IN (SELECT session_id FROM idb.parts WHERE model = {model:String}))
      AND ({ticket:String} = '' OR p.root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(tickets, {ticket:String}) AND notEmpty(idb_project_tickets(project, [{ticket:String}]))))
      AND ({pr:String} = '' OR p.root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(pr_refs, {pr:String})))
      AND ({origin:String} = '' OR idb_session_origin(toString(p.client)) = {origin:String})
  ) AS d
  WHERE has(arrayMap(x -> toString(x), arrayFlatten([{group:Identifier}])), {value:String})
),
trees AS (
  SELECT t.session_id AS session_id, t.first_ts AS first_ts, t.last_ts AS last_ts, t.project AS project, t.origin AS origin,
    if(t.origin = 'interactive', '', if(ifNull(a.automation, '') = '', 'script', a.automation)) AS automation,
    t.subagents AS subagents, t.tool_calls AS tool_calls, t.tool_errors AS tool_errors, if(ifNull(m.meta_title, '') != '', m.meta_title, ifNull(ti.title, '')) AS title,
    ifNull(u.requests, 0) AS requests, ifNull(u.input_tokens, 0) AS input_tokens, ifNull(u.cache_write_tokens, 0) AS cache_write_tokens,
    ifNull(u.cache_read_tokens, 0) AS cache_read_tokens, ifNull(u.output_tokens, 0) AS output_tokens,
    input_tokens + cache_write_tokens + output_tokens AS fresh_tokens,
    if(requests = 0, 0, round((input_tokens + cache_read_tokens + cache_write_tokens) / requests)) AS avg_context_tokens
  FROM (
    SELECT root_session_id AS session_id, min(ts) AS first_ts, max(ts) AS last_ts, anyIf(project, session_id = root_session_id AND project != '') AS project,
      idb_session_origin(toString(anyIf(client, session_id = root_session_id AND client != ''))) AS origin,
      uniqExactIf(session_id, session_id != root_session_id) AS subagents,
      uniqExactIf(part_uid, part_type = 'tool_call') AS tool_calls, uniqExactIf(part_uid, part_type = 'tool_result' AND is_error = 1) AS tool_errors
    FROM idb.parts
    GROUP BY root_session_id
    HAVING last_ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND first_ts < toDateTime64({to:DateTime}, 3, 'UTC')
  ) AS t
  LEFT JOIN (SELECT session_id AS meta_session_id, meta_title FROM idb.session_meta_preferred) AS m ON m.meta_session_id = t.session_id
  LEFT JOIN (
    SELECT root_session_id, count() AS requests, sum(input_tokens) AS input_tokens, sum(cache_write_tokens) AS cache_write_tokens,
      sum(cache_read_tokens) AS cache_read_tokens, sum(output_tokens) AS output_tokens
    FROM idb.usage_unique GROUP BY root_session_id
  ) AS u ON u.root_session_id = t.session_id
  LEFT JOIN auto AS a ON a.session_id = t.session_id
  LEFT JOIN (
    SELECT root_session_id,
      if(argMinIf(leftUTF8(trim(replaceRegexpAll(text, '\\s+', ' ')), 160), ts, idb_useful_prompt(text)) AS t1 != '', t1,
         argMin(leftUTF8(trim(replaceRegexpAll(text, '\\s+', ' ')), 160), ts)) AS title
    FROM idb.parts
    WHERE session_id = root_session_id AND role = 'user' AND part_type = 'text'
      AND session_id NOT IN (SELECT session_id FROM idb.session_meta_preferred WHERE meta_title != '')
    GROUP BY root_session_id
  ) AS ti ON ti.root_session_id = t.session_id
)
SELECT section, key, label, sessions, calls, errors, requests, input_tokens, cache_write_tokens, cache_read_tokens, output_tokens,
  avg_context_tokens, flags, origin, automation
FROM (
  SELECT 'session' AS section, session_id AS key, title AS label, toUInt64(1) AS sessions, tool_calls AS calls, tool_errors AS errors,
    requests, input_tokens, cache_write_tokens, cache_read_tokens, output_tokens, toFloat64(avg_context_tokens) AS avg_context_tokens,
    arrayFilter(x -> x != '', [if(avg_context_tokens > p95_ctx AND avg_context_tokens > 0, 'avg_context', ''), if(requests > p95_req AND requests > 0, 'requests', ''),
      if(cache_read_tokens > p95_cr AND cache_read_tokens > 0, 'cache_reads', ''), if(tool_errors > p95_err AND tool_errors > 0, 'tool_errors', '')]) AS flags,
    origin, automation, toFloat64(fresh_tokens) AS rank_value
  FROM (
    SELECT *, quantileExact(0.95)(avg_context_tokens) OVER () AS p95_ctx, quantileExact(0.95)(requests) OVER () AS p95_req,
      quantileExact(0.95)(cache_read_tokens) OVER () AS p95_cr, quantileExact(0.95)(tool_errors) OVER () AS p95_err
    FROM trees
  )
  WHERE session_id IN slice
  UNION ALL
  SELECT 'tool', toString(tool_name), toString(tool_name), uniqExact(root_session_id), uniqExact(part_uid), toUInt64(0),
    0, 0, 0, 0, 0, toFloat64(0), CAST([], 'Array(String)'), '', '', toFloat64(uniqExact(part_uid))
  FROM idb.parts
  WHERE part_type = 'tool_call' AND root_session_id IN slice
    AND ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND ts < toDateTime64({to:DateTime}, 3, 'UTC')
  GROUP BY tool_name ORDER BY 5 DESC LIMIT 10
  UNION ALL
  SELECT 'program', head, head, uniqExact(root_session_id), uniqExact(part_uid), toUInt64(0), 0, 0, 0, 0, 0, toFloat64(0), CAST([], 'Array(String)'), '', '',
    toFloat64(uniqExact(part_uid))
  FROM (
    SELECT root_session_id, part_uid, idb_shell_primary(idb_shell_heads(JSONExtractString(tool_input, 'command'))) AS head
    FROM idb.parts
    WHERE part_type = 'tool_call' AND tool_name IN ('Bash', 'Monitor') AND root_session_id IN slice
      AND ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND ts < toDateTime64({to:DateTime}, 3, 'UTC')
  )
  WHERE head != ''
  GROUP BY head ORDER BY 5 DESC LIMIT 10
  UNION ALL
  SELECT 'agent_type', n.agent_type, n.agent_type, uniqExact(n.root_session_id), count(), toUInt64(0),
    sum(ifNull(u.requests, 0)), sum(ifNull(u.input_tokens, 0)), sum(ifNull(u.cache_write_tokens, 0)), sum(ifNull(u.cache_read_tokens, 0)), sum(ifNull(u.output_tokens, 0)),
    if(sum(ifNull(u.requests, 0)) = 0, 0, round((sum(ifNull(u.input_tokens, 0)) + sum(ifNull(u.cache_read_tokens, 0)) + sum(ifNull(u.cache_write_tokens, 0))) / sum(ifNull(u.requests, 0)))),
    CAST([], 'Array(String)'), '', '', toFloat64(count())
  FROM nodes AS n
  LEFT JOIN (
    SELECT session_id, count() AS requests, sum(input_tokens) AS input_tokens, sum(cache_write_tokens) AS cache_write_tokens,
      sum(cache_read_tokens) AS cache_read_tokens, sum(output_tokens) AS output_tokens
    FROM idb.usage_unique GROUP BY session_id
  ) AS u ON u.session_id = n.session_id
  WHERE n.session_id != n.root_session_id AND n.root_session_id IN slice
  GROUP BY n.agent_type ORDER BY 5 DESC LIMIT 10
)
ORDER BY section, rank_value DESC
