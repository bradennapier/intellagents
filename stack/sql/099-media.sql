-- Images and files of transcripts and attachments (spec combined-explorer WS8). Idempotent.
-- scripts/stack.py migrate applies this file before the materialized views, because idb.media_mv writes to idb.media.
-- - idb.media: one row per image or document item of a stored transcript line (body: stack/sql/mv/media.sql). The bytes stay in
--   idb.raw_lines.line. explorer/lib/media.mjs reads them by the raw_lines key (host, file_key, offset).
-- - idb.blobs: content-addressed bytes that no stored line holds: T3 Code attachments, the files of Claude Code `[Image: source: …]`
--   notes, and the images of a line longer than the client's MAX_LINE (bin/idb), which raw_lines keeps cut.
-- - idb.attachments: which session named which file, with its name, type, size and blob hash. status: stored, missing, too_large,
--   unreadable (bin/idb MediaStatus).
-- The ingest user may INSERT into idb.blobs and idb.attachments only (stack/clickhouse/users.d/idb.xml).

-- The decoded size of base64 text: 3 bytes per 4 characters, less the padding.
CREATE OR REPLACE FUNCTION idb_b64_bytes AS (d) ->
  toUInt64(greatest(0, intDiv(length(d) * 3, 4) - if(endsWith(d, '=='), 2, if(endsWith(d, '='), 1, 0))));
-- The image URL of a Codex input_image item: a string, or an object with a `url` key.
CREATE OR REPLACE FUNCTION idb_image_url AS (c) ->
  if(JSONType(c, 'image_url') = 'String', JSONExtractString(c, 'image_url'), JSONExtractString(c, 'image_url', 'url'));
-- The MIME type of a `data:` URL, '' for another URL.
CREATE OR REPLACE FUNCTION idb_data_url_type AS (u) -> if(startsWith(u, 'data:'), lower(extract(u, '^data:([^;,]*)')), '');
-- The decoded size of a base64 `data:` URL, 0 for another URL.
CREATE OR REPLACE FUNCTION idb_data_url_bytes AS (u) ->
  if(startsWith(u, 'data:') AND position(substring(u, 1, position(u, ',')), ';base64') > 0, idb_b64_bytes(substring(u, position(u, ',') + 1)), toUInt64(0));

CREATE TABLE IF NOT EXISTS idb.media (
  ts DateTime64(3, 'UTC'), host LowCardinality(String), harness LowCardinality(String),
  session_id String, root_session_id String, file_key String, offset UInt64, part_index UInt32, item_index UInt32,
  part_uid String, role LowCardinality(String), tool_call_id String, kind LowCardinality(String), mime LowCardinality(String),
  bytes UInt64, name String, ingested_at DateTime64(3)
) ENGINE = ReplacingMergeTree(ingested_at) ORDER BY (session_id, host, file_key, offset, part_index, item_index);

-- data_b64 is EPHEMERAL: the client sends base64 text in JSONEachRow, and the table stores the decoded bytes in `data`.
-- The INSERT must name its columns (`INSERT INTO idb.blobs (sha256, mime, size, data_b64, host)`): without a column list the
-- default of `data` does not see data_b64 and stores ''.
-- A small index granularity, because one row can be several MB.
CREATE TABLE IF NOT EXISTS idb.blobs (
  sha256 String, mime LowCardinality(String), size UInt64,
  data_b64 String EPHEMERAL,
  data String DEFAULT base64Decode(data_b64) CODEC(ZSTD(3)),
  host LowCardinality(String), ingested_at DateTime64(3) DEFAULT now64(3)
) ENGINE = ReplacingMergeTree(ingested_at) ORDER BY sha256 SETTINGS index_granularity = 64;

CREATE TABLE IF NOT EXISTS idb.attachments (
  host LowCardinality(String), session_id String, source LowCardinality(String), source_key String,
  name String, mime LowCardinality(String), size UInt64, sha256 String, status LowCardinality(String),
  file_key String, offset UInt64, ts DateTime64(3, 'UTC'), ingested_at DateTime64(3) DEFAULT now64(3)
) ENGINE = ReplacingMergeTree(ingested_at) ORDER BY (source, source_key, host, session_id);
