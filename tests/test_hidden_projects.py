"""Hidden projects (spec settings-onboarding M3): the row filters of stack/clickhouse/users.d/idb.xml.

- The test starts a throwaway container of the compose image (view_fixture.IMAGE) with the users and config files of this checkout.
  It never connects to an install. It skips when docker cannot start the image.
- It runs the real `migrate` there, writes invented rows of 2 projects, hides one project, and reads as reader, agent and default.
"""
import contextlib
import importlib.util
import io
from pathlib import Path
import secrets
import subprocess
import sys
import time
import unittest
from uuid import uuid4

from view_fixture import IMAGE, docker_formatter_problem

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
spec = importlib.util.spec_from_file_location('stack', ROOT / 'scripts/stack.py')
stack = importlib.util.module_from_spec(spec)
spec.loader.exec_module(stack)

HIDDEN, VISIBLE = 'lab-secret', 'storefront'
"""The project to hide and a project that stays visible. Invented names."""
H, V = 'sess-hidden-1', 'sess-visible-1'
"""One session of each project."""
H2 = 'sess-hidden-2'
"""A second session of the hidden project: each filter set then has 2 or more rows, so a cut set would let a hidden row through."""
FILTERED = ('reader', 'agent')

OTEL_TABLES = f"""
CREATE DATABASE IF NOT EXISTS otel;
CREATE TABLE IF NOT EXISTS otel.otel_logs (Timestamp DateTime64(9), ServiceName LowCardinality(String), Body String,
  LogAttributes Map(LowCardinality(String), String)) ENGINE = MergeTree ORDER BY Timestamp;
{''.join(f"CREATE TABLE IF NOT EXISTS otel.otel_metrics_{kind} (MetricName String, Attributes Map(LowCardinality(String), String), Value Float64) ENGINE = MergeTree ORDER BY MetricName;" for kind in ('sum', 'gauge', 'histogram', 'exponential_histogram', 'summary'))}
"""
"""The otel tables that the OTel exporter makes in an install, with the columns that the filters and 091-shell.sql read."""

