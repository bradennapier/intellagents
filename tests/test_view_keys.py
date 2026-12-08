"""Tests of the view keys (docs/specs/in-app-updater C4): the closure of called functions, the key, and the real formatter.

- The fake-formatter tests always run.
- The real-formatter tests run `clickhouse format` in a throwaway container of the image of compose.yaml. They skip when docker cannot start it.
- The guard runs the SQL files on the server of IDB_TEST_CLICKHOUSE_URL. It skips without that variable.
"""
import hashlib
import os
from pathlib import Path
import re
import unittest
import urllib.error
import urllib.request
import importlib.util

from view_fixture import IMAGE, docker_formatter_problem, fake_format, real_format_command

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('stack', ROOT / 'scripts/stack.py')
stack = importlib.util.module_from_spec(spec)
spec.loader.exec_module(stack)

TEST_URL = os.environ.get('IDB_TEST_CLICKHOUSE_URL')
_problem = []


def formatter_problem():
    if not _problem:
        _problem.append(docker_formatter_problem())
    return _problem[0]


_formatted = {}


def cached(format_sql):
    """Wrap the real formatter: a text that formatted once does not start another container. Failures are not kept."""
    def call(text):
        if text not in _formatted:
            _formatted[text] = format_sql(text)
        return list(_formatted[text])
    return call


def invented_files(**overrides):
    """9 invented view files and 2 invented function files. Each view calls idb_a, so each key depends on idb_a and idb_b."""
    files = {f'stack/sql/mv/{name}.sql': f'-- invented view {name}\nSELECT idb_zero(x) AS y FROM __SRC__ WHERE n = {i}' for i, name in enumerate(stack.MVS)}
    files['stack/sql/mv/usage.sql'] = '-- invented\nSELECT idb_a(x) AS y FROM __SRC__ WHERE s = \'-- not a comment\''
    files['stack/sql/010-one.sql'] = ('CREATE OR REPLACE FUNCTION idb_a AS (x) -> idb_b(x) + 1;\n'
                                      'CREATE OR REPLACE FUNCTION idb_b AS (x) -> x * 2;\n'
                                      'CREATE OR REPLACE FUNCTION idb_zero AS (x) -> x;\n')
    files['stack/sql/020-two.sql'] = 'CREATE OR REPLACE FUNCTION idb_alone AS (x) -> x - 1;\n'
    files.update(overrides)
    return files


class Formatter:
    """Replace stack.format_sql with a function for the time of one test."""

    def __init__(self, function):
        self.function = function

    def __enter__(self):
        self.saved = stack.format_sql
        stack.format_sql = self.function
        return self

    def __exit__(self, *exc):
        stack.format_sql = self.saved


def keys_of(files):
    return stack.view_keys(files.__getitem__, sorted(files))


