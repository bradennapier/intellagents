"""Unit tests for scripts/stack.py and ./intellagents that need no containers."""
import importlib.machinery
import inspect
import importlib.util
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import threading
import time
import unittest

from view_fixture import fake_format

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('stack', ROOT / 'scripts/stack.py')
stack = importlib.util.module_from_spec(spec)
spec.loader.exec_module(stack)
loader = importlib.machinery.SourceFileLoader('intellagents_cli', str(ROOT / 'intellagents'))
cli = importlib.util.module_from_spec(importlib.util.spec_from_loader('intellagents_cli', loader))
loader.exec_module(cli)


class InstallSettingsTest(unittest.TestCase):
    """./intellagents up writes .env once and keeps every value on later runs."""

    def make(self, folder):
        return cli.Install(Path(folder) / '.env', 'test-project', {'IDB_PORT': 7317, 'IDB_DB_PORT': 18123, 'IDB_OTLP_PORT': 14318})

    def test_first_run_writes_ports_passwords_and_a_private_file(self):
        with tempfile.TemporaryDirectory() as folder:
            saved = cli.ROOT
            cli.ROOT = Path(folder)
            try:
                values = self.make(folder).ensure()
            finally:
                cli.ROOT = saved
            self.assertEqual(values['COMPOSE_PROJECT_NAME'], 'test-project')
            ports = {int(values[name]) for name in ('IDB_PORT', 'IDB_DB_PORT', 'IDB_OTLP_PORT')}
            self.assertEqual(len(ports), 3)
            for name in cli.PASSWORDS:
                self.assertGreaterEqual(len(values[name]), 40)
            self.assertEqual(oct((Path(folder) / '.env').stat().st_mode & 0o777), '0o600')
            self.assertTrue((Path(folder) / '.secrets/ask-api-key').is_file())

    def test_a_rewrite_makes_an_open_file_private(self):
        with tempfile.TemporaryDirectory() as folder:
            env = Path(folder) / '.env'
            env.write_text('IDB_PORT=7317\n')
            env.chmod(0o644)
            self.make(folder).write({'IDB_PORT': '7317', 'IDB_UPDATER_PASSWORD': 'x' * 43})
            self.assertEqual(oct(env.stat().st_mode & 0o777), '0o600')

    def test_orbstack_adds_the_https_address_of_the_app(self):
        with tempfile.TemporaryDirectory() as folder:
            saved_root, saved_orb = cli.ROOT, cli.on_orbstack
            cli.ROOT = Path(folder)
            try:
                cli.on_orbstack = lambda: True
                self.assertEqual(self.make(folder).ensure()['IDB_ORBSTACK_ORIGIN'], 'https://app.test-project.orb.local')
                cli.on_orbstack = lambda: False
                self.assertEqual(self.make(folder).ensure()['IDB_ORBSTACK_ORIGIN'], '')
            finally:
                cli.ROOT, cli.on_orbstack = saved_root, saved_orb

    def test_later_runs_keep_existing_values(self):
        with tempfile.TemporaryDirectory() as folder:
            saved = cli.ROOT
            cli.ROOT = Path(folder)
            try:
                install = self.make(folder)
                first = install.ensure()
                second = install.ensure()
            finally:
                cli.ROOT = saved
            self.assertEqual(first, second)

    def test_the_db_config_hash_follows_the_mounted_files(self):
        """A changed users file gives a new IDB_DB_CONFIG_HASH, so compose recreates db. No change keeps the value and db."""
        with tempfile.TemporaryDirectory() as folder:
            saved = cli.ROOT
            cli.ROOT = Path(folder)
            try:
                users = Path(folder) / cli.DB_CONFIG_FILES[1]
                users.parent.mkdir(parents=True)
                users.write_text('<clickhouse/>')
                install = self.make(folder)
                first = install.ensure()
                self.assertEqual(first['IDB_DB_CONFIG_HASH'], cli.db_config_hash())
                self.assertEqual(install.ensure(), first)
                users.write_text('<clickhouse><users/></clickhouse>')
                second = install.ensure()
            finally:
                cli.ROOT = saved
        self.assertNotEqual(second.pop('IDB_DB_CONFIG_HASH'), first.pop('IDB_DB_CONFIG_HASH'))
        self.assertEqual(second, first)
        self.assertIn('IDB_DB_CONFIG_HASH: ${IDB_DB_CONFIG_HASH:-}', (ROOT / 'compose.yaml').read_text())
        self.assertEqual(sorted(cli.DB_CONFIG_FILES), sorted(re.findall(r'\./(stack/clickhouse/[^:]+):', (ROOT / 'compose.yaml').read_text())))

    def test_a_busy_port_is_skipped(self):
        import socket
        with socket.socket() as busy:
            busy.bind(('127.0.0.1', 0))
            port = busy.getsockname()[1]
            self.assertNotEqual(cli.free_port(port, set()), port)
        self.assertEqual(cli.free_port(40000, {40000}), 40001)


class RowPolicyTest(unittest.TestCase):
    """The row filters of hidden projects (spec settings-onboarding M3): `up` stops when the db container runs other filters."""

    def test_reader_and_agent_have_the_same_filters(self):
        want = stack.expected_row_policies()
        reader = {key[1:]: text for key, text in want.items() if key[0] == 'reader'}
        agent = {key[1:]: text for key, text in want.items() if key[0] == 'agent'}
        self.assertEqual(reader, agent)
        self.assertEqual({user for user, _db, _table in want}, {'reader', 'agent'})
        self.assertIn(('idb', 'raw_lines'), reader)

    def test_a_db_container_with_other_filters_stops_up(self):
        rows = [json.dumps({'user': user, 'database': database, 'table': table, 'select_filter': text})
                for (user, database, table), text in stack.expected_row_policies().items()]
        saved = stack.sql
        try:
            stack.sql = lambda query, fmt=None, params=None, timeout=None: '\n'.join(rows)
            self.assertIsNone(stack.row_policy_problem())
            stack.sql = lambda query, fmt=None, params=None, timeout=None: '\n'.join(rows[1:])
            self.assertIn('--force-recreate db', stack.row_policy_problem())
        finally:
            stack.sql = saved


