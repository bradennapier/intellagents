-- @title Session hook runs
-- @description The recorded hook runs of the nodes of one session, one row per hook (spec hook-inventory).
-- Detail: Rows of idb.hook_runs (one per recorded Claude Code hook run, with its whole command) for each node in nodes (comma-separated session_id values and Workflow run IDs). A Workflow run ID (wf_…) adds the agents of that run, as session_media_index.sql does, because the session tree has one row per run. A forked session copies lines into a new file, so each part_uid counts once. A run with no command takes the command of a run with the same session, toolUseID and event; else it groups by hook_name with an empty hook_command. In a group with a command, the records of one session and toolUseID are one run (a hook runs once for each tool call and event, and its added context is a second record). Codex records no hook runs. Claude Code records a run only when the hook writes output or fails, so the counts are lower bounds. Before stack/sql/099-hooks.sql exists, @optional makes the explorer answer no rows with missingTables.
-- @param nodes | Session node IDs and Workflow run IDs, comma-separated
-- @optional idb.hook_runs
-- @hidden
WITH
  splitByChar(',', {nodes:String}) AS given,
  agents AS (
    SELECT DISTINCT child_id AS node FROM idb.links
    WHERE kind = 'workflow_agent' AND parent_id IN (SELECT arrayJoin(given)) AND startsWith(parent_id, 'wf_')
  ),
  scope AS (
    SELECT arrayJoin(given) AS node
    UNION ALL
    SELECT node FROM agents
  ),
  runs AS (
    SELECT * FROM idb.hook_runs FINAL
    WHERE session_id IN (SELECT node FROM scope)
    LIMIT 1 BY part_uid
  ),
  named AS (
    SELECT session_id, tool_use_id, event, any(command) AS paired FROM runs
    WHERE command != '' AND tool_use_id != ''
    GROUP BY session_id, tool_use_id, event
  )
SELECT r.harness AS harness, r.host AS host, r.event AS event, if(r.command != '', r.command, n.paired) AS hook_command,
  if(hook_command = '', r.hook_name, '') AS group_name,
  uniqExact(if(hook_command != '' AND r.tool_use_id != '', concat(r.session_id, '/', r.tool_use_id), r.part_uid)) AS runs,
  countIf(r.is_error = 1) AS failures, avgOrNull(r.duration_ms) AS avg_ms, maxOrNull(r.duration_ms) AS max_ms,
  min(r.ts) AS first_ts, max(r.ts) AS last_ts, argMax(r.part_uid, r.ts) AS last_part,
  argMaxIf(r.part_uid, r.ts, r.is_error = 1) AS last_failure_part, argMax(r.session_id, r.ts) AS last_node,
  arraySort(groupUniqArray(r.hook_name)) AS hook_names, arraySort(groupUniqArray(r.kind)) AS kinds,
  arraySort(groupUniqArrayIf(assumeNotNull(r.exit_code), isNotNull(r.exit_code))) AS exit_codes
FROM runs AS r
LEFT JOIN named AS n ON n.session_id = r.session_id AND n.tool_use_id = r.tool_use_id AND n.event = r.event
GROUP BY harness, host, event, hook_command, group_name
ORDER BY failures DESC, runs DESC, event, hook_command, group_name
