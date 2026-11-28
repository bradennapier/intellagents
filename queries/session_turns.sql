-- @title Session turns
-- @description The turns of one session for the timeline. Each prompt starts a turn.
-- Detail: The turns of one session node, for the reader's timeline rail. Each user prompt starts a turn. A prompt is the first user text part of a message (a Codex message can hold several), and context text, the compaction summary and machine-written user text such as skill text, teammate messages, hook feedback, image notes and interrupt notes are not prompts. Parts before the first prompt belong to turn 1; a node with no prompt has one turn. n is the prompt's part (session_transcript.n), else the turn's first part; first_n and last_n are the turn's part range. ts is the prompt time, last_ts the time of the turn's last part. work_end_ts is the time of the turn's last part that is not a text from outside the agent (an agent part, a tool call, a tool result or thinking), never before ts; a turn with no such part ends at ts. Texts from outside after it (for example a compaction notice before the next prompt) are waiting, not work. active_ms is the time that the agent worked in the turn: the sum of the gaps between neighbouring parts after the turn's first part, without each gap of 5 minutes or more that ends at a text from outside the agent (a user, developer or system part that is not a tool result). idle_ms is the sum of those gaps: the session waited there, for example until a context handoff or a refreshed tool list continued it. A gap that ends at a tool result, a tool call, thinking or agent text always counts as work, so a long tool run or a subagent counts. The activity counts use the kinds of session_activity.sql. errors counts tool calls whose result has the error flag or a non-zero exit code. fresh_tokens = input + cache writes + output of the model requests that ended in the turn. files: at most 3 files that Edit, MultiEdit, Write, NotebookEdit or apply_patch changed, most changes first (ties by path), with file_edits and file_count (all files). commands: at most 3 shell commands, failures first, each cut to 120 characters on one line, with exit_codes and command_count (all commands). spawn_ids: the tool call IDs of the Agent and Task calls (session_tree.spawn_tool_call_id). prompt is the first 1,000 characters of the prompt; reply is the first 1,000 characters of the turn's last assistant text; both are empty unless texts is 1 (the rail loads them on the first hover). A part that a second transcript file repeats (the same part_uid: a session file in two project folders after a worktree rename) counts once: the first copy keeps its n, so n still matches session_transcript, and total still counts every part. The fresh tokens use the same prompts as the turns (one per message). prompt_uid is the part_uid of the prompt (else of the turn's first part): a stable link target. A prompt also excludes the delegated-task notices (Delegated task node:delegated-task:) and the background command notices (Background command completed (exit N):): they are notices that a tool or a harness wrote. model is the first model of an assistant part in the turn. tools and tool_uses: at most 4 tool names of the turn with their call counts, most calls first (ties by name). failed_uids, failed_tools, failed_labels and failed_codes: at most 5 failed tool calls of the turn in part order, with the call's part_uid, its tool name, its shell command or file on one line (120 characters) and its exit code. The numbered CTE is MATERIALIZED, so ClickHouse scans the node's parts once, not once per reference. Its text keeps the first 1,000 characters of every part except a tool result, which the exit codes read whole: that keeps the memory of a long node low.
-- @param node | Session node ID
-- @param texts = 0 | 1 = include the prompt and reply text
-- @hidden
WITH numbered AS MATERIALIZED (
  SELECT ts, file_key, offset, part_index, role, part_type, part_uid, model,
    if(part_type = 'tool_result', text, leftUTF8(text, 1000)) AS text, tool_call_id, tool_name, tool_input, is_error, harness,
    row_number() OVER (ORDER BY ts, file_key, offset, part_index) AS n,
    count() OVER () AS part_total,
    toUInt64(role = 'user' AND part_type = 'text' AND trim(text) != ''
      AND idb_useful_prompt(text)
      AND NOT startsWith(text, 'Delegated task node:delegated-task:')
      AND NOT match(text, '^Background command completed \\(exit -?[0-9]+\\):')) AS is_prompt,
    multiIf(part_type = 'thinking', 'think',
            part_type = 'text', 'talk',
            part_type != 'tool_call', '',
            tool_name IN ('Read', 'Grep', 'Glob', 'LS', 'NotebookRead', 'WebFetch', 'WebSearch', 'ToolSearch', 'read_file', 'list_dir', 'grep_files', 'view_image'), 'read',
            tool_name IN ('Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'apply_patch'), 'edit',
            tool_name IN ('Bash', 'Monitor', 'BashOutput', 'KillShell', 'exec', 'exec_command', 'shell', 'local_shell', 'shell_command', 'write_stdin'), 'run',
            'other') AS activity
  FROM idb.parts FINAL
  WHERE session_id = {node:String}
),
copies AS (
  SELECT part_uid, min((ts, file_key, offset, part_index)) AS first_copy
  FROM numbered
  WHERE part_uid != ''
  GROUP BY part_uid
  HAVING count() > 1
),
parts AS (
  SELECT *, greatest(toUInt64(1), sum(starts) OVER (ORDER BY n ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)) AS turn
  FROM (
    SELECT *, toUInt64(is_prompt = 1 AND row_number() OVER (PARTITION BY file_key, offset, is_prompt ORDER BY part_index) = 1) AS starts,
      toUInt64(greatest(0, toUnixTimestamp64Milli(ts) - toUnixTimestamp64Milli(lagInFrame(ts, 1, ts) OVER (ORDER BY n ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)))) AS gap_ms,
      toUInt64(role IN ('user', 'developer', 'system') AND part_type NOT IN ('tool_result', 'tool_call', 'thinking')) AS from_outside
    FROM numbered
    WHERE part_uid NOT IN (SELECT part_uid FROM copies) OR (ts, file_key, offset, part_index) IN (SELECT first_copy FROM copies)
  )
),
results AS (
  SELECT tool_call_id, min(n) AS result_n, argMin(text, n) AS result_text, argMin(is_error, n) AS result_error
  FROM parts
  WHERE part_type = 'tool_result' AND tool_call_id != ''
  GROUP BY tool_call_id
),
calls AS (
  SELECT p.turn AS turn, p.n AS n, p.part_uid AS uid, toString(p.tool_name) AS tool_name, p.tool_call_id AS tool_call_id, p.activity AS activity,
    r.result_n AS result_n, r.result_error AS result_error,
    multiIf(p.tool_name IN ('Bash', 'Monitor'), JSONExtractString(p.tool_input, 'command'),
            p.tool_name = 'exec_command', JSONExtractString(p.tool_input, 'cmd'),
            p.tool_name IN ('shell', 'local_shell', 'shell_command'), arrayElement(JSONExtract(p.tool_input, 'command', 'Array(String)'), -1),
            '') AS shell_command,
    multiIf(r.result_n = 0 OR (shell_command = '' AND p.tool_name != 'exec'), NULL,
            p.harness = 'claude-code', if(r.result_error = 1, toInt32OrNull(extract(r.result_text, '^Exit code (-?[0-9]+)')), toNullable(toInt32(0))),
            toInt32OrNull(ifNull(nullIf(arrayFirst(x -> x != '0', extractAll(r.result_text, '"exit_code":(-?[0-9]+)')), ''),
                                 arrayElement(extractAll(r.result_text, '"exit_code":(-?[0-9]+)'), 1)))) AS exit_code,
    if(p.activity = 'edit',
       if(p.tool_name = 'apply_patch', extract(p.tool_input, '\\*\\*\\* (?:Update|Add|Delete) File: ([^\\n"\\\\]+)'),
          if(JSONExtractString(p.tool_input, 'file_path') != '', JSONExtractString(p.tool_input, 'file_path'), JSONExtractString(p.tool_input, 'notebook_path'))),
       '') AS file
  FROM parts AS p
  LEFT JOIN results AS r ON r.tool_call_id = p.tool_call_id
  WHERE p.part_type = 'tool_call'
),
call_stats AS (
  SELECT turn, countIf(result_n > 0 AND (result_error = 1 OR ifNull(exit_code, 0) != 0)) AS errors,
    groupArrayIf(tool_call_id, tool_name IN ('Agent', 'Task') AND tool_call_id != '') AS spawn_ids,
    sumMapIf([tool_name], [toUInt64(1)], tool_name != '') AS tool_map,
    arraySlice(arraySort(x -> (-toInt64(x.2), x.1), arrayZip(tool_map.1, tool_map.2)), 1, 4) AS tool_top,
    arraySlice(arraySort(x -> x.5, groupArrayIf((uid, tool_name, leftUTF8(trim(replaceRegexpAll(if(shell_command != '', shell_command, file), '\\s+', ' ')), 120), exit_code, n),
      result_n > 0 AND (result_error = 1 OR ifNull(exit_code, 0) != 0))), 1, 5) AS failed_top
  FROM calls
  GROUP BY turn
),
files AS (
  SELECT turn, arraySlice(arraySort(x -> (-toInt64(x.2), x.1), groupArray((file, edits))), 1, 3) AS top, count() AS file_count
  FROM (SELECT turn, file, count() AS edits FROM calls WHERE file != '' GROUP BY turn, file)
  GROUP BY turn
),
commands AS (
  SELECT turn, arraySlice(arraySort(x -> (ifNull(x.2, 0) = 0, x.3), groupArray((leftUTF8(trim(replaceRegexpAll(shell_command, '\\s+', ' ')), 120), exit_code, n))), 1, 3) AS top,
    count() AS command_count
  FROM calls
  WHERE shell_command != ''
  GROUP BY turn
),
usage AS (
  SELECT turn, sum(fresh) AS fresh_tokens
  FROM (
    SELECT is_usage, fresh, greatest(toUInt64(1), sum(is_prompt) OVER (ORDER BY ts, file_key, offset, part_index ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)) AS turn
    FROM (
      SELECT ts, file_key, offset, toUInt64(part_index) AS part_index, starts AS is_prompt, toUInt64(0) AS fresh, 0 AS is_usage FROM parts
      UNION ALL
      SELECT ts, file_key, offset, toUInt64(4294967296), toUInt64(0), input_tokens + cache_write_tokens + output_tokens, 1
      FROM idb.usage FINAL
      WHERE session_id = {node:String}
    )
  )
  WHERE is_usage = 1
  GROUP BY turn
),
turns AS (
  SELECT turn, if(countIf(is_prompt = 1) > 0, minIf(n, is_prompt = 1), min(n)) AS prompt_n,
    if(countIf(is_prompt = 1) > 0, argMinIf(part_uid, n, is_prompt = 1), argMin(part_uid, n)) AS prompt_uid,
    argMinIf(toString(model), n, role = 'assistant' AND model != '') AS model, min(n) AS first_n, max(n) AS last_n, any(part_total) AS total,
    if(countIf(is_prompt = 1) > 0, argMinIf(ts, n, is_prompt = 1), min(ts)) AS prompt_ts, max(ts) AS last_ts,
    if(countIf(from_outside = 0) > 0, greatest(prompt_ts, maxIf(ts, from_outside = 0)), prompt_ts) AS work_end_ts,
    countIf(activity IN ('read', 'edit', 'run', 'other')) AS tool_calls,
    countIf(activity = 'read') AS reads, countIf(activity = 'edit') AS edits, countIf(activity = 'run') AS runs,
    countIf(activity = 'other') AS other_tools, countIf(activity = 'think') AS thinking, countIf(activity = 'talk') AS talk,
    sumIf(gap_ms, n > turn_first_n AND NOT (gap_ms >= 300000 AND from_outside = 1)) AS active_ms,
    sumIf(gap_ms, n > turn_first_n AND gap_ms >= 300000 AND from_outside = 1) AS idle_ms,
    if({texts:UInt8} = 1, argMinIf(leftUTF8(text, 1000), n, is_prompt = 1), '') AS prompt,
    if({texts:UInt8} = 1, argMaxIf(leftUTF8(text, 1000), n, role = 'assistant' AND part_type = 'text' AND trim(text) != ''), '') AS reply
  FROM (SELECT *, min(n) OVER (PARTITION BY turn) AS turn_first_n FROM parts)
  GROUP BY turn
)
SELECT t.turn AS turn, t.prompt_n AS n, t.first_n AS first_n, t.last_n AS last_n, t.total AS total, t.prompt_ts AS ts, t.last_ts AS last_ts, t.work_end_ts AS work_end_ts,
  t.active_ms AS active_ms, t.idle_ms AS idle_ms,
  t.tool_calls AS tool_calls, t.reads AS reads, t.edits AS edits, t.runs AS runs, t.other_tools AS other_tools, t.thinking AS thinking, t.talk AS talk,
  s.errors AS errors, s.spawn_ids AS spawn_ids, u.fresh_tokens AS fresh_tokens,
  arrayMap(x -> x.1, f.top) AS files, arrayMap(x -> x.2, f.top) AS file_edits, f.file_count AS file_count,
  arrayMap(x -> x.1, c.top) AS commands, arrayMap(x -> x.2, c.top) AS exit_codes, c.command_count AS command_count,
  t.prompt AS prompt, t.reply AS reply, t.prompt_uid AS prompt_uid, t.model AS model,
  arrayMap(x -> x.1, s.tool_top) AS tools, arrayMap(x -> x.2, s.tool_top) AS tool_uses,
  arrayMap(x -> x.1, s.failed_top) AS failed_uids, arrayMap(x -> x.2, s.failed_top) AS failed_tools, arrayMap(x -> x.3, s.failed_top) AS failed_labels, arrayMap(x -> x.4, s.failed_top) AS failed_codes
FROM turns AS t
LEFT JOIN call_stats AS s ON s.turn = t.turn
LEFT JOIN files AS f ON f.turn = t.turn
LEFT JOIN commands AS c ON c.turn = t.turn
LEFT JOIN usage AS u ON u.turn = t.turn
ORDER BY t.turn
SETTINGS enable_materialized_cte = 1
