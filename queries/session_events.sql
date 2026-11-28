-- @title Session events
-- @description The events of one session for the timeline: compactions, workflow runs, subagents, commits and errors.
-- Detail: The event marks of one session node, for the reader's timeline rail, in transcript order (session_transcript.n). Prompts are not here: session_turns.sql has one row per prompt. kind: compaction (Claude Code summarized the conversation), workflow (a Workflow call: the launch or a resume of a Workflow run; label Workflow, text the launch summary from the call's result, else the script's meta description), spawn (an Agent or Task call), commit (a shell command that ran git commit or gh pr create with exit code 0; label is git commit or gh pr create), error (a tool call whose result has the error flag or a non-zero exit code, or a tool result with the error flag and no call in this node). n is the part to show: for a tool call, the n of the call. end_n is the n of the call's result (the end of a subagent run in this transcript), else n. text is the first 600 characters: the summary, the subagent prompt, the shell command, or the error output. total is the node's part count. At most 400 events, filled in this order: compactions, Workflow calls, subagent starts, errors, commits; a kind that does not fit is thinned evenly over the node. The numbered CTE is MATERIALIZED, so ClickHouse scans the node's parts once.
-- @param node | Session node ID
-- @hidden
WITH numbered AS MATERIALIZED (
  SELECT ts, role, part_type, text, tool_call_id, tool_name, tool_input, is_error, harness,
    row_number() OVER (ORDER BY ts, file_key, offset, part_index) AS n
  FROM idb.parts FINAL
  WHERE session_id = {node:String}
),
results AS (
  SELECT tool_call_id, min(n) AS result_n, argMin(text, n) AS result_text, argMin(is_error, n) AS result_error
  FROM numbered
  WHERE part_type = 'tool_result' AND tool_call_id != ''
  GROUP BY tool_call_id
),
calls AS (
  SELECT p.n AS n, p.ts AS ts, toString(p.tool_name) AS tool_name, p.tool_call_id AS tool_call_id, p.tool_input AS tool_input,
    r.result_n AS result_n, r.result_text AS result_text, r.result_error AS result_error,
    multiIf(p.tool_name IN ('Bash', 'Monitor'), JSONExtractString(p.tool_input, 'command'),
            p.tool_name = 'exec_command', JSONExtractString(p.tool_input, 'cmd'),
            p.tool_name IN ('shell', 'local_shell', 'shell_command'), arrayElement(JSONExtract(p.tool_input, 'command', 'Array(String)'), -1),
            '') AS shell_command,
    if(shell_command = '', [], idb_shell_heads(shell_command)) AS heads,
    multiIf(r.result_n = 0 OR (shell_command = '' AND p.tool_name != 'exec'), NULL,
            p.harness = 'claude-code', if(r.result_error = 1, toInt32OrNull(extract(r.result_text, '^Exit code (-?[0-9]+)')), toNullable(toInt32(0))),
            toInt32OrNull(ifNull(nullIf(arrayFirst(x -> x != '0', extractAll(r.result_text, '"exit_code":(-?[0-9]+)')), ''),
                                 arrayElement(extractAll(r.result_text, '"exit_code":(-?[0-9]+)'), 1)))) AS exit_code
  FROM numbered AS p
  LEFT JOIN results AS r ON r.tool_call_id = p.tool_call_id
  WHERE p.part_type = 'tool_call'
),
events AS (
  SELECT 'compaction' AS kind, 1 AS priority, n, n AS end_n, ts, 'Conversation summarized' AS label, leftUTF8(text, 600) AS text,
    CAST(NULL, 'Nullable(Int32)') AS exit_code, '' AS tool_name, '' AS tool_call_id
  FROM numbered
  WHERE role = 'user' AND part_type = 'text' AND match(text, '^\\s*This session is being continued from a previous conversation')
  UNION ALL
  SELECT 'workflow', 2, n, greatest(n, result_n), ts, 'Workflow',
    leftUTF8(if(position(result_text, 'Summary: ') > 0, extract(result_text, 'Summary: ([^\\n]*)'),
                extract(JSONExtractString(tool_input, 'script'), 'description:\\s*[''"`]([^''"`]*)')), 600),
    NULL, tool_name, tool_call_id
  FROM calls
  WHERE tool_name = 'Workflow'
  UNION ALL
  SELECT 'spawn', 3, n, greatest(n, result_n), ts,
    concat(if(JSONExtractString(tool_input, 'subagent_type') = '', 'subagent', JSONExtractString(tool_input, 'subagent_type')),
           if(JSONExtractString(tool_input, 'description') != '', concat(': ', JSONExtractString(tool_input, 'description')), '')),
    leftUTF8(JSONExtractString(tool_input, 'prompt'), 600), NULL, tool_name, tool_call_id
  FROM calls
  WHERE tool_name IN ('Agent', 'Task')
  UNION ALL
  SELECT 'commit', 5, n, n, ts, if(has(heads, 'git commit'), 'git commit', 'gh pr create'), leftUTF8(shell_command, 600), exit_code, tool_name, tool_call_id
  FROM calls
  WHERE exit_code = 0 AND (has(heads, 'git commit') OR match(shell_command, '\\bgh\\s+pr\\s+create\\b'))
  UNION ALL
  SELECT 'error', 4, n, n, ts, concat(tool_name, if(length(heads) > 0, concat(' ', idb_shell_primary(heads)), '')), leftUTF8(result_text, 600), exit_code, tool_name, tool_call_id
  FROM calls
  WHERE result_n > 0 AND (result_error = 1 OR ifNull(exit_code, 0) != 0)
  UNION ALL
  SELECT 'error', 4, n, n, ts, 'Tool result', leftUTF8(text, 600), NULL, '', tool_call_id
  FROM numbered
  WHERE part_type = 'tool_result' AND is_error = 1
    AND (tool_call_id = '' OR tool_call_id NOT IN (SELECT tool_call_id FROM numbered WHERE part_type = 'tool_call' AND tool_call_id != ''))
)
SELECT kind, n, end_n, ts, label, text, exit_code, tool_name, tool_call_id, (SELECT count() FROM numbered) AS total
FROM (
  SELECT *, row_number() OVER (PARTITION BY kind ORDER BY n) AS i, count() OVER (PARTITION BY kind) AS c,
    count() OVER (ORDER BY priority RANGE BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) - c AS before,
    greatest(toInt64(0), toInt64(400) - toInt64(before)) AS room
  FROM events
)
WHERE intDiv(toInt64(i) * room, toInt64(c)) > intDiv((toInt64(i) - 1) * room, toInt64(c))
ORDER BY n, priority
SETTINGS enable_materialized_cte = 1