class ViewKeyFakeFormatterTest(unittest.TestCase):
    def test_the_key_is_the_sha256_of_the_body_and_the_called_function_texts(self):
        files = invented_files()
        with Formatter(fake_format):
            key = keys_of(files)['usage']
            functions = stack.sql_functions(files.__getitem__, sorted(files))
        body = "SELECT idb_a(x) AS y FROM idb.raw_lines WHERE s = '-- not a comment';"
        text = '\n'.join([body, functions['idb_a'], functions['idb_b']])
        self.assertEqual(key, hashlib.sha256(text.encode()).hexdigest())
        self.assertEqual(sorted(functions), ['idb_a', 'idb_alone', 'idb_b', 'idb_zero'])

    def test_the_closure_follows_calls_through_other_functions(self):
        functions = {'idb_a': 'idb_b(x)', 'idb_b': 'idb_c(x)', 'idb_c': 'x', 'idb_d': 'x', 'idb_loop': 'idb_loop(x)'}
        self.assertEqual(stack.called_functions('SELECT idb_a(x), idb_loop(y), idb_missing(z), x_idb_d(1)', functions), ['idb_a', 'idb_b', 'idb_c', 'idb_loop'])

    def test_a_change_to_a_called_function_marks_the_view_stale(self):
        with Formatter(fake_format):
            before = keys_of(invented_files())
            direct = keys_of(invented_files(**{'stack/sql/010-one.sql': invented_files()['stack/sql/010-one.sql'].replace('x * 2', 'x * 3')}))
            indirect = keys_of(invented_files(**{'stack/sql/010-one.sql': invented_files()['stack/sql/010-one.sql'].replace('+ 1', '+ 2')}))
        self.assertNotEqual(direct['usage'], before['usage'])
        self.assertNotEqual(indirect['usage'], before['usage'])
        self.assertEqual({n: k for n, k in direct.items() if n != 'usage'}, {n: k for n, k in before.items() if n != 'usage'})

    def test_a_change_to_a_function_that_no_view_calls_marks_no_view(self):
        with Formatter(fake_format):
            before = keys_of(invented_files())
            after = keys_of(invented_files(**{'stack/sql/020-two.sql': 'CREATE OR REPLACE FUNCTION idb_alone AS (x) -> x - 2;\n'}))
        self.assertEqual(before, after)

    def test_a_change_to_the_body_marks_only_that_view(self):
        with Formatter(fake_format):
            before = keys_of(invented_files())
            after = keys_of(invented_files(**{'stack/sql/mv/agents.sql': 'SELECT idb_zero(x) AS y FROM __SRC__ WHERE n = 99'}))
        self.assertEqual([n for n in stack.MVS if before[n] != after[n]], ['agents'])

    def test_comments_and_spaces_do_not_change_a_key(self):
        files = invented_files(**{
            'stack/sql/mv/usage.sql': "/* block */ SELECT   idb_a(x) AS y\n  FROM __SRC__ -- tail\n WHERE s = '-- not a comment' -- end;",
            'stack/sql/010-one.sql': ('-- head; with a semicolon;\nCREATE OR REPLACE FUNCTION idb_a AS (x) -> idb_b(x) /* note; */ + 1;\n'
                                      'CREATE OR REPLACE FUNCTION idb_b AS (x) -> x   * 2;\n'
                                      'CREATE OR REPLACE FUNCTION idb_zero AS (x) -> x;\n-- after the final semicolon\n')})
        with Formatter(fake_format):
            self.assertEqual(keys_of(files), keys_of(invented_files()))

    def test_a_name_on_2_lines_is_a_formatter_failure(self):
        files = invented_files(**{'stack/sql/020-two.sql': 'CREATE OR REPLACE FUNCTION idb_b AS (x) -> x;\n'})
        with Formatter(fake_format), self.assertRaises(SystemExit) as raised:
            keys_of(files)
        self.assertIn('idb_b', str(raised.exception))

    def test_a_body_that_gives_2_lines_is_a_formatter_failure(self):
        files = invented_files(**{'stack/sql/mv/usage.sql': 'SELECT 1 FROM __SRC__; SELECT 2 FROM __SRC__'})
        with Formatter(fake_format), self.assertRaises(SystemExit) as raised:
            keys_of(files)
        self.assertIn('usage', str(raised.exception))

    def test_functions_come_from_stack_sql_files_only_not_from_the_view_folder(self):
        files = invented_files(**{'stack/sql/mv/usage.sql': 'SELECT 1 FROM __SRC__;'})
        files['stack/sql/mv/extra.sql'] = 'CREATE OR REPLACE FUNCTION idb_in_mv AS (x) -> x;'
        with Formatter(fake_format):
            self.assertNotIn('idb_in_mv', stack.sql_functions(files.__getitem__, sorted(files)))

    def test_a_missing_view_file_is_a_failure(self):
        files = invented_files()
        del files['stack/sql/mv/media.sql']
        with Formatter(fake_format), self.assertRaises(SystemExit):
            keys_of(files)


class RealFormatterCase(unittest.TestCase):
    """A test case that runs `clickhouse format` of the ClickHouse image in a throwaway container."""

    @classmethod
    def setUpClass(cls):
        problem = formatter_problem()
        if problem:
            raise unittest.SkipTest(problem)
        cls.saved = stack.format_command, stack.format_sql
        stack.format_command = real_format_command
        stack.format_sql = cached(stack.format_sql)

    @classmethod
    def tearDownClass(cls):
        stack.format_command, stack.format_sql = cls.saved


