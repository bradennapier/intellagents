-- @title Pull requests
-- @description Sessions that link to each GitHub pull request.
-- Detail: Sessions that link to each GitHub pull request (owner/repo#123), from prompt text, replies and tool output.
-- @chart hbar x=pr y=sessions,mentions
SELECT pr, uniqExact(root_session_id) AS sessions, uniqExact(part_uid) AS mentions,
  groupUniqArrayIf(project, project != '') AS projects,
  arrayDistinct(arrayFlatten(groupArray(idb_project_tickets(project, tickets)))) AS tickets,
  min(ts) AS first_ts, max(ts) AS last_ts
FROM (
  SELECT *, arrayJoin(pr_refs) AS pr
  FROM (
    SELECT p.* REPLACE (if(p.model = '', m.last_model, p.model) AS model), p.tool_name AS tool
    FROM idb.parts AS p FINAL
    LEFT JOIN (SELECT session_id, argMax(model, ts) AS last_model FROM idb.parts WHERE model != '' GROUP BY session_id) AS m
      ON m.session_id = p.session_id
  )
  WHERE ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND ts < toDateTime64({to:DateTime}, 3, 'UTC')
    AND notEmpty(pr_refs)
    AND ({project:String} = '' OR project = if({project:String} = '(none)', '', {project:String}))
    AND ({host:String} = '' OR host = {host:String})
    AND ({harness:String} = '' OR harness = {harness:String})
    AND ({client:String} = '' OR client = {client:String})
    AND ({model:String} = '' OR model = {model:String})
    AND ({ticket:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(tickets, {ticket:String}) AND notEmpty(idb_project_tickets(project, [{ticket:String}]))))
    AND ({pr:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(pr_refs, {pr:String})))
    AND ({origin:String} = '' OR root_session_id IN (SELECT session_id FROM idb.sessions WHERE session_id = root_session_id AND origin = {origin:String}))
)
GROUP BY pr
ORDER BY sessions DESC, last_ts DESC