DATA = f"""
INSERT INTO idb.raw_lines (host, harness, file_key, offset, session_id, parent_session_id, cwd, repo, line) VALUES
  ('laptop', 'test', 'h.jsonl', 0, '{H}', '', '/home/alex/projects/{HIDDEN}', 'acme/{HIDDEN}', 'a secret prompt'),
  ('laptop', 'test', 'h.jsonl#meta', 0, '{H}', '', '', '', 'a title of the hidden session'),
  ('laptop', 'claude-code', 'h/wf_h1/journal.jsonl', 0, 'wf_h1', '{H}', '', '', '{{"type":"result","result":"a secret report"}}'),
  ('laptop', 'link', 'h.jsonl#link', 0, 'agent-h-link', '{H}', '', '', '{{"child_id":"agent-h-link","parent_id":"{H}","kind":"subagent","source":"t3-code"}}'),
  ('laptop', 'test', 'v.jsonl', 0, '{V}', '', '/home/alex/projects/{VISIBLE}', 'acme/{VISIBLE}', 'a visible prompt'),
  ('laptop', 'claude-code', 'v/wf_v1/journal.jsonl', 0, 'wf_v1', '{V}', '', '', '{{"type":"result","result":"a visible report"}}');
INSERT INTO idb.parts (session_id, root_session_id, host, project, part_index, part_uid, role, part_type, text, tool_call_id, tool_name, tool_input) VALUES
  ('{H}', '{H}', 'laptop', '{HIDDEN}', 0, 'h1', 'user', 'text', 'a secret prompt', '', '', ''),
  ('{H}', '{H}', 'laptop', '{HIDDEN}', 1, 'h2', 'assistant', 'tool_call', '', 'call-h', 'Bash', '{{"command":"ls secret"}}'),
  ('{H}', '{H}', 'laptop', '', 2, 'h3', 'user', 'text', 'a line with no folder', '', '', ''),
  ('{V}', '{V}', 'laptop', '{VISIBLE}', 0, 'v1', 'user', 'text', 'a visible prompt', '', '', ''),
  ('{V}', '{V}', 'laptop', '{VISIBLE}', 1, 'v2', 'assistant', 'tool_call', '', 'call-v', 'Bash', '{{"command":"ls visible"}}');
INSERT INTO idb.usage (session_id, root_session_id, project, request_uid) VALUES ('{H}', '{H}', '{HIDDEN}', 'rh'), ('{V}', '{V}', '{VISIBLE}', 'rv');
INSERT INTO idb.agents (host, session_id, root_session_id, project, cwd) VALUES
  ('laptop', '{H}', '{H}', '{HIDDEN}', '/home/alex/projects/{HIDDEN}'), ('laptop', '{H2}', '{H2}', '{HIDDEN}', '/home/alex/projects/{HIDDEN}'),
  ('laptop', '{V}', '{V}', '{VISIBLE}', '/home/alex/projects/{VISIBLE}');
INSERT INTO idb.discovered (host, harness, cwd, repo, files) VALUES
  ('laptop', 'claude-code', '/home/alex/projects/{HIDDEN}', 'acme/{HIDDEN}', 1), ('laptop', 'claude-code', '/home/alex/projects/{VISIBLE}', 'acme/{VISIBLE}', 1);
INSERT INTO idb.hook_sources (host, folder, hook_id) VALUES ('laptop', '/home/alex/projects/{HIDDEN}', 'hh'), ('laptop', '/home/alex/projects/{VISIBLE}', 'hv');
INSERT INTO idb.session_meta (session_id, source, title) VALUES
  ('{H}', 't3-code', 'secret title'), ('{H2}', 't3-code', 'secret title 2'), ('{V}', 't3-code', 'visible title');
INSERT INTO idb.hook_runs (session_id, root_session_id, offset) VALUES ('{H}', '{H}', 1), ('{V}', '{V}', 1);
INSERT INTO idb.media (session_id, root_session_id, offset) VALUES ('{H}', '{H}', 1), ('{V}', '{V}', 1);
INSERT INTO idb.attachments (session_id, source, source_key) VALUES ('{H}', 't3-code', 'ah'), ('{V}', 't3-code', 'av');
INSERT INTO idb.links (child_id, parent_id, root_id, kind) VALUES ('agent-h', '{H}', '{H}', 'subagent'), ('agent-v', '{V}', '{V}', 'subagent');
INSERT INTO idb.workflow_events (workflow_id, root_session_id, offset) VALUES ('wf_h', '{H}', 1), ('wf_v', '{V}', 1);
INSERT INTO ai.notes (note_id, kind, session_id, title) VALUES ('nh', 'title', '{H}', 'secret note'), ('nv', 'title', '{V}', 'visible note');
INSERT INTO ai.tag_links (tag, session_id) VALUES ('t', '{H}'), ('t', '{V}');
INSERT INTO otel.otel_logs (ServiceName, LogAttributes) VALUES
  ('claude-code', {{'session.id': '{H}', 'tool_use_id': 'call-h'}}), ('codex', {{'conversation.id': '{H}'}}),
  ('claude-code', {{'session.id': '{V}', 'tool_use_id': 'call-v'}}), ('codex', {{'conversation.id': '{V}'}});
{''.join(f"INSERT INTO otel.otel_metrics_{kind} (MetricName, Attributes) VALUES ('m', {{'session.id': '{H}'}}), ('m', {{'conversation.id': '{H}'}}), ('m', {{'session.id': '{V}'}});" for kind in ('sum', 'gauge', 'histogram', 'exponential_histogram', 'summary'))}
"""
"""One or more rows of each project in each table that holds project data."""


SOURCES = [
    ('idb.raw_lines', 'session_id'),
    ('idb.raw_lines', 'parent_session_id'),
    ('idb.parts', 'session_id'),
    ('idb.usage', 'session_id'),
    ('idb.agents', 'session_id'),
    ('idb.session_meta', 'session_id'),
    ('idb.hook_runs', 'session_id'),
    ('idb.media', 'session_id'),
    ('idb.attachments', 'session_id'),
    ('idb.links', 'root_id'),
    ('idb.workflow_events', 'root_session_id'),
    ('ai.notes', 'session_id'),
    ('ai.tag_links', 'session_id'),
    ('otel.otel_logs', "if(LogAttributes['session.id'] != '', LogAttributes['session.id'], LogAttributes['conversation.id'])"),
    *[(f'otel.otel_metrics_{kind}', "if(Attributes['session.id'] != '', Attributes['session.id'], Attributes['conversation.id'])")
      for kind in ('sum', 'gauge', 'histogram', 'exponential_histogram', 'summary')],
    ('idb.sessions', 'session_id'),
    ('idb.usage_unique', 'session_id'),
    ('idb.shell_commands', 'session_id'),
    ('idb.session_meta_preferred', 'session_id'),
    *[(f"merge('idb', '^{name}$')", 'session_id') for name in ('parts', 'raw_lines', 'session_meta')],
    ("merge('otel', '^otel_logs$')", "LogAttributes['session.id']"),
]
"""(source, the session column) for each filtered table, each view over them, and `merge`."""
FOLDER_SOURCES = [('idb.hook_sources', 'folder'), ('idb.discovered', 'cwd')]
"""(source, the folder column) of the hook sources and the discovered folders: they have no session."""


