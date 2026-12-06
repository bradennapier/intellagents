-- Body of idb.parts_mv. __SRC__ is idb.raw_lines (MV) or a FINAL batch of it (rebuild). Base tested in advisor round 3.
-- Claude Code Code Mode: a virtual tool_result with empty content takes its text from toolUseResult, and each poll_events envelope is one event part (U18).
-- An Edit or Write result holds whole files (originalFile, and content for a Write): its text is only "Updated <path>". That branch stands before the content branch, because a Write result has a content key too.
WITH
  JSONExtractRaw(line, 'attachment') AS attachment,
  JSONExtractString(attachment, 'type') AS attachment_type,
  JSONExtractString(attachment, 'hookEvent') AS hook_event,
  JSONExtractString(attachment, 'command') AS hook_command,
  -- The first literal path is the configured launcher. The other command arguments can contain secrets.
  extract(hook_command, '^(/[-A-Za-z0-9_./]+)(?: |$)') AS hook_launcher,
  -- The hook of this collector or of the private collector (the 2 script paths below), as hook_command (bin/idb) writes it:
  -- a python3 launcher, the script path and kick, with shlex.quote quotes. Such a hook only starts a sweep, so it makes no part.
  -- This also hides its failures. Only a whole-command match counts: a chained or echoed command that names a script makes a part.
  match(hook_command, '^(\'/[^\']*/python3(\\.[0-9]+)?\'|/([-A-Za-z0-9_@%+=:,./]*/)?python3(\\.[0-9]+)?) +(\'[^\']*/\\.local/share/(intelligents-db/idb|intellagents/collector)\'|[-A-Za-z0-9_@%+=:,./]*/\\.local/share/(intelligents-db/idb|intellagents/collector)) +kick *$') AS collector_hook,
  if(JSONType(attachment, 'content') = 'Array', arrayStringConcat(JSONExtract(attachment, 'content', 'Array(String)'), '\n\n'),
    JSONExtractString(attachment, 'content')) AS hook_content,
  arrayStringConcat(arrayDistinct(arrayFilter(s -> s != '', [hook_content, JSONExtractString(attachment, 'stdout'), JSONExtractString(attachment, 'stderr')])), '\n\n') AS hook_output,
  -- Antigravity (agy): one step per line. A call has no ID in the transcript: the result of call i (from 1) of planner step s is the
  -- GENERIC line at step s + i (checked on every agy transcript of 2026-12-06), so both IDs are <session>:<result step>.
  -- bin/idb antigravity_context gives spawn_tool_call_id the same form. agy wraps the person's prompt in <USER_REQUEST>.
  JSONExtractString(line, 'type') AS agy_type,
  JSONExtractString(line, 'content') AS agy_content,
  JSONExtractInt(line, 'step_index') AS agy_step,
  -- Pi (pi.dev): one session entry per line (bin/idb pi_row). The text of a message block list or a string, and the object that
  -- holds an extension message: the message of role custom, or the custom_message entry itself.
  JSONExtractString(line, 'type') AS pi_type,
  JSONExtractString(line, 'message', 'role') AS pi_role,
  if(pi_type = 'custom_message', line, JSONExtractRaw(line, 'message')) AS pi_custom,
  if(JSONType(pi_custom, 'content') = 'String', JSONExtractString(pi_custom, 'content'),
     arrayStringConcat(arrayMap(c -> JSONExtractString(c, 'text'), arrayFilter(c -> JSONExtractString(c, 'type') = 'text', JSONExtractArrayRaw(pi_custom, 'content'))), '\n')) AS pi_text
SELECT ts, host, harness, client, client_version, provider, profile, model,
  session_id, parent_session_id, if(parent_session_id != '', parent_session_id, session_id) AS root_session_id,
  cwd, repo, idb_project_of(repo, cwd) AS project, git_branch, idb_worktree_name(cwd, git_branch) AS worktree, file_key, offset,
  toUInt32(p.1) AS part_index, p.2 AS role, p.3 AS part_type, p.4 AS text, toUInt8(p.5) AS thinking_encrypted, toUInt64(p.6) AS encrypted_bytes,
  p.7 AS tool_call_id, p.8 AS tool_name, p.9 AS tool_input, toUInt8(p.10) AS is_error,
  if(harness = 'claude-code' AND JSONExtractString(line, 'uuid') != '', concat(JSONExtractString(line, 'uuid'), ':', toString(p.1)), concat(file_key, ':', toString(offset), ':', toString(p.1))) AS part_uid,
  idb_tickets(upper(concat(git_branch, ' ', idb_worktree_name(cwd, git_branch)))) AS tickets,
  if(p.2 = 'user' AND p.3 = 'text', idb_tickets(p.4), CAST([], 'Array(String)')) AS ticket_mentions,
  if(p.3 IN ('text', 'tool_result'), idb_pr_refs(p.4), CAST([], 'Array(String)')) AS pr_refs,
  ingested_at
