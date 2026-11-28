-- @title Session run trace
-- @description Recorded reasoning steps and tool calls on a common time scale. Tool results are matched by call ID in this session.
-- Detail: Every reasoning step and tool call of one session node, for the run trace's "Every step" view. n is the part number (session_transcript.n): every part of the node counts, so n matches the transcript. from_n and to_n limit the steps to a part range (a section of the run trace); 0 means no limit. failed = 1 keeps only the failed tool calls. A call failed when its result has the error flag, the Claude Code telemetry says it failed, or a shell call ended with a non-zero exit code (exit_code; the rule of session_turns.sql). trace_start, trace_end and total describe the steps that the filters keep, so the chart scale fits the range. The numbering reads only the key columns of the node's parts; the texts come from a second read of the kept steps. The telemetry read is limited to the node's time window (from 1 minute before its first part to 10 minutes after its last), so it never groups the whole log table.
-- @param node | Session node ID
-- @param from_n = 0 | First part number of the range. 0: the first part
-- @param to_n = 0 | Last part number of the range. 0: the last part
-- @param failed = 0 | 1 = only the failed tool calls
-- @paged 60
-- @hidden
WITH numbered AS (
  SELECT file_key, offset, part_index, part_type, row_number() OVER (ORDER BY ts, file_key, offset, part_index) AS n
  FROM idb.parts FINAL
  WHERE session_id = {node:String}
), wanted AS (
  SELECT file_key, offset, part_index, n
  FROM numbered
  WHERE part_type IN ('thinking', 'tool_call')
    AND ({from_n:UInt32} = 0 OR n >= {from_n:UInt32})
    AND ({to_n:UInt32} = 0 OR n <= {to_n:UInt32})
), steps AS (
  SELECT p.part_uid AS part_uid, p.ts AS ts, p.file_key AS file_key, p.offset AS offset, p.part_index AS part_index, p.part_type AS part_type,
    p.tool_name AS tool_name, p.tool_call_id AS tool_call_id, p.harness AS harness, w.n AS n,
    leftUTF8(p.tool_input, 1200) AS input_preview, lengthUTF8(p.tool_input) AS input_chars,
    if(p.part_type = 'thinking', leftUTF8(p.text, 1200), '') AS thought_preview,
    if(p.part_type = 'thinking', lengthUTF8(p.text), 0) AS thought_chars
  FROM idb.parts AS p FINAL
  INNER JOIN wanted AS w ON w.file_key = p.file_key AND w.offset = p.offset AND w.part_index = p.part_index
  WHERE p.session_id = {node:String} AND p.part_type IN ('thinking', 'tool_call')
), results AS (
  SELECT tool_call_id, min(ts) AS result_ts, argMin(part_uid, (ts, file_key, offset, part_index)) AS result_uid,
    argMin(leftUTF8(text, 1200), (ts, file_key, offset, part_index)) AS output_preview,
    argMin(lengthUTF8(text), (ts, file_key, offset, part_index)) AS output_chars,
    argMin(is_error, (ts, file_key, offset, part_index)) AS result_error,
    argMin(toInt32OrNull(extract(text, '^Exit code (-?[0-9]+)')), (ts, file_key, offset, part_index)) AS claude_exit,
    argMin(toInt32OrNull(ifNull(nullIf(arrayFirst(x -> x != '0', extractAll(text, '"exit_code":(-?[0-9]+)')), ''),
                                arrayElement(extractAll(text, '"exit_code":(-?[0-9]+)'), 1))), (ts, file_key, offset, part_index)) AS json_exit
  FROM idb.parts FINAL
  WHERE session_id = {node:String} AND part_type = 'tool_result' AND tool_call_id != ''
  GROUP BY tool_call_id
), timing AS (
  SELECT LogAttributes['tool_use_id'] AS call_id,
    argMax(toFloat64OrNull(LogAttributes['duration_ms']), Timestamp) AS duration_ms,
    argMax(LogAttributes['success'], Timestamp) AS success
  FROM otel.otel_logs
  WHERE ServiceName = 'claude-code' AND LogAttributes['event.name'] = 'tool_result'
    AND LogAttributes['tool_use_id'] != ''
    AND Timestamp >= (SELECT min(ts) - INTERVAL 1 MINUTE FROM idb.parts WHERE session_id = {node:String})
    AND Timestamp <= (SELECT max(ts) + INTERVAL 10 MINUTE FROM idb.parts WHERE session_id = {node:String})
  GROUP BY call_id
), joined AS (
  SELECT s.*, r.result_uid AS result_uid, r.result_ts AS result_ts, r.output_preview AS output_preview, r.output_chars AS output_chars,
    r.result_error AS result_error, d.success AS telemetry_success, d.duration_ms AS measured_ms,
    multiIf(s.part_type != 'tool_call' OR r.result_uid = '' OR s.tool_name NOT IN ('Bash', 'Monitor', 'exec_command', 'shell', 'local_shell', 'shell_command', 'exec'), NULL,
            s.harness = 'claude-code', if(r.result_error = 1, r.claude_exit, toNullable(toInt32(0))),
            r.json_exit) AS exit_code
  FROM steps AS s
  LEFT JOIN results AS r ON r.tool_call_id = s.tool_call_id AND s.part_type = 'tool_call'
  LEFT JOIN timing AS d ON d.call_id = s.tool_call_id AND s.part_type = 'tool_call'
)
SELECT part_uid AS uid, n, ts, part_type AS kind, tool_name AS tool, input_preview AS input,
  input_chars, if(part_type = 'thinking', thought_preview, output_preview) AS output,
  if(part_type = 'thinking', thought_chars, output_chars) AS output_chars,
  result_uid, result_error, telemetry_success, measured_ms, exit_code,
  toUnixTimestamp64Milli(ts) AS start_ms,
  if(result_uid != '' AND result_ts >= ts, toNullable(toUnixTimestamp64Milli(result_ts)), NULL) AS result_ms,
  min(start_ms) OVER () AS trace_start, max(coalesce(toFloat64(result_ms), start_ms + greatest(ifNull(measured_ms, 0), 0))) OVER () AS trace_end,
  count() OVER () AS total
FROM joined
WHERE {failed:UInt8} = 0 OR (part_type = 'tool_call' AND (result_error = 1 OR telemetry_success = 'false' OR ifNull(exit_code, 0) != 0))
ORDER BY ts, file_key, offset, part_index
