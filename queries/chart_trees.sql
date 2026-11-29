-- @title Chart: session trees
-- @description Session trees with activity in the time range and 2 or more model requests: requests, average context and the four token parts of each tree.
-- Detail: Totals cover the whole tree (root session and subagents), also outside the range, as on the Sessions page. Title: the application title, else the first useful prompt (idb_useful_prompt), else the first prompt. For the Charts page.
-- @hidden
SELECT t.id AS id, t.project AS project, t.origin AS origin,
  if(t.meta_title != '', t.meta_title, if(ifNull(ti.title, '') != '', ti.title, ifNull(ti.first_prompt, ''))) AS title,
  t.requests AS requests,
  if(t.requests = 0, 0, round((t.input + t.cache_read + t.cache_write) / t.requests)) AS avg_context,
  t.cache_read AS cache_read, t.cache_write AS cache_write, t.input AS input, t.output AS output,
  toString(t.tree_first) AS first_ts, t.subagents AS subagents, t.model AS model, t.harness AS harness
FROM (
  SELECT n_root AS id,
    min(n_first) AS tree_first, max(n_last) AS tree_last,
    argMin(n_meta_title, (n_sub, n_first)) AS meta_title,
    argMin(n_project, (n_sub, n_first)) AS project,
    argMin(n_origin, (n_sub, n_first)) AS origin,
    argMin(n_model, (n_sub, n_first)) AS model,
    argMin(n_harness, (n_sub, n_first)) AS harness,
    argMin(n_host, (n_sub, n_first)) AS host,
    argMin(n_client, (n_sub, n_first)) AS client,
    groupUniqArrayIf(n_model, n_model != '') AS models,
    idb_project_tickets(project, arrayDistinct(arrayFlatten(groupArray(n_tickets)))) AS tickets,
    arrayDistinct(arrayFlatten(groupArray(n_pr_refs))) AS pr_refs,
    countIf(n_sub) AS subagents,
    sum(n_requests) AS requests, sum(n_input) AS input, sum(n_cache_write) AS cache_write,
    sum(n_cache_read) AS cache_read, sum(n_output) AS output
  FROM (
    SELECT root_session_id AS n_root, session_id != root_session_id AS n_sub, first_ts AS n_first, last_ts AS n_last,
      meta_title AS n_meta_title, toString(project) AS n_project, origin AS n_origin, model AS n_model,
      toString(harness) AS n_harness, toString(host) AS n_host, toString(client) AS n_client, tickets AS n_tickets, pr_refs AS n_pr_refs,
      requests AS n_requests, input_tokens AS n_input, cache_write_tokens AS n_cache_write, cache_read_tokens AS n_cache_read, output_tokens AS n_output
    FROM idb.sessions
  )
  GROUP BY n_root
) AS t
LEFT JOIN (
  SELECT root_session_id,
    argMinIf(leftUTF8(trim(replaceRegexpAll(text, '\\s+', ' ')), 160), ts, idb_useful_prompt(text)) AS title,
    argMin(leftUTF8(trim(replaceRegexpAll(text, '\\s+', ' ')), 160), ts) AS first_prompt
  FROM idb.parts
  WHERE session_id = root_session_id AND role = 'user' AND part_type = 'text'
    AND session_id NOT IN (SELECT session_id FROM idb.session_meta_preferred WHERE meta_title != '')
  GROUP BY root_session_id
) AS ti ON ti.root_session_id = t.id
WHERE t.tree_last >= toDateTime64({from:DateTime}, 3, 'UTC') AND t.tree_first < toDateTime64({to:DateTime}, 3, 'UTC')
  AND t.requests >= 2
  AND ({project:String} = '' OR t.project = if({project:String} = '(none)', '', {project:String}))
  AND ({host:String} = '' OR t.host = {host:String})
  AND ({harness:String} = '' OR t.harness = {harness:String})
  AND ({client:String} = '' OR t.client = {client:String})
  AND ({model:String} = '' OR has(t.models, {model:String}))
  AND ({ticket:String} = '' OR has(t.tickets, {ticket:String}))
  AND ({pr:String} = '' OR has(t.pr_refs, {pr:String}))
  AND ({origin:String} = '' OR t.origin = {origin:String})
ORDER BY cache_read DESC
