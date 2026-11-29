-- @title Session tree
-- @description The session tree that holds a session: the session, its subagents, the sessions that it delegated and its workflow runs.
-- Detail: Uses the application title when available. Every node of the linked tree that holds the given session (spec unified-explorer U15): the top session, its subagents, the sessions that T3 Code delegated or continued from it, and one row per Workflow run, with times and totals from its agents. node_kind: session, subagent or workflow. link_kind and link_source: the idb.links row that places the node under tree_parent ('' for the top). A Workflow run's agents are not rows here (workflow_runs.sql lists them); a native subagent that one of them started hangs under the run. A node with no stored lines (a provider that is not captured, a run with no agent content yet) still has a row, with zero totals and the time of its link. agents, done_agents and failed_agents count a run's agents; phases lists its journal phases in start order; spawn_calls lists all its Workflow calls; spawn_tool_call_id of a named Claude agent (an agent team member, whose files name no call) comes from the spawn result of its parent that names it; workflow_status is the status of its newest completion notice over those calls ('' while it runs). t3_thread is the T3 Code thread of the node's session (idb.session_meta), '' when T3 Code does not drive it.
-- @param session | Session ID
-- @hidden
-- - The walk (between the walk markers) is read once into a scalar. session_previews.sql holds the same block; a parameterized view
--   would keep one copy, but it ran its scalars twice (0.374 s against 0.207 s inline for a 1-node tree, 0.524 s against 0.242 s for 3,022 nodes).
-- - The node columns repeat idb.sessions (stack/sql/090-views.sql) and idb.usage_unique: a filter on that view does not reach the parts key
--   (1.4 s for 214 nodes). Each aggregate here is safe with unmerged duplicates, so no FINAL. Usage takes each (session, request)'s last
--   line, and a request copied into a resumed session counts for the earliest one, then the smallest session id (the view picks any of a tie).
-- - ClickHouse computes a CTE again at each reference, also a MATERIALIZED one: the heavy reads (stats, tokens, prompts) are read once each.
WITH
  -- walk: start. queries/session_tree.sql and session_previews.sql hold the same block (explorer/tests/queries.mjs checks it).
  -- - One parent per child: a native source (claude-code, codex) wins over t3-code, then a link that names its spawn call, then the
  --   earliest link, then the smallest parent id.
  -- - Native trees (a Claude main session or a Codex root thread, and every node below it at any depth) are joined only by T3 Code
  --   delegations and continuations. Those links are few, so walk_cross reads them all (ids only, no detail) and the walk steps over
  --   them in memory (up to 32 steps, so a cycle stops). Each native tree then comes in one lookup by root_id (projection by_root), a
  --   Workflow run's agents by parent_id (projection by_parent), and the chosen links with detail by child_id (the key). So the cost
  --   follows the tree, not the table.
  -- - Flat scalars in the query's own WITH, never nested in another scalar or a view: ClickHouse evaluates the scalars nested in a scalar
  --   again at each reference (0.196 s against 0.090 s for one reference, 1-node tree), and a parameterized view runs them twice.
  -- - walked: one row per node: (node, is_top, parent, kind, source, spawn_ref, detail, spawn_calls, link_ts, tree_parent). spawn_calls
  --   lists every Workflow call of a run. link_ts is the chosen link's time (a native link: the child's first line). tree_parent is the
  --   parent to draw: a node under a workflow agent hangs under the agent's run, because the tree has no agent rows.
  -- - Consumers name walked once (it is the costly scalar); a lookup needs only walked_ids, walk_roots (the session nodes) or
  --   walk_launchers (the sessions whose Workflow calls launched the walked runs).
  toString({session:String}) AS walk_start,
  (SELECT if(count() = 0, walk_start, argMin(root_id, tuple(source = 't3-code', spawn_ref = '', ts, parent_id))) FROM idb.links WHERE child_id = walk_start AND walk_start != '') AS walk_start_root,
  (SELECT tuple(groupArray(c.child_id), groupArray(if(p.rt = '', c.parent, p.rt)))
   FROM (SELECT child_id, argMin(parent_id, tuple(source = 't3-code', spawn_ref = '', ts, parent_id)) AS parent FROM idb.links WHERE kind IN ('delegated', 'continuation') GROUP BY child_id) AS c
   LEFT JOIN (SELECT child_id, argMin(root_id, tuple(source = 't3-code', spawn_ref = '', ts, parent_id)) AS rt FROM idb.links
              WHERE child_id IN (SELECT parent_id FROM idb.links WHERE kind IN ('delegated', 'continuation')) GROUP BY child_id) AS p ON p.child_id = c.parent) AS walk_cross,
  (SELECT arrayFold((acc, i) -> if(indexOf(walk_cross.1, acc.1) = 0 OR has(acc.2, walk_cross.2[indexOf(walk_cross.1, acc.1)]), acc,
                                   (walk_cross.2[indexOf(walk_cross.1, acc.1)], arrayPushBack(acc.2, walk_cross.2[indexOf(walk_cross.1, acc.1)]))),
                    range(32), (walk_start_root, [walk_start_root])).1) AS top_node,
  (SELECT arrayFold((acc, i) -> if(empty(acc.2), acc,
                                   (arrayConcat(acc.1, arrayFilter((c, p) -> has(acc.2, p) AND NOT has(acc.1, c), walk_cross.1, walk_cross.2)),
                                    arrayFilter((c, p) -> has(acc.2, p) AND NOT has(acc.1, c), walk_cross.1, walk_cross.2))),
                    range(32), ([top_node], [top_node])).1) AS walk_roots,
  (SELECT groupArray(child) FROM (
     SELECT child_id AS child, argMin(tuple(root_id, toString(kind)), tuple(source = 't3-code', spawn_ref = '', ts, parent_id)) AS best FROM idb.links
     WHERE child_id IN (SELECT child_id FROM idb.links WHERE root_id IN (SELECT arrayJoin(walk_roots))) GROUP BY child_id)
   WHERE has(walk_roots, best.1) AND best.2 != 'workflow_agent') AS walk_members,
  (SELECT groupUniqArray(child_id) FROM idb.links WHERE kind = 'workflow_agent' AND parent_id IN (SELECT arrayJoin(walk_members))) AS walk_agents,
  (SELECT arrayDistinct(arrayConcat(walk_roots, walk_members, walk_agents))) AS walked_ids,
  (SELECT groupUniqArray(parent_id) FROM idb.links WHERE child_id IN (SELECT arrayJoin(walk_members)) AND kind = 'workflow' AND source != 't3-code') AS walk_launchers,
  (SELECT groupArray(tuple(w.node, w.node = top_node, if(w.node = top_node, '', e.pick.1), if(w.node = top_node, '', e.pick.2), if(w.node = top_node, '', e.pick.3),
                           if(w.node = top_node, '', e.pick.4), if(w.node = top_node, '', e.pick.5), if(w.node = top_node, CAST([], 'Array(String)'), e.spawn_calls), e.pick.6,
                           if(w.node = top_node, '', if(e.parent_kind = 'workflow_agent', e.grandparent, e.pick.1))))
   FROM (SELECT arrayJoin(walked_ids) AS node) AS w
   LEFT JOIN (
     SELECT l.child_id AS child_id, l.pick AS pick, l.spawn_calls AS spawn_calls, p.pick.2 AS parent_kind, p.pick.1 AS grandparent
     FROM (SELECT child_id, argMin(tuple(parent_id, toString(kind), toString(source), spawn_ref, detail, ts), tuple(source = 't3-code', spawn_ref = '', ts, parent_id)) AS pick,
             arrayDistinct(groupArrayIf(spawn_ref, kind = 'workflow' AND source != 't3-code' AND spawn_ref != '')) AS spawn_calls
           FROM idb.links WHERE child_id IN (SELECT arrayJoin(walked_ids)) GROUP BY child_id) AS l
     LEFT JOIN (SELECT child_id, argMin(tuple(parent_id, toString(kind)), tuple(source = 't3-code', spawn_ref = '', ts, parent_id)) AS pick
                FROM idb.links WHERE child_id IN (SELECT arrayJoin(walked_ids)) GROUP BY child_id) AS p ON p.child_id = l.pick.1
   ) AS e ON e.child_id = w.node) AS walked,
  -- walk: end
  tree AS (
    SELECT w.1 AS node, w.3 AS parent, w.4 AS kind, w.5 AS source, w.6 AS spawn_ref, w.7 AS detail, w.8 AS spawn_calls, w.9 AS link_ts, w.10 AS tree_parent
    FROM (SELECT arrayJoin(walked) AS w)
  ),
  -- named spawns: start. scripts/stack.py named_spawns_check runs this block on hand-made rows at migrate.
  -- A named Claude Code agent (an agent team member) has no toolUseId in its meta file, so its link has no spawn_ref and idb.agents no
  -- spawn_tool_call_id. The result of its Agent call names it:
  -- - current shape "agent_id: <session id>": the exact id matches.
  -- - older shape "agent_id: <name>@<team>" with "name: <name>": the session id is a<name>-<16 hex>, so the name matches, and the
  --   result nearest the agent's start wins.
  -- - Each call goes to the one agent nearest to it in time. So of agents with one name and the older shape, an agent whose
  --   nearest result goes to another agent gets no call.
  -- Only the results of the parents of such agents are read, and only the ids are kept (the text of all results does not fit the
  -- memory limit, stack/sql/091-shell.sql). The links come by walk_members, never by walked: walked is the costly scalar, named once.
  named_links AS (
    SELECT child_id AS child, parent_id AS parent, min(ts) AS ts FROM idb.links
    WHERE child_id IN (SELECT arrayJoin(walk_members)) AND kind = 'subagent' AND source = 'claude-code' AND spawn_ref = ''
    GROUP BY child, parent
  ),
  named_spawns AS (
    SELECT argMin(child, pick.2) AS child, pick.1 AS call
    FROM (
      SELECT l.child AS child,
        argMin((s.call, abs(toUnixTimestamp64Milli(s.t) - toUnixTimestamp64Milli(l.ts))),
               (s.agent != l.child, abs(toUnixTimestamp64Milli(s.t) - toUnixTimestamp64Milli(l.ts)))) AS pick
      FROM named_links AS l
      INNER JOIN (
        SELECT session_id AS parent, tool_call_id AS call, min(ts) AS t,
          any(extract(text, '(?m)^agent_?[iI]d: ([\\w.@-]+)')) AS agent, any(extract(text, '(?m)^name: ([\\w.-]+)')) AS name
        FROM idb.parts
        WHERE session_id IN (SELECT parent FROM named_links) AND part_type = 'tool_result' AND match(text, '^(Spawned successfully|Async agent launched)')
        GROUP BY parent, call
      ) AS s ON s.parent = l.parent
      WHERE s.agent = l.child OR (position(s.agent, '@') > 0 AND s.name != '' AND extract(l.child, '^a(.+)-[0-9a-f]{16}$') = s.name)
      GROUP BY l.child
    )
    GROUP BY call
  ),
  -- named spawns: end
  stats AS (
    SELECT session_id, any(root_session_id) AS root_session_id, min(ts) AS first_ts, max(ts) AS last_ts,
      any(host) AS host, any(harness) AS harness, anyIf(client, client != '') AS client, any(provider) AS provider, any(profile) AS profile,
      anyIf(project, project != '') AS project, anyIf(repo, repo != '') AS repo, argMaxIf(model, ts, model NOT IN ('', '<synthetic>', '(none)')) AS model,
      anyIf(worktree, worktree != '') AS worktree, anyLastIf(git_branch, git_branch NOT IN ('', 'HEAD')) AS git_branch, anyIf(cwd, cwd != '') AS cwd,
      arrayDistinct(arrayFlatten(groupArray(tickets))) AS tickets, arrayDistinct(arrayFlatten(groupArray(ticket_mentions))) AS ticket_mentions,
      arrayDistinct(arrayFlatten(groupArray(pr_refs))) AS pr_refs,
      uniqExact(part_uid) AS parts, uniqExactIf(part_uid, role = 'user' AND part_type = 'text') AS prompts,
      uniqExactIf(part_uid, part_type = 'tool_call') AS tool_calls, uniqExactIf(part_uid, part_type = 'tool_result' AND is_error = 1) AS tool_errors
    FROM idb.parts WHERE session_id IN (SELECT arrayJoin(walked_ids)) GROUP BY session_id
  ),
  -- Text is read only here, for the session nodes (the top, delegated and continued sessions): the app reads title and automation of those.
  prompts AS (
    SELECT session_id, argMin(left(text, 300), ts) AS first_prompt,
      argMinIf(leftUTF8(trim(replaceRegexpAll(text, '\\s+', ' ')), 200), ts, idb_useful_prompt(text)) AS useful_prompt
    FROM idb.parts
    WHERE session_id IN (SELECT arrayJoin(walk_roots)) AND role = 'user' AND part_type = 'text'
    GROUP BY session_id
  ),
  -- Owners are chosen among all sessions that have the request (idb.usage_unique); the groups join keeps the tree's owners only.
  tokens AS (
    SELECT owner.1 AS session_id, count() AS requests, sum(owner.2) AS input_tokens, sum(owner.3) AS output_tokens,
      sum(owner.4) AS cache_read_tokens, sum(owner.5) AS cache_write_tokens
    FROM (
      SELECT request_uid, argMin(tuple(session_id, i, o, cr, cw), tuple(t, session_id)) AS owner
      FROM (
        SELECT session_id, request_uid, argMax(ts, offset) AS t, argMax(input_tokens, offset) AS i, argMax(output_tokens, offset) AS o,
          argMax(cache_read_tokens, offset) AS cr, argMax(cache_write_tokens, offset) AS cw
        FROM idb.usage WHERE request_uid IN (SELECT request_uid FROM idb.usage WHERE session_id IN (SELECT arrayJoin(walked_ids)))
        GROUP BY session_id, request_uid
      )
      GROUP BY request_uid
    )
    GROUP BY session_id
  ),
  -- idb.agents and the titles are small: joined whole, so the walk is not named again here.
  node_stats AS (
    SELECT s.session_id AS session_id, s.root_session_id AS root_session_id, s.first_ts AS first_ts, s.last_ts AS last_ts, s.host AS host,
      s.harness AS harness, s.client AS client, s.provider AS provider, s.profile AS profile, s.project AS project, s.repo AS repo, s.model AS model,
      s.worktree AS worktree, s.git_branch AS git_branch, s.cwd AS cwd, s.tickets AS tickets, s.ticket_mentions AS ticket_mentions, s.pr_refs AS pr_refs,
      s.parts AS parts, s.prompts AS prompts, s.tool_calls AS tool_calls, s.tool_errors AS tool_errors,
      a.parent_session_id AS parent_session_id, a.parent_agent_id AS parent_agent_id, a.spawn_tool_call_id AS spawn_tool_call_id,
      toString(a.agent_type) AS agent_type, a.agent_description AS agent_description, m.meta_title AS meta_title, tm.t3_thread AS t3_thread,
      pr.first_prompt AS first_prompt, pr.useful_prompt AS useful_prompt,
      u.requests AS requests, u.input_tokens AS input_tokens, u.output_tokens AS output_tokens, u.cache_read_tokens AS cache_read_tokens, u.cache_write_tokens AS cache_write_tokens
    FROM stats AS s
    LEFT JOIN (SELECT * FROM idb.agents FINAL) AS a ON a.session_id = s.session_id AND a.host = s.host
    LEFT JOIN idb.session_meta_preferred AS m ON m.session_id = s.session_id
    -- The T3 Code thread of each native session: one row per session, so unmerged metadata rows never repeat a node.
    LEFT JOIN (SELECT session_id, argMax(thread_id, updated_at) AS t3_thread FROM idb.session_meta
               WHERE source = 't3-code' AND thread_id != '' GROUP BY session_id) AS tm ON tm.session_id = s.session_id
    LEFT JOIN tokens AS u ON u.session_id = s.session_id
    LEFT JOIN prompts AS pr ON pr.session_id = s.session_id
  ),
  -- One row per walked node, a run's agents folded into the run. n.session_id = '' marks a node with no stored lines (no LEFT JOIN match).
  -- The node's own link fields come from its own tree row (t.node = id).
  groups AS (
    SELECT if(t.kind = 'workflow_agent', t.parent, t.node) AS id, countIf(t.kind = 'workflow_agent') AS members,
      anyIf(t.kind, t.node = id) AS link_kind, anyIf(t.source, t.node = id) AS link_source, anyIf(t.spawn_ref, t.node = id) AS link_spawn,
      anyIf(t.detail, t.node = id) AS detail, anyIf(t.spawn_calls, t.node = id) AS spawn_calls, anyIf(t.tree_parent, t.node = id) AS tree_parent,
      minIf(t.link_ts, t.link_ts > 0) AS link_ts,
      anyIf(n.parent_session_id, n.session_id != '') AS parent_session_id, anyIf(n.parent_agent_id, n.session_id != '') AS parent_agent_id,
      anyIf(n.spawn_tool_call_id, n.session_id != '') AS spawn_tool_call_id, anyIf(n.agent_type, n.session_id != '') AS agent_type,
      anyIf(n.agent_description, n.session_id != '') AS agent_description, anyIf(n.meta_title, n.session_id != '') AS meta_title,
      anyIf(n.t3_thread, n.session_id != '') AS t3_thread,
      anyIf(n.root_session_id, n.session_id != '') AS root_session_id, minIf(n.first_ts, n.session_id != '') AS first_ts, maxIf(n.last_ts, n.session_id != '') AS last_ts,
      anyIf(n.host, n.session_id != '') AS host, anyIf(n.harness, n.session_id != '') AS harness, anyIf(n.client, n.session_id != '') AS client,
      anyIf(n.provider, n.session_id != '') AS provider, anyIf(n.profile, n.session_id != '') AS profile, anyIf(n.project, n.session_id != '') AS project,
      anyIf(n.repo, n.session_id != '') AS repo, topKIf(1)(n.model, n.session_id != '')[1] AS model, anyIf(n.worktree, n.session_id != '') AS worktree,
      anyIf(n.git_branch, n.session_id != '') AS git_branch, anyIf(n.cwd, n.session_id != '') AS cwd,
      arrayDistinct(arrayFlatten(groupArray(n.tickets))) AS tickets, arrayDistinct(arrayFlatten(groupArray(n.ticket_mentions))) AS ticket_mentions,
      arrayDistinct(arrayFlatten(groupArray(n.pr_refs))) AS pr_refs, anyIf(n.first_prompt, n.session_id != '') AS first_prompt,
      anyIf(n.useful_prompt, n.session_id != '') AS useful_prompt, countIf(n.session_id != '') > 0 AS stored,
      sum(n.parts) AS parts, sum(n.prompts) AS prompts, sum(n.tool_calls) AS tool_calls, sum(n.tool_errors) AS tool_errors,
      sum(n.requests) AS requests, sum(n.input_tokens) AS input_tokens, sum(n.output_tokens) AS output_tokens,
      sum(n.cache_read_tokens) AS cache_read_tokens, sum(n.cache_write_tokens) AS cache_write_tokens
    FROM tree AS t LEFT JOIN node_stats AS n ON n.session_id = t.node
    GROUP BY id
  ),
  -- idb.workflow_events is small: read whole, joined by run id.
  events AS (
    SELECT workflow_id, arrayFilter(p -> p != '', arrayDistinct(arrayMap(x -> x.3, arraySort(groupArrayIf((file_key, offset, phase), event_type = 'started'))))) AS phases,
      uniqExactIf(agent_id, event_type = 'result') AS done_agents, uniqExactIf(agent_id, event_type = 'failed') AS failed_agents
    FROM idb.workflow_events FINAL GROUP BY workflow_id
  ),
  -- Completion notices of the sessions that launched runs: (Workflow call id, status, time). A run's status is the newest notice over all
  -- its Workflow calls (a resumed run has one call per resume). Only the launchers are read: a notice scan of every session reads all their
  -- text (846 MB for one large root session).
  (SELECT groupArray((extract(text, '<tool-use-id>([^<]+)</tool-use-id>'), extract(text, '<status>([^<]+)</status>'), ts)) FROM idb.parts
   WHERE session_id IN (SELECT arrayJoin(walk_launchers)) AND role = 'user' AND part_type = 'text' AND startsWith(text, '<task-notification>')) AS notices
