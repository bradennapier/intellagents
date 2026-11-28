-- @title Session tree activity
-- @description Tool calls, tool errors, fresh tokens and cache reads of each node of a session tree, in time buckets. The session tree drawer reads it for the summary of the visible time range and the activity strip.
-- Detail: One row per node and bucket that has activity. bucket_ms is the start of the bucket in Unix milliseconds. A Workflow run's agents count for the run, as in session_tree.sql. Tokens count each model request once, for the session that has it first, as in session_tree.sql. fresh_tokens is input, cache write and output tokens. cache_read_tokens is the cache read tokens of the same requests (not part of fresh_tokens).
-- @param session | Session ID
-- @param step | Bucket length in milliseconds
-- @hidden
-- - The walk is the block of session_tree.sql (explorer/tests/queries.mjs checks that the copies match).
-- - Each count is safe with unmerged duplicates (uniqExact of part_uid, the last line of each request), so no FINAL.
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
    SELECT w.1 AS node, if(w.4 = 'workflow_agent', w.3, w.1) AS id
    FROM (SELECT arrayJoin(walked) AS w)
  ),
  steps AS (
    SELECT t.id AS id, intDiv(toUnixTimestamp64Milli(p.ts), {step:UInt32}) AS bucket,
      uniqExactIf(p.part_uid, p.part_type = 'tool_call') AS tool_calls,
      uniqExactIf(p.part_uid, p.part_type = 'tool_result' AND p.is_error = 1) AS tool_errors
    FROM idb.parts AS p INNER JOIN tree AS t ON t.node = p.session_id
    WHERE p.session_id IN (SELECT arrayJoin(walked_ids)) AND p.part_type IN ('tool_call', 'tool_result')
    GROUP BY id, bucket
  ),
  requests AS (
    SELECT owner.1 AS session_id, owner.2 AS t, owner.3 AS fresh, owner.4 AS cached
    FROM (
      SELECT request_uid, argMin(tuple(session_id, t, i + cw + o, cr), tuple(t, session_id)) AS owner
      FROM (
        SELECT session_id, request_uid, argMax(ts, offset) AS t, argMax(input_tokens, offset) AS i, argMax(output_tokens, offset) AS o,
          argMax(cache_write_tokens, offset) AS cw, argMax(cache_read_tokens, offset) AS cr
        FROM idb.usage WHERE request_uid IN (SELECT request_uid FROM idb.usage WHERE session_id IN (SELECT arrayJoin(walked_ids)))
        GROUP BY session_id, request_uid
      )
      GROUP BY request_uid
    )
  ),
  tokens AS (
    SELECT t.id AS id, intDiv(toUnixTimestamp64Milli(r.t), {step:UInt32}) AS bucket, sum(r.fresh) AS fresh_tokens, sum(r.cached) AS cache_read_tokens
    FROM requests AS r INNER JOIN tree AS t ON t.node = r.session_id
    GROUP BY id, bucket
  )
SELECT id AS session_id, bucket * {step:UInt32} AS bucket_ms, sum(calls) AS tool_calls, sum(errors) AS tool_errors, sum(fresh) AS fresh_tokens,
  sum(cached) AS cache_read_tokens
FROM (
  SELECT id, bucket, tool_calls AS calls, tool_errors AS errors, toUInt64(0) AS fresh, toUInt64(0) AS cached FROM steps
  UNION ALL
  SELECT id, bucket, toUInt64(0), toUInt64(0), toUInt64(fresh_tokens), toUInt64(cache_read_tokens) FROM tokens
)
GROUP BY session_id, bucket_ms
ORDER BY session_id, bucket_ms
