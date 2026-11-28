-- @title Usage overview
-- @description Sessions, tool calls, tool errors, requests and tokens per day and per model, agent and project, and per weekday and hour, in your time zone.
-- Detail: One scan for Home. `slice` names the grouping set: day_model, day_harness, day_project (one row per day and value), model, harness, project (one row per value over the range), dow_hour (dow 1 = Monday, hour 0 to 23) and total. Columns that a slice does not group on are '' or 0. Sessions are distinct per row, so a sum of session rows over values counts a session once per value. Fresh tokens = uncached input + cache writes + output; cache reads are a separate column.
-- @hidden
SELECT slice, day, key, dow, hour,
  sum(sessions) AS sessions, sum(tool_calls) AS tool_calls, sum(tool_errors) AS tool_errors, sum(requests) AS requests,
  sum(input_tokens) AS input_tokens, sum(cache_write_tokens) AS cache_write_tokens, sum(cache_read_tokens) AS cache_read_tokens, sum(output_tokens) AS output_tokens,
  input_tokens + cache_write_tokens + output_tokens AS fresh_tokens
FROM (
  SELECT
    multiIf(grouping(g_day) = 0 AND grouping(g_model) = 0, 'day_model', grouping(g_day) = 0 AND grouping(g_harness) = 0, 'day_harness', grouping(g_day) = 0 AND grouping(g_project) = 0, 'day_project',
      grouping(g_model) = 0, 'model', grouping(g_harness) = 0, 'harness', grouping(g_project) = 0, 'project', grouping(g_dow) = 0, 'dow_hour', 'total') AS slice,
    if(grouping(g_day) = 0, toString(g_day), '') AS day,
    multiIf(grouping(g_model) = 0, g_model, grouping(g_harness) = 0, g_harness, grouping(g_project) = 0, g_project, '') AS key,
    if(grouping(g_dow) = 0, g_dow, 0) AS dow, if(grouping(g_dow) = 0, g_hour, 0) AS hour,
    uniqExact(root_session_id) AS sessions, uniqExactIf(part_uid, part_type = 'tool_call') AS tool_calls,
    uniqExactIf(part_uid, part_type = 'tool_result' AND is_error = 1) AS tool_errors,
    toUInt64(0) AS requests, toUInt64(0) AS input_tokens, toUInt64(0) AS cache_write_tokens, toUInt64(0) AS cache_read_tokens, toUInt64(0) AS output_tokens
  FROM (
    SELECT p.root_session_id AS root_session_id, p.part_uid AS part_uid, p.part_type AS part_type, p.is_error AS is_error,
      if(p.model = '', m.last_model, p.model) AS g_model, toString(p.harness) AS g_harness, toString(p.project) AS g_project,
      toDate(p.ts, if({tz:String} = '', 'UTC', {tz:String})) AS g_day,
      toDayOfWeek(p.ts, 0, if({tz:String} = '', 'UTC', {tz:String})) AS g_dow, toHour(p.ts, if({tz:String} = '', 'UTC', {tz:String})) AS g_hour
    FROM idb.parts AS p FINAL
    LEFT JOIN (SELECT session_id, argMax(model, ts) AS last_model FROM idb.parts WHERE model != '' GROUP BY session_id) AS m
      ON m.session_id = p.session_id
    WHERE p.ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND p.ts < toDateTime64({to:DateTime}, 3, 'UTC')
      AND ({project:String} = '' OR p.project = if({project:String} = '(none)', '', {project:String}))
      AND ({host:String} = '' OR p.host = {host:String})
      AND ({harness:String} = '' OR p.harness = {harness:String})
      AND ({client:String} = '' OR p.client = {client:String})
      AND ({model:String} = '' OR if(p.model = '', m.last_model, p.model) = {model:String})
      AND ({ticket:String} = '' OR p.root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(tickets, {ticket:String}) AND notEmpty(idb_project_tickets(project, [{ticket:String}]))))
      AND ({pr:String} = '' OR p.root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(pr_refs, {pr:String})))
      AND ({origin:String} = '' OR p.root_session_id IN (SELECT session_id FROM idb.sessions WHERE session_id = root_session_id AND origin = {origin:String}))
  )
  GROUP BY GROUPING SETS ((g_day, g_model), (g_day, g_harness), (g_day, g_project), (g_model), (g_harness), (g_project), (g_dow, g_hour), ())
  UNION ALL
  SELECT
    multiIf(grouping(g_day) = 0 AND grouping(g_model) = 0, 'day_model', grouping(g_day) = 0 AND grouping(g_harness) = 0, 'day_harness', grouping(g_day) = 0 AND grouping(g_project) = 0, 'day_project',
      grouping(g_model) = 0, 'model', grouping(g_harness) = 0, 'harness', grouping(g_project) = 0, 'project', grouping(g_dow) = 0, 'dow_hour', 'total') AS slice,
    if(grouping(g_day) = 0, toString(g_day), '') AS day,
    multiIf(grouping(g_model) = 0, g_model, grouping(g_harness) = 0, g_harness, grouping(g_project) = 0, g_project, '') AS key,
    if(grouping(g_dow) = 0, g_dow, 0) AS dow, if(grouping(g_dow) = 0, g_hour, 0) AS hour,
    toUInt64(0), toUInt64(0), toUInt64(0),
    count(), sum(input_tokens), sum(cache_write_tokens), sum(cache_read_tokens), sum(output_tokens)
  FROM (
    SELECT input_tokens, cache_write_tokens, cache_read_tokens, output_tokens, model AS g_model, toString(harness) AS g_harness, toString(project) AS g_project,
      toDate(ts, if({tz:String} = '', 'UTC', {tz:String})) AS g_day,
      toDayOfWeek(ts, 0, if({tz:String} = '', 'UTC', {tz:String})) AS g_dow, toHour(ts, if({tz:String} = '', 'UTC', {tz:String})) AS g_hour
    FROM idb.usage_unique
    WHERE ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND ts < toDateTime64({to:DateTime}, 3, 'UTC')
      AND ({project:String} = '' OR project = if({project:String} = '(none)', '', {project:String}))
      AND ({host:String} = '' OR host = {host:String})
      AND ({harness:String} = '' OR harness = {harness:String})
      AND ({client:String} = '' OR client = {client:String})
      AND ({model:String} = '' OR model = {model:String})
      AND ({ticket:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(tickets, {ticket:String}) AND notEmpty(idb_project_tickets(project, [{ticket:String}]))))
      AND ({pr:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(pr_refs, {pr:String})))
      AND ({origin:String} = '' OR root_session_id IN (SELECT session_id FROM idb.sessions WHERE session_id = root_session_id AND origin = {origin:String}))
  )
  GROUP BY GROUPING SETS ((g_day, g_model), (g_day, g_harness), (g_day, g_project), (g_model), (g_harness), (g_project), (g_dow, g_hour), ())
)
GROUP BY slice, day, key, dow, hour
ORDER BY slice, day, key, dow, hour
