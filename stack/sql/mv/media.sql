-- Body of idb.media_mv (stack/sql/099-media.sql). __SRC__ is idb.raw_lines (MV) or a batch of it (scripts/stack.py backfill-media).
-- One row per image or document item. part_index and part_uid follow stack/sql/mv/parts.sql, so a media row joins the part that shows it:
-- - Claude Code: message.content[part_index] is an image or a document (item 0), or a tool_result whose content array holds images
--   and documents (item k = the k-th of them, from 0).
-- - Claude Code mid-turn message (docs/specs/app-shots): attachment.prompt[part_index] of a queued_command line is an image or a document.
-- - Codex: payload.content[part_index] of a message is an input_image (item 0), or the payload.output array of a tool output holds
--   input_image items (part 0, item k).
-- - Pi: message.content[part_index] of a user or assistant message is an image (item 0), or the content of a tool result or an
--   extension message (a custom_message entry, or the role custom) holds images (part 0, item k), as bin/idb line_media numbers
--   them. A copied line (the start of a fork, copied = 1) gives no row: parts.sql gives it no part.
-- bytes is the decoded size of the base64 data (idb_b64_bytes). A source URL or an outside image has bytes 0.
-- A cut line (truncated = 1) is not valid JSON: its images are in idb.blobs when the client stored them (bin/idb).
SELECT ts, host, harness, session_id, if(parent_session_id != '', parent_session_id, session_id) AS root_session_id,
  file_key, offset, m.1 AS part_index, m.2 AS item_index,
  if(harness = 'claude-code' AND JSONExtractString(line, 'uuid') != '', concat(JSONExtractString(line, 'uuid'), ':', toString(m.1)),
     concat(file_key, ':', toString(offset), ':', toString(m.1))) AS part_uid,
  if(harness = 'claude-code',
     if(JSONExtractString(line, 'type') = 'attachment',
        if(multiIf(JSONExtractString(line, 'attachment', 'origin', 'kind') != '', JSONExtractString(line, 'attachment', 'origin', 'kind'),
                   JSONExtractString(line, 'attachment', 'commandMode') = 'task-notification', 'task-notification', 'human') IN ('human', 'task-notification'),
           'user', 'agent'),
        JSONExtractString(line, 'message', 'role')),
     multiIf(m.7 != '', 'tool', harness = 'pi', if(JSONExtractString(line, 'message', 'role') IN ('user', 'assistant'), JSONExtractString(line, 'message', 'role'), 'system'),
             JSONExtractString(line, 'payload', 'role'))) AS role,
  m.7 AS tool_call_id, m.3 AS kind, m.4 AS mime, m.5 AS bytes, m.6 AS name, ingested_at
FROM (SELECT * FROM __SRC__ WHERE harness IN ('claude-code', 'codex', 'pi') AND truncated = 0
      AND (position(line, '"type":"image"') > 0 OR position(line, '"type":"document"') > 0 OR position(line, '"input_image"') > 0))
