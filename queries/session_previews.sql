-- @title Session tree previews
-- @description The prompt and the last reply of each session in a session tree, for the preview cards.
-- Detail: For each node that session_tree.sql returns for the given session: the prompt and the last assistant text, each cut to 1,200 characters, for the quick-look cards. A subagent's prompt is its first user text (its task), without a leading <teammate-message ...> tag or <fork-boilerplate> block. The top session's prompt is the first useful user text (idb_useful_prompt: a person wrote it, not a harness); without one, the first user text. A node that ends with a StructuredOutput call (most workflow agents) answers with that call's top-level fields as a Markdown list (strings in full, arrays and objects as counts), when the call is its last reply. A Workflow run's prompt is its launch summary and its response the result of its newest completion notice over all its Workflow calls. With workflow set to a run id (wf_…): the same for each agent of that run instead, whose prompt is its computed task without the harness preamble; with phase also set, only the agents that the run's journal started in that phase.
-- @param session | Session ID
-- @param workflow = | Workflow run ID: its agents instead of the tree
-- @param phase = | Phase name: only the agents of that phase in the run (empty: every agent)
-- @hidden
-- - The walk (between the walk markers) is the same block as in session_tree.sql.
-- - No FINAL: argMin and argMax by (ts, offset, part_index) pick the same part from unmerged duplicates.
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
  tree AS (SELECT w.1 AS node, w.3 AS parent, w.4 AS kind, w.6 AS spawn_ref, w.7 AS detail, w.8 AS spawn_calls FROM (SELECT arrayJoin(walked) AS w)),
  edges AS (
    SELECT child_id AS child, argMin(tuple(parent_id, toString(kind)), tuple(source = 't3-code', spawn_ref = '', ts, parent_id)) AS pick
    FROM idb.links WHERE {workflow:String} != '' AND parent_id = {workflow:String} AND kind = 'workflow_agent' GROUP BY child_id
  ),
  phase_agents AS (
    SELECT DISTINCT agent_id FROM idb.workflow_events FINAL
    WHERE {phase:String} != '' AND workflow_id = {workflow:String} AND event_type = 'started' AND phase = {phase:String} AND agent_id != ''
  ),
  targets AS (
    SELECT node FROM tree WHERE {workflow:String} = '' AND kind != 'workflow_agent' AND NOT startsWith(node, 'wf_')
    UNION ALL
    SELECT child FROM edges WHERE pick.1 = {workflow:String} AND pick.2 = 'workflow_agent'
      AND ({phase:String} = '' OR child IN (SELECT agent_id FROM phase_agents))
  ),
  notices AS (
    SELECT extract(text, '<tool-use-id>([^<]+)</tool-use-id>') AS spawn, extract(text, '(?s)<result>(.*)</result>') AS result, ts
    FROM idb.parts
    WHERE {workflow:String} = '' AND session_id IN (SELECT arrayJoin(walk_launchers)) AND role = 'user'
      AND part_type = 'text' AND startsWith(text, '<task-notification>')
  )
SELECT session_id,
  leftUTF8(multiIf(session_id = top_node AND useful_prompt != '', useful_prompt,
                   computed != '', replaceRegexpAll(replaceRegexpAll(replaceRegexpOne(computed, '^\\s*\\[Workflow harness[^\\]]*\\][^\\n]*\\n', ''), '\\n  ', '\n'), '^\\s+|\\s+$', ''),
                   match(first_prompt, '^\\s*\\[Workflow harness'), replaceRegexpAll(replaceRegexpAll(replaceRegexpOne(first_prompt, '^\\s*\\[Workflow harness[^\\]]*\\][^\\n]*\\n', ''), '\\n  ', '\n'), '^\\s+|\\s+$', ''),
                   replaceRegexpOne(replaceRegexpOne(first_prompt, '(?s)^\\s*<fork-boilerplate>.*?</fork-boilerplate>\\s*', ''), '^\\s*<teammate-message[^>]*>\\s*', '')), 1200) AS prompt,
  if(structured != '' AND structured_at >= reply_at,
     leftUTF8(arrayStringConcat(arrayMap(k -> concat('- **', k, '**: ',
       multiIf(JSONType(structured, k) = 'String', replaceRegexpAll(JSONExtractString(structured, k), '\\s+', ' '),
               JSONType(structured, k) = 'Array', concat(toString(JSONLength(structured, k)), ' items'),
               JSONType(structured, k) = 'Object', concat(toString(JSONLength(structured, k)), ' fields'),
               JSONExtractRaw(structured, k))), JSONExtractKeys(structured)), '\n'), 1200),
     reply) AS response
FROM (
  SELECT session_id,
    argMinIf(leftUTF8(text, 1200), (ts, offset, part_index), role = 'user' AND idb_useful_prompt(text)) AS useful_prompt,
    argMinIf(leftUTF8(text, 2400), (ts, offset, part_index), role = 'user') AS first_prompt,
    argMinIf(leftUTF8(text, 4000), (ts, offset, part_index), role = 'user' AND startsWith(text, '[Workflow harness — computed task]')) AS computed,
    argMaxIf(leftUTF8(text, 1200), (ts, offset, part_index), role = 'assistant' AND part_type = 'text') AS reply,
    maxIf((ts, offset, part_index), role = 'assistant' AND part_type = 'text') AS reply_at,
    argMaxIf(tool_input, (ts, offset, part_index), part_type = 'tool_call') AS structured,
    maxIf((ts, offset, part_index), part_type = 'tool_call') AS structured_at
  FROM idb.parts
  WHERE session_id IN (SELECT node FROM targets)
    AND ((part_type = 'text' AND role IN ('user', 'assistant') AND trim(text) != '') OR (part_type = 'tool_call' AND tool_name = 'StructuredOutput'))
  GROUP BY session_id
)
UNION ALL
SELECT r.node, leftUTF8(JSONExtractString(any(r.detail), 'summary'), 1200), leftUTF8(trim(argMax(n.result, n.ts)), 1200)
FROM (SELECT node, detail, arrayJoin(if(empty(spawn_calls), [''], spawn_calls)) AS call FROM tree WHERE {workflow:String} = '' AND kind = 'workflow') AS r
LEFT JOIN notices AS n ON n.spawn = r.call AND r.call != ''
GROUP BY r.node