class AskAddressTest(unittest.TestCase):
    def test_local_addresses_point_at_the_host_from_the_container(self):
        self.assertEqual(cli.container_address('http://localhost:8317'), 'http://host.docker.internal:8317')
        self.assertEqual(cli.container_address('http://127.0.0.1/api'), 'http://host.docker.internal/api')
        self.assertEqual(cli.container_address('https://openrouter.ai/api'), 'https://openrouter.ai/api')
        self.assertEqual(cli.container_address('http://localhost.example.com'), 'http://localhost.example.com')


class ProjectsSqlTest(unittest.TestCase):
    """stack/sql/097-projects.sql runs on the live database: it may only add its own objects, and migrate must apply it after 093-ai.sql."""

    def test_creates_only_its_own_objects(self):
        text = (ROOT / 'stack/sql/097-projects.sql').read_text()
        code = re.sub(r'--[^\n]*', '', text)
        statements = [part.strip() for part in code.split(';') if part.strip()]
        for statement in statements:
            self.assertRegex(statement, r'^(CREATE TABLE IF NOT EXISTS ai\.projects |INSERT INTO ai\.projects |CREATE OR REPLACE FUNCTION idb_(project_tickets|project_ticket_prefixes|ticket_prefix_map|markdown_text|summary_text|useful_prompt|pr_ref_valid|snippet_md|summary_md|md_tidy) )')
        self.assertNotRegex(code, r'\b(DROP|ALTER|TRUNCATE|RENAME)\b')
        self.assertIn("WHERE (SELECT count() FROM ai.projects WHERE project = '*') = 0", code)

    def test_migrate_applies_it_after_the_ai_tables(self):
        names = sorted(path.name for path in (ROOT / 'stack/sql').glob('0[1-9][0-9]-*.sql'))
        self.assertLess(names.index('093-ai.sql'), names.index('097-projects.sql'))

    def test_markdown_cases_keep_marks_inside_words(self):
        """F7: migrate checks that a summary keeps session_cards.sql and ticket_mentions, and loses the Markdown marks."""
        plain = ' '.join(want for _, want in stack.MARKDOWN_TEXT_CASES)
        for name in ('session_cards.sql', 'ticket_mentions', 'a*b', '#4047'):
            self.assertIn(name, plain)
        for mark in ('**', '`', '##', '~~', '](', '|'):
            self.assertNotIn(mark, plain)
        self.assertIn('idb_markdown_text(', (ROOT / 'queries/session_cards.sql').read_text())

    def test_text_cases_cover_fences_summaries_and_harness_text(self):
        """F6 and item 1: migrate checks code fences, the session sentence of a summary and the harness forms of a prompt."""
        functions = [name for name, _ in stack.TEXT_FUNCTION_CASES]
        self.assertEqual(functions, ['idb_markdown_text', 'idb_summary_text', 'idb_useful_prompt', 'idb_pr_ref_valid', 'idb_snippet_md', 'idb_summary_md'])
        refused_refs = [ref for ref, want in stack.PR_REF_VALID_CASES if want == '0']
        for ref in ('../..#1', 'evil.example/x#1', '-/-#0'):
            self.assertIn(ref, refused_refs)
        self.assertIn('idb_pr_ref_valid(r)', (ROOT / 'queries/session_cards.sql').read_text())
        self.assertTrue(any('`' * 3 in text and '`' not in want for text, want in stack.MARKDOWN_TEXT_CASES))
        self.assertTrue(any(text.startswith('Session ') and not want.startswith('Session ') for text, want in stack.SUMMARY_TEXT_CASES))
        # Spec ai-feature-followups M4: both summary snippets lose each <details> block, also one with no end tag.
        for cases in (stack.SUMMARY_TEXT_CASES, stack.SUMMARY_MD_CASES):
            details = [(text, want) for text, want in cases if '<details' in text.lower()]
            self.assertTrue(any('</details>' not in text for text, _ in details))
            for text, want in details:
                self.assertNotIn('<', want)
                self.assertNotIn('detail', want.lower())
        refused = [text.strip() for text, want in stack.USEFUL_PROMPT_CASES if want == '0']
        for start in ('Base directory for this skill:', '[Workflow harness', '<', '[Request interrupted', 'This session is being continued'):
            self.assertTrue(any(text.startswith(start) for text in refused), start)
        for query in ('sessions_list', 'session_titles', 'session_labels', 'session_cards', 'session_turns', 'top_sessions', 'sessions_by_tag', 'explain_slice', 'session_tree', 'session_previews'):
            text = (ROOT / 'queries' / f'{query}.sql').read_text()
            self.assertIn('idb_useful_prompt(text)', text, query)
            self.assertNotIn('# AGENTS', text.split('\nWITH', 1)[-1] if query == 'session_previews' else text, query)

    def test_ticket_rule_check_reads_no_session_data(self):
        self.assertNotIn('idb.', stack.TICKET_RULE_CHECK)
        self.assertIn('{project:String}', stack.TICKET_RULE_CHECK)


if __name__ == '__main__':
    unittest.main()


