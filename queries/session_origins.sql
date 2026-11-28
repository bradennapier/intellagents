-- @title Sessions by origin
-- @description The number of sessions for each origin in the time range.
-- Detail: Top-level sessions active in the time range for each origin (interactive, automated) and kind of automation (security-review, script), with the other filters. The origin filter itself does not apply here: the Overview uses this query to say how many sessions the filter hides.
-- @hidden
SELECT origin, automation, count() AS sessions
FROM (
  SELECT n_root, min(n_first) AS first_ts, max(n_last) AS last_ts,
    argMin(n_origin, (n_sub, n_first)) AS origin, argMin(n_automation, (n_sub, n_first)) AS automation,
    argMin(n_project, (n_sub, n_first)) AS project, argMin(n_host, (n_sub, n_first)) AS host,
    argMin(n_harness, (n_sub, n_first)) AS harness, argMin(n_client, (n_sub, n_first)) AS client,
    groupUniqArrayIf(n_model, n_model != '') AS models,
    idb_project_tickets(project, arrayDistinct(arrayFlatten(groupArray(n_tickets)))) AS tickets, arrayDistinct(arrayFlatten(groupArray(n_pr_refs))) AS pr_refs
  FROM (
    SELECT root_session_id AS n_root, session_id != root_session_id AS n_sub, first_ts AS n_first, last_ts AS n_last,
      origin AS n_origin, automation AS n_automation, project AS n_project, host AS n_host, harness AS n_harness,
      client AS n_client, model AS n_model, tickets AS n_tickets, pr_refs AS n_pr_refs
    FROM idb.sessions
  )
  GROUP BY n_root
)
WHERE last_ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND first_ts < toDateTime64({to:DateTime}, 3, 'UTC')
  AND ({project:String} = '' OR project = if({project:String} = '(none)', '', {project:String}))
  AND ({host:String} = '' OR host = {host:String})
  AND ({harness:String} = '' OR harness = {harness:String})
  AND ({client:String} = '' OR client = {client:String})
  AND ({model:String} = '' OR has(models, {model:String}))
  AND ({ticket:String} = '' OR has(tickets, {ticket:String}))
  AND ({pr:String} = '' OR has(pr_refs, {pr:String}))
GROUP BY origin, automation
ORDER BY origin, automation