class Server:
    """One throwaway ClickHouse container with the users of this checkout. Every password is new."""

    def __init__(self, prefix='idb-hidden-test-'):
        self.name = prefix + uuid4().hex[:12]
        self.passwords = {user: secrets.token_hex(16) for user in ('ingest', 'otel', 'reader', 'agent')}
        env = [arg for user, value in self.passwords.items() for arg in ('-e', f'IDB_{user.upper()}_PASSWORD={value}')]
        mounts = [arg for path in ('config.d', 'users.d')
                  for arg in ('-v', f'{ROOT}/stack/clickhouse/{path}/idb.xml:/etc/clickhouse-server/{path}/idb.xml:ro')]
        subprocess.run(['docker', 'run', '-d', '--rm', '--name', self.name, *env, *mounts, IMAGE], check=True, capture_output=True, timeout=120)
        for _ in range(60):
            if subprocess.run(['docker', 'exec', self.name, 'clickhouse-client', '-q', 'SELECT 1'], capture_output=True).returncode == 0:
                return
            time.sleep(1)
        raise AssertionError('The test ClickHouse did not answer within 60 s.')

    def run(self, query, user='default', fmt='TSV', params=None):
        """The output of `query` as `user`, or AssertionError with the ClickHouse error."""
        args = ['docker', 'exec', '-i', self.name, 'clickhouse-client', '--multiquery']
        if user != 'default':
            args += ['--user', user, '--password', self.passwords[user]]
        args += [f'--param_{key}={value}' for key, value in (params or {}).items()]
        if fmt:
            args += ['--format', fmt]
        result = subprocess.run(args, input=query, capture_output=True, text=True, timeout=120)
        if result.returncode:
            raise AssertionError(f'ClickHouse error as {user}: {result.stderr.strip()[:600]}')
        return result.stdout

    def count(self, source, condition, user):
        return int(self.run(f'SELECT count() FROM {source} WHERE {condition}', user).strip())

    def stop(self):
        subprocess.run(['docker', 'rm', '-f', self.name], capture_output=True, timeout=120)