FROM (SELECT * FROM __SRC__ WHERE harness NOT IN ('meta', 'link'))
ARRAY JOIN arrayMap((x, i) -> (i - 1, x.1, x.2, x.3, x.4, x.5, x.6, x.7, x.8, x.9),
  multiIf(
    harness = 'claude-code' AND JSONExtractString(line, 'type') IN ('user', 'assistant'),
      if(JSONType(line, 'message', 'content') = 'String',
        [(JSONExtractString(line, 'message', 'role'), 'text', JSONExtractString(line, 'message', 'content'), 0, 0, '', '', '', 0)],
        arrayMap(b -> (
          JSONExtractString(line, 'message', 'role'),
          multiIf(JSONExtractString(b, 'type') = 'text', 'text', JSONExtractString(b, 'type') IN ('thinking', 'redacted_thinking'), 'thinking',
                  JSONExtractString(b, 'type') = 'tool_use', 'tool_call', JSONExtractString(b, 'type') = 'tool_result', 'tool_result',
                  JSONExtractString(b, 'type') = 'image', 'image', 'other'),
          multiIf(JSONExtractString(b, 'type') = 'text', JSONExtractString(b, 'text'),
                  JSONExtractString(b, 'type') = 'thinking', JSONExtractString(b, 'thinking'),
                  JSONExtractString(b, 'type') = 'tool_result' AND JSONExtractBool(line, 'isVirtual') AND JSONType(b, 'content') = 'String' AND JSONExtractString(b, 'content') = '',
                    multiIf(JSONType(line, 'toolUseResult', 'stdout') = 'String',
                              concat(JSONExtractString(line, 'toolUseResult', 'stdout'),
                                     if(JSONExtractString(line, 'toolUseResult', 'stderr') != '', concat('\n', JSONExtractString(line, 'toolUseResult', 'stderr')), '')),
                            JSONHas(line, 'toolUseResult', 'structuredPatch') AND JSONType(line, 'toolUseResult', 'filePath') = 'String', concat('Updated ', JSONExtractString(line, 'toolUseResult', 'filePath')),
                            JSONType(line, 'toolUseResult', 'content') = 'String', JSONExtractString(line, 'toolUseResult', 'content'),
                            JSONType(line, 'toolUseResult', 'error') = 'String', JSONExtractString(line, 'toolUseResult', 'error'),
                            JSONType(line, 'toolUseResult', 'file', 'content') = 'String', JSONExtractString(line, 'toolUseResult', 'file', 'content'),
                            JSONType(line, 'toolUseResult') != 'Null', JSONExtractRaw(line, 'toolUseResult'),
                            ''),
                  JSONExtractString(b, 'type') = 'tool_result',
                    if(JSONType(b, 'content') = 'String', JSONExtractString(b, 'content'),
                       arrayStringConcat(arrayMap(c -> JSONExtractString(c, 'text'), JSONExtractArrayRaw(b, 'content')), '\n')),
                  ''),
          toUInt8((JSONExtractString(b, 'type') = 'thinking' AND JSONExtractString(b, 'thinking') = '' AND JSONExtractString(b, 'signature') != '') OR JSONExtractString(b, 'type') = 'redacted_thinking'),
          multiIf(JSONExtractString(b, 'type') = 'thinking' AND JSONExtractString(b, 'thinking') = '', length(JSONExtractString(b, 'signature')),
                  JSONExtractString(b, 'type') = 'redacted_thinking', length(JSONExtractString(b, 'data')), 0),
          multiIf(JSONExtractString(b, 'type') = 'tool_use', JSONExtractString(b, 'id'), JSONExtractString(b, 'type') = 'tool_result', JSONExtractString(b, 'tool_use_id'), ''),
          if(JSONExtractString(b, 'type') = 'tool_use', JSONExtractString(b, 'name'), ''),
          if(JSONExtractString(b, 'type') = 'tool_use', JSONExtractRaw(b, 'input'), ''),
          toUInt8(JSONExtractString(b, 'type') = 'tool_result' AND JSONExtractBool(b, 'is_error'))
        ), JSONExtractArrayRaw(line, 'message', 'content'))),
    harness = 'claude-code' AND JSONExtractString(line, 'type') = 'attachment' AND JSONExtractString(line, 'attachment', 'type') = 'poll_events',
      arrayMap(e -> ('tool', 'event', e, 0, 0, '', 'Poll', '', 0), JSONExtract(line, 'attachment', 'envelopes', 'Array(String)')),
    harness = 'claude-code' AND JSONExtractString(line, 'type') = 'attachment' AND startsWith(attachment_type, 'hook_') AND hook_event != '' AND NOT collector_hook,
      [('system', 'hook', hook_output, 0, 0, JSONExtractString(attachment, 'toolUseID'), hook_event,
        toJSONString(map('name', JSONExtractString(attachment, 'hookName'), 'source', 'transcript',
          'kind', attachment_type, 'launcher', hook_launcher, 'clientVersion', client_version,
          'durationMs', JSONExtractRaw(attachment, 'durationMs'), 'exitCode', JSONExtractRaw(attachment, 'exitCode'))),
        toUInt8(attachment_type IN ('hook_non_blocking_error', 'hook_error', 'hook_blocking_error') OR
          ifNull(toInt64OrNull(JSONExtractRaw(attachment, 'exitCode')) != 0, false)))],
    -- Mid-turn messages (docs/specs/app-shots D1, D2): a queued_command attachment holds a message that reached the agent during its turn.
    -- A string prompt is one text part (none when it is empty or only white space). An array prompt makes one part per block, so the part index is the block index,
    -- as media.sql, explorer/lib/media.mjs blockOf and bin/idb line_media count it. tool_input = queued:<origin>. Role user for a human or
    -- task-notification origin, agent for any other origin. media.sql and bin/idb queued_origin hold the same origin rule.
    harness = 'claude-code' AND JSONExtractString(line, 'type') = 'attachment' AND attachment_type = 'queued_command',
      arrayMap(b -> (
          if(multiIf(JSONExtractString(attachment, 'origin', 'kind') != '', JSONExtractString(attachment, 'origin', 'kind'),
                     JSONExtractString(attachment, 'commandMode') = 'task-notification', 'task-notification', 'human') IN ('human', 'task-notification'),
             'user', 'agent'),
          multiIf(JSONExtractString(b, 'type') = 'text', 'text', JSONExtractString(b, 'type') = 'image', 'image', 'other'),
          JSONExtractString(b, 'text'), 0, 0, '', '',
          concat('queued:', multiIf(JSONExtractString(attachment, 'origin', 'kind') != '', JSONExtractString(attachment, 'origin', 'kind'),
                                    JSONExtractString(attachment, 'commandMode') = 'task-notification', 'task-notification', 'human')), 0),
        if(JSONType(attachment, 'prompt') = 'Array', JSONExtractArrayRaw(attachment, 'prompt'),
           if(match(JSONExtractString(attachment, 'prompt'), '^\\s*$'), CAST([], 'Array(String)'),
              [toJSONString(map('type', 'text', 'text', JSONExtractString(attachment, 'prompt')))]))),
    -- History notes of Claude Code (docs/specs/app-shots D3, stack/history-types.tsv): one note part for each line of these types.
    -- Text: what Claude Code gave the agent (rendered[].content), else the fields of the type. tool_input holds the type.
    harness = 'claude-code' AND ((JSONExtractString(line, 'type') = 'attachment' AND attachment_type IN ('file', 'edited_text_file',
        'opened_file_in_ide', 'compact_file_reference', 'nested_memory', 'plan_mode', 'plan_mode_exit', 'plan_file_reference', 'diagnostics',
        'task_status', 'skill_mention', 'dynamic_skill', 'goal_status', 'unknown_command_fallback', 'ultra_effort_enter', 'ultra_effort_exit',
        'ultrathink_effort', 'auto_mode_exit'))
      OR (JSONExtractString(line, 'type') = 'system' AND JSONExtractString(line, 'subtype') IN ('local_command', 'away_summary', 'informational',
        'api_error', 'model_refusal_fallback', 'model_refusal_no_fallback', 'scheduled_task_fire', 'agents_killed'))),
      [('system', 'note',
        multiIf(
          JSONExtractString(line, 'type') = 'system',
            multiIf(JSONExtractString(line, 'subtype') = 'api_error', JSONExtractString(line, 'error', 'formatted'),
                    JSONExtractString(line, 'subtype') = 'model_refusal_no_fallback', JSONExtractString(line, 'apiRefusalExplanation'),
                    JSONExtractString(line, 'content')),
          arrayStringConcat(arrayMap(r -> JSONExtractString(r, 'content'), JSONExtractArrayRaw(line, 'rendered')), '\n\n') != '',
            arrayStringConcat(arrayMap(r -> JSONExtractString(r, 'content'), JSONExtractArrayRaw(line, 'rendered')), '\n\n'),
          attachment_type = 'file', concat(JSONExtractString(attachment, 'filename'),
            if(JSONExtractString(attachment, 'content', 'file', 'content') = '', '', concat('\n\n', JSONExtractString(attachment, 'content', 'file', 'content')))),
          attachment_type = 'nested_memory', concat(JSONExtractString(attachment, 'path'),
            if(JSONExtractString(attachment, 'content', 'content') = '', '', concat('\n\n', JSONExtractString(attachment, 'content', 'content')))),
          attachment_type = 'plan_file_reference', concat(JSONExtractString(attachment, 'planFilePath'),
            if(JSONExtractString(attachment, 'planContent') = '', '', concat('\n\n', JSONExtractString(attachment, 'planContent')))),
          attachment_type = 'edited_text_file', concat(JSONExtractString(attachment, 'filename'),
            if(JSONExtractString(attachment, 'snippet') = '', '', concat('\n\n', JSONExtractString(attachment, 'snippet')))),
          attachment_type IN ('opened_file_in_ide', 'compact_file_reference'), JSONExtractString(attachment, 'filename'),
          attachment),
        0, 0, '', '', if(JSONExtractString(line, 'type') = 'system', JSONExtractString(line, 'subtype'), attachment_type),
        toUInt8(JSONExtractString(line, 'type') = 'system' AND JSONExtractString(line, 'subtype') IN ('api_error', 'model_refusal_no_fallback')))],
    -- History notes of Codex (docs/specs/app-shots D3): a compaction, a thread rollback and an error. A compaction keeps only payload.message,
    -- because payload.replacement_history is the kept conversation.
    harness = 'codex' AND copied = 0 AND (JSONExtractString(line, 'type') = 'compacted'
      OR (JSONExtractString(line, 'type') = 'event_msg' AND JSONExtractString(line, 'payload', 'type') IN ('thread_rolled_back', 'error'))),
      [('system', 'note',
        if(JSONExtractString(line, 'type') = 'compacted' OR JSONExtractString(line, 'payload', 'message') != '',
           JSONExtractString(line, 'payload', 'message'), JSONExtractRaw(line, 'payload')),
        0, 0, '', '', if(JSONExtractString(line, 'type') = 'compacted', 'compacted', JSONExtractString(line, 'payload', 'type')),
        toUInt8(JSONExtractString(line, 'type') = 'event_msg' AND JSONExtractString(line, 'payload', 'type') = 'error'))],
    harness = 'codex' AND copied = 0 AND JSONExtractString(line, 'type') = 'response_item',
      multiIf(
        JSONExtractString(line, 'payload', 'type') = 'message',
          arrayMap(b -> (JSONExtractString(line, 'payload', 'role'),
                         if(JSONExtractString(b, 'type') = 'input_image', 'image', if(JSONExtractString(b, 'type') IN ('input_text', 'output_text'), 'text', 'other')),
                         JSONExtractString(b, 'text'), 0, 0, '', '', '', 0), JSONExtractArrayRaw(line, 'payload', 'content')),
        JSONExtractString(line, 'payload', 'type') = 'reasoning',
          [('assistant', 'thinking',
            arrayStringConcat(arrayMap(s -> JSONExtractString(s, 'text'), JSONExtractArrayRaw(line, 'payload', 'summary')), '\n'),
            toUInt8(JSONExtractString(line, 'payload', 'encrypted_content') != ''), length(JSONExtractString(line, 'payload', 'encrypted_content')), '', '', '', 0)],
        JSONExtractString(line, 'payload', 'type') IN ('function_call', 'custom_tool_call', 'local_shell_call', 'web_search_call'),
          [('assistant', 'tool_call', '', 0, 0,
            JSONExtractString(line, 'payload', 'call_id'),
            -- A direct call of T3 Code's MCP server gets the name of a Claude Code call of that server: one name for one tool in both harnesses.
            multiIf(JSONExtractString(line, 'payload', 'type') = 'local_shell_call', 'local_shell',
                    JSONExtractString(line, 'payload', 'type') = 'web_search_call', 'web_search',
                    JSONExtractString(line, 'payload', 'namespace') = 'mcp__t3_code_direct', concat('mcp__t3-code__', JSONExtractString(line, 'payload', 'name')),
                    JSONExtractString(line, 'payload', 'name')),
            multiIf(JSONExtractString(line, 'payload', 'type') = 'function_call', JSONExtractString(line, 'payload', 'arguments'),
                    JSONExtractString(line, 'payload', 'type') = 'custom_tool_call', JSONExtractString(line, 'payload', 'input'),
                    JSONExtractRaw(line, 'payload', 'action')), 0)],
        JSONExtractString(line, 'payload', 'type') LIKE '%\\_output',
          [('tool', 'tool_result',
            if(JSONType(line, 'payload', 'output') = 'String', JSONExtractString(line, 'payload', 'output'),
               arrayStringConcat(arrayMap(c -> JSONExtractString(c, 'text'), JSONExtractArrayRaw(line, 'payload', 'output')), '\n')),
            0, 0, JSONExtractString(line, 'payload', 'call_id'), '', '', 0)],
        -- A Codex agent message keeps an encrypted payload as a content item (type encrypted_content), after the plain header text.
        JSONExtractString(line, 'payload', 'type') = 'agent_message',
          [('agent', 'other',
            arrayStringConcat(arrayMap(c -> JSONExtractString(c, 'text'), JSONExtractArrayRaw(line, 'payload', 'content')), '\n'),
            toUInt8(JSONExtractString(line, 'payload', 'encrypted_content') != ''
                    OR arrayExists(c -> JSONExtractString(c, 'type') = 'encrypted_content', JSONExtractArrayRaw(line, 'payload', 'content'))),
            length(JSONExtractString(line, 'payload', 'encrypted_content'))
              + arraySum(arrayMap(c -> length(JSONExtractString(c, 'encrypted_content')), JSONExtractArrayRaw(line, 'payload', 'content'))),
            '', '', '', 0)],
        [('assistant', 'other', '', 0, 0, '', '', '', 0)]),
    -- A Codex call of T3 Code's MCP server from an exec script is only this event: a call part and a result part, as for a Claude Code call.
    -- The item of a direct call (server t3-code-direct) gives no part: its function_call and function_call_output lines give them.
    harness = 'codex' AND copied = 0 AND JSONExtractString(line, 'type') = 'event_msg' AND JSONExtractString(line, 'payload', 'type') = 'item_completed'
      AND JSONExtractString(line, 'payload', 'item', 'type') = 'McpToolCall' AND JSONExtractString(line, 'payload', 'item', 'server') = 't3-code',
      [('assistant', 'tool_call', '', 0, 0, JSONExtractString(line, 'payload', 'item', 'id'),
        concat('mcp__t3-code__', JSONExtractString(line, 'payload', 'item', 'tool')), JSONExtractRaw(line, 'payload', 'item', 'arguments'), 0),
       ('tool', 'tool_result',
        arrayStringConcat(arrayMap(c -> JSONExtractString(c, 'text'), JSONExtractArrayRaw(line, 'payload', 'item', 'result', 'content')), '\n'),
        0, 0, JSONExtractString(line, 'payload', 'item', 'id'), '', '',
        toUInt8(JSONExtractString(line, 'payload', 'item', 'status') = 'failed' OR JSONExtractBool(line, 'payload', 'item', 'result', 'isError')))],
    harness = 'antigravity' AND agy_type = 'USER_INPUT',
      [('user', 'text',
        if(match(agy_content, '(?s)<USER_REQUEST>.*</USER_REQUEST>'),
           replaceRegexpAll(extract(agy_content, '(?s)<USER_REQUEST>(.*?)</USER_REQUEST>'), '^\\s+|\\s+$', ''), agy_content),
        0, 0, '', '', '', 0)],
    harness = 'antigravity' AND agy_type = 'PLANNER_RESPONSE',
      if(JSONExtractString(line, 'thinking') = '' AND agy_content = '' AND length(JSONExtractArrayRaw(line, 'tool_calls')) = 0,
        [('assistant', 'other', '', 0, 0, '', '', '', 0)],
        arrayConcat(
          if(JSONExtractString(line, 'thinking') = '', CAST([], 'Array(Tuple(String, String, String, UInt8, UInt64, String, String, String, UInt8))'),
             [('assistant', 'thinking', JSONExtractString(line, 'thinking'), 0, 0, '', '', '', 0)]),
          if(agy_content = '', CAST([], 'Array(Tuple(String, String, String, UInt8, UInt64, String, String, String, UInt8))'),
             [('assistant', 'text', agy_content, 0, 0, '', '', '', 0)]),
          arrayMap((c, i) -> ('assistant', 'tool_call', '', 0, 0, concat(session_id, ':', toString(agy_step + i)),
                              JSONExtractString(c, 'name'), JSONExtractRaw(c, 'args'), 0),
            JSONExtractArrayRaw(line, 'tool_calls'), arrayEnumerate(JSONExtractArrayRaw(line, 'tool_calls'))))),
    harness = 'antigravity' AND agy_type = 'GENERIC',
      [('tool', 'tool_result', if(agy_content != '', agy_content, JSONExtractString(line, 'error')), 0, 0,
        concat(session_id, ':', toString(agy_step)), '', '',
        toUInt8(JSONExtractString(line, 'status') = 'ERROR' OR JSONExtractString(line, 'error') != ''))],
    harness = 'antigravity' AND agy_type = 'SYSTEM_MESSAGE',
      [('system', 'note', replaceRegexpAll(agy_content, '^\\s*<SYSTEM_MESSAGE>\\s*|\\s*</SYSTEM_MESSAGE>\\s*$', ''), 0, 0, '', '', 'system_message', 0)],
    -- A step type that this file does not know stays visible as one part with its content, or the whole line.
    harness = 'antigravity',
      [('system', 'other', if(JSONType(line, 'content') = 'String', agy_content, line), 0, 0, '', '', agy_type, 0)],
    -- Pi: a user or assistant message makes one part per content block, so the part index is the block index (bin/idb line_media).
    -- An assistant error follows the blocks as a note. A copied line (the start of a fork, bin/idb pi_row) makes no part: the
    -- source session shows it. A cut line (truncated) is not JSON and makes no part, as for Claude Code and Codex. The entries that
    -- only set state (session, model_change, thinking_level_change, session_info, label, custom, usage, context_edit) make no part.
    harness = 'pi' AND (copied = 1 OR truncated = 1 OR pi_type IN ('session', 'model_change', 'thinking_level_change', 'session_info', 'label', 'custom', 'usage', 'context_edit')),
      CAST([], 'Array(Tuple(String, String, String, UInt8, UInt64, String, String, String, UInt8))'),
    harness = 'pi' AND pi_type = 'message' AND pi_role IN ('user', 'assistant'),
      arrayConcat(
        if(JSONType(line, 'message', 'content') = 'String',
          [(pi_role, 'text', JSONExtractString(line, 'message', 'content'), 0, 0, '', '', '', 0)],
          arrayMap(b -> (pi_role,
              multiIf(JSONExtractString(b, 'type') = 'text', 'text', JSONExtractString(b, 'type') = 'thinking', 'thinking',
                      JSONExtractString(b, 'type') = 'toolCall', 'tool_call', JSONExtractString(b, 'type') = 'image', 'image', 'other'),
              multiIf(JSONExtractString(b, 'type') = 'text', JSONExtractString(b, 'text'),
                      JSONExtractString(b, 'type') = 'thinking', JSONExtractString(b, 'thinking'), ''),
              -- A redacted block keeps only its encrypted payload in thinkingSignature. A block with text keeps opaque replay data there.
              toUInt8(JSONExtractString(b, 'type') = 'thinking' AND JSONExtractString(b, 'thinking') = ''
                      AND (JSONExtractBool(b, 'redacted') OR JSONExtractString(b, 'thinkingSignature') != '')),
              if(JSONExtractString(b, 'type') = 'thinking' AND JSONExtractString(b, 'thinking') = '', length(JSONExtractString(b, 'thinkingSignature')), 0),
              if(JSONExtractString(b, 'type') = 'toolCall', JSONExtractString(b, 'id'), ''),
              if(JSONExtractString(b, 'type') = 'toolCall', JSONExtractString(b, 'name'), ''),
              if(JSONExtractString(b, 'type') = 'toolCall', JSONExtractRaw(b, 'arguments'), ''),
              0),
            JSONExtractArrayRaw(line, 'message', 'content'))),
        if(JSONExtractString(line, 'message', 'errorMessage') = '', CAST([], 'Array(Tuple(String, String, String, UInt8, UInt64, String, String, String, UInt8))'),
           [('system', 'note', JSONExtractString(line, 'message', 'errorMessage'), 0, 0, '', '', 'error', 1)])),
    harness = 'pi' AND pi_type = 'message' AND pi_role = 'toolResult',
      [('tool', 'tool_result', pi_text, 0, 0, JSONExtractString(line, 'message', 'toolCallId'), '', '', toUInt8(JSONExtractBool(line, 'message', 'isError')))],
    -- The system prompt and its tools: the first request writes all sections, a later system message changes only some (null removes one).
    harness = 'pi' AND pi_type = 'message' AND pi_role = 'system',
      [('system', 'note',
        arrayStringConcat(arrayFilter(s -> s != '', arrayConcat(
          [pi_text],
          arrayMap(kv -> if(kv.2 = 'null', concat('## ', kv.1, ' (removed)'), concat('## ', kv.1, '\n\n', JSONExtractString(kv.2))),
            JSONExtractKeysAndValuesRaw(line, 'message', 'sections')),
          [if(length(JSONExtractArrayRaw(line, 'message', 'toolsAdded')) = 0, '',
              concat('Tools added: ', arrayStringConcat(arrayMap(t -> JSONExtractString(t, 'name'), JSONExtractArrayRaw(line, 'message', 'toolsAdded')), ', '))),
           if(length(JSONExtractArrayRaw(line, 'message', 'toolsRemoved')) = 0, '',
              concat('Tools removed: ', arrayStringConcat(arrayMap(t -> JSONExtractString(t, 'name'), JSONExtractArrayRaw(line, 'message', 'toolsRemoved')), ', ')))])), '\n\n'),
        0, 0, '', '', 'system_prompt', 0)],
    -- A shell command that the person ran (! in the terminal, or the RPC bash command). Pi gives it to the model as user text.
    harness = 'pi' AND pi_type = 'message' AND pi_role = 'bashExecution',
      [('system', 'note',
        concat('$ ', JSONExtractString(line, 'message', 'command'),
               if(JSONExtractString(line, 'message', 'output') = '', '', concat('\n', JSONExtractString(line, 'message', 'output')))),
        0, 0, '', '', 'bash_execution',
        toUInt8(JSONExtractBool(line, 'message', 'cancelled') OR (JSONType(line, 'message', 'exitCode') IN ('Int64', 'UInt64') AND JSONExtractInt(line, 'message', 'exitCode') != 0)))],
    -- A context message of an extension: Pi gives it to the model as user text. hookMessage is its role before session format 3.
    harness = 'pi' AND ((pi_type = 'message' AND pi_role IN ('custom', 'hookMessage')) OR pi_type = 'custom_message'),
      [('system', 'note', pi_text, 0, 0, '', '', concat('custom:', JSONExtractString(pi_custom, 'customType')), 0)],
    harness = 'pi' AND pi_type = 'message' AND pi_role IN ('branchSummary', 'compactionSummary'),
      [('system', 'note', JSONExtractString(line, 'message', 'summary'), 0, 0, '', '', if(pi_role = 'branchSummary', 'branch_summary', 'compacted'), 0)],
    harness = 'pi' AND pi_type IN ('compaction', 'branch_summary'),
      [('system', 'note', JSONExtractString(line, 'summary'), 0, 0, '', '', if(pi_type = 'compaction', 'compacted', 'branch_summary'), 0)],
    -- An entry type or a message role that this file does not know stays visible as one part with the whole line.
    harness = 'pi',
      [('system', 'other', line, 0, 0, '', '', if(pi_type = 'message', concat('role:', pi_role), pi_type), 0)],
    CAST([], 'Array(Tuple(String, String, String, UInt8, UInt64, String, String, String, UInt8))')
  ) AS arr, arrayEnumerate(arr)) AS p
