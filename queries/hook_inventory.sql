-- @title Hook inventory
-- @description The active hook sources of one machine and agent, with their hook version, hook key, the analysis of the key and the recorded runs (spec hook-inventory, spec ai-feature-followups M3).
-- Detail: One row per active row of idb.hook_sources (FINAL, active = 1) of the machine and agent, with the facts of its version from idb.hooks (no script text: hook_version.sql reads it), its hook key (idb_hook_key, stack/sql/103-hook-keys.sql), the if rule of its handler, the analysis of the key from ai.hook_analyses (FINAL, deleted = 0: the newest row by updated_at of any version of the key; empty columns when there is none), the all-time recorded runs of the same machine, agent, event and command (matched on command or expanded_command), and the all-time runs of the event that do not name their command. agent is claude-code or codex. The Hooks tab decides which sources apply to a session (folder and disabled_in). Before stack/sql/099-hooks.sql exists, @optional makes the explorer answer no rows with missingTables.
-- @param machine | Machine name (idb.hook_sources.host)
-- @param agent | Agent: claude-code or codex
-- @optional idb.hooks idb.hook_sources idb.hook_runs ai.hook_analyses
-- @hidden
WITH
  sources AS (
    SELECT * FROM idb.hook_sources FINAL
    WHERE host = {machine:String} AND agent = {agent:String} AND active = 1
  ),
  versions AS (
    SELECT version_id, handler_type, handler, script_sha256, script_bytes, script_status,
      idb_hook_key(agent, event, command, JSONExtractRaw(handler, 'args'), script_status, script_sha256) AS hook_key
    FROM idb.hooks FINAL
    WHERE version_id IN (SELECT version_id FROM sources)
  ),
  key_versions AS (
    SELECT version_id, idb_hook_key(agent, event, command, JSONExtractRaw(handler, 'args'), script_status, script_sha256) AS hook_key
    FROM idb.hooks FINAL
    WHERE hook_key IN (SELECT hook_key FROM versions)
  ),
  analyses AS (
    SELECT k.hook_key AS hook_key, a.* FROM (SELECT * FROM ai.hook_analyses FINAL WHERE deleted = 0) AS a
    INNER JOIN key_versions AS k ON k.version_id = a.version_id
    ORDER BY a.updated_at DESC
    LIMIT 1 BY k.hook_key
  ),
  run_rows AS (
    SELECT * FROM idb.hook_runs FINAL
    WHERE host = {machine:String} AND harness = {agent:String}
    LIMIT 1 BY part_uid
  ),
  by_command AS (
    SELECT event, command, count() AS runs, countIf(is_error = 1) AS failures, max(ts) AS last_ts FROM run_rows
    WHERE command != '' GROUP BY event, command
  ),
  commandless AS (
    SELECT event, count() AS runs FROM run_rows WHERE command = '' GROUP BY event
  )
SELECT s.source_kind AS source_kind, s.source_path AS source_path, s.source_label AS source_label, s.folder AS folder,
  s.disabled_in AS disabled_in, s.hook_id AS hook_id, s.version_id AS version_id, s.event AS event, s.matcher AS matcher,
  s.command AS command, s.expanded_command AS expanded_command, s.script_path AS script_path, s.changed_at AS changed_at,
  v.handler_type AS handler_type, v.handler AS handler, v.script_bytes AS script_bytes, v.script_status AS script_status,
  v.hook_key AS hook_key, JSONExtractString(v.handler, 'if') AS if_rule,
  a.status AS analysis_status, a.model AS analysis_model, a.sent_script AS sent_script, a.executes AS executes, a.effect AS effect,
  a.purpose AS purpose, a.unexpected AS unexpected, a.unexpected_reason AS unexpected_reason, a.unused AS unused,
  a.unused_reason AS unused_reason, a.error AS analysis_error, a.updated_at AS analyzed_at,
  c1.runs + if(s.expanded_command != s.command, c2.runs, 0) AS all_runs,
  c1.failures + if(s.expanded_command != s.command, c2.failures, 0) AS all_failures,
  greatest(c1.last_ts, if(s.expanded_command != s.command, c2.last_ts, c1.last_ts)) AS all_last_ts,
  e.runs AS commandless_runs
FROM sources AS s
LEFT JOIN versions AS v ON v.version_id = s.version_id
LEFT JOIN analyses AS a ON a.hook_key = v.hook_key
LEFT JOIN by_command AS c1 ON c1.event = s.event AND c1.command = s.command
LEFT JOIN by_command AS c2 ON c2.event = s.event AND c2.command = s.expanded_command
LEFT JOIN commandless AS e ON e.event = s.event
ORDER BY s.event, s.matcher, s.command, s.source_kind, s.folder