class HiddenProjectsTest(unittest.TestCase):
    server = None
    maxDiff = None

    @classmethod
    def setUpClass(cls):
        problem = docker_formatter_problem()
        if problem:
            raise unittest.SkipTest(problem)
        cls.server = Server()
        try:
            stack.sql = lambda query, fmt=None, params=None, timeout=None: cls.server.run(query, fmt=fmt, params=params)
            stack.wait_ready = lambda seconds=120: None
            cls.server.run(OTEL_TABLES, fmt=None)
            with contextlib.redirect_stdout(io.StringIO()):
                stack.migrate(None)
            cls.server.run(DATA, fmt=None)
        except BaseException:
            cls.server.stop()
            raise

    @classmethod
    def tearDownClass(cls):
        if cls.server:
            cls.server.stop()

    versions = 0

    def set_hidden(self, hidden):
        """Writes a newer version of the settings row, as the app server does (app/server/projects.ts)."""
        HiddenProjectsTest.versions += 1
        self.server.run(f"""INSERT INTO ai.projects (project, repo_url, ticket_prefixes, ticket_url, alias, hidden, updated_at)
          VALUES ('{HIDDEN}', '', [], '', 'Lab', {hidden}, toDateTime64('2026-01-01 00:00:00', 3, 'UTC') + {self.versions})""", fmt=None)

    def visible_rows(self, user, session):
        """{'source by column': the rows of `session` that `user` reads} for each source of SOURCES and FOLDER_SOURCES."""
        project = HIDDEN if session == H else VISIBLE
        checks = [(f'{source} by {column}', source, f"{column} = '{session}'") for source, column in SOURCES]
        checks += [(f'{source} by {column}', source, f"{column} = '/home/alex/projects/{project}'") for source, column in FOLDER_SOURCES]
        return {key: self.server.count(source, condition, user) for key, source, condition in checks}

    def test_hide_and_show_a_project(self):
        """Hidden: no row of the project for reader and agent, also through Ask's own views. Shown again: the rows come back at once."""
        self.set_hidden(1)
        for user in FILTERED:
            with self.subTest(user=user, state='hidden'):
                self.assertEqual({f'{source} by {column}': 0 for source, column in SOURCES + FOLDER_SOURCES}, self.visible_rows(user, H))
                self.assertNotIn(0, self.visible_rows(user, V).values())
                self.assertEqual(f'{H}\n{H2}', self.server.run('SELECT session_id FROM idb.hidden_sessions ORDER BY session_id', user).strip())
        self.assertEqual(3, self.server.count('idb.parts', f"session_id = '{H}'", 'default'))
        self.server.run("""CREATE DATABASE IF NOT EXISTS zz_ask; CREATE OR REPLACE VIEW zz_ask.parts_view AS SELECT * FROM idb.parts;
          CREATE TABLE IF NOT EXISTS zz_ask.parts_merge AS idb.parts ENGINE = Merge('idb', '^parts$')""", 'agent', fmt=None)
        for source in ('zz_ask.parts_view', 'zz_ask.parts_merge'):
            self.assertEqual(0, self.server.count(source, f"session_id = '{H}'", 'agent'), source)
        with self.assertRaisesRegex(AssertionError, 'ACCESS_DENIED'):
            self.server.run('CREATE VIEW zz_ask.as_default DEFINER = default SQL SECURITY DEFINER AS SELECT * FROM idb.parts', 'agent', fmt=None)
        self.copies_of_rows_and_parts()
        self.assertIsNone(stack.row_policy_problem())
        self.set_hidden(0)
        for user in FILTERED:
            with self.subTest(user=user, state='shown'):
                self.assertNotIn(0, self.visible_rows(user, H).values())

    def copies_of_rows_and_parts(self):
        """A copy of rows reads through the filters. A copy of data parts does not: app/server/sql-guard.ts refuses CLONE AS."""
        hidden = f"session_id IN ('{H}', '{H2}')"
        self.server.run("""CREATE TABLE IF NOT EXISTS zz_ask.meta_rows AS idb.session_meta;
          INSERT INTO zz_ask.meta_rows SELECT * FROM idb.session_meta;
          CREATE TABLE IF NOT EXISTS zz_ask.meta_select ENGINE = MergeTree ORDER BY session_id AS SELECT * FROM idb.session_meta;
          CREATE TABLE IF NOT EXISTS zz_ask.meta_clone CLONE AS idb.session_meta""", 'agent', fmt=None)
        self.assertEqual(0, self.server.count('zz_ask.meta_rows', hidden, 'agent'))
        self.assertEqual(0, self.server.count('zz_ask.meta_select', hidden, 'agent'))
        self.assertEqual(2, self.server.count('zz_ask.meta_clone', hidden, 'agent'))

    def test_settings_cannot_cut_the_filter_sets(self):
        """A "break" overflow mode cut an IN set of a row filter, and hidden rows came through. The users file locks those modes."""
        self.set_hidden(1)
        hidden = f"session_id IN ('{H}', '{H2}')"
        locked = ["max_rows_in_set = 1, set_overflow_mode = 'break'", "max_rows_in_distinct = 1, distinct_overflow_mode = 'break'",
                  "max_rows_to_read = 1, read_overflow_mode = 'break'", "max_rows_to_read_leaf = 1, read_overflow_mode_leaf = 'break'",
                  "max_execution_time = 1, timeout_overflow_mode = 'break'", "max_rows_to_group_by = 1, group_by_overflow_mode = 'any'",
                  "max_rows_in_join = 1, join_overflow_mode = 'break'", "max_rows_to_sort = 1, sort_overflow_mode = 'break'",
                  "max_rows_to_transfer = 1, transfer_overflow_mode = 'break'"]
        free = ["max_result_rows = 1, result_overflow_mode = 'break'", 'limit = 1', 'offset = 1', 'transform_null_in = 1']
        for user in FILTERED:
            for settings in locked:
                with self.subTest(user=user, settings=settings), self.assertRaisesRegex(AssertionError, 'SETTING_CONSTRAINT_VIOLATION'):
                    self.server.run(f'SELECT count() FROM idb.session_meta WHERE {hidden} SETTINGS {settings}', user)
            with self.subTest(user=user, settings='max_rows_in_set alone'), self.assertRaisesRegex(AssertionError, 'SET_SIZE_LIMIT_EXCEEDED'):
                self.server.run(f'SELECT count() FROM idb.session_meta WHERE {hidden} SETTINGS max_rows_in_set = 1', user)
            for settings in free:
                with self.subTest(user=user, settings=settings):
                    self.assertEqual('', self.server.run(f'SELECT session_id FROM idb.session_meta WHERE {hidden} SETTINGS {settings}', user).strip())
            url = (f'http://localhost:8123/?user={user}&password={self.server.passwords[user]}'
                   '&max_rows_in_set=1&set_overflow_mode=break')
            result = subprocess.run(['docker', 'exec', self.server.name, 'wget', '-q', '-O', '-', '--content-on-error',
                                     f'--post-data=SELECT count() FROM idb.session_meta WHERE {hidden}', url],
                                    capture_output=True, text=True, timeout=60)
            self.assertIn('SETTING_CONSTRAINT_VIOLATION', result.stdout + result.stderr)

    def test_filtered_users_cannot_read_the_definer_objects(self):
        """A read of a materialized view runs as its definer (default), with no row filter. idb.file_progress shows file paths, and
        idb.ingest_rules the folders of hidden projects."""
        names = [f'idb.{name}_mv' for name in (*stack.MVS, 'session_meta')] + ["idb.file_progress(host = 'laptop')", "idb.ingest_rules(host = 'laptop')"]
        for user in FILTERED:
            for name in names:
                with self.subTest(user=user, source=name), self.assertRaisesRegex(AssertionError, 'ACCESS_DENIED'):
                    self.server.run(f'SELECT count() FROM {name}', user)
        self.assertEqual(1, self.server.count('idb.parts_mv', f"session_id = '{H}' AND part_index = 0", 'default'))
        self.assertIn('h.jsonl', self.server.run("SELECT file_key FROM idb.file_progress(host = 'laptop')", 'ingest'))

    def test_project_summaries(self):
        """ai.project_summaries (spec settings-onboarding M5): the row filter on project hides the summary of a hidden project."""
        self.server.run(f"""INSERT INTO ai.project_summaries (project, summary, model) VALUES
          ('{HIDDEN}', 'a secret summary', 'm'), ('{HIDDEN}', 'a newer secret summary', 'm'), ('{VISIBLE}', 'a visible summary', 'm')""", fmt=None)
        self.set_hidden(1)
        for user in FILTERED:
            with self.subTest(user=user):
                self.assertEqual(0, self.server.count('ai.project_summaries', f"project = '{HIDDEN}'", user))
                self.assertEqual(1, self.server.count('ai.project_summaries', f"project = '{VISIBLE}'", user))
        self.assertEqual(2, self.server.count('ai.project_summaries', f"project = '{HIDDEN}'", 'default'))
        self.set_hidden(0)
        for user in FILTERED:
            with self.subTest(user=user, state='shown'):
                self.assertEqual(2, self.server.count('ai.project_summaries', f"project = '{HIDDEN}'", user))

    def test_ai_calls(self):
        """ai.calls (spec ai-feature-followups M1): the row filter hides the calls of a hidden project and of its sessions.
        A session call with no project is hidden by its session."""
        self.server.run(f"""INSERT INTO ai.calls (call_id, feature, trigger, status, subject_kind, subject_id, project) VALUES
          ('call-project', 'projectSummaries', 'user', 'done', 'project', '{HIDDEN}', '{HIDDEN}'),
          ('call-session', 'sessionNotes', 'job', 'done', 'session', '{H}', '{HIDDEN}'),
          ('call-no-project', 'sessionNotes', 'job', 'failed', 'session', '{H2}', ''),
          ('call-visible', 'sessionNotes', 'job', 'done', 'session', '{V}', '{VISIBLE}'),
          ('call-hook', 'hookAnalysis', 'job', 'done', 'hook', 'version-1', ''),
          ('call-thread', 'ask', 'ask', 'done', 'thread', 'thread-1', '')""", fmt=None)
        hidden = "call_id IN ('call-project', 'call-session', 'call-no-project')"
        visible = "call_id IN ('call-visible', 'call-hook', 'call-thread')"
        self.set_hidden(1)
        for user in FILTERED:
            with self.subTest(user=user):
                self.assertEqual(0, self.server.count('ai.calls', hidden, user))
                self.assertEqual(3, self.server.count('ai.calls', visible, user))
        self.assertEqual(3, self.server.count('ai.calls', hidden, 'default'))
        self.set_hidden(0)
        for user in FILTERED:
            with self.subTest(user=user, state='shown'):
                self.assertEqual(3, self.server.count('ai.calls', hidden, user))


if __name__ == '__main__':
    unittest.main()
