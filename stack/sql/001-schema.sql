-- Idempotent. Applied in file order by scripts/stack.py migrate as the localhost default user.
-- Contract: the llm-telemetry-store spec, Server contract (not published, see docs/specs/README.md).
CREATE DATABASE IF NOT EXISTS idb;

-- Project name for grouping: the name part of repo, else path rules on cwd for folders that no longer exist.
CREATE OR REPLACE FUNCTION idb_project_of AS (repo, cwd) ->
  if(repo != '', arrayElement(splitByChar('/', repo), -1),
     multiIf(match(cwd, '/\\.t3/worktrees/[^/]+'), extract(cwd, '/\\.t3/worktrees/([^/]+)'),
             match(cwd, '/[^/]+/\\.claude/worktrees/'), extract(cwd, '/([^/]+)/\\.claude/worktrees/'),
             match(cwd, '/\\.codex/worktrees/[^/]+/[^/]+'), extract(cwd, '/\\.codex/worktrees/[^/]+/([^/]+)'),
             match(cwd, '/projects/[^/]+'), extract(cwd, '/projects/([^/]+)'),
             ''));

-- Worktree name from the path (also for deleted folders): .t3/worktrees/<repo>/<wt>, .claude/worktrees/<wt>, .codex/worktrees/<wt>.
CREATE OR REPLACE FUNCTION idb_worktree_of AS (cwd) ->
  multiIf(match(cwd, '/\\.t3/worktrees/[^/]+/[^/]+'), extract(cwd, '/\\.t3/worktrees/[^/]+/([^/]+)'),
          match(cwd, '/\\.claude/worktrees/[^/]+'), extract(cwd, '/\\.claude/worktrees/([^/]+)'),
          match(cwd, '/\\.codex/worktrees/[^/]+'), extract(cwd, '/\\.codex/worktrees/([^/]+)'),
          '');

-- Linear-style ticket IDs (ENG-1234). parts.tickets: from upper(branch and worktree), precise. parts.ticket_mentions: from prompt text, noisier.
-- The excluded prefixes are common technical names that look like tickets (UTF-8, SHA-256, ISO-8601, GPT-5).
CREATE OR REPLACE FUNCTION idb_tickets AS (s) ->
  arrayDistinct(arrayFilter(x -> NOT has(['UTF', 'SHA', 'ISO', 'GPT', 'RFC', 'CVE', 'AES', 'RSA', 'TLS', 'HTTP', 'UTC', 'GMT', 'PEP', 'ES', 'MD', 'IP', 'IPV', 'SSL', 'H', 'P', 'X', 'V', 'R', 'T', 'TOP', 'PHASE', 'STEP', 'ROUND', 'M', 'DNS', 'NO'], splitByChar('-', x)[1]),
                            extractAll(s, '\\b[A-Z]{2,10}-[0-9]{1,6}\\b')));

-- Example links in documentation, skills and prompts, not pull requests: 'github.com/o/r/pull/2949' (a skill example that
-- reached 150 sessions), 'owner/repo#123', 'demo-org/demo-repo'. Compared in lower case. A real repo with a two-letter
-- name (vercel/ai, TanStack/db) is not a placeholder, so the list is explicit, never a length rule.
CREATE OR REPLACE FUNCTION idb_pr_placeholder AS (ref) ->
  has(['o', 'owner', 'org', 'user', 'username', 'your-org', 'my-org', 'other-org', 'demo-org', 'example', 'acme', 'octocat'],
      lower(splitByChar('/', ref)[1]))
  OR has(['r', 'repo', 'repository', 'your-repo', 'my-repo', 'other-repo', 'demo-repo', 'hello-world'],
         lower(splitByChar('#', splitByChar('/', ref)[2])[1]));

-- GitHub pull request links → 'owner/repo#123', without placeholders (idb_pr_placeholder).
CREATE OR REPLACE FUNCTION idb_pr_refs AS (s) ->
  arrayFilter(r -> NOT idb_pr_placeholder(r),
    arrayDistinct(arrayMap(m -> replaceRegexpOne(m, 'github\\.com/([^/]+/[^/]+)/pull/([0-9]+)', '\\1#\\2'),
                           extractAll(s, 'github\\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/pull/[0-9]+'))));

