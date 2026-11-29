-- @title Chart: requests per weekday and hour
-- @description Model requests, output tokens and active session trees per weekday and hour, in your time zone.
-- Detail: dow 1 = Monday to 7. sessions counts distinct session trees in each hour, so a sum over hours counts a tree once per hour. For the Charts page.
-- @hidden
SELECT toDayOfWeek(ts, 0, if({tz:String} = '', 'UTC', {tz:String})) AS dow, toHour(ts, if({tz:String} = '', 'UTC', {tz:String})) AS hour,
  count() AS requests, sum(output_tokens) AS output, uniqExact(root_session_id) AS sessions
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
GROUP BY dow, hour
ORDER BY dow, hour