class ViewKeyRealFormatterTest(RealFormatterCase):
    def test_each_repository_file_formats_and_each_view_gets_a_key(self):
        files = stack.working_files()
        read = lambda path: (ROOT / path).read_text()
        keys = stack.view_keys(read, files)
        self.assertEqual(sorted(keys), sorted(stack.MVS))
        for key in keys.values():
            self.assertRegex(key, r'^[0-9a-f]{64}$')
        functions = stack.sql_functions(read, files)
        self.assertEqual(len(functions), len(re.findall(r'CREATE OR REPLACE FUNCTION', ''.join(read(p) for p in files if '/mv/' not in p))))
        self.assertTrue(all(name.startswith('idb_') for name in functions))

    def test_the_closure_of_a_repository_view_is_not_empty(self):
        read = lambda path: (ROOT / path).read_text()
        functions = stack.sql_functions(read, stack.working_files())
        body = stack.format_sql(read('stack/sql/mv/media.sql').replace('__SRC__', 'idb.raw_lines') + '\n;')[0]
        self.assertTrue(stack.called_functions(body, functions))

    def test_comment_cases_keep_the_key(self):
        base = invented_files()
        edited = invented_files(**{
            'stack/sql/mv/usage.sql': "/* block */ SELECT   idb_a(x) AS y\n  FROM __SRC__ -- tail\n WHERE s = '-- not a comment' -- end;",
            'stack/sql/010-one.sql': ('-- head; with a semicolon;\nCREATE OR REPLACE FUNCTION idb_a AS (x) -> idb_b(x) /* note; */ + 1;\n'
                                      'CREATE OR REPLACE FUNCTION idb_b AS (x) -> x   * 2; -- trailing comment ends with ;\n'
                                      'CREATE OR REPLACE FUNCTION idb_zero AS (x) -> x;\n-- after the final semicolon\n')})
        self.assertEqual(keys_of(edited), keys_of(base))

    def test_a_change_to_a_called_function_changes_the_key(self):
        before = keys_of(invented_files())
        after = keys_of(invented_files(**{'stack/sql/010-one.sql': invented_files()['stack/sql/010-one.sql'].replace('x * 2', 'x * 3')}))
        self.assertNotEqual(before['usage'], after['usage'])
        self.assertEqual(before['parts'], after['parts'])

    def test_a_syntax_error_gives_a_clickhouse_error_with_a_code_line(self):
        with self.assertRaises(SystemExit) as raised:
            stack.format_sql('SELECT FROM FROM')
        self.assertTrue(str(raised.exception).startswith('ClickHouse error:\nCode: 62.'))
        self.assertTrue(stack.first_error_line(raised.exception).startswith('Code: 62. DB::Exception: Syntax error'))


class FunctionGuardTest(RealFormatterCase):
    """C4 guard: the function names that the rule finds equal the SQLUserDefined functions that the SQL files make."""

    def post(self, query):
        request = urllib.request.Request(TEST_URL, data=query.encode(), method='POST')
        try:
            with urllib.request.urlopen(request, timeout=120) as response:
                return response.read().decode().strip()
        except urllib.error.HTTPError as failure:
            raise AssertionError(f'ClickHouse refused: {failure.read().decode()[:300]}\nQuery: {query[:200]}')

    @classmethod
    def setUpClass(cls):
        if not TEST_URL:
            raise unittest.SkipTest('IDB_TEST_CLICKHOUSE_URL is not set: the C4 guard needs a throwaway ClickHouse')
        super().setUpClass()

    def test_the_function_rule_finds_each_function_that_the_files_make(self):
        if self.post('CHECK GRANT CREATE FUNCTION, DROP FUNCTION ON *.*') != '1':
            self.skipTest('The user of IDB_TEST_CLICKHOUSE_URL may not create and drop functions')
        for name in self.post("SELECT name FROM system.functions WHERE origin = 'SQLUserDefined' AND startsWith(name, 'idb_')").splitlines():
            self.post(f'DROP FUNCTION IF EXISTS {name}')
        self.post('CREATE DATABASE IF NOT EXISTS otel')
        self.post('CREATE TABLE IF NOT EXISTS otel.otel_logs (ServiceName String, LogAttributes Map(String, String)) ENGINE = Memory')
        sql_dir = ROOT / 'stack/sql'
        first = ['001-schema.sql', '095-worktree-name.sql', '099-media.sql', '099-hooks.sql', '094-session-meta.sql']
        order = first + [path.name for path in sorted(sql_dir.glob('[0-9][0-9][0-9]-*.sql')) if path.name not in first]
        self.assertEqual(sorted(order), sorted(path.name for path in sql_dir.glob('*.sql')))
        for name in order:
            for statement in stack.format_sql((sql_dir / name).read_text()):
                self.post(statement.rstrip(';'))
        read = lambda path: (ROOT / path).read_text()
        found = set(stack.sql_functions(read, stack.working_files()))
        made = set(self.post("SELECT name FROM system.functions WHERE origin = 'SQLUserDefined'").splitlines())
        self.assertEqual(found, made)
        self.assertTrue(all(name.startswith('idb_') for name in made), sorted(made))


if __name__ == '__main__':
    unittest.main()