class LinkModelChecksTest(unittest.TestCase):
    """migrate runs these SELECTs (spec unified-explorer U15). Here: they build, read only hand-made rows, and keep values out of the SQL."""

    def test_checks_read_only_the_case_rows(self):
        checks = stack.link_model_checks()
        self.assertEqual([name for name, *_ in checks], ['both link rows of a run survive the links key', 'the root of each link',
                                                         'two journals of one run keep their rows', 'the walk from an agent',
                                                         'the named spawns of a tree'])
        for name, query, params, want in checks:
            code = re.sub(r'--[^\n]*', '', query)
            self.assertNotIn('idb.links', code, name)
            self.assertNotIn('idb.raw_lines', code, name)
            self.assertNotIn('idb.parts', code, name)
            self.assertNotIn('wf_t1/journal', query, name)
            self.assertTrue(all(f'{{{key}:String}}' in query for key in params if key.startswith('l')), name)
        self.assertEqual(dict((name, params) for name, _, params, _ in checks)['the walk from an agent']['session'], 'a1')

    def test_named_spawns_check_escapes_each_text(self):
        _, query, params, want = stack.named_spawns_check()
        self.assertTrue(all('\n' not in value for value in params.values()))
        self.assertIn('-- named spawns: start', query)
        self.assertIn('aboth-0123456789abcdef>toolu_both_exact', want)
        self.assertNotIn('adotxname', want)


class CollectorPaths(unittest.TestCase):
    def test_the_cli_and_the_collector_name_the_same_install(self):
        loader = importlib.machinery.SourceFileLoader('idb_paths', str(ROOT / 'bin/idb'))
        idb = importlib.util.module_from_spec(importlib.util.spec_from_loader('idb_paths', loader))
        loader.exec_module(idb)
        self.assertEqual(cli.INSTALLED_COLLECTOR.relative_to(Path.home()), idb.installed_script().relative_to(idb.HOME))


class MigrateOrderTest(unittest.TestCase):
    """migrate applies some schema files before the MV loop (an MV needs its target table) and leaves them out of the glob loop."""

    def test_the_mv_list_and_the_files_before_the_mvs(self):
        import inspect
        self.assertEqual(stack.MVS, ('parts', 'usage', 'agents', 'links', 'workflow_events', 'media', 'hooks', 'hook_sources', 'hook_runs'))
        source = inspect.getsource(stack.migrate)
        before_mvs = source.split('for name in MVS:')[0]
        first = re.findall(r"stack/sql/([0-9]{3}-[a-z-]+\.sql)", before_mvs)
        self.assertEqual(first, ['001-schema.sql', '095-worktree-name.sql', '099-media.sql', '099-hooks.sql'])
        skipped = re.findall(r"'([^']+\.sql)'", re.search(r'if path\.name not in \(([^)]*)\)', source).group(1))
        self.assertEqual(skipped, first)

    def test_migrate_fills_the_missing_hook_runs_after_the_mvs(self):
        import inspect
        source = inspect.getsource(stack.migrate)
        self.assertLess(source.index('for name in MVS:'), source.index('fill_hook_runs()'))
        fill = inspect.getsource(stack.fill_hook_runs)
        self.assertIn("NOT IN (SELECT host, file_key, offset FROM idb.hook_runs)", fill)
        self.assertIn("(host, file_key, offset) IN", fill)


class HookSqlTest(unittest.TestCase):
    """The hook inventory schema (spec hook-inventory): its own objects only, the order of migrate, and one collector pattern."""

    def statements(self, name):
        code = re.sub(r'--[^\n]*', '', (ROOT / 'stack/sql' / name).read_text())
        return [part.strip() for part in code.split(';') if part.strip()], code

    def test_the_hook_files_create_only_their_own_tables(self):
        for name, pattern in (('099-hooks.sql', r'^CREATE TABLE IF NOT EXISTS idb\.(hooks|hook_sources|hook_runs) '),
                              ('098-hook-analyses.sql', r'^CREATE TABLE IF NOT EXISTS ai\.(hook_analyses|hook_settings) ')):
            statements, code = self.statements(name)
            self.assertTrue(statements, name)
            for statement in statements:
                self.assertRegex(statement, pattern, name)
            self.assertNotRegex(code, r'\b(DROP|ALTER|TRUNCATE|RENAME|INSERT)\b', name)

    def test_the_analysis_tables_come_after_the_ai_database(self):
        names = sorted(path.name for path in (ROOT / 'stack/sql').glob('0[1-9][0-9]-*.sql'))
        self.assertLess(names.index('093-ai.sql'), names.index('098-hook-analyses.sql'))

    def test_the_hook_key_file_creates_only_its_function_after_the_hook_tables(self):
        statements, code = self.statements('103-hook-keys.sql')
        self.assertEqual(len(statements), 1)
        self.assertRegex(statements[0], r'^CREATE OR REPLACE FUNCTION idb_hook_key AS \(agent, event, handler_type, command, handler, script_status, script_sha256\) ->')
        self.assertNotRegex(code, r'\b(DROP|ALTER|TRUNCATE|RENAME|INSERT|TABLE)\b')
        self.assertNotIn('matcher', statements[0])
        names = sorted(path.name for path in (ROOT / 'stack/sql').glob('[0-9][0-9][0-9]-*.sql'))
        self.assertLess(names.index('102-ai-calls.sql'), names.index('103-hook-keys.sql'))

    def test_hook_runs_and_parts_use_the_same_collector_pattern(self):
        literal = re.compile(r"match\(hook_command, ('(?:[^'\\]|\\.)*')\) AS collector_hook")
        parts = literal.search((ROOT / 'stack/sql/mv/parts.sql').read_text())
        runs = literal.search((ROOT / 'stack/sql/mv/hook_runs.sql').read_text())
        self.assertIsNotNone(parts)
        self.assertIsNotNone(runs)
        self.assertEqual(runs.group(1), parts.group(1))

    def test_each_hook_mv_body_reads_its_own_source_rows(self):
        self.assertIn("harness = 'meta' AND profile = 'hook'", stack.mv_body('hooks'))
        self.assertIn("harness = 'meta' AND profile = 'hook-source'", stack.mv_body('hook_sources'))
        self.assertIn("harness = 'claude-code' AND position(line, '\"hook_') > 0", stack.mv_body('hook_runs'))


