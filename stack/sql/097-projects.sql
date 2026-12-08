-- Project settings and the ticket rule (u20 data lane). The app server writes ai.projects as the `agent` user (app/server/projects.ts);
-- the explorer and every saved query read it as `reader`. Read with FINAL and deleted = 0, like the other ai.* tables (093-ai.sql).
-- project: a value of idb.sessions.project. '*' holds the defaults for every project. '' is the row of the sessions with no project.
-- Empty repo_url, ticket_prefixes or ticket_url = use the detected repository or the '*' row.
CREATE TABLE IF NOT EXISTS ai.projects (
  project String, repo_url String, ticket_prefixes Array(String), ticket_url String,
  deleted UInt8 DEFAULT 0,
  created_at DateTime64(3, 'UTC') DEFAULT now64(3), updated_at DateTime64(3, 'UTC') DEFAULT now64(3)
) ENGINE = ReplacingMergeTree(updated_at) ORDER BY project;

-- The defaults, only when no '*' row exists (a re-run never overwrites the owner's settings).
INSERT INTO ai.projects (project, repo_url, ticket_prefixes, ticket_url)
SELECT '*', '', ['ENG'], ''
WHERE (SELECT count() FROM ai.projects WHERE project = '*') = 0;

-- project -> its own ticket prefixes, for the rows that set prefixes. An uncorrelated scalar subquery: ClickHouse reads it once per
-- query, so a settings change applies to the next query (no dictionary, no cache, and the reader needs only SELECT).
CREATE OR REPLACE FUNCTION idb_ticket_prefix_map AS () ->
  (SELECT CAST((groupArray(project), groupArray(ticket_prefixes)), 'Map(String, Array(String))')
   FROM ai.projects FINAL WHERE deleted = 0 AND notEmpty(ticket_prefixes));

-- The effective prefixes of a project: its own row, else the '*' row.
CREATE OR REPLACE FUNCTION idb_project_ticket_prefixes AS (project) ->
  if(mapContains(idb_ticket_prefix_map(), toString(project)), idb_ticket_prefix_map()[toString(project)], idb_ticket_prefix_map()['*']);

-- The ticket rule: a configured prefix of the project (2 to 10 letters, the form that idb_tickets extracts), a hyphen, and 3 or 4
-- digits (ENG-123, ENG-1234). TICKET_PREFIX_PATTERN in app/shared/contract.ts has the same prefix form.
-- candidates: parts.tickets or parts.ticket_mentions (idb_tickets in 001-schema.sql keeps every look-alike, such as CWE-200 or ENG-914006).
-- Every saved query and server path that shows, filters or searches tickets calls this function, never idb_tickets alone.
CREATE OR REPLACE FUNCTION idb_project_tickets AS (project, candidates) ->
  arrayFilter(t -> match(t, '^[A-Z]{2,10}-[0-9]{3,4}$') AND has(idb_project_ticket_prefixes(project), splitByChar('-', t)[1]), candidates);

-- Plain text of a Markdown note or prompt (queries/session_cards.sql shows a summary, a prompt or a reply as one line). Removes
-- Markdown marks only: a link becomes its text; a code fence with its language name; list, heading and quote marks at a line start;
-- backticks; table pipes; and *, _ or ~ at a word edge. A mark
-- between word characters stays, so session_cards.sql and ticket_mentions keep their names. White space is joined.
-- scripts/stack.py MARKDOWN_TEXT_CASES holds the cases that migrate checks.
CREATE OR REPLACE FUNCTION idb_markdown_text AS (s) ->
  trim(replaceRegexpAll(
    replaceRegexpAll(replaceRegexpAll(
      replaceRegexpAll(replaceRegexpAll(replaceRegexpAll(replaceRegexpAll(replaceRegexpAll(s, '```[A-Za-z0-9_+.#-]*', ' '),
        '\\[([^\\]]*)\\]\\([^)]*\\)', '\\1'), '(?m)^\\s*(?:[-*+]|\\d+[.)]|#{1,6}|>)\\s+', ''), '`+', ''), '\\s*\\|\\s*', ' '),
      '(^|[^\\w])[*_~]+', '\\1'), '[*_~]+([^\\w]|$)', '\\1'),
    '\\s+', ' '));

-- True for a user text part that a person wrote. False for text that a harness inserted at the start of a user part: markup (<…),
-- # AGENTS.md, a loaded skill or reference, a context handoff, a workflow task, an interrupt or image note, a teammate or coordinator
-- message, a side-agent note, a proof ledger, a system notification and a compaction summary. The title and snippet queries pick
-- prompts with it (sessions_list.sql and others), and session_turns.sql starts a turn only at such a part.
-- app/src/views/session/reader/transcript-model.ts injectedKind holds the reader's form of the same rule.
CREATE OR REPLACE FUNCTION idb_useful_prompt AS (text) ->
  NOT match(text, '^\\s*(<|# AGENTS\\.md|# Workflow authoring reference|Caveat: |Context handoff \\(|Base directory for this skill:|\\[Workflow harness|\\[Request interrupted|\\[Image: |\\[SYSTEM NOTIFICATION|Another Claude session sent a message|The coordinator sent a message|Here is a note offered by a side agent|proof-ledger: |This session is being continued from a previous conversation)');

-- The snippet text of an AI summary: idb_markdown_text without a first sentence that names the session, because the row shows those
-- facts. The stored form is "Session 7fe8d8c8 (Claude Code via T3 Code, model, project, branch ...). Ran ..."; "Session <id> (...), ..."
-- and "Session <id>." lose the same part. Each <details> block goes too, also one with no end tag: it holds the detail that a reader
-- can skip (spec ai-feature-followups M4). scripts/stack.py SUMMARY_TEXT_CASES holds the cases that migrate checks.
CREATE OR REPLACE FUNCTION idb_summary_text AS (s) ->
  replaceRegexpOne(idb_markdown_text(replaceRegexpAll(s, '(?is)<details\\b.*?(?:</details>|$)', ' ')),
                   '^Session [0-9a-f][0-9a-f-]{7,35}(?: \\([^)]*\\))?[.,:] *', '');

-- True for an owner/repo#123 ref that GitHub can have: the owner is a letter or digit, then letters, digits or single hyphens (39
-- characters at most); the repository is letters, digits, '.', '_' or '-' and not '.' or '..'; the number is 1 or more.
-- idb_pr_refs keeps text such as '../..#1', 'evil.example/x#1' and '-/-#0' from a security review; session_cards.sql drops them.
-- app/src/data/project-links.ts parsePrRef is the same rule for links.
CREATE OR REPLACE FUNCTION idb_pr_ref_valid AS (ref) ->
  match(ref, '^[A-Za-z0-9](?:-?[A-Za-z0-9])*/[A-Za-z0-9._-]+#[1-9][0-9]*$')
  AND lengthUTF8(splitByChar('/', ref)[1]) <= 39
  AND splitByChar('#', splitByChar('/', ref)[2])[1] NOT IN ('.', '..');

