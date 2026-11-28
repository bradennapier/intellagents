-- @title Session token timeline
-- @description The tokens of the requests in one session, in order, for the token chart.
-- Detail: The model requests of one session node, in at most `bins` bars of neighbouring requests (one request per bar when the node has fewer requests than bars). first_n is the transcript part (session_transcript.n) where the bar's first request starts. The four token parts are averages per request in the bar; max_context_tokens is the largest context (input + cache reads + cache writes) of one request in the bar.
-- @param node | Session node ID
-- @param bins = 600 | Bars
-- @hidden
SELECT r.bin AS bin, min(r.first_n) AS first_n, max(r.parts_before) AS last_n, count() AS requests,
  round(avg(r.input_tokens)) AS input_tokens, round(avg(r.cache_write_tokens)) AS cache_write_tokens,
  round(avg(r.cache_read_tokens)) AS cache_read_tokens, round(avg(r.output_tokens)) AS output_tokens,
  max(r.input_tokens + r.cache_read_tokens + r.cache_write_tokens) AS max_context_tokens,
  min(r.ts) AS first_ts, max(r.ts) AS last_ts
FROM (
  SELECT *, intDiv((row_number() OVER (ORDER BY parts_before, ts) - 1) * {bins:UInt32}, count() OVER ()) AS bin
  FROM (
    SELECT *, lagInFrame(parts_before, 1, 0) OVER (ORDER BY parts_before, ts ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) + 1 AS first_n
    FROM (
      SELECT *, sum(is_part) OVER (ORDER BY ts, file_key, offset, part_index ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS parts_before
      FROM (
        SELECT 1 AS is_part, ts, file_key, offset, toUInt64(part_index) AS part_index,
          toUInt64(0) AS input_tokens, toUInt64(0) AS cache_write_tokens, toUInt64(0) AS cache_read_tokens, toUInt64(0) AS output_tokens
        FROM idb.parts FINAL WHERE session_id = {node:String}
        UNION ALL
        SELECT 0, ts, file_key, offset, toUInt64(4294967296), input_tokens, cache_write_tokens, cache_read_tokens, output_tokens
        FROM idb.usage FINAL WHERE session_id = {node:String}
      )
    )
    WHERE is_part = 0
  )
) AS r
GROUP BY r.bin
ORDER BY r.bin