class HistoryStepsTest(unittest.TestCase):
    """migrate runs the history steps of scripts/history.py once, after its view loop (docs/specs/app-shots D5)."""

    def test_migrate_runs_the_history_steps_after_its_view_loop(self):
        source = inspect.getsource(stack.migrate)
        self.assertEqual(source.count('history.after_views(sql)'), 1)
        self.assertLess(source.index('for name in MVS:'), source.index('history.after_views(sql)'))


class RebuildMarkerTest(unittest.TestCase):
    """rebuild refills every part, so it writes the marker of the history backfill (docs/specs/app-shots D6)."""

    def run_rebuild(self, fail_marker=False):
        calls, printed = [], []

        def fake_sql(query, fmt=None, params=None):
            calls.append(query)
            if fail_marker and query.startswith('INSERT INTO idb.backfills'):
                raise SystemExit('ClickHouse error: UNKNOWN_TABLE')
            return 'ts\tString\n' if query.startswith('DESCRIBE') else ''
        saved = stack.sql, stack.format_sql
        stack.sql, stack.format_sql = fake_sql, fake_format
        try:
            import contextlib, io
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                stack.rebuild(None)
            printed.append(out.getvalue())
        finally:
            stack.sql, stack.format_sql = saved
        return calls, printed[0]

    def test_rebuild_writes_the_marker(self):
        calls, _ = self.run_rebuild()
        self.assertTrue(calls[-1].startswith('INSERT INTO idb.backfills'))

    def test_a_missing_marker_table_prints_a_note(self):
        _, printed = self.run_rebuild(fail_marker=True)
        self.assertIn('The history backfill marker is not written', printed)


class FakeInstall:
    """A fake of stack.sql and stack.format_sql for the rebuild tests. No test here reaches a container."""

    def __init__(self, hosts=('alpha',), raw_lines='5', stored=None, fail=None, format_error=None):
        self.hosts, self.raw_lines, self.stored = hosts, raw_lines, stored or {}
        self.fail, self.format_error = fail, format_error
        self.calls, self.format_calls = [], 0

    def sql(self, query, fmt=None, params=None, timeout=None):
        self.calls.append((query, params))
        if self.fail and self.fail(query, params):
            raise SystemExit('ClickHouse error:\nCode: 60. DB::Exception: Table is gone. (UNKNOWN_TABLE)\nmore text')
        if query.startswith('DESCRIBE'):
            return 'ts\tString\n'
        if query.startswith('SELECT DISTINCT host'):
            return ''.join(json.dumps({'host': host}) + '\n' for host in self.hosts)
        if 'FROM (SELECT 1 FROM idb.raw_lines' in query:
            return self.raw_lines + '\n'
        if query.startswith('SELECT count() FROM idb.raw_lines'):
            return '12345\n'
        if 'FROM idb.view_builds' in query and query.startswith('SELECT'):
            return ''.join(f'{name}\t{key}\n' for name, key in self.stored.items())
        return ''

    def format(self, text):
        self.format_calls += 1
        if self.format_error:
            raise SystemExit(self.format_error)
        return fake_format(text)

    def queries(self, start):
        return [query for query, _ in self.calls if query.startswith(start)]

    def key_rows(self):
        return [params for query, params in self.calls if query.startswith('INSERT INTO idb.view_builds')]

    def truncated(self):
        return [query.split('idb.')[1] for query in self.queries('TRUNCATE')]

    def __enter__(self):
        import contextlib, io
        self.saved = stack.sql, stack.format_sql, stack.clock
        stack.sql, stack.format_sql = self.sql, self.format
        stack.clock = lambda: 0
        self.out = io.StringIO()
        self.redirect = contextlib.redirect_stdout(self.out)
        self.redirect.__enter__()
        return self

    def __exit__(self, *exc):
        self.redirect.__exit__(*exc)
        stack.sql, stack.format_sql, stack.clock = self.saved


