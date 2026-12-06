-- Body of idb.usage_mv. One row per model request; ReplacingMergeTree(offset) keeps the last line of a Claude message.
-- input_tokens is always uncached input: Codex reports cached tokens inside input_tokens, Claude, Antigravity and Pi do not (advisor round 3).
-- Antigravity: one row per PLANNER_RESPONSE line (usage_line = 1). request_uid is file_key:offset and request_id is '', as for Codex.
-- Pi: one row per line with usage_line = 1 (bin/idb pi_row): an assistant message, a usage entry, a compaction or a branch summary, from its usage object
-- (pu). request_uid is file_key:offset. reasoning is a part of output, as for Codex.
SELECT ts, host, harness, client, provider, profile, model,
  session_id, parent_session_id, if(parent_session_id != '', parent_session_id, session_id) AS root_session_id,
  repo, idb_project_of(repo, cwd) AS project, idb_worktree_name(cwd, git_branch) AS worktree, git_branch, file_key, offset,
  if(harness = 'claude-code', JSONExtractString(line, 'message', 'id'), concat(file_key, ':', toString(offset))) AS request_uid,
  multiIf(harness = 'claude-code', if(JSONExtractString(line, 'requestId') != '', JSONExtractString(line, 'requestId'), JSONExtractString(line, 'requestRef')),
     harness = 'pi', JSONExtractString(line, 'message', 'responseId'),
     JSONExtractString(line, 'payload', 'response_id')) AS request_id,
  multiIf(harness = 'claude-code', JSONExtractUInt(line, 'message', 'usage', 'input_tokens'),
     harness = 'antigravity', JSONExtractUInt(line, 'input_tokens'),
     harness = 'pi', JSONExtractUInt(pu, 'input'),
     greatest(JSONExtractUInt(u, 'input_tokens'), JSONExtractUInt(u, 'cached_input_tokens')) - JSONExtractUInt(u, 'cached_input_tokens')) AS input_tokens,
  multiIf(harness = 'claude-code', JSONExtractUInt(line, 'message', 'usage', 'output_tokens'),
          harness = 'antigravity', JSONExtractUInt(line, 'output_tokens'), harness = 'pi', JSONExtractUInt(pu, 'output'),
          JSONExtractUInt(u, 'output_tokens')) AS output_tokens,
  multiIf(harness = 'claude-code', JSONExtractUInt(line, 'message', 'usage', 'cache_read_input_tokens'),
          harness = 'antigravity', JSONExtractUInt(line, 'cache_read_tokens'), harness = 'pi', JSONExtractUInt(pu, 'cacheRead'),
          JSONExtractUInt(u, 'cached_input_tokens')) AS cache_read_tokens,
  multiIf(harness = 'claude-code', JSONExtractUInt(line, 'message', 'usage', 'cache_creation_input_tokens'),
          harness = 'pi', JSONExtractUInt(pu, 'cacheWrite'), JSONExtractUInt(u, 'cache_write_input_tokens')) AS cache_write_tokens,
  multiIf(harness = 'claude-code', 0, harness = 'pi', JSONExtractUInt(pu, 'reasoning'), JSONExtractUInt(u, 'reasoning_output_tokens')) AS reasoning_tokens
FROM (
  SELECT *, if(JSONExtractString(line, 'type') = 'token_usage_record', JSONExtractRaw(line, 'payload', 'usage'),
              JSONExtractRaw(line, 'payload', 'info', 'last_token_usage')) AS u,
    if(harness != 'pi', '', if(JSONExtractString(line, 'type') = 'message', JSONExtractRaw(line, 'message', 'usage'), JSONExtractRaw(line, 'usage'))) AS pu
  FROM (SELECT * FROM __SRC__ WHERE harness NOT IN ('meta', 'link'))
  WHERE (harness = 'claude-code' AND JSONExtractString(line, 'type') = 'assistant' AND JSONExtractString(line, 'message', 'id') != '')
     OR (harness IN ('codex', 'antigravity', 'pi') AND usage_line = 1)
)
