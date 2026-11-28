-- @title Workflow runs
-- @description The agents of one workflow run, with their phase and status.
-- Detail: The agents of one Workflow run (spec unified-explorer U15): the run is node when node is a run id (wf_…), else the run that holds the agent node. One row per agent in the row shape of session_tree.sql (node_kind workflow_agent, tree_parent = the run), plus workflow_phase and journal_label from the run's journal, phase_order (the phase's place in start order, from 1; 0 without a phase), start_order (the agent's place in start order) and status: done (a result record), failed (a failed record) or open (no end record: it runs, or it stopped without one).
-- @param node | Workflow run ID or agent ID
-- @hidden
-- No FINAL on parts and usage: uniqExact(part_uid), min, max and argMax by offset are safe with unmerged duplicates.
-- Tokens count each request once per agent. A workflow agent's requests are its own (no resume copies), so no owner check across sessions.
WITH
  if(startsWith({node:String}, 'wf_'), {node:String},
     (SELECT any(parent_id) FROM idb.links FINAL WHERE child_id = {node:String} AND kind = 'workflow_agent')) AS run,
  agents AS (SELECT child_id AS id, any(source) AS source FROM idb.links FINAL WHERE parent_id = run AND kind = 'workflow_agent' GROUP BY child_id),
  journal AS (
    SELECT agent_id, minIf(offset, event_type = 'started') AS started_at, anyIf(label, event_type = 'started') AS label,
      anyIf(phase, event_type = 'started') AS phase,
      multiIf(countIf(event_type = 'failed') > 0, 'failed', countIf(event_type = 'result') > 0, 'done', 'open') AS status
    FROM idb.workflow_events FINAL WHERE workflow_id = run AND agent_id != '' GROUP BY agent_id
  ),
  phase_list AS (SELECT arrayFilter(p -> p != '', arrayDistinct(arrayMap(x -> x.2, arraySort(groupArray((started_at, phase)))))) AS phases FROM journal),
  stats AS (
    SELECT session_id, any(root_session_id) AS root_session_id, min(ts) AS first_ts, max(ts) AS last_ts,
      any(host) AS host, any(harness) AS harness, anyIf(client, client != '') AS client, any(provider) AS provider, any(profile) AS profile,
      anyIf(project, project != '') AS project, anyIf(repo, repo != '') AS repo, argMaxIf(model, ts, model NOT IN ('', '<synthetic>', '(none)')) AS model,
      anyIf(worktree, worktree != '') AS worktree, anyLastIf(git_branch, git_branch NOT IN ('', 'HEAD')) AS git_branch, anyIf(cwd, cwd != '') AS cwd,
      arrayDistinct(arrayFlatten(groupArray(tickets))) AS tickets, arrayDistinct(arrayFlatten(groupArray(ticket_mentions))) AS ticket_mentions,
      arrayDistinct(arrayFlatten(groupArray(pr_refs))) AS pr_refs,
      uniqExact(part_uid) AS parts, uniqExactIf(part_uid, role = 'user' AND part_type = 'text') AS prompts,
      uniqExactIf(part_uid, part_type = 'tool_call') AS tool_calls, uniqExactIf(part_uid, part_type = 'tool_result' AND is_error = 1) AS tool_errors
    FROM idb.parts WHERE session_id IN (SELECT id FROM agents) GROUP BY session_id
  ),
  tokens AS (
    SELECT session_id, count() AS requests, sum(i) AS input_tokens, sum(o) AS output_tokens, sum(cr) AS cache_read_tokens, sum(cw) AS cache_write_tokens
    FROM (
      SELECT session_id, request_uid, argMax(input_tokens, offset) AS i, argMax(output_tokens, offset) AS o,
        argMax(cache_read_tokens, offset) AS cr, argMax(cache_write_tokens, offset) AS cw
      FROM idb.usage WHERE session_id IN (SELECT id FROM agents) GROUP BY session_id, request_uid
    )
    GROUP BY session_id
  )
SELECT s.session_id AS session_id, a.parent_session_id AS parent_session_id, a.parent_agent_id AS parent_agent_id, run AS tree_parent,
  s.root_session_id AS root_session_id, '' AS spawn_tool_call_id, 'workflow_agent' AS node_kind, 'workflow_agent' AS link_kind, g.source AS link_source,
  toString(a.agent_type) AS agent_type, if(a.agent_description != '', a.agent_description, j.label) AS agent_description,
  s.first_ts AS first_ts, s.last_ts AS last_ts, s.project AS project, s.worktree AS worktree, s.git_branch AS git_branch, s.cwd AS cwd, s.host AS host,
  s.harness AS harness, s.client AS client, s.provider AS provider, s.profile AS profile, s.repo AS repo, s.model AS model,
  idb_project_tickets(s.project, s.tickets) AS tickets, idb_project_tickets(s.project, s.ticket_mentions) AS ticket_mentions, s.pr_refs AS pr_refs, s.parts AS parts, s.prompts AS prompts,
  s.tool_calls AS tool_calls, s.tool_errors AS tool_errors, u.requests AS requests, idb_session_origin(s.client) AS origin, '' AS automation,
  u.input_tokens AS input_tokens, u.output_tokens AS output_tokens, u.cache_read_tokens AS cache_read_tokens, u.cache_write_tokens AS cache_write_tokens,
  u.input_tokens + u.cache_write_tokens + u.output_tokens AS fresh_tokens,
  if(u.requests = 0, 0, round((u.input_tokens + u.cache_read_tokens + u.cache_write_tokens) / u.requests)) AS avg_context_tokens,
  '' AS prompt_title, agent_description AS title,
  j.phase AS workflow_phase, j.label AS journal_label, indexOf((SELECT phases FROM phase_list), j.phase) AS phase_order,
  j.started_at AS start_order, if(j.status = '', 'open', j.status) AS status
FROM stats AS s
INNER JOIN agents AS g ON g.id = s.session_id
LEFT JOIN (SELECT * FROM idb.agents FINAL WHERE session_id IN (SELECT id FROM agents)) AS a ON a.session_id = s.session_id AND a.host = s.host
LEFT JOIN journal AS j ON j.agent_id = s.session_id
LEFT JOIN tokens AS u ON u.session_id = s.session_id
ORDER BY phase_order = 0, phase_order, first_ts, session_id
