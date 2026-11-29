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
  arrayStringConcat(arrayDistinct(arrayFilter(s -> s != '', [hook_content, JSONExtractString(attachment, 'stdout'), JSONExtractString(attachment, 'stderr')])), '\n\n') AS hook_output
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
    CAST([], 'Array(Tuple(String, String, String, UInt8, UInt64, String, String, String, UInt8))')
  ) AS arr, arrayEnumerate(arr)) AS p
