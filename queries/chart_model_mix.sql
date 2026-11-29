-- @title Chart: model share per week
-- @description Model requests, output tokens and cache reads per week, model and agent.
-- Detail: week is the Monday of the week in your time zone. The first and last weeks of the range can be partial. For the Charts page.
-- @hidden
SELECT toString(toMonday(ts, if({tz:String} = '', 'UTC', {tz:String}))) AS week, model, toString(harness) AS harness,
  count() AS requests, sum(output_tokens) AS output, sum(cache_read_tokens) AS cache_read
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
GROUP BY week, model, harness
ORDER BY week, model, harness
