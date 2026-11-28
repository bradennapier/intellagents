-- @title Tools
-- @description Tool calls, errors, error rate and median duration for each value of a dimension. Errors are known for Claude Code only.
-- Detail: Tool calls, errors, error rate and median run time for each value of the group. Errors are known for Claude Code only. Run time comes from Claude Code telemetry, so it is empty for Codex and for older Claude sessions.
-- @group tool project host harness client model repo worktree git_branch
-- @chart hbar x=key y=calls,errors,error_rate,median_ms
SELECT toString({group:Identifier}) AS key,
  uniqExact(part_uid) AS calls,
  uniqExactIf(part_uid, result_error = 1) AS errors,
  if(calls = 0, 0, errors / calls) AS error_rate,
  uniqExact(root_session_id) AS sessions,
  quantileExact(0.5)(duration_ms) AS median_ms,
  quantileExact(0.9)(duration_ms) AS p90_ms,
  count(duration_ms) AS timed_calls
FROM (
  SELECT c.*, ifNull(r.is_error, 0) AS result_error, d.duration_ms AS duration_ms
  FROM (
    SELECT *
    FROM (
      SELECT p.* REPLACE (if(p.model = '', m.last_model, p.model) AS model), p.tool_name AS tool
      FROM idb.parts AS p FINAL
      LEFT JOIN (SELECT session_id, argMax(model, ts) AS last_model FROM idb.parts WHERE model != '' GROUP BY session_id) AS m
        ON m.session_id = p.session_id
    )
    WHERE ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND ts < toDateTime64({to:DateTime}, 3, 'UTC')
      AND part_type = 'tool_call'
      AND ({project:String} = '' OR project = if({project:String} = '(none)', '', {project:String}))
      AND ({host:String} = '' OR host = {host:String})
      AND ({harness:String} = '' OR harness = {harness:String})
      AND ({client:String} = '' OR client = {client:String})
      AND ({model:String} = '' OR model = {model:String})
      AND ({ticket:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(tickets, {ticket:String}) AND notEmpty(idb_project_tickets(project, [{ticket:String}]))))
      AND ({pr:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(pr_refs, {pr:String})))
      AND ({origin:String} = '' OR root_session_id IN (SELECT session_id FROM idb.sessions WHERE session_id = root_session_id AND origin = {origin:String}))
  ) AS c
  LEFT JOIN (
    SELECT session_id, tool_call_id, max(is_error) AS is_error
    FROM idb.parts
    WHERE part_type = 'tool_result' AND tool_call_id != '' AND ts >= toDateTime64({from:DateTime}, 3, 'UTC')
    GROUP BY session_id, tool_call_id
  ) AS r ON r.session_id = c.session_id AND r.tool_call_id = c.tool_call_id
  LEFT JOIN (
    SELECT LogAttributes['tool_use_id'] AS tool_call_id, any(toFloat64OrNull(LogAttributes['duration_ms'])) AS duration_ms
    FROM otel.otel_logs
    WHERE ServiceName = 'claude-code' AND LogAttributes['event.name'] = 'tool_result' AND LogAttributes['tool_use_id'] != ''
    GROUP BY tool_call_id
  ) AS d ON d.tool_call_id = c.tool_call_id
)
GROUP BY key
ORDER BY calls DESC