-- Source of truth. One row per transcript line. Every context column is filled by idb sweep, so each row parses alone.
-- - session_id: the node (Claude session or agent, Codex thread; a Workflow journal line has its run id wf_…).
-- - parent_session_id: the root conversation of a child node (Claude main session, Codex root thread), '' for a root.
-- - parent_agent_id: the direct parent when it is not the root (a nested agent's parent agent, a Workflow run wf_…).
-- - harness meta: a metadata record (idb.session_meta_mv). harness link: a T3 Code link record (idb.links_mv).
-- - offset: the byte offset of the line in its file. For harness pi: the position of the line among the lines that Pi keeps
--   (0 for the header, then 1, 2, ...), because Pi rewrites files of older formats in place (bin/idb, section Pi).
CREATE TABLE IF NOT EXISTS idb.raw_lines (
  host LowCardinality(String), harness LowCardinality(String), profile LowCardinality(String),
  file_key String, offset UInt64, ts DateTime64(3, 'UTC'),
  session_id String, parent_session_id String, parent_agent_id String, spawn_tool_call_id String,
  agent_type LowCardinality(String), agent_description String,
  client LowCardinality(String), client_version LowCardinality(String), provider LowCardinality(String), model LowCardinality(String),
  copied UInt8, usage_line UInt8, cwd String, repo LowCardinality(String), git_branch String,
  line String CODEC(ZSTD(3)), truncated UInt8, ingested_at DateTime64(3) DEFAULT now64(3)
) ENGINE = ReplacingMergeTree(ingested_at) ORDER BY (host, file_key, offset);

CREATE TABLE IF NOT EXISTS idb.parts (
  ts DateTime64(3, 'UTC'), host LowCardinality(String), harness LowCardinality(String), client LowCardinality(String), client_version LowCardinality(String),
  provider LowCardinality(String), profile LowCardinality(String), model LowCardinality(String),
  session_id String, parent_session_id String, root_session_id String,
  cwd String, repo LowCardinality(String), project LowCardinality(String), git_branch String,
  file_key String, offset UInt64, part_index UInt32,
  role LowCardinality(String), part_type LowCardinality(String), text String CODEC(ZSTD(3)),
  thinking_encrypted UInt8, encrypted_bytes UInt64,
  tool_call_id String, tool_name LowCardinality(String), tool_input String CODEC(ZSTD(3)), is_error UInt8,
  part_uid String, ingested_at DateTime64(3)
) ENGINE = ReplacingMergeTree(ingested_at) ORDER BY (session_id, host, file_key, offset, part_index);

CREATE TABLE IF NOT EXISTS idb.usage (
  ts DateTime64(3, 'UTC'), host LowCardinality(String), harness LowCardinality(String), client LowCardinality(String),
  provider LowCardinality(String), profile LowCardinality(String), model LowCardinality(String),
  session_id String, parent_session_id String, root_session_id String, repo LowCardinality(String), project LowCardinality(String),
  file_key String, offset UInt64, request_uid String, request_id String,
  input_tokens UInt64, output_tokens UInt64, cache_read_tokens UInt64, cache_write_tokens UInt64, reasoning_tokens UInt64
) ENGINE = ReplacingMergeTree(offset) ORDER BY (session_id, request_uid);

CREATE TABLE IF NOT EXISTS idb.agents (
  host LowCardinality(String), harness LowCardinality(String), client LowCardinality(String),
  session_id String, parent_session_id String, root_session_id String, parent_agent_id String, spawn_tool_call_id String,
  agent_type LowCardinality(String), agent_description String,
  cwd String, repo LowCardinality(String), project LowCardinality(String), model LowCardinality(String),
  ingested_at DateTime64(3)
) ENGINE = ReplacingMergeTree(ingested_at) ORDER BY (host, session_id);

-- Parent links between nodes from every link source, one row per (child, kind, source, parent, spawn) (spec unified-explorer U15).
-- - A node is a native conversation (Claude session or agent, Codex thread) or a Workflow run (child_id wf_<8 hex>-<3 hex>).
-- - kind: subagent, workflow, workflow_agent, delegated, continuation (bin/idb LinkKind). source: claude-code, codex, t3-code.
-- - spawn_ref: the Agent, Task or Workflow call that started the child, or the T3 Code subagent node or thread id.
-- - ts: the link record's time. For a native link, the child's first line (its start).
-- - detail: the source's own fields as JSON (a Workflow call's toolUseResult, T3 Code thread ids and status, a Codex spawn).
-- - The walk of queries/session_tree.sql picks one parent per child: a native source first, then a link with a spawn_ref, then the earliest.
-- - spawn_ref is in the key: a Workflow run's call row and its journal fallback row (same child, kind, source, parent) both stay, and a
--   resumed run keeps one row per Workflow call.
-- - root_id: the native root of the child's transcript (a Claude main session, a Codex root thread). A delegated or continued session
--   is its own root. The walk reads a whole native tree with one lookup by root_id (projection by_root), and steps only across trees.
-- - The walk also looks links up by child_id (the key) and by parent_id (projection by_parent), so its cost follows the tree, not the
--   table. index_granularity 1024: a lookup reads few rows.
CREATE TABLE IF NOT EXISTS idb.links (
  host LowCardinality(String), child_id String, parent_id String, root_id String, kind LowCardinality(String), source LowCardinality(String),
  spawn_ref String, ts DateTime64(3, 'UTC'), detail String CODEC(ZSTD(3)), ingested_at DateTime64(3),
  PROJECTION by_root (SELECT root_id, child_id ORDER BY root_id),
  PROJECTION by_parent (SELECT parent_id, child_id, kind ORDER BY parent_id)
) ENGINE = ReplacingMergeTree(ingested_at) ORDER BY (child_id, kind, source, parent_id, spawn_ref, host)
SETTINGS deduplicate_merge_projection_mode = 'rebuild', index_granularity = 1024;

