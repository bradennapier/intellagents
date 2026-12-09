#!/usr/bin/env python3
"""Apply the schema and maintain the ClickHouse data of a local install.

`./intellagents` imports this module. You can also run it directly from the project folder:
  python3 scripts/stack.py migrate | rebuild | backfill-media | backfill-hooks | backfill-history | check-access | status | sql "SELECT 1"
It finds the containers of the compose project in compose.yaml. Set INTELLIGENTS_ENV_FILE to use another env file (the demo uses .env.demo).
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ElementTree

sys.path.insert(0, str(Path(__file__).resolve().parent))
import history  # noqa: E402 — scripts/history.py; stack.py is also loaded by file path (tests/test_stack.py)

ROOT = Path(__file__).resolve().parents[1]
ENV_FILE = Path(os.environ.get('INTELLIGENTS_ENV_FILE') or ROOT / '.env')
MVS = ('parts', 'usage', 'agents', 'links', 'workflow_events', 'media', 'hooks', 'hook_sources', 'hook_runs')
PROJECT_OF_CASES = [
    ('owner/storefront', '/anything', 'storefront'),
    ('', '/home/alex/.t3/worktrees/storefront/t3-4d9a61c2-0b7e3f5a8c19d264', 'storefront'),
    ('', '/Users/alex/.t3/worktrees/docs-site/t3code-9e3f07ad', 'docs-site'),
    ('', '/Users/alex/projects/storefront/.claude/worktrees/feat-NO-TICKET-search-box', 'storefront'),
    ('', '/home/alex/.codex/worktrees/a1b2/weather-cli/src', 'weather-cli'),
    ('', '/home/alex/projects/weather-cli/packages/x', 'weather-cli'),
    ('', '/home/alex/.t3/scratch/2026-11-16-hey', ''),
    ('', '', ''),
]


# idb_pr_refs: example links are dropped, real ones (including two-letter repo names) kept.
PR_REFS_CASES = [
    # Each URL is two adjacent literals ('https://github' '.com/…'): sessions that read this file store its text, and a whole
    # URL here would count as a PR mention (an example PR link did, from the assertion in migrate).
    ('see https://github' '.com/o/r/pull/2949/files', ''),
    ('https://github' '.com/owner/repo/pull/123', ''),
    ('https://github' '.com/demo-org/demo-repo/pull/7', ''),
    ('https://github' '.com/acme-labs/other-repo/pull/1', ''),
    ('https://github' '.com/acme-labs/storefront/pull/3797', 'acme-labs/storefront#3797'),
    ('https://github' '.com/vercel/ai/pull/22192 and https://github' '.com/TanStack/db/pull/1696', 'vercel/ai#22192,TanStack/db#1696'),
]

WORKTREE_NAME_CASES = [
    ('/home/alex/projects/storefront/.claude/worktrees/feat/ENG-417-dark-mode', 'feat/ENG-417-dark-mode', 'feat/ENG-417-dark-mode'),
    ('/home/alex/projects/storefront/.claude/worktrees/feat/ENG-417-dark-mode/apps/backend', 'feat/ENG-417-dark-mode', 'feat/ENG-417-dark-mode'),
    ('/home/alex/projects/storefront/.claude/worktrees/fix/ENG-388-x', 'other-branch', 'fix/ENG-388-x'),
    ('/home/alex/projects/storefront/.claude/worktrees/checkout-guard-v6', 'feat/ENG-509-order-history', 'checkout-guard-v6'),
    ('/home/alex/projects/storefront/.claude/worktrees/agent-a1b2c3d4', 'agent-a1b2c3d4', ''),
    ('/home/alex/.codex/worktrees/a303/storefront', 'feat/ENG-417-dark-mode', 'a303'),
    ('/home/alex/.t3/worktrees/storefront/t3-4d9a61c2/src', 'main', 't3-4d9a61c2'),
    ('/home/alex/projects/storefront/apps/backend', 'main', ''),
    ('/home/alex/projects/storefront/.claude/worktrees/team/deep/topic/src', 'team/deep/topic', 'team/deep/topic'),
    ('/home/alex/projects/storefront/.claude/worktrees/feat/topic-extra/src', 'feat/topic', 'feat/topic-extra'),
    ('/home/alex/projects/storefront/.claude/worktrees/feat', '', 'feat'),
    ('/home/alex/projects/storefront/.claude/worktrees/agent-xyz123', '', 'agent-xyz123'),
    ('/home/alex/.t3/worktrees/storefront/feat/ENG-417-dark-mode/src', 'feat/ENG-417-dark-mode', 'feat/ENG-417-dark-mode'),
    ('', '', ''),
]


# Hand-made raw rows for the link model checks of migrate (spec unified-explorer U15): a Workflow call line and the journal of its run,
# a second journal of the same run in another folder (a worktree move), an agent of the run, and a T3 Code delegation.
# (file_key, offset, session_id, parent_session_id, parent_agent_id, harness, line)
LINK_CASE_ROWS = [
    ('/p/m.jsonl', 200, 'm', '', '', 'claude-code',
     {'type': 'user', 'uuid': 'u2', 'message': {'role': 'user', 'content': [{'type': 'tool_result', 'tool_use_id': 'toolu_t1', 'content': 'launched'}]},
      'toolUseResult': {'runId': 'wf_t1', 'summary': 'Check run', 'taskId': 'w1'}}),
    ('/p/m/subagents/workflows/wf_t1/journal.jsonl', 0, 'wf_t1', 'm', '', 'claude-code', {'type': 'launched'}),
    ('/q/m/subagents/workflows/wf_t1/journal.jsonl', 0, 'wf_t1', 'm', '', 'claude-code', {'type': 'launched'}),
    ('/q/m/subagents/workflows/wf_t1/journal.jsonl', 20, 'wf_t1', 'm', '', 'claude-code', {'type': 'started', 'agentId': 'a1', 'phase': 'Fix'}),
    ('/p/m/subagents/workflows/wf_t1/agent-a1.jsonl', 0, 'a1', 'm', 'wf_t1', 'claude-code', {'type': 'user', 'agentId': 'a1'}),
    ('/t3/statev2.sqlite#link', 1, 'd', 'm', '', 'link',
     {'child_id': 'd', 'parent_id': 'm', 'kind': 'delegated', 'source': 't3-code', 'spawn_ref': 'node:d', 'detail': {'provider': 'codex'}}),
]


def escaped(text):
    """A --param_ value in the escaped form that clickhouse-client reads: a raw newline or backslash would end the value."""
    return text.replace('\\', '\\\\').replace('\n', '\\n').replace('\r', '\\r')


# Hand-made rows for the named spawns block of queries/session_tree.sql (spec transcript-agent-cards): subagent links under parent m,
# and the tool results in m. Each case names the rule that it checks.
# (child_id, kind, source, spawn_ref, link time) and (tool_call_id, result time, result text).
NAMED_LINK_ROWS = [
    ('anew-0123456789abcdef', 'subagent', 'claude-code', '', '2026-11-16 10:00:01'),       # current shape: the exact id
    ('aasync01', 'subagent', 'claude-code', '', '2026-11-16 10:00:31'),                    # an async agent result: the exact id
    ('adot.name-0123456789abcdef', 'subagent', 'claude-code', '', '2026-11-16 10:01:01'),  # older shape: a name with a dot
    ('adotxname-0123456789abcdef', 'subagent', 'claude-code', '', '2026-11-16 10:01:02'),  # only a regex of "dot.name" matches: no row
    ('atwin-1111111111111111', 'subagent', 'claude-code', '', '2026-11-16 10:02:01'),      # two older-shape agents, one name: each its call
    ('atwin-2222222222222222', 'subagent', 'claude-code', '', '2026-11-16 10:05:01'),
    ('apair-1111111111111111', 'subagent', 'claude-code', '', '2026-11-16 10:03:01'),      # older shape, own result
    ('apair-2222222222222222', 'subagent', 'claude-code', '', '2026-11-16 10:03:40'),      # older shape, no own result: no row
    ('alone-0123456789abcdef', 'subagent', 'claude-code', '', '2026-11-16 10:06:01'),      # no spawn result: no row
    ('asib-1111111111111111', 'subagent', 'claude-code', '', '2026-11-16 10:07:01'),       # no result; a sibling has a current-shape one
    ('asib-2222222222222222', 'subagent', 'claude-code', '', '2026-11-16 10:07:02'),
    ('aref-0123456789abcdef', 'subagent', 'claude-code', 'toolu_known', '2026-11-16 10:09:01'),  # the link has a spawn_ref: no row
    ('acodex-0123456789abcdef', 'subagent', 'codex', '', '2026-11-16 10:10:01'),            # a codex link: no row
    ('aboth-0123456789abcdef', 'subagent', 'claude-code', '', '2026-11-16 10:11:01'),       # an exact-id result wins over a nearer name result
]
NAMED_PART_ROWS = [
    ('toolu_new', '2026-11-16 10:00:00', 'Spawned successfully.\nagent_id: anew-0123456789abcdef\nname: new\n'),
    ('toolu_async', '2026-11-16 10:00:30', 'Async agent launched successfully.\nagentId: aasync01 (an internal id)\n'),
    ('toolu_dot', '2026-11-16 10:01:00', 'Spawned successfully.\nagent_id: dot.name@team-1\nname: dot.name\n'),
    ('toolu_twin1', '2026-11-16 10:02:00', 'Spawned successfully.\nagent_id: twin@team-1\nname: twin\n'),
    ('toolu_twin2', '2026-11-16 10:05:00', 'Spawned successfully.\nagent_id: twin@team-1\nname: twin\n'),
    ('toolu_pair1', '2026-11-16 10:03:00', 'Spawned successfully.\nagent_id: pair@team-1\nname: pair\n'),
    ('toolu_sib2', '2026-11-16 10:07:01', 'Spawned successfully.\nagent_id: asib-2222222222222222\nname: sib\n'),
    ('toolu_ref', '2026-11-16 10:09:00', 'Spawned successfully.\nagent_id: aref-0123456789abcdef\nname: ref\n'),
    ('toolu_codex', '2026-11-16 10:10:00', 'Spawned successfully.\nagent_id: acodex-0123456789abcdef\nname: codex\n'),
    ('toolu_other', '2026-11-16 10:06:00', 'Done. The id is below.\nagent_id: alone-0123456789abcdef\n'),  # not a spawn result: ignored
    ('toolu_both_exact', '2026-11-16 10:00:05', 'Spawned successfully.\nagent_id: aboth-0123456789abcdef\nname: both\n'),
    ('toolu_both_name', '2026-11-16 10:11:00', 'Spawned successfully.\nagent_id: both@team-1\nname: both\n'),
]
NAMED_SPAWNS_WANT = ','.join(sorted([
    'aasync01>toolu_async', 'adot.name-0123456789abcdef>toolu_dot', 'anew-0123456789abcdef>toolu_new', 'apair-1111111111111111>toolu_pair1',
    'asib-2222222222222222>toolu_sib2', 'aboth-0123456789abcdef>toolu_both_exact', 'atwin-1111111111111111>toolu_twin1', 'atwin-2222222222222222>toolu_twin2']))


def named_spawns_check():
    """(name, SELECT, params, expected TSV): the named spawns block of queries/session_tree.sql on NAMED_LINK_ROWS and NAMED_PART_ROWS.
    - idb.links and idb.parts become values() subqueries with a time on each row. walk_members is every case child.
    - Each value goes as a query parameter, never into the SQL. A text goes in the escaped form of clickhouse-client (escaped)."""
    params, links, parts = {}, [], []
    for i, (child, kind, source, ref, ts) in enumerate(NAMED_LINK_ROWS):
        links.append(f"({{nc{i}:String}}, 'm', {{nk{i}:String}}, {{ns{i}:String}}, {{nr{i}:String}}, toDateTime64({{nt{i}:String}}, 3, 'UTC'))")
        params.update({f'nc{i}': child, f'nk{i}': kind, f'ns{i}': source, f'nr{i}': ref, f'nt{i}': ts})
    for i, (call, ts, text) in enumerate(NAMED_PART_ROWS):
        parts.append(f"('m', 'tool_result', {{pc{i}:String}}, toDateTime64({{pt{i}:String}}, 3, 'UTC'), {{px{i}:String}})")
        params.update({f'pc{i}': call, f'pt{i}': ts, f'px{i}': escaped(text)})
    link_rows = ("(SELECT * FROM values('child_id String, parent_id String, kind String, source String, spawn_ref String, ts DateTime64(3, \\'UTC\\')', "
                 + ', '.join(links) + '))')
    part_rows = ("(SELECT * FROM values('session_id String, part_type String, tool_call_id String, ts DateTime64(3, \\'UTC\\'), text String', "
                 + ', '.join(parts) + '))')
    tree = (ROOT / 'queries/session_tree.sql').read_text()
    block = tree[tree.index('  -- named spawns: start'):tree.index('  -- named spawns: end')].rstrip().rstrip(',')
    block = block.replace('idb.links', link_rows).replace('idb.parts', part_rows)
    query = (f"WITH\n  (SELECT groupArray(child_id) FROM {link_rows}) AS walk_members,\n{block}\n"
             "SELECT arrayStringConcat(arraySort(groupArray(concat(child, '>', call))), ',') FROM named_spawns")
    return ('the named spawns of a tree', query, params, NAMED_SPAWNS_WANT)


def link_case_source():
    """The LINK_CASE_ROWS as a raw_lines-shaped subquery, and its query parameters (each line goes as a parameter, never into the SQL)."""
    rows, params = [], {}
    for i, (file_key, offset, session, parent, parent_agent, harness, line) in enumerate(LINK_CASE_ROWS):
        rows.append(f"({{k{i}:String}}, {offset}, {{s{i}:String}}, {{p{i}:String}}, {{a{i}:String}}, {{h{i}:String}}, {{l{i}:String}})")
        params.update({f'k{i}': file_key, f's{i}': session, f'p{i}': parent, f'a{i}': parent_agent, f'h{i}': harness, f'l{i}': json.dumps(line)})
    source = ("(SELECT 'case' AS host, harness, '' AS profile, file_key, offset, toDateTime64('2026-11-16 10:00:00', 3, 'UTC') AS ts, session_id, "
              "parent_session_id, parent_agent_id, '' AS spawn_tool_call_id, '' AS agent_type, '' AS agent_description, '' AS client, '' AS client_version, "
              "'' AS provider, '' AS model, toUInt8(0) AS copied, toUInt8(0) AS usage_line, '' AS cwd, '' AS repo, '' AS git_branch, line, toUInt8(0) AS truncated, "
              "now64(3) AS ingested_at FROM values('file_key String, offset UInt64, session_id String, parent_session_id String, parent_agent_id String, "
              "harness String, line String', " + ', '.join(rows) + "))")
    return source, params


def link_model_checks():
    """(name, SELECT, params, expected TSV) for migrate: the links and workflow_events MV bodies and the session tree walk on LINK_CASE_ROWS.
    - Both link rows of one run (the Workflow call and the journal fallback) have their own idb.links key, so FINAL keeps both.
    - Two journals of one run id keep their own idb.workflow_events keys (file_key is in the key).
    - The walk (the block of queries/session_tree.sql) from the agent finds the main session, the run, the agent and the delegated session.
    - The named spawns block of the same file links each named agent to its Agent call (named_spawns_check)."""
    source, params = link_case_source()
    links = f'({mv_body("links", source)})'
    events = f'({mv_body("workflow_events", source)})'
    tree = (ROOT / 'queries/session_tree.sql').read_text()
    walk = tree[tree.index('  -- walk: start'):tree.index('  -- walk: end')].rstrip().rstrip(',').replace('idb.links', links)
    return [
        ('both link rows of a run survive the links key',
         f"SELECT count() FROM (SELECT DISTINCT child_id, kind, source, parent_id, spawn_ref, host FROM {links}) WHERE child_id = 'wf_t1' AND kind = 'workflow'",
         params, '2'),
        ('the root of each link', f"SELECT arrayStringConcat(arraySort(groupArray(concat(child_id, '>', root_id))), ',') FROM (SELECT DISTINCT child_id, root_id FROM {links})",
         params, 'a1>m,d>d,wf_t1>m'),
        ('two journals of one run keep their rows', f"SELECT count() FROM (SELECT DISTINCT workflow_id, host, file_key, offset FROM {events})", params, '3'),
        ('the walk from an agent', f"WITH\n{walk}\nSELECT arrayStringConcat(arraySort(arrayMap(w -> w.1, walked)), ',')", {**params, 'session': 'a1'}, 'a1,d,m,wf_t1'),
        named_spawns_check(),
    ]


# The ticket rule of stack/sql/097-projects.sql, checked by migrate on a project name that has no settings row, so the '*' row
# decides. The cases build their tickets from the live default prefixes, so a change of the prefixes does not break migrate.
# The check fails when the '*' row has 0 prefixes: then no query finds a ticket. The server refuses that save
# (defaultsSettingsInputSchema in app/shared/contract.ts), so only a write outside the app can cause it.
TICKET_RULE_PROJECT = 'zz-u20-ticket-rule-check'
TICKET_RULE_CHECK = """SELECT
  (SELECT count() FROM ai.projects FINAL WHERE project = '*' AND deleted = 0) = 1
  AND (SELECT count() FROM ai.projects FINAL WHERE project = {project:String}) = 0
  AND notEmpty(idb_project_ticket_prefixes({project:String}))
  AND idb_project_tickets({project:String}, arrayMap(p -> concat(p, '-996'), idb_project_ticket_prefixes({project:String})))
      = arrayMap(p -> concat(p, '-996'), idb_project_ticket_prefixes({project:String}))
  AND idb_project_tickets({project:String}, arrayMap(p -> concat(p, '-2721'), idb_project_ticket_prefixes({project:String})))
      = arrayMap(p -> concat(p, '-2721'), idb_project_ticket_prefixes({project:String}))
  AND empty(idb_project_tickets({project:String}, arrayFlatten(arrayMap(p -> [concat(p, '-12'), concat(p, '-914006'), lower(concat(p, '-1234'))],
                                                                     idb_project_ticket_prefixes({project:String})))))
  AND empty(idb_project_tickets({project:String}, ['ZZQ9-1234', 'CWE-200', 'ICD-10']))"""


# idb_markdown_text (stack/sql/097-projects.sql) cases that migrate checks: (Markdown, plain text).
MARKDOWN_TEXT_CASES = [
    ('## Done\n- **Fixed** `session_cards.sql` and ticket_mentions', 'Done Fixed session_cards.sql and ticket_mentions'),
    ('See [PR #4047](https://example.com/p) and ~~old~~ _new_ a*b C#', 'See PR #4047 and old new a*b C#'),
    ('> quote | col | x\n1. first *item*', 'quote col x first item'),
    ('see:\n```ts\nconst a_b = 1\n```\nand `x`', 'see: const a_b = 1 and x'),
]
# idb_summary_text cases: a first sentence that names the session goes, each <details> block goes (also one with no end tag), other text stays.
SUMMARY_TEXT_CASES = [
    ('Session 7fe8d8c8 (Claude Code via T3 Code, storefront, branch feat/x). Ran 2026-11-16.', 'Ran 2026-11-16.'),
    ('Session 7fe8d8c8 (a, b), started the fix.', 'started the fix.'),
    ('The session fixed **it**.', 'The session fixed it.'),
    ('The agent fixed the form.\n\n- The tests pass.\n\n<details>\n<summary>\U0001F50D More</summary>\n\n- A detail.\n\n</details>',
     'The agent fixed the form. The tests pass.'),
    ('Done.\n<DETAILS open><summary>x</summary>cut', 'Done.'),
]
# idb_useful_prompt cases: '1' for a prompt that a person wrote, '0' for harness text.
USEFUL_PROMPT_CASES = [
    ('fix the login bug', '1'),
    ('[Image #1] so we see this', '1'),
    ('Base directory for this skill: /x', '0'),
    ('  [Workflow harness — computed task', '0'),
    ('<command-name>/model</command-name>', '0'),
    ('[Request interrupted by user]', '0'),
    ('This session is being continued from a previous conversation that ran out of context.', '0'),
]
# idb_pr_ref_valid cases: '1' for a ref that GitHub can have. The refused forms come from a security review transcript.
PR_REF_VALID_CASES = [
    ('acme-labs/storefront#4047', '1'),
    ('vercel/ai#22192', '1'),
    ('../..#1', '0'),
    ('evil.example/x#1', '0'),
    ('-/-#0', '0'),
    ('owner/repo#0', '0'),
    ('owner/..#5', '0'),
    ('a--b/repo#5', '0'),
    ('-owner/repo#5', '0'),
    (f"{'a' * 40}/repo#5", '0'),
]
# idb_snippet_md cases: Markdown kept, ends trimmed, 3 or more line breaks made 2, cut at a space before 700 characters.
SNIPPET_MD_CASES = [
    ('  - one\n- **two**\n\n\n\nsee [a](https://e.x)  ', '- one\n- **two**\n\nsee [a](https://e.x)'),
    ('a\r\nb', 'a\nb'),
    ('\u00a0\n text \u00a0\n', 'text'),
    ('```ts\n' + ' '.join(['word'] * 150), '```ts\n' + ' '.join(['word'] * 139)),
]
# idb_summary_md cases: the Markdown of idb_snippet_md without the session sentence and the <details> blocks.
SUMMARY_MD_CASES = [
    ('Session 7fe8d8c8 (a, b). The agent fixed the form.\n\n- The tests pass.\n\n<details>\n<summary>\U0001F50D More</summary>\n\n- A detail.\n\n</details>\n\n- Last point.',
     'The agent fixed the form.\n\n- The tests pass.\n\n- Last point.'),
    ('- **One**\n\n<details open>\n<summary>\U0001F9EA Tests</summary>\nx', '- **One**'),
    ('The agent fixed **it**.', 'The agent fixed **it**.'),
]
# (function, cases) that migrate checks after the SQL files. Each result goes through toString, so a true check is '1'.
TEXT_FUNCTION_CASES = [('idb_markdown_text', MARKDOWN_TEXT_CASES), ('idb_summary_text', SUMMARY_TEXT_CASES), ('idb_useful_prompt', USEFUL_PROMPT_CASES), ('idb_pr_ref_valid', PR_REF_VALID_CASES), ('idb_snippet_md', SNIPPET_MD_CASES), ('idb_summary_md', SUMMARY_MD_CASES)]


def compose(*args):
    """The docker compose command for this install, with its env file. Run from any folder."""
    return ['docker', 'compose', '--project-directory', str(ROOT), '--env-file', str(ENV_FILE), *args]


def container(component, timeout=None):
    """The container ID of a compose service: db, ingest or app. `timeout` (seconds) is optional: none by default."""
    out = subprocess.run(compose('ps', '-q', component), capture_output=True, text=True, timeout=timeout).stdout.split()
    if len(out) != 1:
        raise SystemExit(f'The "{component}" container is not running. Start the install: ./intellagents up')
    return out[0]


def env_of(component):
    raw = subprocess.run(['docker', 'inspect', container(component), '--format', '{{json .Config.Env}}'], capture_output=True, text=True, check=True).stdout
    return dict(item.split('=', 1) for item in json.loads(raw) if '=' in item)


def sql(query, fmt=None, params=None, timeout=None):
    """Run SQL as the localhost default user inside the db container. Returns stdout.

    Pass data values only through `params` (`{name:Type}` in the query). Never format a value
    from the database into the query text: raw_lines is written by every enrolled machine.
    `timeout` (seconds) is optional: none by default. A time limit raises SystemExit.
    """
    try:
        args = ['docker', 'exec', '-i', container('db', timeout), 'clickhouse-client', '--multiquery']
        for key, value in (params or {}).items():
            args.append(f'--param_{key}={value}')
        if fmt:
            args += ['--format', fmt]
        result = subprocess.run(args, input=query, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise SystemExit(f'ClickHouse did not answer within {timeout} s.')
    if result.returncode:
        raise SystemExit('ClickHouse error:\n' + result.stderr.strip().split('(query:')[0][:1500])
    return result.stdout


def mv_body(name, source='idb.raw_lines'):
    return (ROOT / f'stack/sql/mv/{name}.sql').read_text().replace('__SRC__', source)


FORMAT_TIMEOUT = 60
FUNCTION_NAME = re.compile(r'(?<![A-Za-z0-9_])idb_[A-Za-z0-9_]+')
FUNCTION_HEAD = re.compile(r'CREATE OR REPLACE FUNCTION (idb_[A-Za-z0-9_]+) ')
PROGRESS_SECONDS = 10
clock = time.monotonic
"""The clock of the rebuild progress lines. Tests replace it."""


class RebuildError(SystemExit):
    """A failed rebuild. `view` failed. `pending` lists the views that still use old rows, in the order of MVS."""

    def __init__(self, message, view, pending):
        super().__init__(message)
        self.view, self.pending = view, list(pending)


def first_error_line(text):
    """The first line that starts with `Code:`, else the first non-empty line after `ClickHouse error:`, else the first non-empty line.
    A final period is removed, because the note that quotes the line adds its own."""
    lines = [line.strip() for line in str(text).splitlines() if line.strip()]
    after = [lines[i + 1] for i, line in enumerate(lines[:-1]) if line == 'ClickHouse error:']
    pick = next((line for line in lines if line.startswith('Code:')), None) or (after or lines or [''])[0]
    return pick[:-1] if pick.endswith('.') else pick


def format_command():
    """`clickhouse format` in the db container. Tests replace it with a throwaway container."""
    return ['docker', 'exec', '-i', container('db', FORMAT_TIMEOUT), 'clickhouse', 'format', '--multiquery', '--oneline']


def format_sql(text):
    """The non-empty lines of `clickhouse format --multiquery --oneline`: one statement on each line, with no comments.
    A failure, or no answer within 60 s, raises SystemExit."""
    try:
        result = subprocess.run(format_command(), input=text, capture_output=True, text=True, timeout=FORMAT_TIMEOUT)
    except subprocess.TimeoutExpired:
        raise SystemExit(f'The SQL formatter did not answer within {FORMAT_TIMEOUT} s.')
    if result.returncode:
        raise SystemExit('ClickHouse error:\n' + result.stderr.strip()[:1500])
    return [line for line in result.stdout.splitlines() if line.strip()]


def sql_functions(read, files):
    """{name: formatted statement} of each `CREATE OR REPLACE FUNCTION` in the files `stack/sql/*.sql` (not `stack/sql/mv/`).
    `read(path)` gives the text of a repo path. A name on 2 lines raises SystemExit."""
    functions = {}
    for path in sorted(files):
        for line in format_sql(read(path)) if re.fullmatch(r'stack/sql/[^/]+\.sql', path) else []:
            head = FUNCTION_HEAD.match(line)
            if head and head.group(1) in functions:
                raise SystemExit(f'The SQL function {head.group(1)} is defined twice (in {path}).')
            if head:
                functions[head.group(1)] = line
    return functions


def called_functions(body, functions):
    """The sorted names of the functions that `body` calls, directly or through other functions."""
    found, todo = set(), [body]
    while todo:
        for name in FUNCTION_NAME.findall(todo.pop()):
            if name in functions and name not in found:
                found.add(name)
                todo.append(functions[name])
    return sorted(found)


def view_keys(read, files, names=None):
    """{view: key} for the views `names` (MVS when None), from the repo paths `files` and `read(path)` (docs/specs/in-app-updater C4).
    - The key is the SHA-256 of the formatted body and of the texts of the functions that it calls. A comment or a space does not change it.
    - A formatter failure raises SystemExit."""
    functions = sql_functions(read, files)
    keys = {}
    for name in MVS if names is None else names:
        path = f'stack/sql/mv/{name}.sql'
        if path not in files:
            raise SystemExit(f'The SQL file {path} is missing.')
        lines = format_sql(read(path).replace('__SRC__', 'idb.raw_lines') + '\n;')
        if len(lines) != 1:
            raise SystemExit(f'The formatter gave {len(lines)} lines for the view {name}, not 1.')
        texts = [lines[0]] + [functions[function] for function in called_functions(lines[0], functions)]
        keys[name] = hashlib.sha256('\n'.join(texts).encode()).hexdigest()
    return keys


def working_files():
    return sorted(str(path.relative_to(ROOT)) for pattern in ('stack/sql/*.sql', 'stack/sql/mv/*.sql') for path in ROOT.glob(pattern))


def working_keys():
    return view_keys(lambda path: (ROOT / path).read_text(), working_files())


def stored_keys(timeout=None):
    """The newest stored key of each view (idb.view_builds)."""
    text = sql('SELECT name, argMax(build_key, built_at) FROM idb.view_builds GROUP BY name', 'TSV', timeout=timeout)
    return dict(line.split('\t', 1) for line in text.splitlines() if '\t' in line)


def record_view_key(name, key):
    sql('INSERT INTO idb.view_builds (name, build_key) VALUES ({name:String}, {key:String})', params={'name': name, 'key': key})


def stale_views():
    """Returns `(names, keys, note)`: the views of MVS whose key differs from the newest stored key, the computed keys, and a note or None.
    - With no stored line, it records the keys of all views and returns no name.
    - When the keys cannot be computed, it prints the note and returns no name and no key."""
    try:
        keys = working_keys()
    except SystemExit as failure:
        note = f'The view keys could not be computed: {first_error_line(failure)}. Run ./intellagents rebuild after a change to a view.'
        print(note)
        return [], {}, note
    if sql('SELECT count() FROM (SELECT 1 FROM idb.raw_lines LIMIT 1)', 'TSV').strip() == '0':
        for name in MVS:
            record_view_key(name, keys[name])
        return [], keys, None
    stored = stored_keys()
    return [name for name in MVS if stored.get(name) != keys[name]], keys, None


def wait_ready(seconds=120):
    """Wait until ClickHouse answers. A fresh container needs a few seconds before it accepts SQL."""
    import time
    for _ in range(seconds // 2):
        ids = subprocess.run(compose('ps', '-q', 'db'), capture_output=True, text=True).stdout.split()
        if len(ids) == 1 and subprocess.run(['docker', 'exec', ids[0], 'clickhouse-client', '-q', 'SELECT 1'], capture_output=True).returncode == 0:
            return
        time.sleep(2)
    raise SystemExit(f'ClickHouse did not answer within {seconds} s. Check: ./intellagents status')


def migrate(_args):
    wait_ready()
    sql((ROOT / 'stack/sql/001-schema.sql').read_text())
    # Create the new function before any materialized view starts to use it.
    sql((ROOT / 'stack/sql/095-worktree-name.sql').read_text())
    # idb.media_mv writes to idb.media and calls the idb_b64_bytes and idb_data_url_* functions of this file.
    sql((ROOT / 'stack/sql/099-media.sql').read_text())
    # idb.hooks_mv, idb.hook_sources_mv and idb.hook_runs_mv write to the tables of this file.
    sql((ROOT / 'stack/sql/099-hooks.sql').read_text())
    for name in MVS:
        body = mv_body(name)
        sql(f'CREATE MATERIALIZED VIEW IF NOT EXISTS idb.{name}_mv TO idb.{name} DEFINER = default SQL SECURITY DEFINER AS {body}')
        # CREATE ... IF NOT EXISTS keeps an old body. MODIFY QUERY applies the current one and keeps the definer (advisor round 3).
        sql(f'ALTER TABLE idb.{name}_mv MODIFY QUERY {body}')
    fill_hook_runs()
    # The sessions view (090) needs the metadata table and preference view.
    sql((ROOT / 'stack/sql/094-session-meta.sql').read_text())
    for path in sorted((ROOT / 'stack/sql').glob('[0-9][0-9][0-9]-*.sql')):
        if path.name not in ('001-schema.sql', '095-worktree-name.sql', '099-media.sql', '099-hooks.sql'):
            sql(path.read_text())
    checks = ' UNION ALL '.join(
        f"SELECT {i} AS n, idb_project_of('{r}', '{c}') AS got, '{want}' AS want" for i, (r, c, want) in enumerate(PROJECT_OF_CASES))
    bad = sql(f'SELECT n, got, want FROM ({checks}) WHERE got != want', 'TSV').strip()
    if bad:
        raise SystemExit('idb_project_of assertion failed (case, got, want):\n' + bad)
    checks = ' UNION ALL '.join(
        f"SELECT {i} AS n, idb_worktree_name('{c}', '{b}') AS got, '{want}' AS want"
        for i, (c, b, want) in enumerate(WORKTREE_NAME_CASES))
    bad = sql(f'SELECT n, got, want FROM ({checks}) WHERE got != want', 'TSV').strip()
    if bad:
        raise SystemExit('idb_worktree_name assertion failed (case, got, want):\n' + bad)
    derived = sql("""SELECT
      idb_worktree_of('/home/alex/.t3/worktrees/storefront/t3-4d9a61c2/src') = 't3-4d9a61c2'
      AND idb_worktree_of('/Users/alex/projects/storefront/.claude/worktrees/feat-ENG-1234-x') = 'feat-ENG-1234-x'
      AND idb_worktree_of('/home/alex/projects/hey') = ''
      AND idb_tickets(upper('alex/eng-1234-fix and ENG-77')) = ['ENG-1234', 'ENG-77']
      AND idb_tickets('use UTF-8 and SHA-256 for ENG-9 in M1-5 via DNS-01') = ['ENG-9']
      AND idb_pr_refs(concat('see https://github', '.com/acme-test/repo-test/pull/4321 and again github', '.com/acme-test/repo-test/pull/4321')) = ['acme-test/repo-test#4321']""", 'TSV').strip()
    if derived != '1':
        raise SystemExit('idb_worktree_of / idb_tickets / idb_pr_refs assertion failed')
    for function, cases in TEXT_FUNCTION_CASES:
        checks = ' UNION ALL '.join(f"SELECT {i} AS n, toString({function}({{m{i}:String}})) AS got, {{w{i}:String}} AS want" for i in range(len(cases)))
        params = {**{f'm{i}': escaped(text) for i, (text, _) in enumerate(cases)}, **{f'w{i}': escaped(want) for i, (_, want) in enumerate(cases)}}
        bad = sql(f'SELECT n, got, want FROM ({checks}) WHERE got != want', 'TSV', params).strip()
        if bad:
            raise SystemExit(f'{function} assertion failed (case, got, want):\n' + bad)
    if sql(TICKET_RULE_CHECK, 'TSV', {'project': TICKET_RULE_PROJECT}).strip() != '1':
        raise SystemExit('Ticket rule assertion failed (stack/sql/097-projects.sql). If the defaults have no ticket prefix, add a prefix to '
                         'the defaults on the Projects page, then run migrate again. Else check the * row of ai.projects and idb_project_tickets.')
    # A title note must work even when no application supplied metadata.
    test_session = 'zz-u6-ai-title-migrate-session'
    note_ids = ('zz-u6-ai-title-migrate-note', 'zz-u6-ai-title-migrate-consumer')
    title = 'U6 migration title check'
    # Remove leftovers of an interrupted earlier run first, so a killed run never blocks later migrations.
    sql("ALTER TABLE ai.notes DELETE WHERE note_id IN ({a:String}, {b:String}) SETTINGS mutations_sync = 2",
        params={'a': note_ids[0], 'b': note_ids[1]})
    if sql("SELECT count() FROM idb.session_meta FINAL WHERE session_id = {session:String}", 'TSV',
           {'session': test_session}).strip() != '0':
        raise SystemExit('AI title assertion stopped: the test session has metadata.')

    def write_title(note_id, session_id, deleted=0):
        sql("""INSERT INTO ai.notes (note_id, kind, session_id, title, body, deleted, created_at, updated_at)
          VALUES ({note:String}, 'title', {session:String}, {title:String}, {title:String}, {deleted:UInt8},
                  '2000-01-01 00:00:00.000', {updated:DateTime64(3)})""",
            params={'note': note_id, 'session': session_id, 'title': title, 'deleted': deleted,
                    'updated': f'2000-01-01 00:00:0{deleted}.000'})

    try:
        write_title(note_ids[0], test_session)
        got = sql("SELECT meta_title, meta_title_source FROM idb.session_meta_preferred WHERE session_id = {session:String}",
                  'JSONEachRow', {'session': test_session}).strip()
        if not got or json.loads(got) != {'meta_title': title, 'meta_title_source': 'ai'}:
            raise SystemExit('AI title assertion failed: a note without metadata did not supply its title and source.')
        write_title(note_ids[0], test_session, deleted=1)
        if sql("SELECT count() FROM idb.session_meta_preferred WHERE session_id = {session:String} AND meta_title != ''",
               'TSV', {'session': test_session}).strip() != '0':
            raise SystemExit('AI title assertion failed: a deleted note still supplies a title.')
        print('AI titles: note-only session title and source passed. Soft-delete passed.')

        # Consumers read meta_title from idb.session_meta_preferred; check that each still does, without
        # writing a title on a real session (a test title would show in the live explorer while migrate runs).
        expected_filter = "session_id NOT IN (SELECT session_id FROM idb.session_meta_preferred WHERE meta_title != '')"
        for query_name in ('sessions_list', 'top_sessions', 'explain_slice'):
            if expected_filter not in (ROOT / 'queries' / f'{query_name}.sql').read_text():
                raise SystemExit(f'AI title assertion failed: {query_name} no longer reads titles from idb.session_meta_preferred.')
        if 'idb.session_meta_preferred' not in (ROOT / 'stack/sql/090-views.sql').read_text():
            raise SystemExit('AI title assertion failed: idb.sessions no longer reads titles from idb.session_meta_preferred.')
        print('AI titles: every consumer reads idb.session_meta_preferred.')
    finally:
        sql("ALTER TABLE ai.notes DELETE WHERE note_id IN ({a:String}, {b:String}) SETTINGS mutations_sync = 2",
            params={'a': note_ids[0], 'b': note_ids[1]})
        print('AI titles: test notes removed.')
    checks = ' UNION ALL '.join(
        f"SELECT {i} AS n, arrayStringConcat(idb_pr_refs({{s{i}:String}}), ',') AS got, {{w{i}:String}} AS want" for i in range(len(PR_REFS_CASES)))
    params = {**{f's{i}': text for i, (text, _) in enumerate(PR_REFS_CASES)}, **{f'w{i}': want for i, (_, want) in enumerate(PR_REFS_CASES)}}
    bad = sql(f'SELECT n, got, want FROM ({checks}) WHERE got != want', 'TSV', params).strip()
    if bad:
        raise SystemExit('idb_pr_refs assertion failed (case, got, want):\n' + bad)
    # Stored rows from before the placeholder rule: remove those refs once. The count keeps a re-run from starting an empty mutation.
    stale = int(sql('SELECT count() FROM idb.parts WHERE arrayExists(r -> idb_pr_placeholder(r), pr_refs)', 'TSV').strip() or 0)
    if stale:
        sql('SET mutations_sync = 1; ALTER TABLE idb.parts UPDATE pr_refs = arrayFilter(r -> NOT idb_pr_placeholder(r), pr_refs) WHERE arrayExists(r -> idb_pr_placeholder(r), pr_refs)')
        left = int(sql('SELECT count() FROM idb.parts WHERE arrayExists(r -> idb_pr_placeholder(r), pr_refs)', 'TSV').strip() or 0)
        if left:
            raise SystemExit(f'pr_refs repair left {left} rows with placeholder refs')
        print(f'pr_refs repair: removed placeholder refs from {stale} part rows.')
    for name, query, params, want in link_model_checks():
        got = sql(query, 'TSV', params).strip()
        if got != want:
            raise SystemExit(f'Link model assertion failed ({name}): got {got!r}, want {want!r}')
    print(f'Link model: {len(link_model_checks())} checks passed (links key, roots, journal key, tree walk, named spawns).')
    print(f'Schema applied: 001-schema.sql, MVs {", ".join(MVS)} (MODIFY QUERY), views. idb_project_of passed {len(PROJECT_OF_CASES)} cases. idb_worktree_name passed {len(WORKTREE_NAME_CASES)} cases.')
    history.after_views(sql)


def fill_hook_runs():
    """Insert each recorded hook run that idb.hook_runs lacks: the hook rows of idb.parts whose raw_lines key has no run row.
    - Runs on every migrate, so an upgraded install gets the runs of its stored transcripts, and a fill that stops early ends on the next run.
    - The tuple IN reads raw_lines by its primary key. On a filled install the key set is empty, or holds only old collector parts
      that the hook_runs body leaves out.
    - A run that the MV writes at the same time can also come from the fill. idb.hook_runs merges the two, and its readers use FINAL."""
    columns = ', '.join(line.split('\t')[0] for line in sql(f"DESCRIBE TABLE ({mv_body('hook_runs')})", 'TSV').splitlines() if line)
    missing = ("(SELECT host, file_key, offset FROM idb.parts WHERE part_type = 'hook' "
               "AND (host, file_key, offset) NOT IN (SELECT host, file_key, offset FROM idb.hook_runs))")
    before = int(sql('SELECT count() FROM idb.hook_runs', 'TSV').strip() or 0)
    sql(f"INSERT INTO idb.hook_runs ({columns}) {mv_body('hook_runs', f'(SELECT * FROM idb.raw_lines FINAL WHERE (host, file_key, offset) IN {missing})')}"
        ' SETTINGS max_threads = 2')
    added = int(sql('SELECT count() FROM idb.hook_runs', 'TSV').strip() or 0) - before
    if added:
        print(f'Hook runs: added {added} runs from stored transcripts.')


def rebuild(_args, names=None, progress=None, keys=None):
    """Refill the tables of the views `names` (all of MVS when None) from raw_lines, one view at a time, in batches by host and 32 file buckets.
    - Each view: TRUNCATE, the refill, then one idb.view_builds row with its key from `keys` (when None, computed once here).
    - `progress(done, total)` runs after each batch. `total` counts the batches of all views. The terminal gets a progress line at most every 10 s.
    - A failure raises RebuildError. The failed view keeps its old key. The later views keep their rows and their keys.
    - The history backfill marker needs both `parts` and `media`."""
    names = [name for name in MVS if names is None or name in names]
    if not names:
        return
    pending, current = list(names), names[0]
    try:
        hosts = [json.loads(line)['host'] for line in sql('SELECT DISTINCT host FROM idb.raw_lines', 'JSONEachRow').splitlines() if line]
        # INSERT ... SELECT matches columns by position, the MVs match by name. Name the columns, so added columns line up.
        columns = {}
        for name in names:
            current = name
            columns[name] = ', '.join(line.split('\t')[0] for line in sql(f'DESCRIBE TABLE ({mv_body(name)})', 'TSV').splitlines() if line)
            # A zero-row test insert first: a broken statement must fail before TRUNCATE, not after it.
            sql(f'INSERT INTO idb.{name} ({columns[name]}) {mv_body(name, "(SELECT * FROM idb.raw_lines LIMIT 0)")}')
        if keys is None:
            try:
                keys = working_keys()
            except SystemExit as failure:
                print(f'The view keys could not be computed: {first_error_line(failure)}. This rebuild records no key.')
                keys = {}
        batches = len(hosts) * 32
        done, last = 0, None
        for name in names:
            current = name
            sql(f'TRUNCATE TABLE idb.{name}')
            view_done = 0
            for host in hosts:
                for bucket in range(32):
                    source = '(SELECT * FROM idb.raw_lines FINAL WHERE host = {host:String} AND cityHash64(file_key) % 32 = {bucket:UInt8})'
                    sql(f'INSERT INTO idb.{name} ({columns[name]}) {mv_body(name, source)} SETTINGS max_threads = 4', params={'host': host, 'bucket': bucket})
                    done, view_done = done + 1, view_done + 1
                    if progress:
                        progress(done, batches * len(names))
                    if last is None or clock() - last >= PROGRESS_SECONDS:
                        last = clock()
                        print(f'Rebuilding {name}: {view_done * 100 // batches}%', flush=True)
            if name in keys:
                record_view_key(name, keys[name])
            pending.remove(name)
    except SystemExit as failure:
        raise RebuildError(str(failure), current, pending) from failure
    print(sql(' UNION ALL '.join(f"SELECT '{name}', count() FROM idb.{name} FINAL" for name in names), 'TSV'))
    if 'parts' in names and 'media' in names:
        try:
            history.mark_backfill_done(sql)
        except SystemExit as failure:
            print(f'The history backfill marker is not written ({str(failure)[:200]}). Run ./intellagents migrate first.')


def rebuild_views(names, keys, progress=None):
    """Rebuild the views that `stale_views` named, with a notice first. Returns None, or the RebuildError of a failed rebuild after its note."""
    if not names:
        return None
    lines = sql('SELECT count() FROM idb.raw_lines', 'TSV').strip()
    views = '1 view' if len(names) == 1 else f'{len(names)} views'
    stored = '1 stored line' if lines == '1' else f'{lines} stored lines'
    print(f'Rebuilding {views} ({", ".join(names)}) from {stored}. Pages that use them show partial data until this ends.', flush=True)
    try:
        rebuild(None, names=names, progress=progress, keys=keys)
    except RebuildError as failure:
        print(f'The rebuild of {failure.view} failed: {first_error_line(failure)}. These views still use old rows: {", ".join(failure.pending)}. '
              'Pages that use them show partial or old data. Run ./intellagents up again to retry.')
        return failure
    return None


def migrate_and_rebuild(args):
    """The `rebuild` command: migrate first, so that the functions in ClickHouse match the files whose keys it records."""
    migrate(args)
    rebuild(args)


def backfill_history(_args):
    """Fill the parts and media of the history line types of stored lines again (scripts/history.py backfill). Safe to repeat."""
    history.backfill(sql, force=True)


def backfill_hooks(_args):
    """Add hook parts from stored transcripts while keeping the existing parts available."""
    body = mv_body('parts', "(SELECT * FROM idb.raw_lines FINAL WHERE harness = 'claude-code' AND "
                   "JSONExtractString(line, 'type') = 'attachment' AND "
                   "startsWith(JSONExtractString(line, 'attachment', 'type'), 'hook_'))")
    hooks = f"SELECT * FROM ({body}) WHERE part_type = 'hook' AND session_id != ''"
    key = 'session_id, host, file_key, offset, part_index'
    missing = f"{hooks} AND ({key}) NOT IN (SELECT {key} FROM idb.parts WHERE part_type = 'hook')"
    columns = ', '.join(row.split('\t')[0] for row in sql(f'DESCRIBE TABLE ({hooks})', 'TSV').splitlines() if row)
    sql(f'INSERT INTO idb.parts ({columns}) {missing} SETTINGS max_threads = 2')
    count = sql("SELECT count() FROM idb.parts FINAL WHERE part_type = 'hook'", 'TSV').strip()
    print(f'Stored hook parts: {count}')


def backfill_media(_args):
    """Index the images and documents of stored transcripts in idb.media, without rebuilding the other tables. Safe to repeat."""
    hosts = [json.loads(line)['host'] for line in sql('SELECT DISTINCT host FROM idb.raw_lines', 'JSONEachRow').splitlines() if line]
    columns = ', '.join(line.split('\t')[0] for line in sql(f"DESCRIBE TABLE ({mv_body('media')})", 'TSV').splitlines() if line)
    for host in hosts:
        for bucket in range(32):
            source = '(SELECT * FROM idb.raw_lines FINAL WHERE host = {host:String} AND cityHash64(file_key) % 32 = {bucket:UInt8})'
            sql(f"INSERT INTO idb.media ({columns}) {mv_body('media', source)} SETTINGS max_threads = 2", params={'host': host, 'bucket': bucket})
        print('indexed media of', host)
    print(sql("SELECT kind, count() FROM idb.media FINAL GROUP BY kind ORDER BY kind", 'TSV'))


def status(_args):
    """Show the state and health of each container. Exit 1 when one is not running and healthy."""
    ok = True
    for component in ('db', 'ingest', 'app'):
        ids = subprocess.run(compose('ps', '-a', '-q', component), capture_output=True, text=True).stdout.split()
        state = subprocess.run(['docker', 'inspect', ids[0], '--format', '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}} restarts={{.RestartCount}}'],
                               capture_output=True, text=True).stdout.strip() if ids else 'not created'
        ok = ok and state.startswith('running') and ('unhealthy' not in state)
        print(f'{component:7s} {state}')
    return ok


CHECK_ACCESS_JS = r'''
const url = process.env.CLICKHOUSE_URL;
const auth = (user, pw) => 'Basic ' + Buffer.from(`${user}:${pw}`).toString('base64');
async function q(user, pw, sql) {
  const r = await fetch(url + '/', { method: 'POST', headers: { Authorization: auth(user, pw) }, body: sql });
  return { ok: r.ok, text: (await r.text()).trim() };
}
const A = process.env.IDB_AGENT_PASSWORD, R = process.env.IDB_READER_PASSWORD;
if (!A || !R) { console.log('FAIL agent or reader password is not set in the app container'); process.exit(1); }
const checks = [
  ['agent creates a database', 'agent', A, 'CREATE DATABASE IF NOT EXISTS zz_access_check', (r) => r.ok],
  ['agent creates a table', 'agent', A, 'CREATE TABLE IF NOT EXISTS zz_access_check.t (a UInt8) ENGINE = MergeTree ORDER BY a', (r) => r.ok],
  ['agent inserts a row', 'agent', A, 'INSERT INTO zz_access_check.t VALUES (1)', (r) => r.ok],
  ['agent creates a view over idb.parts', 'agent', A, 'CREATE VIEW IF NOT EXISTS zz_access_check.v AS SELECT count() FROM idb.parts', (r) => r.ok],
  ['agent may not insert into idb.raw_lines', 'agent', A, 'CHECK GRANT INSERT ON idb.raw_lines', (r) => r.ok && r.text === '0'],
  ['agent may not delete in idb.parts', 'agent', A, 'CHECK GRANT ALTER DELETE ON idb.parts', (r) => r.ok && r.text === '0'],
  ['agent may not drop otel.otel_logs', 'agent', A, 'CHECK GRANT DROP TABLE ON otel.otel_logs', (r) => r.ok && r.text === '0'],
  ['agent may not drop functions', 'agent', A, 'CHECK GRANT DROP FUNCTION ON *.*', (r) => r.ok && r.text === '0'],
  ['agent may create tables outside the core', 'agent', A, 'CHECK GRANT CREATE TABLE ON zz_access_check.*', (r) => r.ok && r.text === '1'],
  ['agent with an empty password is refused', 'agent', '', 'SELECT 1', (r) => !r.ok],
  ...['URL', 'REMOTE', 'FILE', 'S3', 'MYSQL', 'POSTGRES', 'SOURCES'].flatMap((src) => [
    [`agent has no ${src} source right`, 'agent', A, `CHECK GRANT ${src} ON *.*`, (r) => r.ok && r.text === '0'],
    [`reader has no ${src} source right`, 'reader', R, `CHECK GRANT ${src} ON *.*`, (r) => r.ok && r.text === '0'],
  ]),
  ['reader reads ai.threads', 'reader', R, 'SELECT count() FROM ai.threads', (r) => r.ok],
  ['reader may not insert into ai.threads', 'reader', R, "INSERT INTO ai.threads (thread_id) VALUES ('zz')", (r) => !r.ok],
];
let failed = 0;
try {
  for (const [name, user, pw, sql, pass] of checks) {
    const r = await q(user, pw, sql);
    const ok = pass(r);
    if (!ok) failed++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ': ' + r.text.slice(0, 160)}`);
  }
} catch (error) {
  failed++;
  console.log(`FAIL request error: ${String(error).slice(0, 160)}`);
} finally {
  const cleanup = await q('agent', A, 'DROP DATABASE IF EXISTS zz_access_check').catch((error) => ({ ok: false, text: String(error) }));
  if (!cleanup.ok) { failed++; console.log(`FAIL cleanup of zz_access_check: ${cleanup.text.slice(0, 160)}`); }
}
process.exit(failed ? 1 : 0);
'''


USERS_FILE = ROOT / 'stack/clickhouse/users.d/idb.xml'
"""The ClickHouse users file that compose.yaml mounts into the db container."""


def expected_row_policies(path=USERS_FILE):
    """{(user, database, table): filter} of each row filter in the users file: the filters of hidden projects (spec settings-onboarding M3)."""
    users = ElementTree.parse(path).getroot().find('users')
    return {(user.tag, database.tag, table.tag): ' '.join((table.findtext('filter') or '').split())
            for user in users for database in user.findall('databases/*') for table in database}


def row_policy_problem():
    """None when the db container runs each row filter of the users file of this checkout, else the reason.
    - A container keeps the users file that it started with, because compose.yaml mounts it as one file. `./intellagents` writes
      IDB_DB_CONFIG_HASH, so compose recreates the container when the file changes. This check finds a container that missed it.
    """
    rows = sql("SELECT arrayJoin(apply_to_list) AS user, database, table, select_filter FROM system.row_policies "
               "WHERE storage = 'users_xml'", 'JSONEachRow')
    running = {(row['user'], row['database'], row['table']): ' '.join(row['select_filter'].split())
               for row in map(json.loads, rows.splitlines()) if row}
    stale = sorted(f'{user} on {database}.{table}' for (user, database, table), text in expected_row_policies().items()
                   if running.get((user, database, table)) != text)
    if not stale:
        return None
    return (f'The database does not use the hidden-project filters of stack/clickhouse/users.d/idb.xml ({len(stale)} differ, '
            f'for example {stale[0]}). Hidden projects stay visible. In this folder, run docker compose up -d --force-recreate db '
            'to recreate the database container (the data stays), then run ./intellagents up again.')


def check_access(_args):
    """Prove the access rules over HTTP from inside the app container, with the passwords from its environment."""
    result = subprocess.run(['docker', 'exec', '-i', container('app'), 'node', '--input-type=module', '-'], input=CHECK_ACCESS_JS, text=True)
    raise SystemExit(result.returncode)


def run_sql(args):
    print(sql(args.query, args.format), end='')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest='command', required=True)
    sub.add_parser('check-access', help='prove the agent and reader grants from inside the app container').set_defaults(func=check_access)
    sub.add_parser('migrate', help='apply stack/sql (idempotent) and the MV bodies').set_defaults(func=migrate)
    sub.add_parser('rebuild', help='apply stack/sql, then refill the tables of the MVs (parts, usage, agents, links, workflow_events, media and the hook tables) from raw_lines in batches').set_defaults(func=migrate_and_rebuild)
    sub.add_parser('backfill-media', help='index the images and documents of stored transcripts in idb.media (safe to repeat)').set_defaults(func=backfill_media)
    sub.add_parser('backfill-hooks', help='show hook records from stored transcripts without rebuilding the transcript tables').set_defaults(func=backfill_hooks)
    sub.add_parser('backfill-history', help='fill the parts of mid-turn messages and history notes of stored lines again (safe to repeat)').set_defaults(func=backfill_history)
    sub.add_parser('status', help='the state and health of each container').set_defaults(func=lambda a: sys.exit(0 if status(a) else 1))
    q = sub.add_parser('sql', help='run SQL as the localhost default user')
    q.add_argument('query')
    q.add_argument('--format', default='PrettyCompactMonoBlock')
    q.set_defaults(func=run_sql)
    args = parser.parse_args()
    args.func(args)


if __name__ == '__main__':
    main()
