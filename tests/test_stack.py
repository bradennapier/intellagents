"""Unit tests for scripts/stack.py and ./intellagents that need no containers."""
import importlib.machinery
import inspect
import importlib.util
from pathlib import Path
import re
import tempfile
import unittest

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

    def test_a_busy_port_is_skipped(self):
        import socket
        with socket.socket() as busy:
            busy.bind(('127.0.0.1', 0))
            port = busy.getsockname()[1]
            self.assertNotEqual(cli.free_port(port, set()), port)
        self.assertEqual(cli.free_port(40000, {40000}), 40001)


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
        self.assertEqual(functions, ['idb_markdown_text', 'idb_summary_text', 'idb_useful_prompt', 'idb_pr_ref_valid', 'idb_snippet_md'])
        refused_refs = [ref for ref, want in stack.PR_REF_VALID_CASES if want == '0']
        for ref in ('../..#1', 'evil.example/x#1', '-/-#0'):
            self.assertIn(ref, refused_refs)
        self.assertIn('idb_pr_ref_valid(r)', (ROOT / 'queries/session_cards.sql').read_text())
        self.assertTrue(any('`' * 3 in text and '`' not in want for text, want in stack.MARKDOWN_TEXT_CASES))
        self.assertTrue(any(text.startswith('Session ') and not want.startswith('Session ') for text, want in stack.SUMMARY_TEXT_CASES))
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
        saved = stack.sql
        stack.sql = fake_sql
        try:
            import contextlib, io
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                stack.rebuild(None)
            printed.append(out.getvalue())
        finally:
            stack.sql = saved
        return calls, printed[0]

    def test_rebuild_writes_the_marker(self):
        calls, _ = self.run_rebuild()
        self.assertTrue(calls[-1].startswith('INSERT INTO idb.backfills'))

    def test_a_missing_marker_table_prints_a_note(self):
        _, printed = self.run_rebuild(fail_marker=True)
        self.assertIn('The history backfill marker is not written', printed)


class UpdateTest(unittest.TestCase):
    """update runs `up` from the pulled files, so a new migrate step runs on this update (docs/specs/app-shots row 24)."""

    def test_update_starts_the_pulled_script_with_the_same_flags(self):
        calls = []
        saved = (cli.subprocess.run, cli.os.execv)
        cli.subprocess.run = lambda args, **kwargs: type('Done', (), {'returncode': 0})()
        cli.os.execv = lambda path, argv: calls.append(argv)
        try:
            cli.update(type('Args', (), {'no_capture': False, 'no_telemetry': True, 'no_open': True})())
        finally:
            cli.subprocess.run, cli.os.execv = saved
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][1:], [str(cli.ROOT / 'intellagents'), 'up', '--no-telemetry', '--no-open'])
