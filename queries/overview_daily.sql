-- @title Activity per day
-- @description Sessions, prompts, tool calls, errors and tokens for each day in your time zone.
-- Detail: Sessions, prompts, tool calls, errors and tokens for each day in your time zone, split by the group. Fresh tokens = uncached input + cache writes + output; cache reads (the context read again on each request) are a separate column.
-- @group project host harness client model repo worktree git_branch
-- @chart bar x=day y=tool_calls,fresh_tokens,output_tokens,cache_read_tokens,requests,sessions,prompts,tool_errors series=key
SELECT day, key,
  sum(sessions) AS sessions, sum(prompts) AS prompts, sum(tool_calls) AS tool_calls, sum(tool_errors) AS tool_errors,
  sum(requests) AS requests, sum(input_tokens) AS input_tokens, sum(output_tokens) AS output_tokens,
  sum(cache_read_tokens) AS cache_read_tokens, sum(cache_write_tokens) AS cache_write_tokens,
  input_tokens + cache_write_tokens + output_tokens AS fresh_tokens,
  if(requests = 0, 0, round((input_tokens + cache_read_tokens + cache_write_tokens) / requests)) AS avg_context_tokens
FROM (
  SELECT toDate(ts, if({tz:String} = '', 'UTC', {tz:String})) AS day, toString({group:Identifier}) AS key,
    uniqExact(root_session_id) AS sessions,
    uniqExactIf(part_uid, role = 'user' AND part_type = 'text') AS prompts,
    uniqExactIf(part_uid, part_type = 'tool_call') AS tool_calls,
    uniqExactIf(part_uid, part_type = 'tool_result' AND is_error = 1) AS tool_errors,
    toUInt64(0) AS requests, toUInt64(0) AS input_tokens, toUInt64(0) AS output_tokens, toUInt64(0) AS cache_read_tokens, toUInt64(0) AS cache_write_tokens
  FROM (
    SELECT p.* REPLACE (if(p.model = '', m.last_model, p.model) AS model), p.tool_name AS tool
    FROM idb.parts AS p FINAL
    LEFT JOIN (SELECT session_id, argMax(model, ts) AS last_model FROM idb.parts WHERE model != '' GROUP BY session_id) AS m
      ON m.session_id = p.session_id
  )
  WHERE ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND ts < toDateTime64({to:DateTime}, 3, 'UTC')
    AND ({project:String} = '' OR project = if({project:String} = '(none)', '', {project:String}))
    AND ({host:String} = '' OR host = {host:String})
    AND ({harness:String} = '' OR harness = {harness:String})
    AND ({client:String} = '' OR client = {client:String})
    AND ({model:String} = '' OR model = {model:String})
    AND ({ticket:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(tickets, {ticket:String}) AND notEmpty(idb_project_tickets(project, [{ticket:String}]))))
    AND ({pr:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(pr_refs, {pr:String})))
    AND ({origin:String} = '' OR root_session_id IN (SELECT session_id FROM idb.sessions WHERE session_id = root_session_id AND origin = {origin:String}))
  GROUP BY day, key
  UNION ALL
  SELECT toDate(ts, if({tz:String} = '', 'UTC', {tz:String})) AS day, toString({group:Identifier}) AS key,
    toUInt64(0), toUInt64(0), toUInt64(0), toUInt64(0),
    count(), sum(input_tokens), sum(output_tokens), sum(cache_read_tokens), sum(cache_write_tokens)
  FROM (
    SELECT u.*, x.repo AS repo, x.worktree AS worktree, x.git_branch AS git_branch
    FROM idb.usage_unique AS u
    LEFT JOIN (SELECT session_id, request_uid, repo, worktree, git_branch FROM idb.usage FINAL) AS x
      ON x.session_id = u.session_id AND x.request_uid = u.request_uid
  )
  WHERE ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND ts < toDateTime64({to:DateTime}, 3, 'UTC')
    AND ({project:String} = '' OR project = if({project:String} = '(none)', '', {project:String}))
    AND ({host:String} = '' OR host = {host:String})
    AND ({harness:String} = '' OR harness = {harness:String})
    AND ({client:String} = '' OR client = {client:String})
    AND ({model:String} = '' OR model = {model:String})
    AND ({ticket:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(tickets, {ticket:String}) AND notEmpty(idb_project_tickets(project, [{ticket:String}]))))
    AND ({pr:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(pr_refs, {pr:String})))
    AND ({origin:String} = '' OR root_session_id IN (SELECT session_id FROM idb.sessions WHERE session_id = root_session_id AND origin = {origin:String}))
  GROUP BY day, key
)
GROUP BY day, key
ORDER BY day, key
