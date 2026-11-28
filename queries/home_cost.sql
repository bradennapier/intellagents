-- @title Cost overview
-- @description Cost in US dollars per day and per model, agent and project, and per weekday and hour, in your time zone. Only Claude Code sessions with telemetry have a cost.
-- Detail: The cost twin of home_usage for Home, from Claude Code telemetry (api_request events). `slice` names the grouping set: day_model, day_harness, day_project, model, harness, project, dow_hour (dow 1 = Monday) and total. Columns that a slice does not group on are '' or 0. Project and agent come from idb.sessions, so a request of an unknown session has an empty project and agent.
-- @hidden
SELECT
  multiIf(grouping(g_day) = 0 AND grouping(g_model) = 0, 'day_model', grouping(g_day) = 0 AND grouping(g_harness) = 0, 'day_harness', grouping(g_day) = 0 AND grouping(g_project) = 0, 'day_project',
    grouping(g_model) = 0, 'model', grouping(g_harness) = 0, 'harness', grouping(g_project) = 0, 'project', grouping(g_dow) = 0, 'dow_hour', 'total') AS slice,
  if(grouping(g_day) = 0, toString(g_day), '') AS day,
  multiIf(grouping(g_model) = 0, g_model, grouping(g_harness) = 0, g_harness, grouping(g_project) = 0, g_project, '') AS key,
  if(grouping(g_dow) = 0, g_dow, 0) AS dow, if(grouping(g_dow) = 0, g_hour, 0) AS hour,
  count() AS requests, round(sum(cost), 4) AS cost_usd
FROM (
  SELECT o.cost AS cost, o.model AS g_model, toString(s.harness) AS g_harness, toString(s.project) AS g_project,
    toDate(o.ts, if({tz:String} = '', 'UTC', {tz:String})) AS g_day,
    toDayOfWeek(o.ts, 0, if({tz:String} = '', 'UTC', {tz:String})) AS g_dow, toHour(o.ts, if({tz:String} = '', 'UTC', {tz:String})) AS g_hour
  FROM (
    SELECT Timestamp AS ts, LogAttributes['session.id'] AS session_id, LogAttributes['model'] AS model,
      ResourceAttributes['host.name'] AS host, toFloat64OrZero(LogAttributes['cost_usd']) AS cost
    FROM otel.otel_logs
    WHERE ServiceName = 'claude-code' AND LogAttributes['event.name'] = 'api_request'
      AND Timestamp >= toDateTime64({from:DateTime}, 3, 'UTC') AND Timestamp < toDateTime64({to:DateTime}, 3, 'UTC')
  ) AS o
  LEFT JOIN (SELECT session_id, root_session_id, project, harness, client FROM idb.sessions) AS s ON s.session_id = o.session_id
  WHERE ({project:String} = '' OR s.project = if({project:String} = '(none)', '', {project:String}))
    AND ({host:String} = '' OR o.host = {host:String})
    AND ({harness:String} = '' OR s.harness = {harness:String})
    AND ({client:String} = '' OR s.client = {client:String})
    AND ({model:String} = '' OR o.model = {model:String})
    AND ({ticket:String} = '' OR s.root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(tickets, {ticket:String}) AND notEmpty(idb_project_tickets(project, [{ticket:String}]))))
    AND ({pr:String} = '' OR s.root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(pr_refs, {pr:String})))
    AND ({origin:String} = '' OR s.root_session_id IN (SELECT session_id FROM idb.sessions WHERE session_id = root_session_id AND origin = {origin:String}))
)
GROUP BY GROUPING SETS ((g_day, g_model), (g_day, g_harness), (g_day, g_project), (g_model), (g_harness), (g_project), (g_dow, g_hour), ())
ORDER BY slice, day, key, dow, hour
