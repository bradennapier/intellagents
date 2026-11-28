-- @title Session requests
-- @description The tokens of each request in one session.
-- Detail: Tokens of each model request in one session node whose parts overlap n_from to n_to (the loaded transcript pages). parts_before is the number of transcript parts before the request, in transcript order (session_transcript.n), so the request's own parts are first_n to parts_before. context_tokens = input + cache reads + cache writes (the context size); fresh_tokens = input + cache writes + output. request_id is the provider request ID; cost_usd comes from Claude Code telemetry and is empty when telemetry was off.
-- @param node | Session node ID
-- @param n_from = 0 | First transcript part (n)
-- @param n_to = 0 | Last transcript part (n, 0 = no limit)
-- @hidden
SELECT q.ts AS ts, q.request_uid AS request_uid, q.request_id AS request_id, q.model AS model,
  q.input_tokens AS input_tokens, q.output_tokens AS output_tokens, q.cache_read_tokens AS cache_read_tokens,
  q.cache_write_tokens AS cache_write_tokens, q.reasoning_tokens AS reasoning_tokens,
  q.input_tokens + q.cache_write_tokens + q.output_tokens AS fresh_tokens,
  q.input_tokens + q.cache_read_tokens + q.cache_write_tokens AS context_tokens,
  q.parts_before AS parts_before, q.first_n AS first_n, o.cost_usd AS cost_usd
FROM (
  SELECT *, lagInFrame(parts_before, 1, 0) OVER (ORDER BY parts_before, ts ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) + 1 AS first_n
  FROM (
    SELECT *, sum(is_part) OVER (ORDER BY ts, file_key, offset, part_index ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS parts_before
    FROM (
      SELECT 1 AS is_part, ts, file_key, offset, toUInt64(part_index) AS part_index, '' AS request_uid, '' AS request_id, '' AS model,
        toUInt64(0) AS input_tokens, toUInt64(0) AS output_tokens, toUInt64(0) AS cache_read_tokens, toUInt64(0) AS cache_write_tokens, toUInt64(0) AS reasoning_tokens
      FROM idb.parts FINAL WHERE session_id = {node:String}
      UNION ALL
      SELECT 0, ts, file_key, offset, toUInt64(4294967296), request_uid, request_id, toString(model),
        input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens
      FROM idb.usage FINAL WHERE session_id = {node:String}
    )
  )
  WHERE is_part = 0
) AS q
LEFT JOIN (
  SELECT LogAttributes['request_id'] AS request_id, any(toFloat64OrNull(LogAttributes['cost_usd'])) AS cost_usd
  FROM otel.otel_logs
  WHERE ServiceName = 'claude-code' AND LogAttributes['event.name'] = 'api_request' AND LogAttributes['request_id'] != ''
  GROUP BY request_id
) AS o ON o.request_id = q.request_id AND q.request_id != ''
WHERE q.parts_before >= {n_from:UInt64} AND ({n_to:UInt64} = 0 OR q.first_n <= {n_to:UInt64})
ORDER BY q.parts_before, q.ts