SELECT g.id AS session_id, g.parent_session_id AS parent_session_id, if(g.run, '', g.parent_agent_id) AS parent_agent_id,
  g.tree_parent AS tree_parent, g.root_session_id AS root_session_id,
  if(g.link_spawn != '' AND g.link_source != 't3-code', g.link_spawn, if(g.run, '', if(g.spawn_tool_call_id != '', g.spawn_tool_call_id, ns.call))) AS spawn_tool_call_id, g.spawn_calls AS spawn_calls,
  multiIf(g.run, 'workflow', g.link_kind IN ('', 'delegated', 'continuation'), 'session', 'subagent') AS node_kind, g.link_kind AS link_kind, g.link_source AS link_source,
  multiIf(g.run, 'workflow', g.link_kind IN ('', 'delegated', 'continuation'), '', g.agent_type) AS agent_type,
  if(g.run, leftUTF8(trim(replaceRegexpAll(JSONExtractString(g.detail, 'summary'), '\\s+', ' ')), 200), g.agent_description) AS agent_description,
  multiIf(g.first_ts > 0, toString(g.first_ts), g.link_ts > 0, toString(g.link_ts), '') AS first_ts,
  multiIf(g.last_ts > 0, toString(g.last_ts), g.link_ts > 0, toString(g.link_ts), '') AS last_ts,
  g.project AS project, g.worktree AS worktree, g.git_branch AS git_branch, g.cwd AS cwd, g.host AS host,
  multiIf(g.harness != '', g.harness, g.run, 'claude-code', JSONExtractString(g.detail, 'provider') = 'claude', 'claude-code',
          JSONExtractString(g.detail, 'provider') != '', JSONExtractString(g.detail, 'provider'), g.link_source = 't3-code', '', g.link_source) AS harness,
  g.client AS client, g.provider AS provider, g.profile AS profile, g.repo AS repo, g.model AS model,
  idb_project_tickets(g.project, g.tickets) AS tickets, idb_project_tickets(g.project, g.ticket_mentions) AS ticket_mentions, g.pr_refs AS pr_refs, g.parts AS parts, g.prompts AS prompts,
  g.tool_calls AS tool_calls, g.tool_errors AS tool_errors, g.requests AS requests,
  idb_session_origin(g.client) AS origin, if(g.run, '', idb_session_automation(g.client, g.first_prompt)) AS automation,
  g.input_tokens AS input_tokens, g.output_tokens AS output_tokens, g.cache_read_tokens AS cache_read_tokens, g.cache_write_tokens AS cache_write_tokens,
  input_tokens + cache_write_tokens + output_tokens AS fresh_tokens,
  if(requests = 0, 0, round((input_tokens + cache_read_tokens + cache_write_tokens) / requests)) AS avg_context_tokens,
  if(g.link_kind = '' AND NOT g.run, g.useful_prompt, '') AS prompt_title,
  multiIf(g.run, if(agent_description != '', agent_description, if(JSONExtractString(g.detail, 'workflowName') != '', JSONExtractString(g.detail, 'workflowName'), g.id)),
          g.meta_title != '', g.meta_title, node_kind = 'subagent', agent_description,
          prompt_title != '', prompt_title, g.useful_prompt != '', g.useful_prompt, g.first_prompt != '', leftUTF8(trim(replaceRegexpAll(g.first_prompt, '\\s+', ' ')), 200),
          JSONExtractString(g.detail, 'title')) AS title,
  if(g.run, g.members, 0) AS agents, if(g.run, ev.done_agents, 0) AS done_agents, if(g.run, ev.failed_agents, 0) AS failed_agents,
  if(g.run, ev.phases, CAST([], 'Array(String)')) AS phases, if(g.run, JSONExtractString(g.detail, 'workflowName'), '') AS workflow_name,
  if(g.run, arrayReverseSort(n -> n.3, arrayFilter(n -> has(g.spawn_calls, n.1), notices))[1].2, '') AS workflow_status,
  g.t3_thread AS t3_thread
FROM (SELECT *, startsWith(id, 'wf_') AS run FROM groups) AS g
LEFT JOIN events AS ev ON ev.workflow_id = g.id
LEFT JOIN named_spawns AS ns ON ns.child = g.id
WHERE g.stored OR g.link_kind != '' OR length(walked_ids) > 1
ORDER BY tree_parent != '', first_ts