class RebuildChangedTest(unittest.TestCase):
    """stale_views, rebuild and rebuild_views rebuild only the views whose key changed (docs/specs/in-app-updater C4, M1)."""

    def test_a_view_with_its_current_key_is_not_stale(self):
        with FakeInstall():
            keys = stack.working_keys()
        stored = {name: keys[name] for name in stack.MVS}
        stored['usage'] = 'old-key'
        del stored['links']
        with FakeInstall(stored=stored) as fake:
            names, got, note = stack.stale_views()
        self.assertEqual((names, got, note), ([name for name in stack.MVS if name in ('usage', 'links')], keys, None))
        self.assertEqual(fake.key_rows(), [])

    def test_a_fresh_install_records_the_keys_and_rebuilds_nothing(self):
        with FakeInstall(raw_lines='0') as fake:
            names, keys, note = stack.stale_views()
        self.assertEqual((names, note), ([], None))
        self.assertEqual([row['name'] for row in fake.key_rows()], list(stack.MVS))
        self.assertEqual({row['name']: row['key'] for row in fake.key_rows()}, keys)
        self.assertEqual(fake.truncated(), [])

    def test_a_formatter_failure_gives_the_note_and_no_key(self):
        error = 'ClickHouse error:\nCode: 62. DB::Exception: Syntax error. (SYNTAX_ERROR), Stack trace\n0. DB::Exception'
        with FakeInstall(format_error=error) as fake:
            names, keys, note = stack.stale_views()
            printed = fake.out.getvalue()
        want = ('The view keys could not be computed: Code: 62. DB::Exception: Syntax error. (SYNTAX_ERROR), Stack trace. '
                'Run ./intellagents rebuild after a change to a view.')
        self.assertEqual((names, keys, note), ([], {}, want))
        self.assertIn(want, printed)
        self.assertEqual(fake.key_rows(), [])

    def test_first_error_line_rules(self):
        first = stack.first_error_line
        self.assertEqual(first('noise\nCode: 5. DB::Exception: a. (X)\nCode: 6'), 'Code: 5. DB::Exception: a. (X)')
        self.assertEqual(first('ClickHouse error:\n\n  Table is gone.\nsecond'), 'Table is gone')
        self.assertEqual(first('\n\nThe SQL formatter did not answer within 60 s.'), 'The SQL formatter did not answer within 60 s')
        self.assertEqual(first('no period here'), 'no period here')

    def test_rebuild_of_named_views_touches_only_those_views(self):
        with FakeInstall(hosts=('alpha', 'beta')) as fake:
            stack.rebuild(None, names=['media', 'usage'], keys={'usage': 'u-key', 'media': 'm-key', 'parts': 'p-key'})
        self.assertEqual(fake.truncated(), ['usage', 'media'])
        self.assertEqual(fake.key_rows(), [{'name': 'usage', 'key': 'u-key'}, {'name': 'media', 'key': 'm-key'}])
        self.assertEqual(len(fake.queries('INSERT INTO idb.usage')), 64 + 1)
        self.assertEqual(fake.queries('INSERT INTO idb.parts'), [])
        counts = fake.queries('SELECT \'usage\'')
        self.assertEqual(len(counts), 1)
        self.assertNotIn('idb.parts', counts[0])

    def test_every_zero_row_test_insert_runs_before_the_first_truncate(self):
        with FakeInstall() as fake:
            stack.rebuild(None, names=['usage', 'agents'], keys={})
        order = [query.split('(')[0] for query, _ in fake.calls if query.startswith(('INSERT INTO', 'TRUNCATE'))]
        self.assertEqual(order[:2], ['INSERT INTO idb.usage ', 'INSERT INTO idb.agents '])
        self.assertTrue(order[2].startswith('TRUNCATE'))

    def test_the_marker_needs_both_parts_and_media(self):
        with FakeInstall() as fake:
            stack.rebuild(None, names=['parts', 'usage'], keys={})
        self.assertEqual(fake.queries('INSERT INTO idb.backfills'), [])
        with FakeInstall() as fake:
            stack.rebuild(None, names=['media', 'parts'], keys={})
        self.assertEqual(len(fake.queries('INSERT INTO idb.backfills')), 1)

    def test_the_rebuild_command_records_the_keys_that_it_can_compute(self):
        with FakeInstall() as fake:
            stack.rebuild(None, names=['usage'])
        self.assertEqual([row['name'] for row in fake.key_rows()], ['usage'])
        with FakeInstall(format_error='ClickHouse error:\nCode: 62. boom.') as fake:
            stack.rebuild(None, names=['usage'])
            printed = fake.out.getvalue()
        self.assertEqual((fake.truncated(), fake.key_rows()), (['usage'], []))
        self.assertIn('The view keys could not be computed: Code: 62. boom. This rebuild records no key.', printed)

    def test_a_failed_batch_keeps_the_old_key_and_spares_the_later_views(self):
        batches = []

        def fail(query, params):
            if query.startswith('INSERT INTO idb.agents') and params:
                batches.append(params['bucket'])
                return len(batches) == 3
            return False
        with FakeInstall(fail=fail) as fake:
            with self.assertRaises(stack.RebuildError) as raised:
                stack.rebuild(None, names=['parts', 'usage', 'agents', 'links'], keys={name: name + '-key' for name in stack.MVS})
        failure = raised.exception
        self.assertEqual((failure.view, failure.pending), ('agents', ['agents', 'links']))
        self.assertIn('Table is gone', str(failure))
        self.assertEqual(fake.truncated(), ['parts', 'usage', 'agents'])
        self.assertEqual([row['name'] for row in fake.key_rows()], ['parts', 'usage'])
        self.assertEqual(fake.queries('INSERT INTO idb.backfills'), [])

    def test_a_failed_test_insert_truncates_nothing(self):
        with FakeInstall(fail=lambda query, params: query.startswith('INSERT INTO idb.usage')) as fake:
            with self.assertRaises(stack.RebuildError) as raised:
                stack.rebuild(None, names=['parts', 'usage'], keys={})
        self.assertEqual((raised.exception.view, raised.exception.pending), ('usage', ['parts', 'usage']))
        self.assertEqual(fake.truncated(), [])

    def test_progress_counts_the_batches_of_all_views_together_and_the_terminal_gets_a_line_every_10_s(self):
        seen = []
        with FakeInstall(hosts=('alpha', 'beta')) as fake:
            ticks = iter(range(0, 10000, 3))
            stack.clock = lambda: next(ticks)
            stack.rebuild(None, names=['usage', 'agents'], progress=lambda done, total: seen.append((done, total)), keys={})
            printed = fake.out.getvalue()
        self.assertEqual((seen[0], seen[-1], len(seen)), ((1, 128), (128, 128), 128))
        lines = [line for line in printed.splitlines() if line.startswith('Rebuilding usage: ')]
        self.assertEqual(lines[:2], ['Rebuilding usage: 1%', 'Rebuilding usage: 7%'])
        self.assertLessEqual(len(lines), 64 // 3 + 1)

    def test_rebuild_views_prints_the_notice_and_returns_none(self):
        with FakeInstall() as fake:
            result = stack.rebuild_views(['usage', 'agents'], {'usage': 'a', 'agents': 'b'})
            printed = fake.out.getvalue()
        self.assertIsNone(result)
        self.assertIn('Rebuilding 2 views (usage, agents) from 12345 stored lines. Pages that use them show partial data until this ends.', printed)
        self.assertEqual([row['name'] for row in fake.key_rows()], ['usage', 'agents'])

    def test_rebuild_views_prints_the_failure_note_and_returns_the_failure(self):
        with FakeInstall(fail=lambda query, params: query.startswith('INSERT INTO idb.links') and params is not None) as fake:
            result = stack.rebuild_views(['usage', 'links', 'media'], {})
            printed = fake.out.getvalue()
        self.assertIsInstance(result, stack.RebuildError)
        self.assertIn('The rebuild of links failed: Code: 60. DB::Exception: Table is gone. (UNKNOWN_TABLE). '
                      'These views still use old rows: links, media. '
                      'Pages that use them show partial or old data. Run ./intellagents up again to retry.', printed)

    def test_the_rebuild_command_runs_migrate_first(self):
        order = []
        saved = stack.migrate, stack.rebuild
        stack.migrate, stack.rebuild = lambda args: order.append('migrate'), lambda args: order.append('rebuild')
        try:
            stack.migrate_and_rebuild(None)
        finally:
            stack.migrate, stack.rebuild = saved
        self.assertEqual(order, ['migrate', 'rebuild'])
        self.assertIn("'rebuild': stack.migrate_and_rebuild", inspect.getsource(cli.maintenance))

    def test_the_formatter_has_a_time_limit(self):
        def late(*args, **kwargs):
            raise stack.subprocess.TimeoutExpired('docker', 60)
        saved = stack.format_command, stack.subprocess.run
        stack.format_command, stack.subprocess.run = lambda: ['docker'], late
        try:
            with self.assertRaises(SystemExit) as raised:
                stack.format_sql('SELECT 1')
        finally:
            stack.format_command, stack.subprocess.run = saved
        self.assertEqual(str(raised.exception), 'The SQL formatter did not answer within 60 s.')


class TempHome(unittest.TestCase):
    """A base class for the tests that take the lock of a checkout. HOME is a temporary folder, so no lock file reaches the real home folder."""

    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.home = Path(self.folder.name) / 'home'
        self.home.mkdir()
        saved = os.environ.get('HOME'), os.environ.pop('INTELLAGENTS_UPDATER_JOB', None)
        os.environ['HOME'] = str(self.home)
        self.addCleanup(self.restore_environment, *saved)
        self.addCleanup(self.release_lock)

    @staticmethod
    def release_lock():
        if cli.LOCK is not None:
            os.close(cli.LOCK)
            cli.LOCK = None

    @staticmethod
    def restore_environment(home, job):
        os.environ['HOME'] = home
        if job is not None:
            os.environ['INTELLAGENTS_UPDATER_JOB'] = job

    def patch(self, owner, name, value):
        self.addCleanup(setattr, owner, name, getattr(owner, name))
        setattr(owner, name, value)


def events_of(text):
    """The events in the output of a command, as dicts. Each event line must be the prefix and compact JSON."""
    found = []
    for line in text.splitlines():
        if line.startswith(cli.EVENT_PREFIX):
            event = json.loads(line[len(cli.EVENT_PREFIX):])
            assert line == cli.EVENT_PREFIX + json.dumps(event, separators=(',', ':'))
            found.append(event)
    return found


class UpdateTest(TempHome):
    """update runs `up` from the pulled files, so a new migrate step runs on this update (docs/specs/app-shots row 24)."""

    def run_update(self, pull_code=0, events=False):
        import contextlib, io
        calls = []
        self.patch(cli.subprocess, 'run', lambda args, **kwargs: type('Done', (), {'returncode': pull_code if 'pull' in args else 0, 'stdout': 'abc1234\n'})())
        self.patch(cli.os, 'execv', lambda path, argv: calls.append(argv))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            try:
                cli.update(type('Args', (), {'no_capture': False, 'no_telemetry': True, 'no_open': True, 'events': events})())
                code = None
            except SystemExit as exit:
                code = exit.code
        return calls, code, events_of(out.getvalue())

    def test_update_starts_the_pulled_script_with_the_same_flags(self):
        self.assertEqual(self.run_update(), ([[cli.sys.executable, str(cli.ROOT / 'intellagents'), 'up', '--no-telemetry', '--no-open']], None, []))
        calls, _, events = self.run_update(events=True)
        self.assertEqual(calls[0][-1], '--events')
        self.assertEqual(events, [{'step': 'fetch', 'state': 'running'}, {'step': 'fetch', 'state': 'done', 'to': 'abc1234'}])

    def test_a_failed_pull_starts_no_up(self):
        calls, code, events = self.run_update(pull_code=1, events=True)
        self.assertEqual((calls, code), ([], 'git pull failed. The git output says why.'))
        self.assertEqual(events[-1], {'step': 'fetch', 'state': 'failed', 'message': 'git pull failed. The git output says why.'})


class UpLockTest(TempHome):
    """One changing command at a time for each checkout (docs/specs/in-app-updater M2)."""

    def test_a_second_command_stops_at_once_with_the_name_of_the_holder(self):
        first = cli.take_lock('up')
        try:
            began = time.monotonic()
            with self.assertRaises(SystemExit) as raised:
                cli.take_lock('stop', wait=30)
            self.assertLess(time.monotonic() - began, 5)
            self.assertEqual(raised.exception.code, 'Another ./intellagents command of this checkout is running (up). Wait for it to end.')
            self.assertEqual(cli.lock_path().read_text(), f'up {os.getpid()}\n')
        finally:
            os.close(first)
        os.close(cli.take_lock('stop'))
        self.assertEqual(cli.lock_path().read_text(), f'stop {os.getpid()}\n')

    def test_a_job_of_the_app_adds_the_restart_command(self):
        first = cli.take_lock(cli.APP_HOLDER)
        self.addCleanup(os.close, first)
        self.patch(cli, 'MAIN', cli.Install(Path(self.folder.name) / '.env', 'mine', {}))
        cli.MAIN.env_file.write_text('COMPOSE_PROJECT_NAME=mine\n')
        start = 'Another ./intellagents command of this checkout is running (update from the app). Wait for it to end.'
        for system, command in (('Linux', 'systemctl --user restart mine-updater'),
                                ('Darwin', f'launchctl kickstart -k gui/{os.getuid()}/local.mine.updater')):
            self.patch(cli.platform, 'system', lambda: system)
            with self.assertRaises(SystemExit) as raised:
                cli.take_lock('rebuild')
            self.assertEqual(raised.exception.code, f'{start} If the update is stuck, restart the updater: {command}')

    def test_a_command_waits_while_the_fetch_of_the_updater_holds_the_lock(self):
        self.patch(cli, 'LOCK_POLL_SECONDS', 0.02)
        fetch = cli.take_lock(cli.FETCH_HOLDER)
        threading.Timer(0.3, os.close, [fetch]).start()
        began = time.monotonic()
        os.close(cli.take_lock('up', wait=10))
        self.assertGreaterEqual(time.monotonic() - began, 0.25)
        fetch = cli.take_lock(cli.FETCH_HOLDER)
        try:
            with self.assertRaises(SystemExit) as raised:
                cli.take_lock('up', wait=0.2)
        finally:
            os.close(fetch)
        self.assertIn('(updater-fetch)', raised.exception.code)

    def test_two_checkouts_do_not_block_each_other(self):
        one, two = Path(self.folder.name) / 'one', Path(self.folder.name) / 'two'
        one.mkdir()
        two.mkdir()
        self.patch(cli, 'ROOT', one)
        first = cli.take_lock('up')
        cli.ROOT = two
        os.close(cli.take_lock('up'))
        os.close(first)

    def run_main(self, *argv):
        """Run main() with fake commands. Returns the commands that ran with the lock holder, the exit text and the output."""
        import contextlib, io
        ran = []
        for name in ('stop', 'logs', 'status', 'up', 'update', 'maintenance', 'open_browser'):
            self.patch(cli, name, lambda *args, _name=name: ran.append((_name, cli.lock_path().read_text().split(' ')[0] if cli.lock_path().exists() else None)))
        self.patch(sys, 'argv', ['intellagents', *argv])
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            try:
                cli.main()
                code = None
            except SystemExit as exit:
                code = exit.code
        return ran, code, out.getvalue()

    def test_main_takes_the_lock_for_a_changing_command_and_names_a_job_of_the_app(self):
        self.assertEqual(self.run_main('stop')[:2], ([('stop', 'stop')], None))
        self.assertIsNotNone(cli.LOCK)
        self.release_lock()
        os.environ['INTELLAGENTS_UPDATER_JOB'] = 'job-1'
        try:
            self.assertEqual(self.run_main('stop')[0], [('stop', 'update')])
        finally:
            del os.environ['INTELLAGENTS_UPDATER_JOB']
        self.assertTrue(cli.lock_path().read_text().startswith('update from the app '))

    def test_a_refused_command_does_not_run_but_a_reading_command_does(self):
        first = cli.take_lock('up')
        try:
            ran, code, _ = self.run_main('stop')
            self.assertEqual(ran, [])
            self.assertIn('running (up)', code)
            for command in ('status', 'logs'):
                self.assertEqual(self.run_main(command)[:2], ([(command, 'up')], None))
        finally:
            os.close(first)

    def test_a_refused_lock_sends_failed_for_the_first_step_of_the_command(self):
        first = cli.take_lock('stop')
        try:
            _, _, up = self.run_main('up', '--events')
            _, _, update = self.run_main('update', '--events')
            _, _, plain = self.run_main('up')
        finally:
            os.close(first)
        message = 'Another ./intellagents command of this checkout is running (stop). Wait for it to end.'
        self.assertEqual(events_of(up), [{'step': 'build', 'state': 'failed', 'message': message}])
        self.assertEqual(events_of(update), [{'step': 'fetch', 'state': 'failed', 'message': message}])
        self.assertEqual(events_of(plain), [])


class StepEventsTest(TempHome):
    """`up` computes the stale views right after start, rebuilds as its last step, and prints one event line for each change of a step with `--events`
    (docs/specs/in-app-updater C1, M1, M2). The updater step is a stub here: tests/test_updater.py tests it."""

    def run_up(self, events=True, no_capture=False, stale=(['usage', 'links'], {'usage': 'k'}, None), failure=None,
               collector_code=0, stale_error=None, batches=((1, 4), (2, 4), (3, 4), (4, 4))):
        import contextlib, io
        out, order, now = io.StringIO(), [], [0.0]
        collector = self.home / '.local/share/intellagents/collector'
        collector.parent.mkdir(parents=True, exist_ok=True)
        collector.write_text("#!/usr/bin/env python3\nVERSION = '0.6.0'\n")

        def fake_start(install, step=None, **kwargs):
            order.append('start')
            with step(cli.Step.BUILD):
                pass
            with step(cli.Step.MIGRATE):
                pass
            return {'IDB_DB_PORT': 1, 'IDB_OTLP_PORT': 2, 'IDB_INGEST_PASSWORD': 'x', 'IDB_PORT': 3}

        def fake_stale():
            order.append('stale_views')
            if stale_error:
                raise stale_error
            return stale

        def fake_rebuild(names, keys, progress=None):
            order.append(('rebuild_views', names, keys))
            for done, total in batches:
                progress(done, total)
                now[0] += 0.4
            return failure

        self.patch(cli, 'start', fake_start)
        self.patch(cli, 'collector', lambda *args, **kwargs: order.append('collector') or type('Done', (), {'returncode': collector_code if args[0] == 'capture' else 0})())
        self.patch(cli, 'setup_link', lambda install, values: 'http://localhost:3')
        self.patch(cli, 'say', order.append)
        self.patch(cli, 'open_browser', lambda url: order.append('open'))
        self.patch(cli, 'updater_step', lambda values, args: order.append('updater'))
        self.patch(cli.stack, 'stale_views', fake_stale)
        self.patch(cli.stack, 'rebuild_views', fake_rebuild)
        self.patch(cli.stack, 'clock', lambda: now[0])
        self.order = order
        try:
            with contextlib.redirect_stdout(out):
                try:
                    cli.up(type('Args', (), {'no_capture': no_capture, 'no_telemetry': False, 'no_open': False, 'events': events})())
                    code = None
                except SystemExit as exit:
                    code = exit.code
        finally:
            self.seen = events_of(out.getvalue())
        return events_of(out.getvalue()), code, out.getvalue(), order

    def test_the_stale_list_comes_right_after_start_and_the_rebuild_before_the_address(self):
        _, code, _, order = self.run_up(events=False)
        self.assertIsNone(code)
        self.assertEqual(order[:3], ['start', 'stale_views', 'Turning on history collection for this computer.'])
        rebuilt = order.index(('rebuild_views', ['usage', 'links'], {'usage': 'k'}))
        self.assertGreater(rebuilt, order.index('updater'))
        self.assertGreater(order.index('updater'), order.index('collector'))
        self.assertEqual(order[rebuilt + 1], 'intellagents is running at http://localhost:3')

    def test_the_events_come_in_the_order_build_migrate_collector_rebuild(self):
        events, code, _, _ = self.run_up()
        self.assertIsNone(code)
        self.assertEqual(events, [
            {'step': 'build', 'state': 'running'}, {'step': 'build', 'state': 'done'},
            {'step': 'migrate', 'state': 'running'}, {'step': 'migrate', 'state': 'done'},
            {'step': 'collector', 'state': 'running'}, {'step': 'collector', 'state': 'done', 'to': '0.6.0'},
            {'step': 'rebuild', 'state': 'running'},
            {'step': 'rebuild', 'state': 'running', 'done': 1, 'total': 4},
            {'step': 'rebuild', 'state': 'running', 'done': 4, 'total': 4},
            {'step': 'rebuild', 'state': 'done'},
        ])

    def test_without_the_flag_no_event_line_is_printed(self):
        _, _, text, _ = self.run_up(events=False)
        self.assertNotIn(cli.EVENT_PREFIX, text)

    def test_the_rebuild_step_is_skipped_with_no_view_or_with_the_note(self):
        events, _, _, _ = self.run_up(stale=([], {'usage': 'k'}, None))
        self.assertEqual(events[-1], {'step': 'rebuild', 'state': 'skipped'})
        note = 'The view keys could not be computed: boom. Run ./intellagents rebuild after a change to a view.'
        events, _, _, _ = self.run_up(stale=([], {}, note))
        self.assertEqual(events[-1], {'step': 'rebuild', 'state': 'skipped', 'message': note})

    def test_no_capture_skips_the_collector_step(self):
        events, _, _, _ = self.run_up(no_capture=True)
        self.assertIn({'step': 'collector', 'state': 'skipped'}, events)
        self.assertNotIn({'step': 'collector', 'state': 'running'}, events)

    def test_a_failed_collector_sends_failed_and_stops_the_command(self):
        events, code, _, _ = self.run_up(collector_code=1)
        self.assertEqual(code, 'The collector did not start. Run: python3 bin/idb doctor')
        self.assertEqual(events[-1], {'step': 'collector', 'state': 'failed', 'message': 'The collector did not start. Run: python3 bin/idb doctor'})

    def test_another_exception_gives_its_type_and_text(self):
        with self.assertRaises(ValueError):
            self.run_up(stale_error=ValueError('bad key'))
        self.assertEqual(self.seen[-1], {'step': 'rebuild', 'state': 'failed', 'message': 'ValueError: bad key'})

    def test_a_failed_rebuild_still_prints_the_address_and_opens_the_browser_then_exits_with_1(self):
        failure = cli.stack.RebuildError('ClickHouse error:\nCode: 60. Table is gone.\nmore', 'links', ['links'])
        events, code, _, order = self.run_up(failure=failure)
        self.assertEqual(code, 1)
        self.assertEqual(events[-1], {'step': 'rebuild', 'state': 'failed', 'message': 'The rebuild of links failed: Code: 60. Table is gone.'})
        self.assertIn('intellagents is running at http://localhost:3', order)
        self.assertEqual(order[-1], 'open')

    def test_start_sends_the_build_and_migrate_events_in_its_own_order(self):
        import contextlib, io
        order = []

        class Fake:
            fail = False

            def ensure(self):
                return {'IDB_PORT': 3}

            def run(self, *args, **kwargs):
                order.append('compose')
                return type('Done', (), {'returncode': 1 if self.fail else 0})()

            def use_for_stack(self):
                order.append('use_for_stack')
        self.patch(cli.subprocess, 'run', lambda *args, **kwargs: type('Done', (), {'returncode': 0})())
        self.patch(cli.stack, 'migrate', lambda args: order.append('migrate'))
        self.patch(cli.stack, 'row_policy_problem', lambda: order.append('row policies'))
        self.patch(cli, 'say', lambda text: None)
        self.patch(cli, 'check_docker', lambda: order.append('docker'))
        broken = Fake()
        broken.fail = True
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            cli.start(Fake(), step=cli.Steps(True))
            good = events_of(out.getvalue())
            for install, error in ((broken, 'The containers did not start. See the messages above, or run: ./intellagents logs'),
                                   (Fake(), 'Docker is not installed.')):
                if install is not broken:
                    self.patch(cli, 'check_docker', lambda: (_ for _ in ()).throw(SystemExit('Docker is not installed.')))
                with self.assertRaises(SystemExit):
                    cli.start(install, step=cli.Steps(True))
                self.assertEqual(events_of(out.getvalue())[-1], {'step': 'build', 'state': 'failed', 'message': error})
        self.assertEqual(order[:5], ['docker', 'compose', 'use_for_stack', 'migrate', 'row policies'])
        self.assertEqual([(e['step'], e['state']) for e in good],
                         [('build', 'running'), ('build', 'done'), ('migrate', 'running'), ('migrate', 'done')])
        self.patch(cli, 'check_docker', lambda: None)
        self.patch(cli.stack, 'row_policy_problem', lambda: 'The database does not use the hidden-project filters.')
        with contextlib.redirect_stdout(out), self.assertRaises(SystemExit):
            cli.start(Fake(), step=cli.Steps(True))
        self.assertEqual(events_of(out.getvalue())[-1],
                         {'step': 'migrate', 'state': 'failed', 'message': 'The database does not use the hidden-project filters.'})