-- The Markdown source of a snippet (session_cards.sql snippet_md), for a renderer such as Streamdown. Keeps the line breaks and the
-- Markdown marks. idb_md_tidy joins CR LF to LF, makes 3 or more line breaks 2 and trims all white space (also no-break spaces) at both
-- ends. Then it cuts to 700 characters at the last space or
-- line break before the limit, so no word is cut (one word longer than 700 characters is cut). A cut code fence or bold mark stays open:
-- the renderer closes it. scripts/stack.py SNIPPET_MD_CASES holds the cases that migrate checks.
CREATE OR REPLACE FUNCTION idb_md_tidy AS (s) ->
  replaceRegexpAll(replaceRegexpAll(replaceRegexpAll(s, '\r\n?', '\n'), '\n[ \t]*\n(?:[ \t]*\n)+', '\n\n'), '^[\\s\\p{Z}]+|[\\s\\p{Z}]+$', '');

CREATE OR REPLACE FUNCTION idb_snippet_md AS (s) ->
  if(lengthUTF8(idb_md_tidy(s)) <= 700, idb_md_tidy(s),
     replaceRegexpOne(if(match(substringUTF8(idb_md_tidy(s), 701, 1), '[\\s\\p{Z}]'), leftUTF8(idb_md_tidy(s), 700),
                         replaceRegexpOne(leftUTF8(idb_md_tidy(s), 700), '[\\s\\p{Z}]+[^\\s\\p{Z}]*$', '')),
                      '[\\s\\p{Z}]+$', ''));

-- The Markdown source of a summary snippet: idb_snippet_md without the <details> blocks and the first sentence that names the session
-- (the rules of idb_summary_text, on the source text). scripts/stack.py SUMMARY_MD_CASES holds the cases that migrate checks.
CREATE OR REPLACE FUNCTION idb_summary_md AS (s) ->
  idb_snippet_md(replaceRegexpOne(trimLeft(replaceRegexpAll(s, '(?is)<details\\b.*?(?:</details>|$)', '')),
                                  '^Session [0-9a-f][0-9a-f-]{7,35}(?: \\([^)]*\\))?[.,:] *', ''));