-- The records of each Workflow run's journal.jsonl, in file order: launched, started (agent, label, phase), result, failed.
-- file_key is in the key: Claude writes a second folder for one run id when the session moves into a worktree, and the two journals
-- have records at the same offsets (for example two runs that moved between worktrees).
CREATE TABLE IF NOT EXISTS idb.workflow_events (
  host LowCardinality(String), root_session_id String, workflow_id String, file_key String, offset UInt64,
  event_type LowCardinality(String), agent_id String, label String, phase LowCardinality(String), event_key String,
  text String CODEC(ZSTD(3)), ingested_at DateTime64(3)
) ENGINE = ReplacingMergeTree(ingested_at) ORDER BY (workflow_id, host, file_key, offset);

-- Added 2026-11-16 (user: worktree, branch, ticket, PR). Idempotent for existing tables.
ALTER TABLE idb.parts ADD COLUMN IF NOT EXISTS worktree LowCardinality(String), ADD COLUMN IF NOT EXISTS tickets Array(String), ADD COLUMN IF NOT EXISTS pr_refs Array(String), ADD COLUMN IF NOT EXISTS ticket_mentions Array(String);
ALTER TABLE idb.usage ADD COLUMN IF NOT EXISTS worktree LowCardinality(String), ADD COLUMN IF NOT EXISTS git_branch String;
ALTER TABLE idb.agents ADD COLUMN IF NOT EXISTS worktree LowCardinality(String), ADD COLUMN IF NOT EXISTS git_branch String;

-- One row for each one-time data step that migrate finished (scripts/history.py). A row named history-parts-1 means that the parts and
-- media of the history line types of docs/specs/app-shots exist for the lines stored before them. Delete the row to run the step again.
CREATE TABLE IF NOT EXISTS idb.backfills (name String, done_at DateTime64(3) DEFAULT now64(3)) ENGINE = ReplacingMergeTree(done_at) ORDER BY name;

-- The key that the stored rows of each view were built with: a hash of its formatted body and of the SQL functions that it calls
-- (scripts/stack.py view_keys). The newest row of a name wins. `up` rebuilds each view whose current key differs.
CREATE TABLE IF NOT EXISTS idb.view_builds (name String, build_key String, built_at DateTime64(3) DEFAULT now64(3)) ENGINE = ReplacingMergeTree(built_at) ORDER BY name;