ARRAY JOIN multiIf(
  harness = 'claude-code' AND JSONExtractString(line, 'type') IN ('user', 'assistant') AND JSONType(line, 'message', 'content') = 'Array',
    arrayFlatten(arrayMap((b, i) -> multiIf(
      JSONExtractString(b, 'type') IN ('image', 'document'),
        [(toUInt32(i - 1), toUInt32(0), JSONExtractString(b, 'type'),
          if(JSONExtractString(b, 'source', 'type') = 'text', 'text/plain', JSONExtractString(b, 'source', 'media_type')),
          if(JSONExtractString(b, 'source', 'type') = 'base64', idb_b64_bytes(JSONExtractString(b, 'source', 'data')), toUInt64(length(JSONExtractString(b, 'source', 'data')))),
          JSONExtractString(b, 'title'), '')],
      JSONExtractString(b, 'type') = 'tool_result' AND JSONType(b, 'content') = 'Array',
        arrayMap((c, j) -> (toUInt32(i - 1), toUInt32(j - 1), JSONExtractString(c, 'type'),
            if(JSONExtractString(c, 'source', 'type') = 'text', 'text/plain', JSONExtractString(c, 'source', 'media_type')),
            if(JSONExtractString(c, 'source', 'type') = 'base64', idb_b64_bytes(JSONExtractString(c, 'source', 'data')), toUInt64(length(JSONExtractString(c, 'source', 'data')))),
            JSONExtractString(c, 'title'), JSONExtractString(b, 'tool_use_id')),
          arrayFilter(c -> JSONExtractString(c, 'type') IN ('image', 'document'), JSONExtractArrayRaw(b, 'content')),
          range(1, toUInt64(length(arrayFilter(c -> JSONExtractString(c, 'type') IN ('image', 'document'), JSONExtractArrayRaw(b, 'content')))) + 1)),
      CAST([], 'Array(Tuple(UInt32, UInt32, String, String, UInt64, String, String))')),
    JSONExtractArrayRaw(line, 'message', 'content'), arrayEnumerate(JSONExtractArrayRaw(line, 'message', 'content')))),
  -- Mid-turn messages (docs/specs/app-shots): the role rule above is the queued origin rule of parts.sql.
  harness = 'claude-code' AND JSONExtractString(line, 'type') = 'attachment' AND JSONExtractString(line, 'attachment', 'type') = 'queued_command'
    AND JSONType(line, 'attachment', 'prompt') = 'Array',
    arrayFlatten(arrayMap((b, i) -> if(JSONExtractString(b, 'type') IN ('image', 'document'),
        [(toUInt32(i - 1), toUInt32(0), JSONExtractString(b, 'type'),
          if(JSONExtractString(b, 'source', 'type') = 'text', 'text/plain', JSONExtractString(b, 'source', 'media_type')),
          if(JSONExtractString(b, 'source', 'type') = 'base64', idb_b64_bytes(JSONExtractString(b, 'source', 'data')), toUInt64(length(JSONExtractString(b, 'source', 'data')))),
          JSONExtractString(b, 'title'), '')],
        CAST([], 'Array(Tuple(UInt32, UInt32, String, String, UInt64, String, String))')),
      JSONExtractArrayRaw(line, 'attachment', 'prompt'), arrayEnumerate(JSONExtractArrayRaw(line, 'attachment', 'prompt')))),
  harness = 'codex' AND JSONExtractString(line, 'type') = 'response_item' AND JSONExtractString(line, 'payload', 'type') = 'message',
    arrayFlatten(arrayMap((c, i) -> if(JSONExtractString(c, 'type') = 'input_image',
        [(toUInt32(i - 1), toUInt32(0), 'image', idb_data_url_type(idb_image_url(c)), idb_data_url_bytes(idb_image_url(c)), '', '')],
        CAST([], 'Array(Tuple(UInt32, UInt32, String, String, UInt64, String, String))')),
      JSONExtractArrayRaw(line, 'payload', 'content'), arrayEnumerate(JSONExtractArrayRaw(line, 'payload', 'content')))),
  harness = 'codex' AND JSONExtractString(line, 'type') = 'response_item' AND JSONExtractString(line, 'payload', 'type') LIKE '%\\_output'
    AND JSONType(line, 'payload', 'output') = 'Array',
    arrayMap((c, j) -> (toUInt32(0), toUInt32(j - 1), 'image', idb_data_url_type(idb_image_url(c)), idb_data_url_bytes(idb_image_url(c)), '',
        JSONExtractString(line, 'payload', 'call_id')),
      arrayFilter(c -> JSONExtractString(c, 'type') = 'input_image', JSONExtractArrayRaw(line, 'payload', 'output')),
      range(1, toUInt64(length(arrayFilter(c -> JSONExtractString(c, 'type') = 'input_image', JSONExtractArrayRaw(line, 'payload', 'output')))) + 1)),
  harness = 'pi' AND copied = 0 AND JSONExtractString(line, 'type') = 'message' AND JSONExtractString(line, 'message', 'role') IN ('user', 'assistant')
    AND JSONType(line, 'message', 'content') = 'Array',
    arrayFlatten(arrayMap((b, i) -> if(JSONExtractString(b, 'type') = 'image',
        [(toUInt32(i - 1), toUInt32(0), 'image', JSONExtractString(b, 'mimeType'), idb_b64_bytes(JSONExtractString(b, 'data')), '', '')],
        CAST([], 'Array(Tuple(UInt32, UInt32, String, String, UInt64, String, String))')),
      JSONExtractArrayRaw(line, 'message', 'content'), arrayEnumerate(JSONExtractArrayRaw(line, 'message', 'content')))),
  harness = 'pi' AND copied = 0 AND ((JSONExtractString(line, 'type') = 'message' AND JSONExtractString(line, 'message', 'role') IN ('toolResult', 'custom', 'hookMessage')
      AND JSONType(line, 'message', 'content') = 'Array') OR (JSONExtractString(line, 'type') = 'custom_message' AND JSONType(line, 'content') = 'Array')),
    arrayMap((c, j) -> (toUInt32(0), toUInt32(j - 1), 'image', JSONExtractString(c, 'mimeType'), idb_b64_bytes(JSONExtractString(c, 'data')), '',
        JSONExtractString(line, 'message', 'toolCallId')),
      arrayFilter(c -> JSONExtractString(c, 'type') = 'image',
        if(JSONExtractString(line, 'type') = 'custom_message', JSONExtractArrayRaw(line, 'content'), JSONExtractArrayRaw(line, 'message', 'content'))),
      range(1, toUInt64(length(arrayFilter(c -> JSONExtractString(c, 'type') = 'image',
        if(JSONExtractString(line, 'type') = 'custom_message', JSONExtractArrayRaw(line, 'content'), JSONExtractArrayRaw(line, 'message', 'content'))))) + 1)),
  CAST([], 'Array(Tuple(UInt32, UInt32, String, String, UInt64, String, String))')
) AS m
