-- @title Session activity
-- @description The kinds of work in one session, in transcript order, for the timeline and the token chart.
-- Detail: The kinds of work in one session node, in at most `bins` slices of neighbouring parts in transcript order (session_transcript.n), for the reader's timeline rail and the anatomy chart. n_from and n_to limit the slices to a part range (the loaded pages); 0 means the node's first or last part. Each slice holds about the same number of parts; first_n and last_n are its first and last part. tool_calls counts tool calls. reads: Read, Grep, Glob, LS, WebFetch, WebSearch, ToolSearch and the Codex read tools. edits: Edit, MultiEdit, Write, NotebookEdit, apply_patch. runs: Bash and the other shell tools. other_tools: every other tool call (Agent, Skill, MCP tools…). thinking: thinking parts. talk: text parts (prompts, replies, context text). Tool results and images are not counted. session_turns.sql uses the same kinds.
-- @param node | Session node ID
-- @param bins = 120 | Slices
-- @param n_from = 0 | First part (n), 0 = the first part
-- @param n_to = 0 | Last part (n), 0 = the last part
-- @hidden
WITH parts AS (
  SELECT row_number() OVER (ORDER BY ts, file_key, offset, part_index) AS n, count() OVER () AS part_total,
    multiIf(part_type = 'thinking', 'think',
            part_type = 'text', 'talk',
            part_type != 'tool_call', '',
            tool_name IN ('Read', 'Grep', 'Glob', 'LS', 'NotebookRead', 'WebFetch', 'WebSearch', 'ToolSearch', 'read_file', 'list_dir', 'grep_files', 'view_image'), 'read',
            tool_name IN ('Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'apply_patch'), 'edit',
            tool_name IN ('Bash', 'Monitor', 'BashOutput', 'KillShell', 'exec', 'exec_command', 'shell', 'local_shell', 'shell_command', 'write_stdin'), 'run',
            'other') AS activity
  FROM idb.parts FINAL
  WHERE session_id = {node:String}
)
SELECT intDiv((n - lo) * {bins:UInt32}, hi - lo + 1) AS bin, min(n) AS first_n, max(n) AS last_n, any(part_total) AS total,
  countIf(activity IN ('read', 'edit', 'run', 'other')) AS tool_calls,
  countIf(activity = 'read') AS reads, countIf(activity = 'edit') AS edits, countIf(activity = 'run') AS runs,
  countIf(activity = 'other') AS other_tools, countIf(activity = 'think') AS thinking, countIf(activity = 'talk') AS talk
FROM (
  SELECT *, if({n_from:UInt64} = 0, toUInt64(1), {n_from:UInt64}) AS lo,
    if({n_to:UInt64} = 0 OR {n_to:UInt64} > part_total, part_total, {n_to:UInt64}) AS hi
  FROM parts
)
WHERE n BETWEEN lo AND hi
GROUP BY bin
ORDER BY bin
